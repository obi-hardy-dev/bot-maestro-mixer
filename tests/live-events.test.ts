import { EventEmitter } from 'events';
import ConnectionManager, { STATE_CHANGE_DEBOUNCE_MS } from '../src/ConnectionManager';
import SceneStore from '../src/SceneStore';
import MusicPlayer from '../src/MusicPlayer';
import SoundEffectManager from '../src/SoundEffectManager';
import DynamicAudioMixer from '../src/AudioMixer';
import { credentialMatches } from '../src/api/server';

jest.mock('../src/utils/youtube', () => ({
    getVideoInfo: jest.fn().mockResolvedValue({ title: 'Resolved Title' }),
    getAudioStreamReliable: jest.fn(),
    isYouTubeUrl: jest.fn().mockReturnValue(false),
}));

const GUILD = '123456789';
const fakeGuild = { id: GUILD } as Parameters<ConnectionManager['getGuild']>[0];
const mockMixer = () => ({
    addStream: jest.fn(),
    removeStream: jest.fn(),
    stopById: jest.fn(),
    setVolume: jest.fn(),
    setMasterVolume: jest.fn(),
    destroy: jest.fn(),
});

describe('ConnectionManager live events', () => {
    let manager: ConnectionManager;
    let stateChanges: string[];

    beforeEach(() => {
        jest.useFakeTimers();
        manager = new ConnectionManager(new SceneStore('unused-scenes-dir'));
        stateChanges = [];
        manager.on('state-change', (guildId: string) => stateChanges.push(guildId));
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('combines a burst of changes into one state-change', () => {
        const { musicPlayer, effectPlayer } = manager.getGuild(fakeGuild);
        musicPlayer.addFromUrl('https://example.com/a.mp3', 'A');
        musicPlayer.setVolume(40);
        effectPlayer.add('https://example.com/rain.mp3', 'rain', true);
        expect(stateChanges).toEqual([]);

        jest.advanceTimersByTime(STATE_CHANGE_DEBOUNCE_MS);
        expect(stateChanges).toEqual([GUILD]);
    });

    it('reports master volume, loop toggles and /clear', () => {
        const { musicPlayer, effectPlayer } = manager.getGuild(fakeGuild);
        effectPlayer.add('https://example.com/rain.mp3', 'rain');
        jest.advanceTimersByTime(STATE_CHANGE_DEBOUNCE_MS);

        for (const change of [
            () => manager.setMasterVolume(GUILD, 50),
            () => musicPlayer.toggleLoop(),
            () => effectPlayer.toggleLoop('rain'),
            () => musicPlayer.clear(),
        ]) {
            stateChanges = [];
            change();
            jest.advanceTimersByTime(STATE_CHANGE_DEBOUNCE_MS);
            expect(stateChanges).toEqual([GUILD]);
        }
    });

    it('forwards track changes and effect start/stop as player events', () => {
        const events: [string, string, unknown][] = [];
        manager.on('player-event', (guildId: string, type: string, data: unknown) => events.push([guildId, type, data]));
        const connection = manager.getGuild(fakeGuild);
        const mixer = mockMixer();
        connection.musicPlayer.player = mixer as unknown as DynamicAudioMixer;
        connection.effectPlayer.player = mixer as unknown as DynamicAudioMixer;
        connection.musicPlayer.addFromUrl('https://example.com/a.mp3', 'A');
        connection.effectPlayer.add('https://example.com/rain.mp3', 'rain');

        connection.musicPlayer.play(0);
        connection.effectPlayer.play('rain');
        connection.effectPlayer.stop('rain');

        expect(events.map(([, type]) => type)).toEqual(['track-change', 'effect-started', 'effect-stopped']);
        expect(events[2]).toEqual([GUILD, 'effect-stopped', { name: 'rain' }]);
    });

    it('clears playing flags and drops the mixer on disconnect', () => {
        const connection = manager.getGuild(fakeGuild);
        const mixer = mockMixer();
        connection.mixer = mixer as unknown as DynamicAudioMixer;
        connection.musicPlayer.player = connection.mixer;
        connection.effectPlayer.player = connection.mixer;
        connection.musicPlayer.addFromUrl('https://example.com/a.mp3', 'A');
        connection.effectPlayer.add('https://example.com/rain.mp3', 'rain', true);
        connection.musicPlayer.play(0);
        connection.effectPlayer.play('rain');

        manager.disconnect(GUILD);

        expect(connection.musicPlayer.isPlaying).toBe(false);
        expect(connection.effectPlayer.effects[0].isPlaying).toBe(false);
        expect(connection.mixer).toBeUndefined();
        expect(connection.musicPlayer.player).toBeUndefined();
        expect(mixer.destroy).toHaveBeenCalled();
        const state = manager.getGuildState(GUILD);
        expect(state?.connected).toBe(false);
    });
});

describe('track titles', () => {
    it('sends a queue update once a looked-up title arrives', async () => {
        const player = new MusicPlayer(GUILD);
        const updates = jest.fn();
        player.on('queue-update', updates);

        player.addFromUrl('https://example.com/a.mp3');
        expect(updates).toHaveBeenCalledTimes(1);
        await new Promise(resolve => setImmediate(resolve));

        expect(updates).toHaveBeenCalledTimes(2);
        expect(player.tracks[0].trackName).toBe('Resolved Title');
    });
});

describe('effects that finish on their own', () => {
    it('SoundEffectManager.markEnded clears the flag and emits effect-stopped once', () => {
        const effects = new SoundEffectManager(GUILD);
        effects.player = mockMixer() as unknown as DynamicAudioMixer;
        effects.add('https://example.com/door.mp3', 'door');
        effects.play('door');
        const stopped = jest.fn();
        effects.on('effect-stopped', stopped);

        effects.markEnded('door');
        effects.markEnded('door');
        effects.markEnded('unknown');

        expect(effects.effects[0].isPlaying).toBe(false);
        expect(stopped).toHaveBeenCalledTimes(1);
    });

    describe('DynamicAudioMixer stream-ended', () => {
        let mixer: DynamicAudioMixer;
        let inner: EventEmitter;

        beforeEach(() => {
            mixer = new DynamicAudioMixer();
            inner = (mixer as unknown as { mixer: EventEmitter }).mixer;
        });

        afterEach(() => {
            mixer.destroy();
        });

        it('fires when a one-shot stream ends naturally', () => {
            const ended = jest.fn();
            mixer.on('stream-ended', ended);
            inner.emit('streamdelete', 'effectdoor', true);
            expect(ended).toHaveBeenCalledWith('effectdoor');
        });

        it('does not fire when the stream was stopped by the user', () => {
            const ended = jest.fn();
            mixer.on('stream-ended', ended);
            inner.emit('streamdelete', 'effectdoor', false);
            expect(ended).not.toHaveBeenCalled();
        });
    });
});

describe('credentialMatches', () => {
    it('accepts only the exact secret', () => {
        expect(credentialMatches('s3cret', 's3cret')).toBe(true);
        expect(credentialMatches('s3cre', 's3cret')).toBe(false);
        expect(credentialMatches('s3creT', 's3cret')).toBe(false);
        expect(credentialMatches(undefined, 's3cret')).toBe(false);
        expect(credentialMatches(42, 's3cret')).toBe(false);
    });
});
