import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonInteraction,
    ButtonStyle,
    Message,
    MessageActionRowComponentBuilder,
    MessageFlags,
} from 'discord.js';
import ConnectionManager, { Connection } from './ConnectionManager';
import { GuildState } from './types/api';
import logger from './utils/logger';

// Local copy: utils/Interaction imports the bot entry point, which tests must not load
const errorMessage = (error: unknown): string => error instanceof Error ? error.message : 'Error occurred.';

/** Every soundboard button id starts with this, so the button router can tell them apart. */
export const SOUNDBOARD_PREFIX = 'sb:';
/** Four rows of five; the fifth row holds the controls. */
export const EFFECTS_PER_PAGE = 20;
/** Minimum gap between live edits of one board, to stay well inside Discord's rate limits. */
export const BOARD_EDIT_INTERVAL_MS = 1000;

const BUTTONS_PER_ROW = 5;
const MAX_CUSTOM_ID = 100;
const MAX_LABEL = 80;

type Row = ActionRowBuilder<MessageActionRowComponentBuilder>;

export interface BoardView {
    content: string;
    components: Row[];
}

export const pageCount = (effectCount: number): number =>
    Math.max(1, Math.ceil(effectCount / EFFECTS_PER_PAGE));

const clampPage = (page: number, effectCount: number): number =>
    Math.min(Math.max(0, page), pageCount(effectCount) - 1);

// Effect names are free text; fall back to the list index if a name won't fit in a button id
const effectButtonId = (name: string, index: number): string => {
    const id = `${SOUNDBOARD_PREFIX}fx:${name}`;
    return id.length <= MAX_CUSTOM_ID ? id : `${SOUNDBOARD_PREFIX}fi:${index}`;
};

/** Builds the soundboard message for a guild's current state. */
export function renderSoundboard(state: GuildState, page = 0): BoardView {
    const { effects } = state.effects;
    const { music } = state;
    const pages = pageCount(effects.length);
    const current = clampPage(page, effects.length);
    const start = current * EFFECTS_PER_PAGE;

    const effectButtons = effects.slice(start, start + EFFECTS_PER_PAGE).map((effect, i) =>
        new ButtonBuilder()
            .setCustomId(effectButtonId(effect.name, start + i))
            .setLabel(`${effect.loop ? '🔁 ' : ''}${effect.name}`.slice(0, MAX_LABEL))
            .setStyle(effect.isPlaying ? ButtonStyle.Success : ButtonStyle.Secondary));

    const rows: Row[] = [];
    for (let i = 0; i < effectButtons.length; i += BUTTONS_PER_ROW)
        rows.push(new ActionRowBuilder<MessageActionRowComponentBuilder>()
            .addComponents(effectButtons.slice(i, i + BUTTONS_PER_ROW)));

    const hasTracks = music.tracks.length > 0;
    const controls: ButtonBuilder[] = [
        new ButtonBuilder()
            .setCustomId(`${SOUNDBOARD_PREFIX}music:toggle`)
            .setLabel(music.isPlaying ? '⏸ Music' : '▶ Music')
            .setStyle(music.isPlaying ? ButtonStyle.Success : ButtonStyle.Primary)
            .setDisabled(!hasTracks),
        new ButtonBuilder()
            .setCustomId(`${SOUNDBOARD_PREFIX}music:next`)
            .setLabel('⏭ Next')
            .setStyle(ButtonStyle.Primary)
            .setDisabled(!hasTracks),
        new ButtonBuilder()
            .setCustomId(`${SOUNDBOARD_PREFIX}fx-stop`)
            .setLabel('⏹ Stop effects')
            .setStyle(ButtonStyle.Danger)
            .setDisabled(!effects.some(e => e.isPlaying)),
    ];
    if (pages > 1) {
        controls.unshift(new ButtonBuilder()
            .setCustomId(`${SOUNDBOARD_PREFIX}page:${current - 1}`)
            .setLabel('◀')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(current === 0));
        controls.push(new ButtonBuilder()
            .setCustomId(`${SOUNDBOARD_PREFIX}page:${current + 1}`)
            .setLabel('▶')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(current === pages - 1));
    }
    rows.push(new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(controls));

    const lines = [`**Soundboard**${pages > 1 ? ` · page ${current + 1}/${pages}` : ''}`];
    lines.push(music.isPlaying && music.currentTrackInfo
        ? `🎵 ${music.currentTrackInfo.name}`
        : '🎵 Music stopped');
    if (effects.length === 0)
        lines.push('No effects yet. Add some with `/addeffect`.');

    return { content: lines.join('\n'), components: rows };
}

/** Stable key for a view, used to skip edits that wouldn't change anything. */
const viewKey = (view: BoardView): string =>
    view.content + JSON.stringify(view.components.map(row => row.toJSON()));

interface Board {
    message: Message;
    page: number;
    lastKey: string;
    lastEdit: number;
    timer?: NodeJS.Timeout;
}

