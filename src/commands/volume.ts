import { AutocompleteInteraction, CommandInteraction, SlashCommandBuilder, SlashCommandIntegerOption } from 'discord.js';
import { connectionManagerInstance as connectionManager } from '../index';
import { MAX_VOLUME, MIN_VOLUME } from '../utils/volume';
import { errorMessage } from '../utils/Interaction';

const volumeOption = (option: SlashCommandIntegerOption) =>
    option.setName('volume')
        .setDescription(`Volume from ${MIN_VOLUME} to ${MAX_VOLUME}`)
        .setMinValue(MIN_VOLUME)
        .setMaxValue(MAX_VOLUME)
        .setRequired(true);

export const volume = {
    data: new SlashCommandBuilder()
        .setName('volume')
        .setDescription('Set or show volumes for the mix, music and effects')
        .addSubcommand(sub => sub
            .setName('master')
            .setDescription('Set the volume of the whole mix')
            .addIntegerOption(volumeOption))
        .addSubcommand(sub => sub
            .setName('music')
            .setDescription('Set the music volume')
            .addIntegerOption(volumeOption))
        .addSubcommand(sub => sub
            .setName('effect')
            .setDescription('Set one sound effect\'s volume')
            .addStringOption(option => option
                .setName('name')
                .setDescription('The effect to change')
                .setRequired(true)
                .setAutocomplete(true))
            .addIntegerOption(volumeOption))
        .addSubcommand(sub => sub
            .setName('show')
            .setDescription('Show all current volumes')),

    async execute(interaction: CommandInteraction) {
        if (!interaction.isChatInputCommand() || !interaction.guild)
            return;

        try {
            const connection = connectionManager.getGuild(interaction.guild);
            const subcommand = interaction.options.getSubcommand();
            const level = interaction.options.getInteger('volume') ?? 0;

            switch (subcommand) {
                case 'master':
                    connectionManager.setMasterVolume(interaction.guild.id, level);
                    await interaction.reply(`Master volume set to ${level}%`);
                    return;
                case 'music':
                    connection.musicPlayer.setVolume(level);
                    await interaction.reply(`Music volume set to ${level}%`);
                    return;
                case 'effect': {
                    const name = interaction.options.getString('name', true);
                    connection.effectPlayer.setVolume(name, level);
                    await interaction.reply(`Effect "${name}" volume set to ${level}%`);
                    return;
                }
                case 'show': {
                    const effects = connection.effectPlayer.effects
                        .map(e => `• ${e.name}: ${e.volume}%${e.isPlaying ? ' (playing)' : ''}`);
                    const lines = [
                        `**Master:** ${connection.masterVolume}%`,
                        `**Music:** ${connection.musicPlayer.volume}%`,
                        `**Effects:**${effects.length ? `\n${effects.join('\n')}` : ' none added'}`,
                    ];
                    await interaction.reply(lines.join('\n'));
                    return;
                }
            }
        } catch (error) {
            await interaction.reply(errorMessage(error));
        }
    },

    async autocomplete(interaction: AutocompleteInteraction) {
        if (!interaction.guild)
            return interaction.respond([]);
        const typed = interaction.options.getFocused().toLowerCase();
        const effects = connectionManager.getGuild(interaction.guild).effectPlayer.effects;
        const choices = effects
            .filter(e => e.name.toLowerCase().includes(typed))
            .slice(0, 25)
            .map(e => ({ name: e.name, value: e.name }));
        await interaction.respond(choices);
    },
};
