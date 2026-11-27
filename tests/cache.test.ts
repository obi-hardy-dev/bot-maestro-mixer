import fs from 'fs';
import os from 'os';
import path from 'path';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';

// Stand-in yt-dlp: each call is a process the test finishes by hand
type FakeProcess = EventEmitter & { stdout: PassThrough, stderr: PassThrough, args: string[], kill: jest.Mock };
const processes: FakeProcess[] = [];
jest.mock('child_process', () => ({
    ...jest.requireActual('child_process'),
    spawn: (_cmd: string, args: string[]) => {
        const proc = Object.assign(new EventEmitter(), {
            stdout: new PassThrough(), stderr: new PassThrough(), args, kill: jest.fn(),
        }) as FakeProcess;
        processes.push(proc);
        return proc;
    },
}));

type YouTube = typeof import('../src/utils/youtube');

describe('download cache', () => {
    let dataDir: string;
    let youtube: YouTube;

    beforeEach(() => {
        processes.length = 0;
        dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-cache-'));
        // An old raw-audio cache from a previous version
        fs.mkdirSync(path.join(dataDir, '.audio-cache-pcm'));
        fs.writeFileSync(path.join(dataDir, '.audio-cache-pcm', 'old.pcm'), 'x');
        process.env.DATA_DIR = dataDir;
        jest.isolateModules(() => {
            youtube = jest.requireActual('../src/utils/youtube');
        });
    });

    afterEach(() => {
        delete process.env.DATA_DIR;
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    const cacheDir = () => path.join(dataDir, 'cache');
    const finish = (proc: FakeProcess, rest = 'audio') => {
        // yt-dlp sends the audio to stdout (-o -), then exits cleanly
        proc.stdout.end(rest);
        proc.emit('close', 0);
    };
    const fail = (proc: FakeProcess, message: string) => {
        proc.stderr.write(`ERROR: ${message}\n`);
        proc.stdout.end();
        setImmediate(() => proc.emit('close', 1));
    };
    const flush = () => new Promise(resolve => setImmediate(resolve));
    const video = (n: number) => `https://www.youtube.com/watch?v=video${String(n).padStart(6, '0')}`;

    it('removes the old raw audio cache on startup', () => {
        expect(fs.existsSync(path.join(dataDir, '.audio-cache-pcm'))).toBe(false);
        expect(fs.existsSync(cacheDir())).toBe(true);
    });

    it('runs at most two downloads at once; the rest wait their turn', async () => {
        const downloads = [1, 2, 3].map(n => youtube.downloadAudio(video(n)));
        await flush();
        expect(processes).toHaveLength(2);

        finish(processes[0]);
        await downloads[0];
        await flush();
        expect(processes).toHaveLength(3);

        finish(processes[1]);
        finish(processes[2]);
        await expect(Promise.all(downloads)).resolves.toHaveLength(3);
    });

    it('shares one download between two requests for the same video', async () => {
        const a = youtube.downloadAudio(video(1));
        const b = youtube.downloadAudio(video(1));
        await flush();
        expect(processes).toHaveLength(1);
        finish(processes[0]);
        expect(await a).toBe(await b);
    });

    const readAll = (stream: NodeJS.ReadableStream) => new Promise<string>((resolve, reject) => {
        let text = '';
        stream.on('data', (chunk: Buffer) => {
            text += chunk.toString();
        });
        stream.on('end', () => resolve(text));
        stream.on('error', reject);
    });
    const waitFor = async (check: () => boolean) => {
        for (let i = 0; i < 100 && !check(); i++)
            await new Promise(resolve => setTimeout(resolve, 10));
    };

    describe('playing while downloading', () => {
        it('starts playing from the first audio, follows the download to the end, and caches it', async () => {
            const pending = youtube.getAudioSource(video(1));
            await flush();
            processes[0].stdout.write('first-');
            const source = await pending;
            expect('stream' in source).toBe(true);
            const played = readAll((source as { stream: NodeJS.ReadableStream }).stream);

            processes[0].stdout.write('second-');
            finish(processes[0], 'last');

            expect(await played).toBe('first-second-last');
            const cached = path.join(cacheDir(), 'video000001.opus');
            await waitFor(() => fs.existsSync(cached));
            expect(fs.readFileSync(cached, 'utf8')).toBe('first-second-last');
            expect(fs.readdirSync(cacheDir())).toEqual(['video000001.opus']);
        });

        it('lets a second listener follow the same download from the start', async () => {
            const first = youtube.getAudioSource(video(1));
            await flush();
            processes[0].stdout.write('abc');
            const a = await first;
            const b = await youtube.getAudioSource(video(1));
            expect(processes).toHaveLength(1);

            const both = Promise.all([a, b].map(s => readAll((s as { stream: NodeJS.ReadableStream }).stream)));
            finish(processes[0], 'def');
            expect(await both).toEqual(['abcdef', 'abcdef']);
        });

        it('uses the cached file once the download is done', async () => {
            const download = youtube.downloadAudio(video(1));
            await flush();
            finish(processes[0]);
            const file = await download;
            expect(await youtube.getAudioSource(video(1))).toEqual({ file });
        });

        it('fails with yt-dlp\'s message when nothing could be downloaded', async () => {
            const pending = youtube.getAudioSource(video(1));
            await flush();
            fail(processes[0], 'Sign in to confirm you’re not a bot');
            await expect(pending).rejects.toThrow('Sign in to confirm');
            expect(fs.readdirSync(cacheDir())).toEqual([]);
        });

        it('ends a listener with an error if the download breaks partway', async () => {
            const pending = youtube.getAudioSource(video(1));
            await flush();
            processes[0].stdout.write('partial');
            const source = await pending;
            const played = readAll((source as { stream: NodeJS.ReadableStream }).stream);
            fail(processes[0], 'connection reset');
            await expect(played).rejects.toThrow('connection reset');
        });

        it('puts a track being played ahead of prefetches waiting for a slot', async () => {
            const prefetches = [1, 2, 3].map(n => youtube.prefetchAudio(video(n)));
            const play = youtube.getAudioSource(video(4));
            await flush();
            expect(processes).toHaveLength(2);

            finish(processes[0]);
            await prefetches[0];
            await flush();
            expect(processes[2].args).toContain(video(4));

            processes[2].stdout.write('x');
            finish(processes[2]);
            finish(processes[1]);
            await play;
            await flush();
            finish(processes[3]);
            await Promise.all(prefetches);
        });
    });

    it('evicts the least recently used files once the cache is over its limit', () => {
        const write = (name: string, bytes: number, ageSeconds: number) => {
            const file = path.join(cacheDir(), name);
            fs.writeFileSync(file, Buffer.alloc(bytes));
            const when = new Date(Date.now() - ageSeconds * 1000);
            fs.utimesSync(file, when, when);
            return file;
        };
        write('oldest.opus', 400, 300);
        write('middle.opus', 400, 200);
        const newest = write('newest.opus', 400, 100);
        write('partial.opus.part', 10_000, 400);

        // 1200 bytes of finished files against a 900-byte limit; in-progress .part files are not counted or touched
        youtube.enforceCacheLimit(900, cacheDir(), newest);

        expect(fs.readdirSync(cacheDir()).sort()).toEqual(['middle.opus', 'newest.opus', 'partial.opus.part']);
    });
});
