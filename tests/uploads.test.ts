import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import SoundLibrary, { UploadError } from '../src/SoundLibrary';
import ConnectionManager from '../src/ConnectionManager';
import SceneStore from '../src/SceneStore';
import { blockedGuilds, handleOwnerCommand, OwnerContext } from '../src/OwnerCommands';
import { makeWav } from './helpers/wav';

jest.mock('../src/utils/youtube', () => ({
    getVideoInfo: jest.fn().mockResolvedValue({ title: 'T' }),
    getAudioSource: jest.fn(),
    isYouTubeUrl: jest.fn().mockReturnValue(false),
}));

const GUILD = '111111111111';
const OTHER = '222222222222';
const wav = (seconds = 0.2) => Readable.from(makeWav(seconds));

describe('SoundLibrary', () => {
    let dir: string;
    let library: SoundLibrary;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-sounds-'));
        library = new SoundLibrary(dir);
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('converts an audio file to Opus in the server\'s folder', async () => {
        const url = await library.save(GUILD, wav());

        expect(url).toMatch(new RegExp(`^upload:${GUILD}/[0-9a-f-]{36}$`));
        const file = library.resolve(url)!;
        expect(path.dirname(file)).toBe(path.join(dir, GUILD));
        expect(fs.readFileSync(file).subarray(0, 4).toString()).toBe('OggS');
        // Only the converted file is left behind
        expect(fs.readdirSync(path.join(dir, GUILD))).toEqual([path.basename(file)]);
        expect(library.ownedBy(url, GUILD)).toBe(true);
        expect(library.ownedBy(url, OTHER)).toBe(false);
    });

    it('refuses files ffmpeg cannot read as audio, leaving nothing behind', async () => {
        await expect(library.save(GUILD, Readable.from(Buffer.from('just some text, not audio')))).rejects.toThrow('read that file as audio');
        expect(fs.readdirSync(path.join(dir, GUILD))).toEqual([]);
    });

    it('refuses empty and oversized files', async () => {
        await expect(library.save(GUILD, Readable.from([]))).rejects.toThrow('empty');
        const tooBig = library.save(GUILD, wav(1), 1000);
        await expect(tooBig).rejects.toBeInstanceOf(UploadError);
        await expect(tooBig).rejects.toMatchObject({ status: 413 });
        expect(fs.readdirSync(path.join(dir, GUILD))).toEqual([]);
    });

    it('enforces each server\'s upload quota separately', async () => {
        await library.save(GUILD, wav());
        const used = library.usage(GUILD);
        expect(used).toBeGreaterThan(0);

        // Quota just under two files: the second is refused, and removed again
        await expect(library.save(GUILD, wav(), undefined, used * 1.5)).rejects.toMatchObject({ status: 413 });
        expect(library.usage(GUILD)).toBe(used);
        // Already at the quota: refused before reading the file
        await expect(library.save(GUILD, wav(), undefined, used)).rejects.toThrow('used its');
        // Another server is unaffected
        await expect(library.save(OTHER, wav(), undefined, used * 1.5)).resolves.toMatch(/^upload:/);
    });

    it('prunes uploads nothing uses, sparing recent ones', async () => {
        const kept = await library.save(GUILD, wav());
        const unused = await library.save(GUILD, wav());

        expect(library.prune(GUILD, new Set([kept]))).toBe(0); // both too new
        expect(library.prune(GUILD, new Set([kept]), 0)).toBe(1);
        expect(library.resolve(kept)).toBeDefined();
        expect(library.resolve(unused)).toBeUndefined();
    });

    it('removes one upload or all of a server\'s', async () => {
        const a = await library.save(GUILD, wav());
        await library.save(GUILD, wav());
        expect(library.remove(a)).toBe(true);
        expect(library.remove(a)).toBe(false);
        expect(library.removeAll(GUILD)).toBe(1);
        expect(library.usage(GUILD)).toBe(0);
        expect(library.guildIds()).toEqual([]);
    });

    it('resolves only well-formed upload URLs that exist', () => {
        expect(library.resolve('https://example.com/a.mp3')).toBeUndefined();
        expect(library.resolve('upload:../../etc/passwd')).toBeUndefined();
        expect(library.resolve(`upload:${GUILD}/../../x`)).toBeUndefined();
        expect(library.resolve(`upload:${GUILD}/00000000-0000-0000-0000-000000000000`)).toBeUndefined();
    });
});

