import { AutocompleteInteraction, CommandInteraction, SlashCommandBuilder, SlashCommandStringOption } from 'discord.js';
import { connectionManagerInstance as connectionManager } from '../index';
import { errorMessage } from '../utils/Interaction';

const nameOption = (description: string, autocomplete: boolean) =>
    (option: SlashCommandStringOption) => option
        .setName('name')
        .setDescription(description)
        .setRequired(true)
        .setMaxLength(50)
        .setAutocomplete(autocomplete);

export const project = {
    data: new SlashCommandBuilder()
        .setName('project')
        .setDescription('Group scenes into projects, e.g. one per campaign')
        .addSubcommand(sub => sub
            .setName('create')
            .setDescription('Create a project')
            .addStringOption(nameOption('Project name', false)))
        .addSubcommand(sub => sub
            .setName('switch')
            .setDescription('Make a project active (doesn\'t change what\'s playing)')
            .addStringOption(nameOption('Project to switch to', true)))
        .addSubcommand(sub => sub
            .setName('list')
            .setDescription('List projects'))
        .addSubcommand(sub => sub
            .setName('delete')
            .setDescription('Delete a project and all its scenes')
            .addStringOption(nameOption('Project to delete', true))),

    async execute(interaction: CommandInteraction) {
        if (!interaction.isChatInputCommand() || !interaction.guild)
            return;

        const guildId = interaction.guild.id;
        const store = connectionManager.scenes;
        try {
            switch (interaction.options.getSubcommand()) {
                case 'create': {
                    const name = store.createProject(guildId, interaction.options.getString('name', true));
                    await interaction.reply(`Created project **${name}**. Use \`/project switch\` to make it active.`);
                    return;
                }
                case 'switch': {
                    const name = store.switchProject(guildId, interaction.options.getString('name', true));
                    await interaction.reply(`Active project is now **${name}**`);
                    return;
                }
                case 'list': {
                    const active = store.getActiveProject(guildId);
                    const lines = store.listProjects(guildId)
                        .map(p => `• ${p}${p === active ? ' (active)' : ''}`);
                    await interaction.reply(`**Projects:**\n${lines.join('\n')}`);
                    return;
                }
                case 'delete': {
                    const name = store.deleteProject(guildId, interaction.options.getString('name', true));
                    await interaction.reply(`Deleted project **${name}** and its scenes`);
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
        const choices = connectionManager.scenes.listProjects(interaction.guild.id)
            .filter(p => p.toLowerCase().includes(typed))
            .slice(0, 25)
            .map(p => ({ name: p, value: p }));
        await interaction.respond(choices);
    },
};
