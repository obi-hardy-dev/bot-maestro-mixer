import { spawn } from 'child_process';
import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync } from 'fs';
import os from 'os';
import path from 'path';
import logger from './logger';

/** The yt-dlp binary installed by youtube-dl-exec. */
export const ytDlpPath = (): string => path.join(
    process.cwd(),
    'node_modules',
    'youtube-dl-exec',
    'bin',
    process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp',
);

/**
 * YouTube cookies for servers whose IP YouTube asks to "confirm you're not a bot".
 * YTDLP_COOKIES is the path to a Netscape cookies.txt from a logged-in (throwaway)
 * account, or several comma-separated paths: each run uses the newest one that exists
 * (e.g. the browser service's automatic export and a manually uploaded file).
 * Each yt-dlp run gets its own copy, because yt-dlp writes cookies back when it exits
 * and parallel runs would otherwise clash.
 *
 * Returns the extra arguments and a cleanup function to call when the run ends.
 */
export function cookieArgs(): { args: string[], cookiesFile?: string, cleanup: () => void } {
    const sources = (process.env.YTDLP_COOKIES ?? '').split(',').map(entry => entry.trim()).filter(Boolean);
    if (sources.length === 0)
        return { args: [], cleanup: () => undefined };
    const source = newestFile(sources);
    if (!source) {
        logger.warn(`YTDLP_COOKIES is set but none of ${sources.join(', ')} exist; continuing without cookies`);
        return { args: [], cleanup: () => undefined };
    }
    const dir = mkdtempSync(path.join(os.tmpdir(), 'maestro-cookies-'));
    const copy = path.join(dir, 'cookies.txt');
    copyFileSync(source, copy);
    return {
        args: ['--cookies', copy],
        cookiesFile: copy,
        cleanup: () => rmSync(dir, { recursive: true, force: true }),
    };
}

/** The most recently modified of the files that exist, if any. */
function newestFile(paths: string[]): string | undefined {
    let newest: { file: string, modified: number } | undefined;
    for (const file of paths) {
        if (!existsSync(file))
            continue;
        const modified = statSync(file).mtimeMs;
        if (!newest || modified > newest.modified)
            newest = { file, modified };
    }
    return newest?.file;
}

/**
 * Updates yt-dlp in the background (YTDLP_AUTO_UPDATE=true). YouTube changes often,
 * and an outdated yt-dlp is the usual reason downloads suddenly fail.
 */
export function updateYtDlp(): void {
    if (process.env.YTDLP_AUTO_UPDATE !== 'true')
        return;
    const update = spawn(ytDlpPath(), ['-U'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    update.stdout.on('data', data => {
        output += data.toString();
    });
    update.stderr.on('data', data => {
        output += data.toString();
    });
    update.on('error', error => logger.warn(`yt-dlp update failed to start: ${error.message}`));
    update.on('close', code => {
        const summary = output.trim().split('\n').pop() ?? '';
        if (code === 0)
            logger.info(`yt-dlp update: ${summary}`);
        else
            logger.warn(`yt-dlp update failed (code ${code}): ${summary}`);
    });
}

/** yt-dlp's wording when YouTube refuses the cookies or wants a signed-in session. */
const COOKIE_PROBLEM = /cookies are no longer valid|Sign in to confirm you.re not a bot/i;
/** While the cookies stay broken, the owner is reminded at most this often. */
export const COOKIE_ALERT_INTERVAL_MS = 6 * 60 * 60 * 1000;

let cookieProblemListener: (() => void) | undefined;
let lastCookieAlert: number | undefined;

/** Called when YouTube starts rejecting the cookies (e.g. to DM the owner). */
export function onCookieProblem(listener: (() => void) | undefined): void {
    cookieProblemListener = listener;
}

/**
 * Looks at the output of a yt-dlp run for signs that the cookies stopped working.
 * The first failure alerts right away, repeats at most every COOKIE_ALERT_INTERVAL_MS,
 * and a successful run resets it so the next breakage alerts immediately.
 */
export function checkYtDlpOutput(output: string, succeeded: boolean, now = Date.now()): void {
    if (succeeded) {
        lastCookieAlert = undefined;
        return;
    }
    if (!COOKIE_PROBLEM.test(output))
        return;
    logger.warn('YouTube rejected the request: the cookies have expired or are missing (see deploy/README.md)');
    if (lastCookieAlert !== undefined && now - lastCookieAlert < COOKIE_ALERT_INTERVAL_MS)
        return;
    lastCookieAlert = now;
    cookieProblemListener?.();
}
