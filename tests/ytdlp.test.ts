import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { checkProxy, checkYtDlpOutput, COOKIE_ALERT_INTERVAL_MS, cookieArgs, onCookieProblem } from '../src/utils/ytdlp';

describe('YTDLP_PROXY', () => {
    let server: net.Server;
    let port: number;
    let dir: string;

    beforeEach(async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-proxy-'));
        const cookies = path.join(dir, 'cookies.txt');
        fs.writeFileSync(cookies, '# Netscape HTTP Cookie File\n');
        process.env.YTDLP_COOKIES = cookies;
        server = net.createServer(socket => socket.destroy());
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        port = (server.address() as net.AddressInfo).port;
    });

    afterEach(async () => {
        delete process.env.YTDLP_PROXY;
        delete process.env.YTDLP_COOKIES;
        await checkProxy(); // reset to "down"
        if (server.listening)
            await new Promise(resolve => server.close(resolve));
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('uses the proxy, and no cookies, while it answers', async () => {
        process.env.YTDLP_PROXY = `socks5://127.0.0.1:${port}`;
        expect(await checkProxy()).toBe(true);

        const run = cookieArgs();
        expect(run.args).toEqual(['--proxy', `socks5://127.0.0.1:${port}`]);
        expect(run.proxy).toBe(`socks5://127.0.0.1:${port}`);
        expect(run.cookiesFile).toBeUndefined();
    });

    it('falls back to cookies when the proxy is down', async () => {
        process.env.YTDLP_PROXY = `socks5://127.0.0.1:${port}`;
        expect(await checkProxy()).toBe(true);
        await new Promise(resolve => server.close(resolve));
        expect(await checkProxy()).toBe(false);

        const run = cookieArgs();
        expect(run.args[0]).toBe('--cookies');
        expect(run.proxy).toBeUndefined();
        run.cleanup();
    });

    it('uses cookies until the first check passes', () => {
        process.env.YTDLP_PROXY = `socks5://127.0.0.1:${port}`;
        const run = cookieArgs();
        expect(run.args[0]).toBe('--cookies');
        run.cleanup();
    });

    it('ignores a setting that is not a URL', async () => {
        process.env.YTDLP_PROXY = 'not a url';
        expect(await checkProxy()).toBe(false);
        const run = cookieArgs();
        expect(run.args[0]).toBe('--cookies');
        run.cleanup();
    });
});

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
});