/**
 * Keeps each guild's soundboard message in sync with what's playing, so a
 * change from a slash command or the API shows up on the buttons. One live
 * board per guild; posting a new one retires the old.
 */
export class SoundboardTracker {
    private boards = new Map<string, Board>();

    constructor(private readonly manager: ConnectionManager, private readonly intervalMs = BOARD_EDIT_INTERVAL_MS) {
        manager.on('state-change', (guildId: string) => this.schedule(guildId));
    }

    /** Starts (or keeps) live-updating a board message. */
    track(guildId: string, message: Message, page: number, view: BoardView): void {
        const existing = this.boards.get(guildId);
        if (existing && existing.message.id !== message.id) {
            clearTimeout(existing.timer);
            existing.message.edit({ content: `${existing.message.content}\n*Replaced by a newer soundboard.*`, components: [] })
                .catch(() => undefined);
        }
        if (existing?.message.id === message.id) {
            existing.page = page;
            existing.lastKey = viewKey(view);
            return;
        }
        this.boards.set(guildId, { message, page, lastKey: viewKey(view), lastEdit: Date.now() });
    }

    pageOf(guildId: string, messageId: string): number {
        const board = this.boards.get(guildId);
        return board?.message.id === messageId ? board.page : 0;
    }

    private schedule(guildId: string): void {
        const board = this.boards.get(guildId);
        if (!board || board.timer)
            return;
        const wait = Math.max(0, board.lastEdit + this.intervalMs - Date.now());
        board.timer = setTimeout(() => {
            board.timer = undefined;
            void this.flush(guildId, board);
        }, wait);
        board.timer.unref();
    }

    private async flush(guildId: string, board: Board): Promise<void> {
        const state = this.manager.getGuildState(guildId);
        if (!state)
            return;
        const view = renderSoundboard(state, board.page);
        const key = viewKey(view);
        if (key === board.lastKey)
            return;
        board.lastKey = key;
        board.lastEdit = Date.now();
        try {
            await board.message.edit(view);
        } catch (error) {
            // Most likely the message was deleted; stop tracking it
            logger.debug(`Soundboard edit failed for guild ${guildId}: ${errorMessage(error)}`);
            if (this.boards.get(guildId) === board)
                this.boards.delete(guildId);
        }
    }
}

/** Finds the effect a button refers to: by name, or by index for long names. */
const findEffectIndex = (connection: Connection, kind: string, arg: string): number => {
    const { effects } = connection.effectPlayer;
    const index = kind === 'fi' ? Number(arg) : effects.findIndex(e => e.name === arg);
    if (!Number.isInteger(index) || !effects[index])
        throw new Error('That effect no longer exists');
    return index;
};

/**
 * Handles a soundboard button press. Looping effects toggle on and off;
 * one-shot effects (re)start from the beginning on every press.
 * `connect` joins the presser's voice channel (it throws if they aren't in one).
 */
export async function handleSoundboardButton(
    interaction: ButtonInteraction,
    manager: ConnectionManager,
    tracker: SoundboardTracker,
    connect: (interaction: ButtonInteraction) => Connection,
): Promise<void> {
    const guild = interaction.guild;
    if (!guild)
        return;

    const rest = interaction.customId.slice(SOUNDBOARD_PREFIX.length);
    const split = rest.indexOf(':');
    const kind = split === -1 ? rest : rest.slice(0, split);
    const arg = split === -1 ? '' : rest.slice(split + 1);
    let page = tracker.pageOf(guild.id, interaction.message.id);

    try {
        if (kind === 'page') {
            manager.getGuild(guild);
            page = Number(arg) || 0;
        } else {
            const connection = connect(interaction);
            const { musicPlayer, effectPlayer } = connection;
            switch (kind) {
                case 'fx':
                case 'fi': {
                    const index = findEffectIndex(connection, kind, arg);
                    const effect = effectPlayer.effects[index];
                    const wasPlaying = effect.isPlaying;
                    page = Math.floor(index / EFFECTS_PER_PAGE);
                    if (wasPlaying)
                        effectPlayer.stop(effect.name);
                    // Looping: each press toggles. One-shot: each press plays from the start.
                    if (!effect.loop || !wasPlaying)
                        effectPlayer.play(effect.name);
                    break;
                }
                case 'music':
                    if (arg === 'next')
                        musicPlayer.next();
                    else if (musicPlayer.playingId)
                        musicPlayer.togglePause();
                    else
                        musicPlayer.play(Math.max(0, musicPlayer.currentTrack));
                    break;
                case 'fx-stop':
                    effectPlayer.stopAll();
                    break;
                default:
                    throw new Error('Unknown soundboard button');
            }
        }

        const state = manager.getGuildState(guild.id);
        if (!state)
            return;
        const view = renderSoundboard(state, page);
        await interaction.update(view);
        tracker.track(guild.id, interaction.message, page, view);
    } catch (error) {
        await interaction.reply({ content: errorMessage(error), flags: MessageFlags.Ephemeral });
    }
}