describe('ConnectionManager.pruneUploads', () => {
    it('keeps uploads used by current effects or any saved scene', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-prune-'));
        try {
            const library = new SoundLibrary(path.join(dir, 'sounds'));
            const manager = new ConnectionManager(new SceneStore(path.join(dir, 'scenes'), { music: dir, effects: dir }));
            const inEffect = await library.save(GUILD, wav());
            const inScene = await library.save(GUILD, wav());
            const unused = await library.save(GUILD, wav());

            const { effectPlayer } = manager.getGuild({ id: GUILD } as Parameters<ConnectionManager['getGuild']>[0]);
            effectPlayer.add(inScene, 'thunder');
            manager.scenes.saveScene(GUILD, manager.captureScene(GUILD, 'Storm'));
            effectPlayer.clear();
            effectPlayer.add(inEffect, 'rain');

            // Old enough to prune
            for (const url of [inEffect, inScene, unused]) {
                const old = new Date(Date.now() - 60 * 60 * 1000);
                fs.utimesSync(library.resolve(url)!, old, old);
            }
            expect(manager.pruneUploads(GUILD, library)).toBe(1);
            expect(library.resolve(unused)).toBeUndefined();
            expect(library.resolve(inEffect)).toBeDefined();
            expect(library.resolve(inScene)).toBeDefined();
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('owner commands', () => {
    let dir: string;
    let context: OwnerContext;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-owner-'));
        context = {
            guilds: new Map([[GUILD, { name: 'Tavern', memberCount: 12 }]]),
            manager: new ConnectionManager(new SceneStore(path.join(dir, 'scenes'), { music: dir, effects: dir })),
            library: new SoundLibrary(path.join(dir, 'sounds')),
        };
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('ignores other messages and shows help for unknown commands', () => {
        expect(handleOwnerCommand('hello', context)).toBeUndefined();
        expect(handleOwnerCommand('!maestro what', context)).toContain('owner commands');
    });

    it('lists servers with upload use', () => {
        expect(handleOwnerCommand('!maestro servers', context)).toContain('**Tavern** (`111111111111`): 12 members, uploads 0.0 MB');
    });

    it('removes an upload and the effects using it (takedown)', async () => {
        const url = await context.library.save(GUILD, wav());
        const { effectPlayer } = context.manager.getGuild({ id: GUILD } as Parameters<ConnectionManager['getGuild']>[0]);
        effectPlayer.add(url, 'song');
        effectPlayer.add('https://example.com/door.mp3', 'door');

        expect(handleOwnerCommand(`!maestro remove-upload ${url}`, context)).toContain('Removed the file and 1 effect');
        expect(effectPlayer.effects.map(e => e.name)).toEqual(['door']);
        expect(context.library.resolve(url)).toBeUndefined();
        expect(handleOwnerCommand(`!maestro remove-upload ${url}`, context)).toBe('No such upload.');
    });

    it('lists uploads with sizes, defaulting to the current server', async () => {
        const url = await context.library.save(GUILD, wav());
        context.manager.getGuild({ id: GUILD } as Parameters<ConnectionManager['getGuild']>[0]).effectPlayer.add(url, 'song');

        const reply = handleOwnerCommand('!maestro uploads', { ...context, currentGuildId: GUILD });
        expect(reply).toContain(`Uploads for \`${GUILD}\``);
        expect(reply).toMatch(/• song: \d+\.\d MB `upload:/);
        expect(handleOwnerCommand('!maestro uploads', context)).toContain('Usage');
    });

    it('purges a server\'s uploads', async () => {
        await context.library.save(GUILD, wav());
        expect(handleOwnerCommand(`!maestro purge-uploads ${GUILD}`, context)).toContain('Removed 1 file(s)');
    });

    it('reads BLOCKED_GUILDS', () => {
        expect(blockedGuilds(' 1, 2 ,,3')).toEqual(new Set(['1', '2', '3']));
        expect(blockedGuilds(undefined).size).toBe(0);
    });
});
