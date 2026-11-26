import { CommandInteraction,
    SlashCommandBuilder,
} from 'discord.js';
import { getOptionValue, getConnection } from '../utils/Interaction';
import { FadeDirection } from '../SoundEffectManager';
import { isUploadUrl, MAX_UPLOAD_MB, soundLibrary } from '../SoundLibrary';
import { connectionManagerInstance } from '../index';
import { Readable } from 'stream';

export const playurleffect = {
    data: new SlashCommandBuilder()
        .setName('playurleffect')
        .setDescription('Play a song from a URL')
        .addStringOption(option =>
            option.setName('url')
                .setDescription('The URL of the song to play')
                .setRequired(true)),
    async execute(interaction: CommandInteraction) {
        try {
            await interaction.deferReply();
            console.log('play url effect');
            const seUrl = getOptionValue<string>(interaction,'url');
            const seManager = getConnection(interaction).effectPlayer;
            seManager.playFromUrl(seUrl!);
            await interaction.editReply(`Playing song from URL: ${seUrl}`);
        } catch (error) {
            let errorMsg = 'Error occurred.';
            if (error instanceof Error)
                errorMsg = error.message;

            await interaction.editReply(errorMsg);
        }
    },
};

export const toggleloopeffect = {
    data: new SlashCommandBuilder()
        .setName('toggleloopeffect')
        .setDescription('Toggle loop currently playing song')
        .addStringOption(option =>
            option.setName('name')
                .setDescription('The name of the sound effect toggle playing')
                .setRequired(true)),
    async execute(interaction: CommandInteraction) {
        try {
            await interaction.deferReply();
            const name = getOptionValue<string>(interaction,'name');
            const seManager = getConnection(interaction).effectPlayer;
            const loop = seManager.toggleLoop(name!);
            await interaction.editReply(`${loop ? 'Looping' : 'Not looping' } sound effect: ${name}`);
        } catch (error) {
            let errorMsg = 'Error occurred.';
            if (error instanceof Error)
                errorMsg = error.message;

            await interaction.editReply(errorMsg);
        }
    },
};

export const togglefadeeffect = {
    data: new SlashCommandBuilder()
        .setName('togglefadeeffect')
        .setDescription('Toggle whether a sound effect fades in when started, or out when stopped')
        .addStringOption(option =>
            option.setName('name')
                .setDescription('The name of the sound effect')
                .setRequired(true))
        .addStringOption(option =>
            option.setName('direction')
                .setDescription('Fade in or fade out')
                .setRequired(true)
                .addChoices({ name: 'in', value: 'in' }, { name: 'out', value: 'out' })),
    async execute(interaction: CommandInteraction) {
        try {
            await interaction.deferReply();
            const name = getOptionValue<string>(interaction, 'name');
            const direction = getOptionValue<FadeDirection>(interaction, 'direction') ?? 'in';
            const fade = getConnection(interaction).effectPlayer.toggleFade(name!, direction);
            await interaction.editReply(`Fade ${direction} ${fade ? 'on' : 'off'} for sound effect: ${name}`);
        } catch (error) {
            await interaction.editReply(error instanceof Error ? error.message : 'Error occurred.');
        }
    },
};

export const playeffect = {
    data: new SlashCommandBuilder()
        .setName('playeffect')
        .setDescription('Play from effect list')
        .addStringOption(option =>
            option.setName('name')
                .setDescription('The name of the sound effect to play')
                .setRequired(true))
        .addBooleanOption(option =>
            option.setName('fade')
                .setDescription('Fade in this time (default: the effect\'s fade-in setting)')),
    async execute(interaction: CommandInteraction) {
        try {
            await interaction.deferReply();
            const name = getOptionValue<string>(interaction,'name');
            const fade = getOptionValue<boolean>(interaction, 'fade');
            const seManager = getConnection(interaction).effectPlayer;
            seManager.play(name!, fade);
            await interaction.editReply(`Playing effect: ${name}`);
        } catch (error) {
            let errorMsg = 'Error occurred.';
            if (error instanceof Error)
                errorMsg = error.message;

            await interaction.editReply(errorMsg);
        }
    },
};

export const togglepauseeffect = {
    data: new SlashCommandBuilder()
        .setName('togglepauseeffect')
        .setDescription('Pause or play given effect')
        .addStringOption(option =>
            option.setName('name')
                .setDescription('Name of the sound effect to pause')
                .setRequired(true)),
    async execute(interaction: CommandInteraction) {
        try {
            await interaction.deferReply();
            const name : string = getOptionValue<string>(interaction,'name')!;
            const seManager = getConnection(interaction).effectPlayer;
            const playing = seManager.togglePause(name);
            await interaction.editReply(`${playing ? 'Playing' : 'Pausing' } currently playing effect: ${name}`);
        } catch (error) {
            let errorMsg = 'Error occurred.';
            if (error instanceof Error)
                errorMsg = error.message;

            await interaction.editReply(errorMsg);
        }
    },
};

