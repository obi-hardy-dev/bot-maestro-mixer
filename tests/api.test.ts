import fs from 'fs';
import os from 'os';
import path from 'path';
import { AddressInfo } from 'net';
import { Server as HttpServer } from 'http';
import { io as connectClient, Socket as ClientSocket } from 'socket.io-client';
import { Guild } from 'discord.js';
import ConnectionManager from '../src/ConnectionManager';
import SceneStore from '../src/SceneStore';
import DynamicAudioMixer, { FADE_MS } from '../src/AudioMixer';
import { createApiServer, GuildDirectory } from '../src/api/server';
import { createWebToken, verifyWebToken } from '../src/api/web-token';
import { WSEvent } from '../src/types/api';
import SoundLibrary, { soundLibrary } from '../src/SoundLibrary';
import { makeWav } from './helpers/wav';

jest.mock('../src/utils/youtube', () => ({
    getVideoInfo: jest.fn().mockResolvedValue({ title: 'Test' }),
    getAudioSource: jest.fn(),
    isYouTubeUrl: jest.fn().mockReturnValue(false),
}));

jest.mock('../src/utils/playlist', () => ({
    ...jest.requireActual('../src/utils/playlist'),
    importFromUrl: jest.fn().mockResolvedValue({
        title: 'Road Trip',
        tracks: [
            { url: 'https://open.spotify.com/track/A', name: 'a-ha - Take On Me', trackName: 'a-ha - Take On Me', search: 'a-ha - Take On Me' },
            { url: 'https://open.spotify.com/track/B', name: 'Queen - Under Pressure', trackName: 'Queen - Under Pressure', search: 'Queen - Under Pressure' },
        ],
    }),
}));

const SECRET = 'test-secret';
const GUILD = '111111111111';
const OTHER_GUILD = '222222222222';

describe('web tokens', () => {
    const claims = { userId: 'u1', guilds: [GUILD], exp: Date.now() + 60_000 };

    it('round-trips valid claims', () => {
        expect(verifyWebToken(createWebToken(claims, SECRET), SECRET)).toEqual(claims);
    });

    it('rejects expired, tampered, wrong-secret and malformed tokens', () => {
        expect(verifyWebToken(createWebToken({ ...claims, exp: Date.now() - 1 }, SECRET), SECRET)).toBeNull();
        expect(verifyWebToken(createWebToken(claims, 'other'), SECRET)).toBeNull();

        const [, sig] = createWebToken(claims, SECRET).split('.');
        const forged = Buffer.from(JSON.stringify({ ...claims, guilds: [GUILD, OTHER_GUILD] })).toString('base64url');
        expect(verifyWebToken(`${forged}.${sig}`, SECRET)).toBeNull();

        for (const bad of [undefined, 42, '', 'abc', 'a.b.c', `${forged}.`])
            expect(verifyWebToken(bad, SECRET)).toBeNull();
    });
});

