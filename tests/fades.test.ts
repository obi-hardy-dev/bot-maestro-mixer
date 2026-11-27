import { Readable } from 'stream';
import DynamicAudioMixer, { AudioMixingTransform } from '../src/AudioMixer';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { getAudioSource } from '../src/utils/youtube';

jest.mock('../src/utils/youtube', () => ({
    getVideoInfo: jest.fn(),
    getAudioSource: jest.fn(),
    isYouTubeUrl: jest.fn().mockReturnValue(true),
}));

// Stand-in ffmpeg: records how it was started and produces no audio
const mockSpawn = jest.fn();
jest.mock('child_process', () => ({
    ...jest.requireActual('child_process'),
    spawn: (...args: unknown[]) => mockSpawn(...args),
}));
const fakeFfmpeg = () => Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: jest.fn(),
});

// One mix tick is 10 ms of 48 kHz stereo 16-bit audio
const TICK_BYTES = 1920;
const BYTES_PER_MS = 192;

interface BufferInternals {
    fadeGain: number;
    append(data: Buffer): void;
    getPaused(): boolean;
}
const buffers = (mixer: AudioMixingTransform) =>
    (mixer as unknown as { buffers: Map<string, BufferInternals> }).buffers;

describe('AudioMixingTransform fades', () => {
    let mixer: AudioMixingTransform;

    const add = (id: string, fadeInMs = 0) => mixer.addStream(new Readable({ read() {} }), id, fadeInMs);
    const feed = (id: string, ms = 2000) => buffers(mixer).get(id)!.append(Buffer.alloc(ms * BYTES_PER_MS, 1));
    const tick = (count: number) => {
        for (let i = 0; i < count; i++)
            mixer.mixAndOutput();
    };
    const fade = (id: string) => buffers(mixer).get(id)?.fadeGain;

    beforeEach(() => {
        // Drive the mixer by hand: no interval ticks, fixed 10 ms chunks
        jest.useFakeTimers();
        mixer = new AudioMixingTransform();
        jest.spyOn(mixer, 'getBufferSize').mockReturnValue(TICK_BYTES);
    });

    afterEach(() => {
        mixer.destroy();
        jest.useRealTimers();
    });

    it('fades a new stream in, starting only once its audio arrives', () => {
        add('music', 100);
        tick(5);
        expect(fade('music')).toBe(0);

        feed('music');
        tick(5);
        expect(fade('music')).toBeCloseTo(0.5);
        tick(5);
        expect(fade('music')).toBe(1);
    });

    it('starts a stream without a fade at full level', () => {
        add('door');
        expect(fade('door')).toBe(1);
    });

    it('fades out, then removes the stream as a user stop (not a natural end)', () => {
        const deleted = jest.fn();
        mixer.on('streamdelete', deleted);
        add('music');
        feed('music');

        mixer.fadeOut('music', 100, 'remove');
        tick(5);
        expect(fade('music')).toBeCloseTo(0.5);
        expect(mixer.hasStream('music')).toBe(true);
        tick(6);
        expect(mixer.hasStream('music')).toBe(false);
        expect(deleted).toHaveBeenCalledWith('music', false);
    });

    it('finishes a fade out even if the stream never sends audio', () => {
        add('music');
        mixer.fadeOut('music', 100, 'remove');
        tick(11);
        expect(mixer.hasStream('music')).toBe(false);
    });

    it('removes a paused stream straight away', () => {
        add('music');
        mixer.pauseStream('music');
        mixer.fadeOut('music', 1000, 'remove');
        expect(mixer.hasStream('music')).toBe(false);
    });

    it('fades out to a pause, and back in on resume', () => {
        add('music');
        feed('music');

        mixer.pauseStream('music', 100);
        tick(11);
        expect(buffers(mixer).get('music')!.getPaused()).toBe(true);

        mixer.playStream('music', 100);
        expect(fade('music')).toBe(0);
        tick(5);
        expect(fade('music')).toBeCloseTo(0.5);
    });

    it('resuming during a fade out reverses it from where it got to', () => {
        add('music');
        feed('music');

        mixer.pauseStream('music', 100);
        tick(5);
        mixer.playStream('music', 100);
        expect(fade('music')).toBeCloseTo(0.5);
        tick(11);
        expect(fade('music')).toBe(1);
        expect(buffers(mixer).get('music')!.getPaused()).toBe(false);
    });

    it('scales the mixed audio by the fade level', () => {
        add('music', 100);
        feed('music');
        const chunks: Buffer[] = [];
        mixer.on('data', (chunk: Buffer) => chunks.push(chunk));
        tick(10);
        // Each 1-byte-filled sample is 257; a fade in starts near silence and ends at full level
        const first = chunks[0].readInt16LE(0);
        const last = chunks[chunks.length - 1].readInt16LE(TICK_BYTES - 4);
        expect(first).toBeLessThan(10);
        expect(last).toBeGreaterThan(250);
    });
});

