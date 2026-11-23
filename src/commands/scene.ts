import { AutocompleteInteraction, CommandInteraction, SlashCommandBuilder, SlashCommandStringOption } from 'discord.js';
import { connectionManagerInstance as connectionManager } from '../index';
import { errorMessage, getConnection } from '../utils/Interaction';
import { Connection } from '../ConnectionManager';

const nameOption = (description: string, autocomplete: boolean) =>
    (option: SlashCommandStringOption) => option
        .setName('name')
        .setDescription(description)
        .setRequired(true)
        .setMaxLength(50)
        .setAutocomplete(autocomplete);

export const scene = {
    data: new SlashCommandBuilder()
        .setName('scene')
        .setDescription('Save and switch between scenes in the active project')
        .addSubcommand(sub => sub
            .setName('save')
            .setDescription('Save the current playlist, effects and volumes as a scene')
            .addStringOption(nameOption('Scene name (saving over an existing name updates it)', true)))
        .addSubcommand(sub => sub
            .setName('load')
            .setDescription('Switch to a scene (resumes music if it was playing; effects wait for you)')
            .addStringOption(nameOption('Scene to load', true)))
        .addSubcommand(sub => sub
            .setName('list')
            .setDescription('List scenes in the active project'))
        .addSubcommand(sub => sub
            .setName('delete')
            .setDescription('Delete a scene from the active project')
            .addStringOption(nameOption('Scene to delete', true))),

    async execute(interaction: CommandInteraction) {
        if (!interaction.isChatInputCommand() || !interaction.guild)
            return;

        const guild = interaction.guild;
        const store = connectionManager.scenes;
        try {
            const subcommand = interaction.options.getSubcommand();
            const project = store.getActiveProject(guild.id);

            switch (subcommand) {
                case 'save': {
                    connectionManager.getGuild(guild);
                    const name = interaction.options.getString('name', true);
                    const replaced = store.saveScene(guild.id, connectionManager.captureScene(guild.id, name));
                    await interaction.reply(`${replaced ? 'Updated' : 'Saved'} scene **${name}** in project **${project}**`);
                    return;
                }
                case 'load': {
                    const saved = store.getScene(guild.id, interaction.options.getString('name', true));
                    // Join the caller's channel if they're in one; otherwise use whatever connection exists
                    let connection: Connection;
                    try {
                        connection = getConnection(interaction);
                    } catch {
                        connection = connectionManager.getGuild(guild);
                    }
                    const playing = connectionManager.applyScene(connection.guild.id, saved);
                    await interaction.reply(playing
                        ? `Loaded scene **${saved.name}**`
                        : `Loaded scene **${saved.name}**. Join a voice channel and run it again to start playback.`);
                    return;
                }
                case 'list': {
                    const scenes = store.listScenes(guild.id);
                    await interaction.reply(scenes.length
                        ? `**Scenes in ${project}:**\n${scenes.map(s => `• ${s.name}`).join('\n')}`
                        : `No scenes in project **${project}** yet. Use \`/scene save\` to make one.`);
                    return;
                }
                case 'delete': {
                    const deleted = store.deleteScene(guild.id, interaction.options.getString('name', true));
                    await interaction.reply(`Deleted scene **${deleted}** from project **${project}**`);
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
        const choices = connectionManager.scenes.listScenes(interaction.guild.id)
            .filter(s => s.name.toLowerCase().includes(typed))
            .slice(0, 25)
            .map(s => ({ name: s.name, value: s.name }));
        await interaction.respond(choices);
    },
};
