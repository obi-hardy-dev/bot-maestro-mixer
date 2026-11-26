import { ButtonInteraction, ButtonStyle, Message } from 'discord.js';
import ConnectionManager, { Connection, STATE_CHANGE_DEBOUNCE_MS } from '../src/ConnectionManager';
import SceneStore from '../src/SceneStore';
import DynamicAudioMixer from '../src/AudioMixer';
import {
    BOARD_EDIT_INTERVAL_MS,
    EFFECTS_PER_PAGE,
    handleSoundboardButton,
    renderSoundboard,
    SoundboardTracker,
} from '../src/Soundboard';

jest.mock('../src/utils/youtube', () => ({
    getVideoInfo: jest.fn().mockResolvedValue({ title: 'Test' }),
    getAudioStreamReliable: jest.fn(),
    isYouTubeUrl: jest.fn().mockReturnValue(false),
}));

const GUILD = '123456789';
const fakeGuild = { id: GUILD } as Parameters<ConnectionManager['getGuild']>[0];

interface ButtonJson { custom_id: string, label: string, style: number, disabled?: boolean }
const buttons = (view: ReturnType<typeof renderSoundboard>): ButtonJson[][] =>
    view.components.map(row => row.toJSON().components as unknown as ButtonJson[]);

const mockMixer = () => ({
    addStream: jest.fn(),
    removeStream: jest.fn(),
    stopById: jest.fn(),
    setVolume: jest.fn(),
    setMasterVolume: jest.fn(),
    pauseById: jest.fn().mockReturnValue(false),
    playById: jest.fn().mockReturnValue(true),
    destroy: jest.fn(),
});

const setup = () => {
    const manager = new ConnectionManager(new SceneStore('unused-scenes-dir'));
    const connection = manager.getGuild(fakeGuild);
    const mixer = mockMixer() as unknown as DynamicAudioMixer;
    connection.mixer = mixer;
    connection.musicPlayer.player = mixer;
    connection.effectPlayer.player = mixer;
    return { manager, connection };
};

const fakeMessage = (id: string) => ({ id, content: 'board', edit: jest.fn().mockResolvedValue(undefined) });

const press = (customId: string, messageId = 'm1') => ({
    customId,
    guild: fakeGuild,
    message: fakeMessage(messageId),
    update: jest.fn().mockResolvedValue(undefined),
    reply: jest.fn().mockResolvedValue(undefined),
});

describe('renderSoundboard', () => {
    it('shows one button per effect, green when playing, with a loop marker', () => {
        const { manager, connection } = setup();
        connection.effectPlayer.add('https://example.com/rain.mp3', 'rain', true);
        connection.effectPlayer.add('https://example.com/door.mp3', 'door');
        connection.effectPlayer.play('rain');

        const [effects, controls] = buttons(renderSoundboard(manager.getGuildState(GUILD)!));

        expect(effects.map(b => b.label)).toEqual(['🔁 rain', 'door']);
        expect(effects.map(b => b.style)).toEqual([ButtonStyle.Success, ButtonStyle.Secondary]);
        expect(effects.map(b => b.custom_id)).toEqual(['sb:fx:rain', 'sb:fx:door']);
        expect(controls.map(b => b.custom_id)).toEqual(['sb:music:toggle', 'sb:music:next', 'sb:fx-stop']);
    });

    it('disables music buttons with an empty playlist and stop when nothing plays', () => {
        const { manager } = setup();
        const view = renderSoundboard(manager.getGuildState(GUILD)!);
        const [controls] = buttons(view);
        expect(controls.every(b => b.disabled)).toBe(true);
        expect(view.content).toContain('No effects yet');
    });

    it('shows the playing track', () => {
        const { manager, connection } = setup();
        connection.musicPlayer.addFromUrl('https://example.com/a.mp3', 'Tavern Song');
        connection.musicPlayer.play(0);
        const view = renderSoundboard(manager.getGuildState(GUILD)!);
        expect(view.content).toContain('🎵 Tavern Song');
        expect(buttons(view)[0][0].label).toBe('⏸ Music');
    });

    it('pages effects 20 at a time with page buttons', () => {
        const { manager, connection } = setup();
        for (let i = 0; i < EFFECTS_PER_PAGE + 3; i++)
            connection.effectPlayer.add(`https://example.com/${i}.mp3`, `fx${i}`);
        const state = manager.getGuildState(GUILD)!;

        const first = buttons(renderSoundboard(state, 0));
        expect(first).toHaveLength(5);
        expect(first.slice(0, 4).flat()).toHaveLength(EFFECTS_PER_PAGE);
        expect(first[4][0]).toMatchObject({ custom_id: 'sb:page:-1', disabled: true });
        expect(first[4][4]).toMatchObject({ custom_id: 'sb:page:1', disabled: false });

        const second = renderSoundboard(state, 1);
        expect(second.content).toContain('page 2/2');
        expect(buttons(second)[0].map(b => b.label)).toEqual(['fx20', 'fx21', 'fx22']);
        // Out-of-range pages are clamped
        expect(renderSoundboard(state, 9).content).toContain('page 2/2');
    });

    it('falls back to an index id for names too long for a button id', () => {
        const { manager, connection } = setup();
        connection.effectPlayer.add('https://example.com/a.mp3', 'x'.repeat(120));
        const [effects] = buttons(renderSoundboard(manager.getGuildState(GUILD)!));
        expect(effects[0].custom_id).toBe('sb:fi:0');
        expect(effects[0].label).toHaveLength(80);
    });
});