describe('DynamicAudioMixer streams that are still loading', () => {
    let mixer: DynamicAudioMixer;

    beforeEach(() => {
        mockSpawn.mockReset();
        mockSpawn.mockImplementation(fakeFfmpeg);
        mixer = new DynamicAudioMixer();
    });

    afterEach(() => {
        mixer.destroy();
    });

    const inner = () => (mixer as unknown as { mixer: AudioMixingTransform }).mixer;
    const flush = () => new Promise(resolve => setImmediate(resolve));
    const ffmpegInputs = () => mockSpawn.mock.calls.map(([, args]) => (args as string[])[1]);

    it('hands cached files to ffmpeg by path', async () => {
        jest.mocked(getAudioSource).mockResolvedValueOnce({ file: '/cache/a.opus' });
        mixer.addStream('https://youtube.com/watch?v=aaaaaaaaaaa', 'trackA');
        await flush();
        expect(ffmpegInputs()).toEqual(['/cache/a.opus']);
        expect(inner().hasStream('trackA')).toBe(true);
    });

    it('discards a stream that was stopped before it finished loading', async () => {
        let deliver: (source: { file: string }) => void = () => undefined;
        jest.mocked(getAudioSource).mockReturnValueOnce(new Promise(resolve => {
            deliver = resolve;
        }));
        mixer.addStream('https://youtube.com/watch?v=aaaaaaaaaaa', 'trackA', false, 100, 1000);
        mixer.stopById('trackA', 1000);

        deliver({ file: '/cache/a.opus' });
        await flush();

        expect(inner().hasStream('trackA')).toBe(false);
        expect(mockSpawn).not.toHaveBeenCalled();
    });

    it('says when a stream is ready to play, or failed to load', async () => {
        const ready = jest.fn();
        const failed = jest.fn();
        mixer.on('stream-ready', ready);
        mixer.on('stream-failed', failed);
        jest.mocked(getAudioSource)
            .mockResolvedValueOnce({ file: '/cache/a.opus' })
            .mockRejectedValueOnce(new Error('download failed'));

        mixer.addStream('https://youtube.com/watch?v=aaaaaaaaaaa', 'trackA');
        mixer.addStream('https://youtube.com/watch?v=bbbbbbbbbbb', 'effectrain');
        await flush();

        expect(ready).toHaveBeenCalledWith('trackA');
        expect(failed).toHaveBeenCalledWith('effectrain', 'download failed');
    });

    it('starts the newest stream when one id is replaced while loading', async () => {
        let deliverFirst: (source: { file: string }) => void = () => undefined;
        jest.mocked(getAudioSource)
            .mockReturnValueOnce(new Promise(resolve => {
                deliverFirst = resolve;
            }))
            .mockResolvedValueOnce({ file: '/cache/second.opus' });

        mixer.addStream('https://youtube.com/watch?v=aaaaaaaaaaa', 'trackA');
        mixer.addStream('https://youtube.com/watch?v=aaaaaaaaaaa', 'trackA');
        await flush();
        deliverFirst({ file: '/cache/first.opus' });
        await flush();

        expect(inner().hasStream('trackA')).toBe(true);
        expect(ffmpegInputs()).toEqual(['/cache/second.opus']);
    });
});
