import { CommandInteraction, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { connectionManagerInstance as connectionManager, soundboardTracker } from '../index';
import { renderSoundboard } from '../Soundboard';
import { errorMessage } from '../utils/Interaction';

export const soundboard = {
    data: new SlashCommandBuilder()
        .setName('soundboard')
        .setDescription('Post buttons for every sound effect, plus music controls'),

    async execute(interaction: CommandInteraction) {
        if (!interaction.guild)
            return;
        try {
            connectionManager.getGuild(interaction.guild);
            const state = connectionManager.getGuildState(interaction.guild.id);
            if (!state)
                return;
            const view = renderSoundboard(state);
            const response = await interaction.reply({ ...view, withResponse: true });
            const message = response.resource?.message;
            if (message)
                soundboardTracker.track(interaction.guild.id, message, 0, view);
        } catch (error) {
            await interaction.reply({ content: errorMessage(error), flags: MessageFlags.Ephemeral });
        }
    },
};
