import fs from 'fs';
import os from 'os';
import path from 'path';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';

// Stand-in yt-dlp: each call is a process the test finishes by hand
type FakeProcess = EventEmitter & { stderr: PassThrough, args: string[] };
const processes: FakeProcess[] = [];
jest.mock('child_process', () => ({
    ...jest.requireActual('child_process'),
    spawn: (_cmd: string, args: string[]) => {
        const proc = Object.assign(new EventEmitter(), { stderr: new PassThrough(), args }) as FakeProcess;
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
    const finish = (proc: FakeProcess) => {
        // yt-dlp writes the file named after -o, then exits cleanly
        fs.writeFileSync(proc.args[proc.args.indexOf('-o') + 1], 'audio');
        proc.emit('close', 0);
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
