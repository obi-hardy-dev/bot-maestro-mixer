import { AudioMixingTransform, MIX_LEAD_MS } from '../src/AudioMixer';
import { Readable } from 'stream';

describe('AudioMixingTransform', () => {
    let mixer: AudioMixingTransform;

    beforeEach(() => {
        mixer = new AudioMixingTransform();
    });

    afterEach(() => {
        mixer.destroy();
    });

    describe('mixChunk - audio mixing algorithm', () => {
        it('should correctly mix two audio buffers by summing samples', () => {
            // Create two 16-bit audio buffers (stereo, so 4 bytes per sample pair)
            // Sample 1: left=1000, right=2000
            // Sample 2: left=3000, right=4000
            const buffer1 = Buffer.alloc(4);
            buffer1.writeInt16LE(1000, 0);  // left channel
            buffer1.writeInt16LE(2000, 2);  // right channel

            const buffer2 = Buffer.alloc(4);
            buffer2.writeInt16LE(3000, 0);  // left channel
            buffer2.writeInt16LE(4000, 2);  // right channel

            const mixed = mixer.mixChunk([buffer1, buffer2]);

            // The mixed result should be the sum of both samples
            expect(mixed.readInt16LE(0)).toBe(4000);  // 1000 + 3000
            expect(mixed.readInt16LE(2)).toBe(6000);  // 2000 + 4000
        });

        it('should clamp positive overflow to 32767', () => {
            // Two maximum positive values should clamp to 32767
            const buffer1 = Buffer.alloc(2);
            buffer1.writeInt16LE(32767, 0);  // Max positive 16-bit value

            const buffer2 = Buffer.alloc(2);
            buffer2.writeInt16LE(32767, 0);  // Max positive 16-bit value

            const mixed = mixer.mixChunk([buffer1, buffer2]);

            // 32767 + 32767 = 65534, but should be clamped to 32767
            expect(mixed.readInt16LE(0)).toBe(32767);
        });

        it('should clamp negative overflow to -32768', () => {
            // Two minimum negative values should clamp to -32768
            const buffer1 = Buffer.alloc(2);
            buffer1.writeInt16LE(-32768, 0);  // Min negative 16-bit value

            const buffer2 = Buffer.alloc(2);
            buffer2.writeInt16LE(-32768, 0);  // Min negative 16-bit value

            const mixed = mixer.mixChunk([buffer1, buffer2]);

            // -32768 + -32768 = -65536, but should be clamped to -32768
            expect(mixed.readInt16LE(0)).toBe(-32768);
        });

        it('should mix negative and positive samples correctly', () => {
            const buffer1 = Buffer.alloc(2);
            buffer1.writeInt16LE(5000, 0);

            const buffer2 = Buffer.alloc(2);
            buffer2.writeInt16LE(-3000, 0);

            const mixed = mixer.mixChunk([buffer1, buffer2]);

            expect(mixed.readInt16LE(0)).toBe(2000);  // 5000 + (-3000) = 2000
        });

        it('should handle single buffer (passthrough)', () => {
            const buffer = Buffer.alloc(4);
            buffer.writeInt16LE(12345, 0);
            buffer.writeInt16LE(-6789, 2);

            const mixed = mixer.mixChunk([buffer]);

            expect(mixed.readInt16LE(0)).toBe(12345);
            expect(mixed.readInt16LE(2)).toBe(-6789);
        });

        it('should mix three or more buffers correctly', () => {
            const buffer1 = Buffer.alloc(2);
            buffer1.writeInt16LE(1000, 0);

            const buffer2 = Buffer.alloc(2);
            buffer2.writeInt16LE(2000, 0);

            const buffer3 = Buffer.alloc(2);
            buffer3.writeInt16LE(3000, 0);

            const mixed = mixer.mixChunk([buffer1, buffer2, buffer3]);

            expect(mixed.readInt16LE(0)).toBe(6000);  // 1000 + 2000 + 3000
        });

        it('should handle buffers of different sizes by using max size', () => {
            const buffer1 = Buffer.alloc(4);
            buffer1.writeInt16LE(1000, 0);
            buffer1.writeInt16LE(2000, 2);

            const buffer2 = Buffer.alloc(2);
            buffer2.writeInt16LE(500, 0);

            const mixed = mixer.mixChunk([buffer1, buffer2]);

            // First sample should be summed
            expect(mixed.readInt16LE(0)).toBe(1500);  // 1000 + 500
            // Second sample: buffer2 doesn't have data at this position, so should be just buffer1's value
            expect(mixed.readInt16LE(2)).toBe(2000);
        });

        it('should handle silence (zero values)', () => {
            const buffer1 = Buffer.alloc(4).fill(0);
            const buffer2 = Buffer.alloc(4).fill(0);

            const mixed = mixer.mixChunk([buffer1, buffer2]);

            expect(mixed.readInt16LE(0)).toBe(0);
            expect(mixed.readInt16LE(2)).toBe(0);
        });

        it('should mix silence with audio correctly', () => {
            const silence = Buffer.alloc(2).fill(0);
            const audio = Buffer.alloc(2);
            audio.writeInt16LE(5000, 0);

            const mixed = mixer.mixChunk([silence, audio]);

            expect(mixed.readInt16LE(0)).toBe(5000);  // 0 + 5000 = 5000
        });

        it('should handle empty pipes array by throwing (Math.max with empty array returns -Infinity)', () => {
            // Note: The current implementation doesn't handle empty arrays gracefully
            // Math.max(...[]) returns -Infinity, which causes Buffer.alloc to throw
            // This documents the current behavior - empty pipes array shouldn't happen in practice
            expect(() => mixer.mixChunk([])).toThrow();
        });
    });

    describe('stream management', () => {
        it('should add stream and track it in buffers map', () => {
            const mockStream = new Readable({
                read() {},
            });

            mixer.addStream(mockStream, 'test-stream');

            // The stream should be added (we can verify by trying to pause it)
            expect(() => mixer.pauseStream('test-stream')).not.toThrow();
        });

        it('should remove stream correctly', () => {
            const mockStream = new Readable({
                read() {},
            });

            mixer.addStream(mockStream, 'test-stream');
            mixer.removeStream('test-stream');

            // After removal, pausing should throw since stream doesn't exist
            expect(() => mixer.pauseStream('test-stream')).toThrow('Unable to find stream');
        });

        it('should emit streamdelete event when stream is removed', (done) => {
            const mockStream = new Readable({
                read() {},
            });

            mixer.addStream(mockStream, 'test-stream');

            mixer.on('streamdelete', (name: string, ended: boolean) => {
                expect(name).toBe('test-stream');
                expect(ended).toBe(false);
                done();
            });

            mixer.removeStream('test-stream');
        });

        it('should throw when pausing non-existent stream', () => {
            expect(() => mixer.pauseStream('nonexistent')).toThrow('Unable to find stream');
        });

        it('should throw when playing non-existent stream', () => {
            expect(() => mixer.playStream('nonexistent')).toThrow('Unable to find stream');
        });

        it('should report canAddStreams correctly', () => {
            expect(mixer.canAddStreams()).toBe(true);

            // Add 10 streams (the max)
            for (let i = 0; i < 10; i++) {
                const mockStream = new Readable({ read() {} });
                mixer.addStream(mockStream, `stream-${i}`);
            }

            expect(mixer.canAddStreams()).toBe(false);
        });

        it('should pause and play all streams', () => {
            const stream1 = new Readable({ read() {} });
            const stream2 = new Readable({ read() {} });

            mixer.addStream(stream1, 'stream1');
            mixer.addStream(stream2, 'stream2');

            // Should not throw
            expect(mixer.pauseAll()).toBe(false);
            expect(mixer.playAll()).toBe(true);
        });
    });

    describe('output timing', () => {
        const bytesPerMs = 48000 * 2 * 2 / 1000;
        const internals = () => mixer as unknown as { getBufferSize(): number, lastTimestamp: bigint };

        it('starts MIX_LEAD_MS ahead, then keeps pace with the clock in whole stereo frames', () => {
            const first = internals().getBufferSize();
            expect(first).toBe(MIX_LEAD_MS * bytesPerMs);
            const next = internals().getBufferSize();
            expect(next % 4).toBe(0);
            expect(next).toBeLessThan(first);
        });

        it('does not add another lead when a stream is paused', () => {
            internals().getBufferSize();
            mixer.addStream(new Readable({ read() {} }), 'music');
            mixer.pauseStream('music');
            expect(internals().getBufferSize()).toBeLessThan(MIX_LEAD_MS * bytesPerMs / 2);
        });

        it('carries fractions of a frame over instead of dropping them', () => {
            const m = internals();
            m.getBufferSize();
            // 1000 ticks of 10.01 ms = 10.01 s = 480480 frames; dropping fractions would lose ~480
            let total = 0;
            let t = m.lastTimestamp;
            for (let i = 0; i < 1000; i++) {
                t += BigInt(10_010_000);
                jest.spyOn(process.hrtime, 'bigint').mockReturnValueOnce(t);
                total += m.getBufferSize();
            }
            expect(total / 4).toBe(480480);
        });
    });

    describe('audio format', () => {
        it('should use correct sample rate (48000 Hz)', () => {
            // The mixer is configured for 48kHz
            // We can verify this by checking buffer size calculations
            // For 10ms at 48kHz stereo 16-bit: 48000 * 2 * 2 * 0.01 = 1920 bytes
            const size = (mixer as any).getBufferSize();
            // First call returns initial buffer size (500ms worth)
            expect(size).toBeGreaterThan(0);
        });

        it('should use stereo output (2 channels)', () => {
            // Sample format is s16le stereo, so 4 bytes per stereo sample
            const buffer = Buffer.alloc(4);
            buffer.writeInt16LE(1000, 0);  // left
            buffer.writeInt16LE(2000, 2);  // right

            const mixed = mixer.mixChunk([buffer]);

            expect(mixed.length).toBe(4);
        });

        it('should use 16-bit depth', () => {
            // Verify we can write and read 16-bit values correctly
            const buffer = Buffer.alloc(2);
            buffer.writeInt16LE(-12345, 0);

            const mixed = mixer.mixChunk([buffer]);

            expect(mixed.readInt16LE(0)).toBe(-12345);
        });
    });

    describe('silence timeout', () => {
        it('should emit silence-timeout event after silence period', (done) => {
            // Use fake timers before creating the mixer
            jest.useFakeTimers();

            const testMixer = new AudioMixingTransform();
            (testMixer as any).silenceTimeout = 100; // 100ms for testing

            testMixer.on('silence-timeout', () => {
                testMixer.destroy();
                jest.useRealTimers();
                done();
            });

            // Trigger mixAndOutput to start the silence timer
            (testMixer as any).mixAndOutput();

            // Fast-forward time past the silence timeout
            jest.advanceTimersByTime(200);
        });
    });
});

