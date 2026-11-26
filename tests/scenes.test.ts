import { FADE_MS } from '../src/AudioMixer';
import fs from 'fs';
import os from 'os';
import path from 'path';
import SceneStore, { Scene } from '../src/SceneStore';
import ConnectionManager, { Connection } from '../src/ConnectionManager';
import MusicPlayer from '../src/MusicPlayer';
import SoundEffectManager from '../src/SoundEffectManager';
import DynamicAudioMixer from '../src/AudioMixer';

jest.mock('../src/utils/youtube', () => ({
    getVideoInfo: jest.fn().mockResolvedValue({ title: 'Test' }),
    getAudioStreamReliable: jest.fn(),
    isYouTubeUrl: jest.fn().mockReturnValue(false),
}));

const GUILD = '123456789';

const makeScene = (name: string, overrides: Partial<Scene> = {}): Scene => ({
    name,
    savedAt: '2026-11-20T00:00:00.000Z',
    masterVolume: 80,
    music: { tracks: [{ url: 'https://example.com/a.mp3', name: 'A' }], currentTrack: 0, loop: true, volume: 50, wasPlaying: true },
    effects: [
        { name: 'rain', url: 'https://example.com/rain.mp3', loop: true, volume: 30 },
        { name: 'door', url: 'https://example.com/door.mp3', loop: false, volume: 100 },
    ],
    ...overrides,
});

describe('SceneStore', () => {
    let dir: string;
    let store: SceneStore;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-scenes-'));
        store = new SceneStore(path.join(dir, 'scenes'), {
            music: path.join(dir, 'musicplayer'),
            effects: path.join(dir, 'semanager'),
        });
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    describe('projects', () => {
        it('starts every guild with an active "default" project', () => {
            expect(store.listProjects(GUILD)).toEqual(['default']);
            expect(store.getActiveProject(GUILD)).toBe('default');
        });

        it('creates and switches projects, matching names case-insensitively', () => {
            store.createProject(GUILD, 'Curse of Strahd');
            expect(store.switchProject(GUILD, 'curse of strahd')).toBe('Curse of Strahd');
            expect(store.getActiveProject(GUILD)).toBe('Curse of Strahd');
        });

        it('rejects duplicate and invalid names', () => {
            store.createProject(GUILD, 'Campaign');
            expect(() => store.createProject(GUILD, 'CAMPAIGN')).toThrow('already exists');
            expect(() => store.createProject(GUILD, '   ')).toThrow('1-50');
            expect(() => store.createProject(GUILD, 'x'.repeat(51))).toThrow('1-50');
        });

        it('refuses to delete the active or only project', () => {
            expect(() => store.deleteProject(GUILD, 'default')).toThrow('active project');
            store.createProject(GUILD, 'Other');
            store.switchProject(GUILD, 'Other');
            expect(store.deleteProject(GUILD, 'default')).toBe('default');
            expect(() => store.deleteProject(GUILD, 'Other')).toThrow();
        });

        it('remembers the active project across store instances (restarts)', () => {
            store.createProject(GUILD, 'Campaign');
            store.switchProject(GUILD, 'Campaign');
            const reopened = new SceneStore(path.join(dir, 'scenes'));
            expect(reopened.getActiveProject(GUILD)).toBe('Campaign');
        });
    });

    describe('scenes', () => {
        it('saves, lists, gets and deletes scenes in the active project', () => {
            expect(store.saveScene(GUILD, makeScene('Tavern'))).toBe(false);
            expect(store.listScenes(GUILD).map(s => s.name)).toEqual(['Tavern']);
            expect(store.getScene(GUILD, 'tavern').music.volume).toBe(50);
            expect(store.deleteScene(GUILD, 'TAVERN')).toBe('Tavern');
            expect(store.listScenes(GUILD)).toEqual([]);
        });

        it('reports an overwrite and keeps the original spelling', () => {
            store.saveScene(GUILD, makeScene('Tavern'));
            expect(store.saveScene(GUILD, makeScene('tavern', { masterVolume: 10 }))).toBe(true);
            expect(store.listScenes(GUILD).map(s => s.name)).toEqual(['Tavern']);
            expect(store.getScene(GUILD, 'Tavern').masterVolume).toBe(10);
        });

        it('keeps each project\'s scenes separate', () => {
            store.saveScene(GUILD, makeScene('Tavern'));
            store.createProject(GUILD, 'Sci-fi');
            store.switchProject(GUILD, 'Sci-fi');
            expect(store.listScenes(GUILD)).toEqual([]);
            expect(() => store.getScene(GUILD, 'Tavern')).toThrow('not found in project "Sci-fi"');
        });

        it('keeps guilds separate', () => {
            store.saveScene(GUILD, makeScene('Tavern'));
            expect(store.listScenes('987654321')).toEqual([]);
        });
    });

    describe('robustness', () => {
        it('rejects guild ids that could escape the store directory', () => {
            expect(() => store.listScenes('../evil')).toThrow('Invalid guild id');
            expect(() => store.listScenes('a/b')).toThrow('Invalid guild id');
        });

        it('moves a corrupt file aside and starts fresh', () => {
            store.saveScene(GUILD, makeScene('Tavern'));
            const file = path.join(dir, 'scenes', `${GUILD}.json`);
            fs.writeFileSync(file, '{ not json');
            expect(store.listScenes(GUILD)).toEqual([]);
            const backups = fs.readdirSync(path.join(dir, 'scenes')).filter(f => f.includes('.corrupt-'));
            expect(backups).toHaveLength(1);
        });

        it('leaves no temp file behind after a write', () => {
            store.saveScene(GUILD, makeScene('Tavern'));
            expect(fs.readdirSync(path.join(dir, 'scenes')).some(f => f.endsWith('.tmp'))).toBe(false);
        });
    });

    describe('legacy /save import', () => {
        it('imports old save files once as scene "default"', () => {
            fs.mkdirSync(path.join(dir, 'semanager'));
            fs.writeFileSync(path.join(dir, 'semanager', `${GUILD}-save.json`), JSON.stringify({
                guildId: GUILD,
                effects: [{ name: 'rain', url: 'https://example.com/rain.mp3', loop: true, isPlaying: false }],
            }));

            const imported = store.getScene(GUILD, 'default');
            expect(imported.effects).toEqual([
                { name: 'rain', url: 'https://example.com/rain.mp3', loop: true, volume: 100 },
            ]);
            expect(imported.music.tracks).toEqual([]);
            // Old file is left in place
            expect(fs.existsSync(path.join(dir, 'semanager', `${GUILD}-save.json`))).toBe(true);
        });

        it('creates no scene when the old save is empty', () => {
            fs.mkdirSync(path.join(dir, 'semanager'));
            fs.writeFileSync(path.join(dir, 'semanager', `${GUILD}-save.json`), JSON.stringify({ guildId: GUILD, effects: [] }));
            expect(store.listScenes(GUILD)).toEqual([]);
        });
    });
});

