import { FADE_MS } from '../src/AudioMixer';
import { PassThrough } from 'stream';
import { AudioMixingTransform, stepGain, volumeToGain } from '../src/AudioMixer';
import MusicPlayer from '../src/MusicPlayer';
import SoundEffectManager from '../src/SoundEffectManager';
import DynamicAudioMixer from '../src/AudioMixer';
import { assertVolume } from '../src/utils/volume';

jest.mock('../src/utils/youtube', () => ({
    getVideoInfo: jest.fn().mockResolvedValue({ title: 'Test' }),
    getAudioStreamReliable: jest.fn(),
    isYouTubeUrl: jest.fn().mockReturnValue(false),
}));

const pcm = (...samples: number[]): Buffer => {
    const buf = Buffer.alloc(samples.length * 2);
    samples.forEach((s, i) => buf.writeInt16LE(s, i * 2));
    return buf;
};

const samplesOf = (buf: Buffer): number[] =>
    Array.from({ length: buf.length / 2 }, (_, i) => buf.readInt16LE(i * 2));

describe('volume helpers', () => {
    it('converts 0-100 volume to 0-1 gain and clamps', () => {
        expect(volumeToGain(0)).toBe(0);
        expect(volumeToGain(30)).toBeCloseTo(0.3);
        expect(volumeToGain(100)).toBe(1);
        expect(volumeToGain(150)).toBe(1);
        expect(volumeToGain(-5)).toBe(0);
    });

    it('accepts whole numbers 0-100 only', () => {
        expect(assertVolume(0)).toBe(0);
        expect(assertVolume(100)).toBe(100);
        expect(() => assertVolume(101)).toThrow('0 to 100');
        expect(() => assertVolume(-1)).toThrow();
        expect(() => assertVolume(50.5)).toThrow();
        expect(() => assertVolume(NaN)).toThrow();
    });

    it('ramps gain by at most the 50ms rate per step', () => {
        // 10ms step allows a 0.2 change
        expect(stepGain(1, 0, 10)).toBeCloseTo(0.8);
        expect(stepGain(0.3, 1, 10)).toBeCloseTo(0.5);
        // Snaps when within reach
        expect(stepGain(0.95, 1, 10)).toBe(1);
        // Full change completes within 50ms
        let g = 1;
        for (let t = 0; t < 5; t++)
            g = stepGain(g, 0, 10);
        expect(g).toBe(0);
    });
});

describe('AudioMixingTransform gain mixing', () => {
    let mixer: AudioMixingTransform;

    beforeEach(() => {
        mixer = new AudioMixingTransform();
    });

    afterEach(() => {
        mixer.destroy();
    });

    it('mixes at full volume when no gains are given (backward compatible)', () => {
        const mixed = mixer.mixChunk([pcm(1000, 1000), pcm(500, 500)]);
        expect(samplesOf(mixed)).toEqual([1500, 1500]);
    });

    it('applies a constant per-stream gain', () => {
        const mixed = mixer.mixChunk(
            [pcm(1000, 1000), pcm(1000, 1000)],
            [{ from: 0.3, to: 0.3 }, { from: 1, to: 1 }],
        );
        expect(samplesOf(mixed)).toEqual([1300, 1300]);
    });

    it('silences a stream at gain 0', () => {
        const mixed = mixer.mixChunk([pcm(8000, -8000)], [{ from: 0, to: 0 }]);
        expect(samplesOf(mixed)).toEqual([0, 0]);
    });

    it('applies master gain after summing', () => {
        const mixed = mixer.mixChunk(
            [pcm(1000, 1000), pcm(1000, 1000)],
            [{ from: 1, to: 1 }, { from: 1, to: 1 }],
            { from: 0.5, to: 0.5 },
        );
        expect(samplesOf(mixed)).toEqual([1000, 1000]);
    });

    it('ramps gain across the chunk, sharing gain within a stereo frame', () => {
        // 4 stereo frames: gain goes 1 -> 0 at frame progress 0, .25, .5, .75
        const mixed = mixer.mixChunk(
            [pcm(1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000)],
            [{ from: 1, to: 0 }],
        );
        expect(samplesOf(mixed)).toEqual([1000, 1000, 750, 750, 500, 500, 250, 250]);
    });

    it('still clamps to the 16-bit range', () => {
        const mixed = mixer.mixChunk([pcm(30000, -30000), pcm(30000, -30000)]);
        expect(samplesOf(mixed)).toEqual([32767, -32768]);
    });

    it('applies a gain set before the stream arrives', () => {
        mixer.setStreamGain('effectrain', 0.3);
        mixer.addStream(new PassThrough(), 'effectrain');
        const buffers = (mixer as unknown as { buffers: Map<string, { targetGain: number, currentGain: number }> }).buffers;
        expect(buffers.get('effectrain')?.targetGain).toBeCloseTo(0.3);
        // Starts at its volume rather than ramping down from full
        expect(buffers.get('effectrain')?.currentGain).toBeCloseTo(0.3);
    });

    it('changes the target gain of a playing stream', () => {
        mixer.addStream(new PassThrough(), 'effectrain');
        mixer.setStreamGain('effectrain', 0.5);
        const buffers = (mixer as unknown as { buffers: Map<string, { targetGain: number, currentGain: number }> }).buffers;
        expect(buffers.get('effectrain')?.targetGain).toBeCloseTo(0.5);
        expect(buffers.get('effectrain')?.currentGain).toBe(1);
    });
});

