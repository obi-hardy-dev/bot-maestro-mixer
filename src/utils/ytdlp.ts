import { spawn } from 'child_process';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'fs';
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
 * YTDLP_COOKIES is the path to a Netscape cookies.txt exported from a logged-in
 * (throwaway) account. Each yt-dlp run gets its own copy, because yt-dlp writes
 * cookies back when it exits and parallel runs would otherwise clash.
 *
 * Returns the extra arguments and a cleanup function to call when the run ends.
 */
export function cookieArgs(): { args: string[], cookiesFile?: string, cleanup: () => void } {
    const source = process.env.YTDLP_COOKIES;
    if (!source)
        return { args: [], cleanup: () => undefined };
    if (!existsSync(source)) {
        logger.warn(`YTDLP_COOKIES is set but ${source} doesn't exist; continuing without cookies`);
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