describe('ConnectionManager scenes', () => {
    let dir: string;
    let manager: ConnectionManager;
    let connection: Connection;
    let mixer: { addStream: jest.Mock, removeStream: jest.Mock, stopById: jest.Mock, setVolume: jest.Mock, setMasterVolume: jest.Mock };

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-cm-'));
        manager = new ConnectionManager(new SceneStore(path.join(dir, 'scenes'), { music: dir, effects: dir }));
        mixer = { addStream: jest.fn(), removeStream: jest.fn(), stopById: jest.fn(), setVolume: jest.fn(), setMasterVolume: jest.fn() };
        const musicPlayer = new MusicPlayer(GUILD);
        const effectPlayer = new SoundEffectManager(GUILD);
        musicPlayer.player = mixer as unknown as DynamicAudioMixer;
        effectPlayer.player = mixer as unknown as DynamicAudioMixer;
        connection = {
            guild: { id: GUILD } as Connection['guild'],
            voiceConnection: undefined,
            musicPlayer,
            effectPlayer,
            mixer: mixer as unknown as DynamicAudioMixer,
            masterVolume: 100,
        };
        manager.voiceConnections.set(GUILD, connection);
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('captures playlist, effects, volumes and what is playing', () => {
        const { musicPlayer, effectPlayer } = connection;
        musicPlayer.addFromUrl('https://example.com/a.mp3', 'A');
        musicPlayer.play(0);
        musicPlayer.setVolume(40);
        effectPlayer.add('https://example.com/rain.mp3', 'rain', true, 30);
        effectPlayer.add('https://example.com/door.mp3', 'door');
        effectPlayer.play('rain');
        manager.setMasterVolume(GUILD, 70);

        const scene = manager.captureScene(GUILD, 'Tavern');

        expect(scene.masterVolume).toBe(70);
        expect(scene.music).toMatchObject({ currentTrack: 0, volume: 40, wasPlaying: true });
        expect(scene.music.tracks).toEqual([{ url: 'https://example.com/a.mp3', name: 'A', trackName: 'A' }]);
        expect(scene.effects).toEqual([
            { name: 'rain', url: 'https://example.com/rain.mp3', loop: true, volume: 30, fadeIn: false, fadeOut: false },
            { name: 'door', url: 'https://example.com/door.mp3', loop: false, volume: 100, fadeIn: false, fadeOut: false },
        ]);
    });

    it('saves and restores each effect fade in and fade out setting', () => {
        const { effectPlayer } = connection;
        effectPlayer.add('https://example.com/rain.mp3', 'rain', true, 30, true, false);
        effectPlayer.add('https://example.com/wind.mp3', 'wind', true, 50, false, true);
        const store = new SceneStore(path.join(dir, 'scenes'));
        store.saveScene(GUILD, manager.captureScene(GUILD, 'Storm'));

        effectPlayer.clear();
        manager.applyScene(GUILD, new SceneStore(path.join(dir, 'scenes')).getScene(GUILD, 'storm'));

        expect(effectPlayer.effects.map(({ name, fadeIn, fadeOut }) => ({ name, fadeIn, fadeOut }))).toEqual([
            { name: 'rain', fadeIn: true, fadeOut: false },
            { name: 'wind', fadeIn: false, fadeOut: true },
        ]);
    });

    it('loads scenes saved before fades existed with fades off', () => {
        const legacy = makeScene('Old');
        manager.applyScene(GUILD, legacy);
        expect(connection.effectPlayer.effects.every(e => !e.fadeIn && !e.fadeOut)).toBe(true);
    });

    it('does not mark a one-off /playurl track as resumable', () => {
        connection.musicPlayer.playFromUrl('https://example.com/oneoff.mp3');
        expect(manager.captureScene(GUILD, 'x').music.wasPlaying).toBe(false);
    });

    it('stops current audio, applies the scene and resumes only the music', () => {
        connection.effectPlayer.add('https://example.com/old.mp3', 'old');
        connection.effectPlayer.play('old');
        mixer.addStream.mockClear();

        const playing = manager.applyScene(GUILD, makeScene('Tavern'));

        expect(playing).toBe(true);
        expect(mixer.stopById).toHaveBeenCalledWith('effectold', 0);
        expect(connection.effectPlayer.effects.map(e => e.name)).toEqual(['rain', 'door']);
        expect(connection.masterVolume).toBe(80);
        expect(mixer.setMasterVolume).toHaveBeenCalledWith(80);
        expect(connection.musicPlayer.volume).toBe(50);
        // Music resumes; effects (even looping ones) wait for the user to trigger them
        expect(mixer.addStream).toHaveBeenCalledWith('https://example.com/a.mp3', 'trackhttps://example.com/a.mp3', false, 50, FADE_MS);
        expect(mixer.addStream).toHaveBeenCalledTimes(1);
        expect(connection.effectPlayer.effects.every(e => !e.isPlaying)).toBe(true);
    });

    it('applies the setup without playing when not in voice', () => {
        connection.mixer = undefined;
        const playing = manager.applyScene(GUILD, makeScene('Tavern'));
        expect(playing).toBe(false);
        expect(connection.effectPlayer.effects).toHaveLength(2);
        expect(mixer.addStream).not.toHaveBeenCalled();
    });

    it('round-trips a scene through the store', () => {
        connection.effectPlayer.add('https://example.com/rain.mp3', 'rain', true, 30);
        manager.scenes.saveScene(GUILD, manager.captureScene(GUILD, 'Storm'));
        connection.effectPlayer.clear();

        manager.applyScene(GUILD, manager.scenes.getScene(GUILD, 'storm'));
        expect(connection.effectPlayer.effects[0]).toMatchObject({ name: 'rain', volume: 30, loop: true });
    });
});
