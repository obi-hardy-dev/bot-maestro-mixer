import fs from 'fs';
import os from 'os';
import path from 'path';
import { cookieArgs } from '../src/utils/ytdlp';

describe('cookieArgs', () => {
    let dir: string;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-ytdlp-'));
    });

    afterEach(() => {
        delete process.env.YTDLP_COOKIES;
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('adds nothing when no cookies are configured', () => {
        expect(cookieArgs().args).toEqual([]);
    });

    it('ignores a configured file that does not exist', () => {
        process.env.YTDLP_COOKIES = path.join(dir, 'missing.txt');
        expect(cookieArgs().args).toEqual([]);
    });

    it('gives each run its own copy, removed afterwards', () => {
        const source = path.join(dir, 'cookies.txt');
        fs.writeFileSync(source, '# Netscape HTTP Cookie File\n');
        process.env.YTDLP_COOKIES = source;

        const first = cookieArgs();
        const second = cookieArgs();
        expect(first.args[0]).toBe('--cookies');
        expect(first.cookiesFile).not.toBe(second.cookiesFile);
        expect(fs.readFileSync(first.cookiesFile!, 'utf8')).toContain('Netscape');

        first.cleanup();
        second.cleanup();
        expect(fs.existsSync(first.cookiesFile!)).toBe(false);
        // The original is untouched
        expect(fs.existsSync(source)).toBe(true);
    });
});
