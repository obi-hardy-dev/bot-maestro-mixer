/** A short 16-bit stereo sine-wave WAV file. */
export function makeWav(seconds = 0.2, sampleRate = 44100): Buffer {
    const frames = Math.floor(seconds * sampleRate);
    const data = Buffer.alloc(frames * 4);
    for (let i = 0; i < frames; i++) {
        const sample = Math.round(Math.sin(2 * Math.PI * 440 * i / sampleRate) * 8000);
        data.writeInt16LE(sample, i * 4);
        data.writeInt16LE(sample, i * 4 + 2);
    }
    const header = Buffer.alloc(44);
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + data.length, 4);
    header.write('WAVEfmt ', 8);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20); // PCM
    header.writeUInt16LE(2, 22); // stereo
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(sampleRate * 4, 28);
    header.writeUInt16LE(4, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36);
    header.writeUInt32LE(data.length, 40);
    return Buffer.concat([header, data]);
}