describe('DynamicAudioMixer volume', () => {
    it('passes volume through to the mixer as gain', () => {
        const dyn = new DynamicAudioMixer();
        const inner = (dyn as unknown as { mixer: AudioMixingTransform }).mixer;
        const spy = jest.spyOn(inner, 'setStreamGain');
        global.fetch = jest.fn().mockRejectedValue(new Error('offline')) as unknown as typeof fetch;

        dyn.addStream('https://example.com/rain.mp3', 'effectrain', true, 30, 0);
        expect(spy).toHaveBeenCalledWith('effectrain', 0.3);

        dyn.setVolume('effectrain', 60);
        expect(spy).toHaveBeenLastCalledWith('effectrain', 0.6);
        dyn.destroy();
    });
});

describe('MusicPlayer volume', () => {
    const mockPlayer = { addStream: jest.fn(), removeStream: jest.fn(), setVolume: jest.fn() };
    let player: MusicPlayer;

    beforeEach(() => {
        jest.clearAllMocks();
        player = new MusicPlayer('guild');
        player.player = mockPlayer as unknown as DynamicAudioMixer;
    });

    it('defaults to 100 and is reported in state', () => {
        expect(player.volume).toBe(100);
        expect(player.getState().volume).toBe(100);
    });

    it('uses the music volume for every track it starts', () => {
        player.setVolume(40);
        player.addFromUrl('https://example.com/a.mp3', 'A');
        player.play(0);
        expect(mockPlayer.addStream).toHaveBeenCalledWith('https://example.com/a.mp3', 'trackhttps://example.com/a.mp3', false, 40, FADE_MS);
    });

    it('updates the playing track immediately', () => {
        player.addFromUrl('https://example.com/a.mp3', 'A');
        player.play(0);
        player.setVolume(25);
        expect(mockPlayer.setVolume).toHaveBeenCalledWith('trackhttps://example.com/a.mp3', 25);
    });

    it('rejects out-of-range volume and keeps the old value', () => {
        expect(() => player.setVolume(120)).toThrow();
        expect(player.volume).toBe(100);
    });
});

describe('SoundEffectManager volume', () => {
    const mockPlayer = { addStream: jest.fn(), setVolume: jest.fn(), stopById: jest.fn() };
    let effects: SoundEffectManager;

    beforeEach(() => {
        jest.clearAllMocks();
        effects = new SoundEffectManager('guild');
        effects.player = mockPlayer as unknown as DynamicAudioMixer;
    });

    it('stores a volume per effect, defaulting to 100', () => {
        effects.add('https://example.com/rain.mp3', 'rain', true, 30);
        effects.add('https://example.com/door.mp3', 'door');
        expect(effects.getState().effects.map(e => e.volume)).toEqual([30, 100]);
    });

    it('plays an effect at its volume', () => {
        effects.add('https://example.com/rain.mp3', 'rain', true, 30);
        effects.play('rain');
        expect(mockPlayer.addStream).toHaveBeenCalledWith('https://example.com/rain.mp3', 'effectrain', true, 30, 0);
    });

    it('changes one effect\'s volume on the mixer', () => {
        effects.add('https://example.com/rain.mp3', 'rain');
        effects.setVolume('rain', 15);
        expect(effects.effects[0].volume).toBe(15);
        expect(mockPlayer.setVolume).toHaveBeenCalledWith('effectrain', 15);
    });

    it('errors on an unknown effect', () => {
        expect(() => effects.setVolume('missing', 50)).toThrow('missing');
    });

    it('rejects an out-of-range volume when adding', () => {
        expect(() => effects.add('https://example.com/x.mp3', 'x', false, 200)).toThrow();
    });
});