describe('handleSoundboardButton', () => {
    let manager: ConnectionManager;
    let connection: Connection;
    let tracker: SoundboardTracker;

    const run = async (customId: string) => {
        const interaction = press(customId);
        await handleSoundboardButton(interaction as unknown as ButtonInteraction, manager, tracker, () => connection);
        return interaction;
    };

    beforeEach(() => {
        ({ manager, connection } = setup());
        tracker = new SoundboardTracker(manager);
        connection.effectPlayer.add('https://example.com/rain.mp3', 'rain', true);
        connection.effectPlayer.add('https://example.com/door.mp3', 'door');
    });

    it('toggles a looping effect on and off', async () => {
        await run('sb:fx:rain');
        expect(connection.effectPlayer.effects[0].isPlaying).toBe(true);
        await run('sb:fx:rain');
        expect(connection.effectPlayer.effects[0].isPlaying).toBe(false);
    });

    it('restarts a one-shot effect on every press', async () => {
        await run('sb:fx:door');
        const interaction = await run('sb:fx:door');
        expect(connection.effectPlayer.effects[1].isPlaying).toBe(true);
        expect(connection.mixer!.stopById).toHaveBeenCalledWith('effectdoor', 0);
        expect(connection.mixer!.addStream).toHaveBeenCalledTimes(2);
        // The board is updated in place with the new state
        const [effects] = buttons(interaction.update.mock.calls[0][0]);
        expect(effects[1].style).toBe(ButtonStyle.Success);
    });

    it('stops every effect', async () => {
        await run('sb:fx:rain');
        await run('sb:fx:door');
        await run('sb:fx-stop');
        expect(connection.effectPlayer.effects.some(e => e.isPlaying)).toBe(false);
    });

    it('starts, pauses and skips music', async () => {
        connection.musicPlayer.addFromUrl('https://example.com/a.mp3', 'A');
        connection.musicPlayer.addFromUrl('https://example.com/b.mp3', 'B');
        await run('sb:music:toggle');
        expect(connection.musicPlayer.isPlaying).toBe(true);
        await run('sb:music:next');
        expect(connection.musicPlayer.currentTrack).toBe(1);
        await run('sb:music:toggle');
        expect(connection.musicPlayer.isPlaying).toBe(false);
    });

    it('replies privately when the effect is gone or the presser is not in voice', async () => {
        const gone = await run('sb:fx:missing');
        expect(gone.reply).toHaveBeenCalledWith(expect.objectContaining({ content: 'That effect no longer exists' }));

        const interaction = press('sb:fx:rain');
        await handleSoundboardButton(interaction as unknown as ButtonInteraction, manager, tracker, () => {
            throw new Error('Must be in a voice channel to use this request');
        });
        expect(interaction.update).not.toHaveBeenCalled();
        expect(interaction.reply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('voice channel') }));
    });

    it('turns pages without needing voice', async () => {
        const connect = jest.fn();
        const interaction = press('sb:page:1');
        await handleSoundboardButton(interaction as unknown as ButtonInteraction, manager, tracker, connect);
        expect(connect).not.toHaveBeenCalled();
        expect(interaction.update).toHaveBeenCalled();
    });
});

describe('SoundboardTracker', () => {
    let manager: ConnectionManager;
    let connection: Connection;
    let tracker: SoundboardTracker;

    const post = (id: string) => {
        const message = fakeMessage(id);
        const view = renderSoundboard(manager.getGuildState(GUILD)!);
        tracker.track(GUILD, message as unknown as Message, 0, view);
        return message;
    };
    const settle = () => jest.advanceTimersByTime(STATE_CHANGE_DEBOUNCE_MS + BOARD_EDIT_INTERVAL_MS);

    beforeEach(() => {
        jest.useFakeTimers();
        ({ manager, connection } = setup());
        tracker = new SoundboardTracker(manager);
        connection.effectPlayer.add('https://example.com/rain.mp3', 'rain', true);
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('edits the board when something changes elsewhere, at most once per interval', () => {
        const message = post('m1');
        connection.effectPlayer.play('rain');
        // Posted just now, so the first edit waits for the interval
        jest.advanceTimersByTime(STATE_CHANGE_DEBOUNCE_MS);
        expect(message.edit).not.toHaveBeenCalled();
        jest.advanceTimersByTime(BOARD_EDIT_INTERVAL_MS);
        expect(message.edit).toHaveBeenCalledTimes(1);

        connection.effectPlayer.stop('rain');
        jest.advanceTimersByTime(STATE_CHANGE_DEBOUNCE_MS);
        expect(message.edit).toHaveBeenCalledTimes(1);
        settle();
        expect(message.edit).toHaveBeenCalledTimes(2);
    });

    it('skips edits that would not change the board', () => {
        const message = post('m1');
        manager.setMasterVolume(GUILD, 50);
        settle();
        expect(message.edit).not.toHaveBeenCalled();
    });

    it('retires the old board when a new one is posted', () => {
        const old = post('m1');
        const current = post('m2');
        expect(old.edit).toHaveBeenCalledWith(expect.objectContaining({ components: [] }));

        connection.effectPlayer.play('rain');
        settle();
        expect(current.edit).toHaveBeenCalledTimes(1);
        expect(old.edit).toHaveBeenCalledTimes(1);
    });
});
