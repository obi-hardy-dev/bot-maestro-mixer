import {
    Client,
    GatewayIntentBits,
    Guild,
    Interaction,
    Message,
    MessageFlags,
} from 'discord.js';
import { config } from './config';
import commands from './commands';
import { deployCommands } from './deploy-commands';
import ConnectionManager from './ConnectionManager';
import { getConnection } from './utils/Interaction';
import { Connection } from './ConnectionManager';
import logger from './utils/logger';
import { startApiServer } from './api/server';
import { handleSoundboardButton, SOUNDBOARD_PREFIX, SoundboardTracker } from './Soundboard';

export const connectionManagerInstance = new ConnectionManager();
export const soundboardTracker = new SoundboardTracker(connectionManagerInstance);

// Buttons posted by /showcontrols; other buttons (e.g. Spotify confirmations) are handled where they're posted
const CONTROL_BUTTONS = new Set(['play', 'pause', 'prev', 'next', 'stop']);

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildVoiceStates,
    ] });

client.once('clientReady', () => {
    logger.info('Maestro is online!');

    // Start the API server
    const apiPort = parseInt(process.env.BOT_API_PORT || '3001', 10);
    startApiServer(connectionManagerInstance, {
        guildIds: () => [...client.guilds.cache.keys()],
        getGuild: (id) => client.guilds.cache.get(id),
    }, apiPort);
});

client.on('guildCreate', async (guild) => {
    await deployCommands({ guildId: guild.id });

});


client.on('interactionCreate', async (interaction: Interaction) => {
    if (!interaction.isButton())
        return;

    logger.debug(`Button interaction: ${interaction.customId}`);
    const customId = interaction.customId;
    const guild = interaction.guild;
    if (!guild)
        return;

    if (customId.startsWith(SOUNDBOARD_PREFIX)) {
        await handleSoundboardButton(interaction, connectionManagerInstance, soundboardTracker, getConnection);
        return;
    }
    if (!CONTROL_BUTTONS.has(customId))
        return;

    // Example logic for handling a button press
    try {
        const connection: Connection = getConnection(interaction);

        const mplayer = connection.musicPlayer;
        switch (customId) {
            case 'play':
            // Invoke play logic here
                mplayer.play();
                await interaction.reply({ content: 'Play button pressed', flags: MessageFlags.Ephemeral });
                break;
            case 'pause':
                // Invoke pause/togglepause logic here
                mplayer.togglePause();
                await interaction.reply({ content: 'Pause/Play button pressed', flags: MessageFlags.Ephemeral });
                break;
            case 'prev':
                // Invoke skip logic here
                mplayer.prev();
                await interaction.reply({ content: 'Skip button pressed', flags: MessageFlags.Ephemeral });
                break;
            case 'next':
                // Invoke skip logic here
                mplayer.next();
                await interaction.reply({ content: 'Skip button pressed', flags: MessageFlags.Ephemeral });
                break;
            case 'stop':
                // Invoke stop logic here
                mplayer.stop();
                await interaction.reply({ content: 'Stop button pressed', flags: MessageFlags.Ephemeral });
                break;
                // Handle other cases as needed
        }
    } catch (error) {
        let errorMsg = 'Error occurred.';
        if (error instanceof Error)
            errorMsg = error.message;

        await interaction.reply({ content: errorMsg, flags: MessageFlags.Ephemeral });
    }
});


client.on('interactionCreate', async (interaction) => {
    if (!interaction.isAutocomplete())
        return;

    const command = commands[interaction.commandName as keyof typeof commands];
    if (!command || !('autocomplete' in command))
        return;

    try {
        await command.autocomplete(interaction);
    } catch (error) {
        logger.error(`Autocomplete error (${interaction.commandName}): ${error instanceof Error ? error.message : error}`);
    }
});

client.on('interactionCreate', async (interaction) => {
    if (!interaction.isCommand())
        return;

    const { commandName } = interaction;
    if (commands[commandName as keyof typeof commands])
        try {
            await commands[commandName as keyof typeof commands].execute(interaction);
        } catch (error) {
            logger.error(`Command error (${commandName}): ${error instanceof Error ? error.message : error}`);
            try {
                if (interaction.replied || interaction.deferred)
                    await interaction.followUp({ content: 'An error occurred while executing this command.', flags: MessageFlags.Ephemeral });
                else
                    await interaction.reply({ content: 'An error occurred while executing this command.', flags: MessageFlags.Ephemeral });

            } catch (replyError) {
                logger.error(`Failed to send error reply: ${replyError instanceof Error ? replyError.message : replyError}`);
            }
        }

});

// Leave the voice channel after it has had no humans for EMPTY_CHANNEL_TIMEOUT_MS
const EMPTY_CHANNEL_TIMEOUT_MS = parseInt(process.env.EMPTY_CHANNEL_TIMEOUT_MS || '120000', 10);
const emptyChannelTimers = new Map<string, NodeJS.Timeout>();

const countHumansInBotChannel = (guild: Guild): number | null => {
    const voiceChannelId = connectionManagerInstance.voiceConnections.get(guild.id)?.voiceConnection?.joinConfig.channelId;
    if (!voiceChannelId)
        return null;

    const channel = guild.channels.cache.get(voiceChannelId);
    if (!channel?.isVoiceBased())
        return null;

    return channel.members.filter(member => !member.user.bot).size;
};

const cancelEmptyChannelTimer = (guildId: string) => {
    const timer = emptyChannelTimers.get(guildId);
    if (!timer)
        return;

    clearTimeout(timer);
    emptyChannelTimers.delete(guildId);
    logger.info(`Someone rejoined - cancelled auto-disconnect in guild ${guildId}`);
};

client.on('voiceStateUpdate', (_oldState, newState) => {
    const guild = newState.guild;
    const humansInChannel = countHumansInBotChannel(guild);
    if (humansInChannel === null) {
        cancelEmptyChannelTimer(guild.id);
        return;
    }

    logger.debug(`Voice state update in guild ${guild.id}: ${humansInChannel} human(s) in channel`);
    if (humansInChannel > 0) {
        cancelEmptyChannelTimer(guild.id);
        return;
    }

    if (emptyChannelTimers.has(guild.id))
        return;

    logger.info(`Voice channel empty in guild ${guild.id} - leaving in ${EMPTY_CHANNEL_TIMEOUT_MS / 1000}s unless someone rejoins`);
    const timer = setTimeout(() => {
        emptyChannelTimers.delete(guild.id);
        if (countHumansInBotChannel(guild) !== 0)
            return;

        connectionManagerInstance.disconnect(guild.id);
        logger.info(`Disconnected from empty voice channel in guild ${guild.id}`);
    }, EMPTY_CHANNEL_TIMEOUT_MS);
    emptyChannelTimers.set(guild.id, timer);
});

client.on('messageCreate', async (message: Message) => {
    if (message.author.bot)
        return;
    if (!message.channel.isSendable())
        return;

    if (message.content.startsWith('!ping'))
        message.channel.send('Pong!');


    if (message.content.startsWith('!maestroupdate')) {
        if (!message.guild)
            return;
        await deployCommands({ guildId: message.guild.id });
        message.channel.send('Maestro Commands Updated!');
    }
});

client.login(config.DISCORD_TOKEN);
