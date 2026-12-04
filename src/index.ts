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
import { blockedGuilds, handleOwnerCommand } from './OwnerCommands';
import { soundLibrary } from './SoundLibrary';
import { onCookieProblem, updateYtDlp, watchProxy } from './utils/ytdlp';

// How often uploads that nothing uses any more are deleted
const UPLOAD_SWEEP_MS = 60 * 60 * 1000;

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

let ownerId = process.env.OWNER_ID?.trim() || undefined;
if (ownerId && !/^\d{17,20}$/.test(ownerId))
    logger.warn(`OWNER_ID "${ownerId}" isn't a Discord user ID (a long number; Developer Mode > Copy User ID). Owner commands are off.`);


const COOKIE_ALERT = [
    '**YouTube is rejecting Maestro’s cookies**, so new tracks can’t be downloaded (already cached ones still play).',
    ...process.env.YTDLP_PROXY
        ? ['The home tunnel is down, so Maestro fell back to cookies. Turn on the PC (or Pi) that runs it; downloads work again within a minute.',
            'Or export fresh cookies from the throwaway account (deploy/README.md, step 2), then on your PC run:']
        : ['Export fresh cookies from the throwaway account (deploy/README.md, step 2), then on your PC run:'],
    '```powershell\n.\\deploy\\cookies.ps1\n```',
].join('\n');

/** Leaves the server if it's on the BLOCKED_GUILDS list. Returns whether it left. */
async function leaveIfBlocked(guild: Guild): Promise<boolean> {
    if (!blockedGuilds().has(guild.id))
        return false;
    logger.info(`Leaving blocked server ${guild.name} (${guild.id})`);
    await guild.leave().catch(error => logger.error(`Couldn't leave ${guild.id}: ${error.message}`));
    return true;
}

function sweepUploads(): void {
    for (const guildId of soundLibrary.guildIds())
        try {
            connectionManagerInstance.pruneUploads(guildId);
        } catch (error) {
            logger.warn(`Upload sweep failed for ${guildId}: ${error instanceof Error ? error.message : error}`);
        }
}

client.once('clientReady', async () => {
    logger.info('Maestro is online!');

    for (const guild of client.guilds.cache.values())
        await leaveIfBlocked(guild);

    // Owner commands: OWNER_ID, or whoever owns the Discord application
    if (!ownerId) {
        const app = await client.application?.fetch().catch(() => undefined);
        const owner = app?.owner;
        ownerId = owner && 'ownerId' in owner ? owner.ownerId ?? undefined : owner?.id;
    }

    onCookieProblem(() => {
        if (ownerId)
            client.users.send(ownerId, COOKIE_ALERT)
                .catch(error => logger.warn(`Couldn't DM the owner about the cookies: ${error.message}`));
    });

    sweepUploads();
    setInterval(sweepUploads, UPLOAD_SWEEP_MS).unref();
    updateYtDlp();
    watchProxy();

    // Start the API server
    const apiPort = parseInt(process.env.BOT_API_PORT || '3001', 10);
    startApiServer(connectionManagerInstance, {
        guildIds: () => [...client.guilds.cache.keys()],
        getGuild: (id) => client.guilds.cache.get(id),
    }, apiPort);
});

client.on('guildCreate', async (guild) => {
    if (await leaveIfBlocked(guild))
        return;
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


    if (message.author.id === ownerId) {
        const reply = handleOwnerCommand(message.content, {
            guilds: new Map(client.guilds.cache.map(g => [g.id, { name: g.name, memberCount: g.memberCount }])),
            manager: connectionManagerInstance,
            library: soundLibrary,
            currentGuildId: message.guildId ?? undefined,
        });
        if (reply) {
            await message.channel.send(reply);
            return;
        }
    }

    if (message.content.startsWith('!maestroupdate')) {
        if (!message.guild)
            return;
        await deployCommands({ guildId: message.guild.id });
        message.channel.send('Maestro Commands Updated!');
    }
});

client.login(config.DISCORD_TOKEN);