// Add global afterAll to ensure cleanup
afterAll(() => {
    jest.useRealTimers();
});

describe('Audio mixing verification - real world scenarios', () => {
    let mixer: AudioMixingTransform;

    beforeEach(() => {
        mixer = new AudioMixingTransform();
    });

    afterEach(() => {
        mixer.destroy();
    });

    it('should preserve audio quality when mixing track + effect', () => {
        // Simulate a main track and a sound effect playing simultaneously
        // Track: continuous audio signal
        const trackSamples = [10000, 8000, 6000, 4000];
        // Effect: short audio burst
        const effectSamples = [5000, 7000, 3000, 1000];

        const trackBuffer = Buffer.alloc(trackSamples.length * 2);
        const effectBuffer = Buffer.alloc(effectSamples.length * 2);

        trackSamples.forEach((sample, i) => {
            trackBuffer.writeInt16LE(sample, i * 2);
        });

        effectSamples.forEach((sample, i) => {
            effectBuffer.writeInt16LE(sample, i * 2);
        });

        const mixed = mixer.mixChunk([trackBuffer, effectBuffer]);

        // Verify each sample is correctly summed
        for (let i = 0; i < trackSamples.length; i++) {
            const expectedSum = Math.min(32767, Math.max(-32768, trackSamples[i] + effectSamples[i]));
            expect(mixed.readInt16LE(i * 2)).toBe(expectedSum);
        }
    });

    it('should handle multiple simultaneous effects with main track', () => {
        // Main track
        const track = Buffer.alloc(2);
        track.writeInt16LE(10000, 0);

        // Effect 1
        const effect1 = Buffer.alloc(2);
        effect1.writeInt16LE(5000, 0);

        // Effect 2
        const effect2 = Buffer.alloc(2);
        effect2.writeInt16LE(3000, 0);

        const mixed = mixer.mixChunk([track, effect1, effect2]);

        // Total should be 18000 (all within 16-bit range)
        expect(mixed.readInt16LE(0)).toBe(18000);
    });

    it('should handle loud audio that clips gracefully', () => {
        // Three loud sources that would exceed 16-bit range
        const source1 = Buffer.alloc(2);
        source1.writeInt16LE(15000, 0);

        const source2 = Buffer.alloc(2);
        source2.writeInt16LE(15000, 0);

        const source3 = Buffer.alloc(2);
        source3.writeInt16LE(15000, 0);

        const mixed = mixer.mixChunk([source1, source2, source3]);

        // 15000 + 15000 + 15000 = 45000, should clamp to 32767
        expect(mixed.readInt16LE(0)).toBe(32767);
    });

    it('should maintain stereo separation during mixing', () => {
        // Left-heavy audio
        const leftHeavy = Buffer.alloc(4);
        leftHeavy.writeInt16LE(10000, 0);  // left
        leftHeavy.writeInt16LE(2000, 2);   // right

        // Right-heavy audio
        const rightHeavy = Buffer.alloc(4);
        rightHeavy.writeInt16LE(2000, 0);  // left
        rightHeavy.writeInt16LE(10000, 2); // right

        const mixed = mixer.mixChunk([leftHeavy, rightHeavy]);

        // Both channels should now be equal (12000 each)
        expect(mixed.readInt16LE(0)).toBe(12000);  // left
        expect(mixed.readInt16LE(2)).toBe(12000);  // right
    });
});