describe('control API', () => {
    let dir: string;
    let manager: ConnectionManager;
    let server: HttpServer;
    let base: string;
    const voiceStates = new Map<string, { channel: { id: string } | null }>();
    const fakeGuild = (id: string) => ({
        id,
        voiceStates: { cache: voiceStates },
        channels: { cache: new Map() },
    }) as unknown as Guild;
    const guilds = new Map([[GUILD, fakeGuild(GUILD)], [OTHER_GUILD, fakeGuild(OTHER_GUILD)]]);
    const directory: GuildDirectory = { guildIds: () => [...guilds.keys()], getGuild: id => guilds.get(id) };

    const call = async (method: 'GET' | 'POST', route: string, body?: object, secret = SECRET) => {
        const res = await fetch(`${base}${route}`, {
            method,
            headers: { 'Authorization': `Bearer ${secret}`, 'Content-Type': 'application/json' },
            body: body ? JSON.stringify(body) : undefined,
        });
        return { status: res.status, body: await res.json() };
    };

    const giveVoice = () => {
        const connection = manager.voiceConnections.get(GUILD)!;
        const mixer = {
            addStream: jest.fn(), removeStream: jest.fn(), stopById: jest.fn(), setVolume: jest.fn(),
            setMasterVolume: jest.fn(), pauseById: jest.fn(), playById: jest.fn(), destroy: jest.fn(),
        } as unknown as DynamicAudioMixer;
        connection.mixer = mixer;
        connection.musicPlayer.player = mixer;
        connection.effectPlayer.player = mixer;
    };

    beforeEach(async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-api-'));
        manager = new ConnectionManager(new SceneStore(path.join(dir, 'scenes'), { music: dir, effects: dir }));
        server = createApiServer(manager, directory, SECRET);
        await new Promise<void>(resolve => server.listen(0, resolve));
        base = `http://localhost:${(server.address() as AddressInfo).port}`;
    });

    afterEach(async () => {
        await new Promise(resolve => server.close(resolve));
        fs.rmSync(dir, { recursive: true, force: true });
        voiceStates.clear();
    });

    it('rejects requests without the secret', async () => {
        expect((await call('GET', '/guilds', undefined, 'wrong')).status).toBe(401);
    });

    it('answers the health check without the secret (for Docker)', async () => {
        expect((await call('GET', '/health', undefined, 'wrong')).status).toBe(200);
    });

    it('lists every server the bot is in', async () => {
        expect((await call('GET', '/guilds')).body.data).toEqual([GUILD, OTHER_GUILD]);
    });

    it('returns state for a server the bot has never been used in', async () => {
        const { status, body } = await call('GET', `/state/${GUILD}`);
        expect(status).toBe(200);
        expect(body.data).toMatchObject({ guildId: GUILD, connected: false, masterVolume: 100 });
    });

    it('404s for a server the bot is not in', async () => {
        const { status, body } = await call('GET', '/state/999');
        expect(status).toBe(404);
        expect(body.error).toBe('Maestro is not in that server');
    });

    it('sets up effects and music without voice, but needs voice to play', async () => {
        await call('POST', `/effects/${GUILD}/add`, { name: 'rain', url: 'https://example.com/rain.mp3', loop: true, volume: 30 });
        const added = await call('POST', `/music/${GUILD}/add`, { url: 'https://example.com/a.mp3', name: 'A' });
        expect(added.body.data.effects.effects).toEqual([expect.objectContaining({ name: 'rain', loop: true, volume: 30 })]);
        expect(added.body.data.music.tracks).toHaveLength(1);

        const blocked = await call('POST', `/effects/${GUILD}/trigger`, { name: 'rain' });
        expect(blocked.status).toBe(409);
        expect(blocked.body.error).toContain('voice channel');

        giveVoice();
        const playing = await call('POST', `/effects/${GUILD}/trigger`, { name: 'rain' });
        expect(playing.body.data.effects.effects[0].isPlaying).toBe(true);
        const stopped = await call('POST', `/effects/${GUILD}/trigger`, { name: 'rain' });
        expect(stopped.body.data.effects.effects[0].isPlaying).toBe(false);
    });

    it('toggles fade in and fade out separately; start and stop follow them', async () => {
        await call('POST', `/effects/${GUILD}/add`, { name: 'rain', url: 'https://example.com/rain.mp3', loop: true });
        giveVoice();
        const mixer = manager.voiceConnections.get(GUILD)!.mixer!;

        const fadingIn = await call('POST', `/effects/${GUILD}/fade-in`, { name: 'rain' });
        expect(fadingIn.body.data.effects.effects[0]).toMatchObject({ fadeIn: true, fadeOut: false, isPlaying: false });

        await call('POST', `/effects/${GUILD}/trigger`, { name: 'rain' });
        expect(mixer.addStream).toHaveBeenLastCalledWith('https://example.com/rain.mp3', 'effectrain', true, 100, FADE_MS);
        await call('POST', `/effects/${GUILD}/trigger`, { name: 'rain' });
        expect(mixer.stopById).toHaveBeenLastCalledWith('effectrain', 0);

        await call('POST', `/effects/${GUILD}/fade-out`, { name: 'rain' });
        await call('POST', `/effects/${GUILD}/fade-in`, { name: 'rain' });
        await call('POST', `/effects/${GUILD}/trigger`, { name: 'rain' });
        expect(mixer.addStream).toHaveBeenLastCalledWith('https://example.com/rain.mp3', 'effectrain', true, 100, 0);
        const stopped = await call('POST', `/effects/${GUILD}/trigger`, { name: 'rain' });
        expect(mixer.stopById).toHaveBeenLastCalledWith('effectrain', FADE_MS);
        expect(stopped.body.data.effects.effects[0]).toMatchObject({ fadeIn: false, fadeOut: true, isPlaying: false });
    });

    it('adds a whole playlist through the same add action', async () => {
        const added = await call('POST', `/music/${GUILD}/add`, { url: 'https://open.spotify.com/playlist/xyz' });
        expect(added.status).toBe(200);
        expect(added.body.data.music.tracks.map((t: { trackName: string }) => t.trackName)).toEqual(['a-ha - Take On Me', 'Queen - Under Pressure']);
        expect(added.body.data.music.tracks[0].search).toBe('a-ha - Take On Me');
    });

    it('uploads a sound file as a new effect', async () => {
        const library = new SoundLibrary(path.join(dir, 'sounds'));
        jest.spyOn(soundLibrary, 'save').mockImplementation((guildId, input, max) => library.save(guildId, input, max));
        const upload = (name: string, body: Buffer) => fetch(`${base}/effects/${GUILD}/upload?name=${name}&loop=true&volume=40&fadeIn=true`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${SECRET}`, 'Content-Type': 'application/octet-stream' },
            body: new Uint8Array(body),
        }).then(async res => ({ status: res.status, body: await res.json() }));

        const added = await upload('door', makeWav());

        expect(added.status).toBe(200);
        const effect = added.body.data.effects.effects[0];
        expect(effect).toMatchObject({ name: 'door', loop: true, volume: 40, fadeIn: true, fadeOut: false });
        expect(library.resolve(effect.url)).toBeDefined();

        expect((await upload('door', makeWav())).status).toBe(409);
        const garbage = await upload('junk', Buffer.from('not audio'));
        expect(garbage.status).toBe(400);
        expect(garbage.body.error).toContain('read that file as audio');
    });

    it('refuses duplicate effect names and bad input', async () => {
        await call('POST', `/effects/${GUILD}/add`, { name: 'rain', url: 'https://example.com/rain.mp3' });
        expect((await call('POST', `/effects/${GUILD}/add`, { name: 'rain', url: 'https://example.com/x.mp3' })).status).toBe(409);
        expect((await call('POST', `/effects/${GUILD}/add`, { name: 'door' })).body.error).toBe('url required');
        expect((await call('POST', `/music/${GUILD}/remove`, { trackNum: 5 })).status).toBe(400);
        expect((await call('POST', `/volume/${GUILD}`, { target: 'master', volume: 150 })).status).toBe(400);
        expect((await call('POST', `/music/${GUILD}/dance`)).body.error).toBe('Unknown action');
    });

    it('joins the user\'s voice channel, or explains they need to be in one', async () => {
        const refused = await call('POST', `/voice/${GUILD}/join`, { userId: 'u1' });
        expect(refused.status).toBe(409);

        const connect = jest.spyOn(manager, 'connect').mockImplementation(() => manager.voiceConnections.get(GUILD)!);
        voiceStates.set('u1', { channel: { id: 'vc1' } });
        const joined = await call('POST', `/voice/${GUILD}/join`, { userId: 'u1' });
        expect(joined.status).toBe(200);
        expect(connect).toHaveBeenCalledWith(guilds.get(GUILD), { id: 'vc1' });
    });

    it('manages projects and scenes, returning the scene list each time', async () => {
        await call('POST', `/effects/${GUILD}/add`, { name: 'rain', url: 'https://example.com/rain.mp3' });
        const saved = await call('POST', `/scenes/${GUILD}/save`, { name: 'Tavern' });
        expect(saved.body.data).toMatchObject({ activeProject: 'default', projects: ['default'] });
        expect(saved.body.data.scenes.map((s: { name: string }) => s.name)).toEqual(['Tavern']);

        const created = await call('POST', `/projects/${GUILD}/create`, { name: 'Strahd' });
        expect(created.body.data.projects).toEqual(['default', 'Strahd']);
        const switched = await call('POST', `/projects/${GUILD}/switch`, { name: 'strahd' });
        expect(switched.body.data).toMatchObject({ activeProject: 'Strahd', scenes: [] });

        const missing = await call('POST', `/scenes/${GUILD}/load`, { name: 'Tavern' });
        expect(missing.status).toBe(400);
        expect(missing.body.error).toContain('not found');
    });

    describe('live events socket', () => {
        const sockets: ClientSocket[] = [];
        const open = (token: unknown) => {
            const socket = connectClient(base, { auth: { token }, transports: ['websocket'], reconnection: false });
            sockets.push(socket);
            return socket;
        };
        const once = <T>(socket: ClientSocket, event: string) =>
            new Promise<T>(resolve => socket.once(event, resolve));

        afterEach(() => {
            sockets.splice(0).forEach(s => s.disconnect());
        });

        it('rejects sockets without a valid token', async () => {
            const error = await once<Error>(open('nope'), 'connect_error');
            expect(error.message).toBe('Unauthorized');
        });

        it('lets a web token subscribe only to its own guilds', async () => {
            const token = createWebToken({ userId: 'u1', guilds: [GUILD], exp: Date.now() + 60_000 }, SECRET);
            const socket = open(token);
            await once(socket, 'connect');

            socket.emit('subscribe', GUILD);
            const snapshot = await once<WSEvent>(socket, 'event');
            expect(snapshot).toMatchObject({ type: 'state-update', guildId: GUILD });

            socket.emit('subscribe', OTHER_GUILD);
            expect(await once(socket, 'subscribe-error')).toEqual({ guildId: OTHER_GUILD, error: 'Not allowed' });
        });

        it('sets volume live over the socket, only for its own guilds', async () => {
            const token = createWebToken({ userId: 'u1', guilds: [GUILD], exp: Date.now() + 60_000 }, SECRET);
            const socket = open(token);
            await once(socket, 'connect');
            const setVolume = (payload: object) =>
                new Promise<{ ok: boolean, error?: string }>(resolve => socket.emit('set-volume', payload, resolve));

            expect(await setVolume({ guildId: GUILD, target: 'master', volume: 40 })).toEqual({ ok: true });
            expect(manager.getGuildState(GUILD)?.masterVolume).toBe(40);
            expect(await setVolume({ guildId: GUILD, target: 'music', volume: 25 })).toEqual({ ok: true });
            expect(manager.getGuildState(GUILD)?.music.volume).toBe(25);

            expect(await setVolume({ guildId: OTHER_GUILD, target: 'master', volume: 10 })).toEqual({ ok: false, error: 'Not allowed' });
            expect((await setVolume({ guildId: GUILD, target: 'master', volume: 150 })).ok).toBe(false);
            expect((await setVolume({ guildId: GUILD, target: 'effect', name: 'missing', volume: 50 })).ok).toBe(false);
        });

        it('disconnects a web-token socket when the token expires', async () => {
            const token = createWebToken({ userId: 'u1', guilds: [GUILD], exp: Date.now() + 300 }, SECRET);
            const socket = open(token);
            await once(socket, 'connect');
            expect(await once(socket, 'disconnect')).toBe('io server disconnect');
        });
    });
});
