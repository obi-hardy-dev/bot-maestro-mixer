import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import SoundLibrary, { UploadError } from '../src/SoundLibrary';
import { makeWav } from './helpers/wav';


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

    it('converts an audio file to Opus and resolves its upload URL', async () => {
        const url = await library.save(Readable.from(makeWav()));

        expect(url).toMatch(/^upload:[0-9a-f-]{36}$/);
        const file = library.resolve(url)!;
        expect(file.endsWith('.ogg')).toBe(true);
        expect(fs.readFileSync(file).subarray(0, 4).toString()).toBe('OggS');
        // Only the converted file is left behind
        expect(fs.readdirSync(dir)).toEqual([path.basename(file)]);
    });

    it('refuses files ffmpeg cannot read as audio, leaving nothing behind', async () => {
        await expect(library.save(Readable.from(Buffer.from('just some text, not audio')))).rejects.toThrow('Couldn\'t read that file as audio');
        expect(fs.readdirSync(dir)).toEqual([]);
    });

    it('refuses empty and oversized files', async () => {
        await expect(library.save(Readable.from([]))).rejects.toThrow('empty');
        const tooBig = library.save(Readable.from(makeWav(1)), 1000);
        await expect(tooBig).rejects.toBeInstanceOf(UploadError);
        await expect(tooBig).rejects.toMatchObject({ status: 413 });
        expect(fs.readdirSync(dir)).toEqual([]);
    });

    it('resolves only well-formed upload URLs that exist', () => {
        expect(library.resolve('https://example.com/a.mp3')).toBeUndefined();
        expect(library.resolve('upload:../../etc/passwd')).toBeUndefined();
        expect(library.resolve('upload:00000000-0000-0000-0000-000000000000')).toBeUndefined();
    });
});
