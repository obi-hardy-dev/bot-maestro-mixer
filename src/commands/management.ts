import { CommandInteraction,
    SlashCommandBuilder,
    ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageActionRowComponentBuilder,
    parseEmoji,
    Emoji,
} from 'discord.js';
import { getConnection, getOptionValue } from '../utils/Interaction';
import { clearAllCache, clearCache, extractVideoId } from '../utils/youtube';
import { execute } from './ping';



export const save = {
    data: new SlashCommandBuilder()
        .setName('save')
        .setDescription('Save the current state of the MusicPlayer and Sound Effect Manager'),
    async execute(interaction: CommandInteraction) {
        console.log('save mp and sem');
        try {
            const connection = getConnection(interaction);

            await connection.musicPlayer.save();
            await connection.effectPlayer.save();

            await interaction.reply('Saving state');
        } catch (error) {
            let errorMsg = 'Error occurred.';
            if (error instanceof Error)
                errorMsg = error.message;

            await interaction.reply(errorMsg);
        }
    },
};

export const load = {
    data: new SlashCommandBuilder()
        .setName('load')
        .setDescription('Load the current state of the MusicPlayer and Sound Effect Manager'),
    async execute(interaction: CommandInteraction) {
        console.log('load mp and sem');
        try {
            const connection = getConnection(interaction);

            await connection.musicPlayer.load();
            await connection.effectPlayer.load();

            await interaction.reply('Loaded');
        } catch (error) {
            let errorMsg = 'Error occurred.';
            if (error instanceof Error)
                errorMsg = error.message;

            await interaction.reply(errorMsg);
        }
    },
};

export const clear = {
    data: new SlashCommandBuilder()
        .setName('clear')
        .setDescription('Clear the configured tracks and effects for Maestro.'),
    async execute(interaction: CommandInteraction) {
        try {
            const connection = getConnection(interaction);

            connection.musicPlayer.clear();
            connection.effectPlayer.clear();

            await interaction.reply('Music and effects cleared');
        } catch (error) {
            let errorMsg = 'Error occurred.';
            if (error instanceof Error)
                errorMsg = error.message;

            await interaction.reply(errorMsg);
        }
    },
};

export const showcontrols = {
    data: new SlashCommandBuilder()
        .setName('showcontrols')
        .setDescription('Show the UI controls for maestro'),
    async execute(interaction: CommandInteraction) {
        console.log('Show controls');
        try {
            await interaction.reply({
                content: 'Music player controls:',
                components: createMusicPlayerControls(),
            });
        } catch (error) {
            let errorMsg = 'Error occurred.';
            if (error instanceof Error)
                errorMsg = error.message;

            await interaction.reply(errorMsg);
        }
    },
};

export const clearcache = {
    data: new SlashCommandBuilder()
        .setName('clearcache')
        .setDescription('Clear downloaded audio cache to free disk space')
        .addStringOption(option =>
            option.setName('url')
                .setDescription('Optional: Clear cache for specific YouTube URL only')
                .setRequired(false)),
    async execute(interaction: CommandInteraction) {
        try {
            const urlOption = getOptionValue<string>(interaction, 'url');

            if (urlOption) {
                const videoId = extractVideoId(urlOption);

                if (!videoId) {
                    await interaction.reply('Invalid YouTube URL provided.');
                    return;
                }

                const cleared = clearCache(videoId);
                if (cleared)
                    await interaction.reply(`Cleared cache for video: ${videoId}`);
                else
                    await interaction.reply(`No cached file found for video: ${videoId}`);

            } else {
                clearAllCache();
                await interaction.reply('All audio cache cleared.');
            }
        } catch (error) {
            let errorMsg = 'Error clearing cache.';
            if (error instanceof Error)
                errorMsg = error.message;

            await interaction.reply(errorMsg);
        }
    },
};

function createMusicPlayerControls(): ActionRowBuilder<MessageActionRowComponentBuilder>[] {
    const musicControls = new ActionRowBuilder<MessageActionRowComponentBuilder>()
        .addComponents(
            new ButtonBuilder()
                .setCustomId('prev')
                .setEmoji({ name: '⏮️' })
                .setStyle(ButtonStyle.Primary),
            new ButtonBuilder()
                .setCustomId('play')
                .setEmoji({ name: '▶️' })
                .setStyle(ButtonStyle.Success),
            new ButtonBuilder()
                .setCustomId('pause')
                .setEmoji({ name: '⏸️' })
                .setStyle(ButtonStyle.Secondary),
            new ButtonBuilder()
                .setCustomId('next')
                .setEmoji({ name: '⏯️' })
                .setStyle(ButtonStyle.Primary),
            new ButtonBuilder()
                .setCustomId('stop')
                .setEmoji({ name: '⏹️' })
                .setStyle(ButtonStyle.Danger),
            // Add more buttons as needed
        );

    const trackList = new ActionRowBuilder;

    return [musicControls];
}