export const addeffect = {
    data: new SlashCommandBuilder()
        .setName('addeffect')
        .setDescription('Add a sound effect from a URL or an uploaded file')
        .addStringOption(option =>
            option.setName('name')
                .setDescription('The name of the sound effect to add')
                .setRequired(true))
        .addAttachmentOption(option =>
            option.setName('file')
                .setDescription(`An audio or video file (mp3, wav, ogg, flac, m4a, mp4...), up to ${MAX_UPLOAD_MB} MB`))
        .addStringOption(option =>
            option.setName('url')
                .setDescription('Or: a YouTube or direct audio URL'))
        .addBooleanOption(option =>
            option.setName('loop')
                .setDescription('Set the effect to loop, default is false'))
        .addIntegerOption(option =>
            option.setName('volume')
                .setDescription('Volume from 0 to 100, default is 100')
                .setMinValue(0)
                .setMaxValue(100))
        .addBooleanOption(option =>
            option.setName('fadein')
                .setDescription('Fade in when started (good for ambience), default is false'))
        .addBooleanOption(option =>
            option.setName('fadeout')
                .setDescription('Fade out when stopped, default is false')),
    async execute(interaction: CommandInteraction) {
        try {
            await interaction.deferReply();
            const seName = getOptionValue<string>(interaction, 'name')!.trim();
            const seUrl = getOptionValue<string>(interaction, 'url');
            const file = interaction.isChatInputCommand() ? interaction.options.getAttachment('file') : null;
            const seManager = getConnection(interaction).effectPlayer;
            if (seManager.effects.some(e => e.name === seName)) {
                await interaction.editReply(`An effect called "${seName}" already exists.`);
                return;
            }
            if (!file && !seUrl) {
                await interaction.editReply('Attach a file or give a URL.');
                return;
            }

            let url = seUrl!;
            if (!file && isUploadUrl(url) && !soundLibrary.ownedBy(url, interaction.guildId!)) {
                await interaction.editReply('That uploaded sound belongs to another server.');
                return;
            }
            if (file) {
                if (file.size > MAX_UPLOAD_MB * 1024 * 1024) {
                    await interaction.editReply(`That file is too large (the limit is ${MAX_UPLOAD_MB} MB).`);
                    return;
                }
                const download = await fetch(file.url);
                if (!download.ok || !download.body)
                    throw new Error('Could not download the attachment from Discord.');
                connectionManagerInstance.pruneUploads(interaction.guildId!);
                url = await soundLibrary.save(interaction.guildId!, Readable.fromWeb(download.body as Parameters<typeof Readable.fromWeb>[0]));
            }

            seManager.add(
                url, seName,
                getOptionValue<boolean>(interaction, 'loop'),
                getOptionValue<number>(interaction, 'volume'),
                getOptionValue<boolean>(interaction, 'fadein') ?? false,
                getOptionValue<boolean>(interaction, 'fadeout') ?? false,
            );
            await interaction.editReply(file ? `Added sound effect "${seName}" from ${file.name}.` : `Added sound effect "${seName}" from ${seUrl}.`);
        } catch (error) {
            await interaction.editReply(error instanceof Error ? error.message : 'Error occurred.');
        }
    },
};

export const stopeffect = {
    data: new SlashCommandBuilder()
        .setName('stopeffect')
        .setDescription('Stop effect from playing')
        .addStringOption(option =>
            option.setName('name')
                .setDescription('The name of a playing effect to remove')
                .setRequired(true))
        .addBooleanOption(option =>
            option.setName('fade')
                .setDescription('Fade out this time (default: the effect\'s fade-out setting)')),
    async execute(interaction: CommandInteraction) {
        try {
            await interaction.deferReply();
            const seName = getOptionValue<string>(interaction,'name');
            const fade = getOptionValue<boolean>(interaction, 'fade');
            const seManager = getConnection(interaction).effectPlayer;
            seManager.stop(seName!, fade);
            await interaction.editReply(`Stopping effect: ${seName} from playing`);
        } catch (error) {
            let errorMsg = 'Error occurred.';
            if (error instanceof Error)
                errorMsg = error.message;

            await interaction.editReply(errorMsg);
        }
    },
};

export const removeeffect = {
    data: new SlashCommandBuilder()
        .setName('removeeffect')
        .setDescription('Remove from sound effect list')
        .addStringOption(option =>
            option.setName('name')
                .setDescription('The name of the saved effect to remove')
                .setRequired(true)),
    async execute(interaction: CommandInteraction) {
        try {
            await interaction.deferReply();
            const seName = getOptionValue<string>(interaction,'name');
            const seManager = getConnection(interaction).effectPlayer;
            seManager.remove(seName!);
            await interaction.editReply(`Removing track: ${seName} from the effect list`);
        } catch (error) {
            let errorMsg = 'Error occurred.';
            if (error instanceof Error)
                errorMsg = error.message;

            await interaction.editReply(errorMsg);
        }

    },
};

export const listeffects = {
    data: new SlashCommandBuilder()
        .setName('listeffects')
        .setDescription('List all saved effects'),
    async execute(interaction: CommandInteraction) {
        try {
            await interaction.deferReply();
            const seManager = getConnection(interaction).effectPlayer;
            const tracks = seManager.list();
            if (tracks && tracks.length > 0)
                await interaction.editReply(tracks.join('\n'));
            else
                await interaction.editReply('No effects');
        } catch (error) {
            let errorMsg = 'Error occurred.';
            if (error instanceof Error)
                errorMsg = error.message;

            await interaction.editReply(errorMsg);
        }
    },
};



