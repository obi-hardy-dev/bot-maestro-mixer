import fs from 'fs';
import os from 'os';
import path from 'path';
import { checkYtDlpOutput, COOKIE_ALERT_INTERVAL_MS, cookieArgs, onCookieProblem } from '../src/utils/ytdlp';

describe('checkYtDlpOutput', () => {
    const REJECTED = 'ERROR: [youtube] abc: Sign in to confirm you’re not a bot. This helps protect our community.';
    const ROTATED = 'WARNING: [youtube] The provided YouTube account cookies are no longer valid.';
    let alerts: number;

    beforeEach(() => {
        alerts = 0;
        onCookieProblem(() => alerts++);
        checkYtDlpOutput('', true); // reset
    });

    afterAll(() => onCookieProblem(undefined));

    it('alerts when YouTube rejects the cookies', () => {
        checkYtDlpOutput(REJECTED, false, 0);
        expect(alerts).toBe(1);
    });

    it('alerts on rotated cookies too', () => {
        checkYtDlpOutput(ROTATED, false, 0);
        expect(alerts).toBe(1);
    });

    it('ignores unrelated failures', () => {
        checkYtDlpOutput('ERROR: [youtube] abc: Video unavailable', false, 0);
        expect(alerts).toBe(0);
    });

    it('repeats at most once per interval while broken', () => {
        checkYtDlpOutput(REJECTED, false, 0);
        checkYtDlpOutput(REJECTED, false, 1000);
        expect(alerts).toBe(1);
        checkYtDlpOutput(REJECTED, false, COOKIE_ALERT_INTERVAL_MS);
        expect(alerts).toBe(2);
    });

    it('alerts again right away after a success in between', () => {
        checkYtDlpOutput(REJECTED, false, 0);
        checkYtDlpOutput('', true, 1000);
        checkYtDlpOutput(REJECTED, false, 2000);
        expect(alerts).toBe(2);
    });
});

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

    it('uses the newest of several configured files', () => {
        const manual = path.join(dir, 'manual.txt');
        const auto = path.join(dir, 'auto.txt');
        fs.writeFileSync(manual, '# manual\n');
        fs.writeFileSync(auto, '# auto\n');
        fs.utimesSync(manual, new Date(1000), new Date(1000));
        process.env.YTDLP_COOKIES = `${auto}, ${path.join(dir, 'missing.txt')},${manual}`;

        const run = cookieArgs();
        expect(fs.readFileSync(run.cookiesFile!, 'utf8')).toContain('auto');
        run.cleanup();

        fs.utimesSync(auto, new Date(500), new Date(500));
        const next = cookieArgs();
        expect(fs.readFileSync(next.cookiesFile!, 'utf8')).toContain('manual');
        next.cleanup();
    });

    it('ignores the setting when none of the files exist', () => {
        process.env.YTDLP_COOKIES = `${path.join(dir, 'a.txt')},${path.join(dir, 'b.txt')}`;
        expect(cookieArgs().args).toEqual([]);
    });
});
