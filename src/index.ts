import {
    Client,
    GatewayIntentBits,
    Interaction,
    Message,
    } from 'discord.js';
import {
    VoiceConnection,
 } from '@discordjs/voice';
import { config } from './config';
import commands from './commands';
import { deployCommands } from './deploy-commands';
import ConnectionManager from './ConnectionManager';
import { getConnection } from "./utils/Interaction";
import { Connection } from "./ConnectionManager";
import logger from './utils/logger';
import { startApiServer } from './api/server';

export const connectionManagerInstance = new ConnectionManager();

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages, 
        GatewayIntentBits.MessageContent, 
        GatewayIntentBits.GuildVoiceStates,
    ]});

client.once('ready', () => {
    logger.info('Maestro is online!');

    // Start the API server
    const apiPort = parseInt(process.env.BOT_API_PORT || '3001', 10);
    startApiServer(connectionManagerInstance, apiPort);
});

client.on("guildCreate", async (guild) => {
    await deployCommands({ guildId: guild.id });

});


client.on('interactionCreate', async (interaction: Interaction) => {
    if (!interaction.isButton()) return;

    logger.debug(`Button interaction: ${interaction.customId}`);
    const customId = interaction.customId;
    const guild = interaction.guild;
    if (!guild) return;

    // Example logic for handling a button press
    try {
        const connection: Connection = getConnection(interaction);

        const mplayer = connection.musicPlayer;
        switch (customId) {
            case 'play':
            // Invoke play logic here
                mplayer.play();
                await interaction.reply({ content: 'Play button pressed', ephemeral: true });
                break;
            case 'pause':
                // Invoke pause/togglepause logic here
                mplayer.togglePause();
                await interaction.reply({ content: 'Pause/Play button pressed', ephemeral: true });
                break;
            case 'prev':
                // Invoke skip logic here
                mplayer.prev();
                await interaction.reply({ content: 'Skip button pressed', ephemeral: true });
                break;
            case 'next':
                // Invoke skip logic here
                mplayer.next();
                await interaction.reply({ content: 'Skip button pressed', ephemeral: true });
                break;
            case 'stop':
                // Invoke stop logic here
                mplayer.stop();
                await interaction.reply({ content: 'Stop button pressed', ephemeral: true });
                break;
                // Handle other cases as needed
        }
    } catch (error) {
        let errorMsg = "Error occurred.";
        if (error instanceof Error) {
            errorMsg = error.message;
        }
        await interaction.reply({ content: errorMsg, ephemeral: true });
    }
});


client.on("interactionCreate", async (interaction) => {
    if (!interaction.isCommand()) {
      return;
    }
    const { commandName } = interaction;
    if (commands[commandName as keyof typeof commands]) {
        try {
            await commands[commandName as keyof typeof commands].execute(interaction);
        } catch (error) {
            logger.error(`Command error (${commandName}): ${error instanceof Error ? error.message : error}`);
            try {
                if (interaction.replied || interaction.deferred) {
                    await interaction.followUp({ content: 'An error occurred while executing this command.', ephemeral: true });
                } else {
                    await interaction.reply({ content: 'An error occurred while executing this command.', ephemeral: true });
                }
            } catch (replyError) {
                logger.error(`Failed to send error reply: ${replyError instanceof Error ? replyError.message : replyError}`);
            }
        }
    }
});

const voiceConnections = new Map<string, VoiceConnection>();
client.on('voiceStateUpdate', (oldState, newState) => {
    const guildId = newState.guild.id;
    const voiceConnection = voiceConnections.get(guildId);
    const voiceChannelId = voiceConnection?.joinConfig.channelId;

    if (voiceChannelId) {
        const channel = newState.guild.channels.cache.get(voiceChannelId);

        logger.debug(`Voice state update: channel=${newState.channel?.id}, voiceChannelId=${voiceChannelId}`);
        if (channel && channel.isVoiceBased()) {
            const membersInChannel = channel.members.size;

            logger.debug(`Members in channel: ${membersInChannel}`);
            // If the bot is the only member in the channel, disconnect
            if (membersInChannel === 1) {
                voiceConnection.destroy();
                voiceConnections.delete(guildId);
                logger.info(`Disconnected from empty voice channel in guild ${guildId}`);
            }
        }
    }
});

client.on('messageCreate', async (message: Message) => {
    if (message.author.bot) return;
    if (!message.channel.isSendable()) return;

    if (message.content.startsWith('!ping')) {
        message.channel.send('Pong!');
    }

    if (message.content.startsWith('!maestroupdate')) {
        if (!message.guild) return;
        await deployCommands({ guildId: message.guild.id });
        message.channel.send('Maestro Commands Updated!');
    }
});

client.login(config.DISCORD_TOKEN);
