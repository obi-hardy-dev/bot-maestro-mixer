import youtubedl from 'youtube-dl-exec';
import { spawn } from 'child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, unlinkSync, utimesSync } from 'fs';
import path from 'path';
import logger from './logger';
import { paths } from './paths';
import { checkYtDlpOutput, cookieArgs, ytDlpPath } from './ytdlp';

export interface VideoInfo {
    title: string;
    videoId: string;
    duration: number;
}

/** The download cache is trimmed to this size, least recently played first. */
export const CACHE_MAX_BYTES = (Number(process.env.CACHE_MAX_GB) || 5) * 1024 ** 3;
/** Downloads beyond this wait their turn, so several imports can't swamp a small server. */
export const MAX_CONCURRENT_DOWNLOADS = Number(process.env.MAX_CONCURRENT_DOWNLOADS) || 2;

const CACHE_DIR = paths.audioCache;
mkdirSync(CACHE_DIR, { recursive: true });
removeLegacyPcmCache();

// Downloads in progress, so two requests for one video share a download
const activeDownloads = new Map<string, Promise<string>>();

let runningDownloads = 0;
const waitingDownloads: (() => void)[] = [];

/** Runs `task` once a download slot is free. A finished task hands its slot straight to the next in line. */
async function withDownloadSlot<T>(task: () => Promise<T>): Promise<T> {
    if (runningDownloads < MAX_CONCURRENT_DOWNLOADS)
        runningDownloads++;
    else
        await new Promise<void>(resolve => waitingDownloads.push(resolve));
    try {
        return await task();
    } finally {
        const next = waitingDownloads.shift();
        if (next)
            next();
        else
            runningDownloads--;
    }
}

/** Older versions kept a raw PCM copy of every track (~12x the size); playback no longer needs it. */
function removeLegacyPcmCache(): void {
    if (!existsSync(paths.legacyPcmCache))
        return;
    try {
        rmSync(paths.legacyPcmCache, { recursive: true, force: true });
        logger.info(`Removed the old raw audio cache: ${paths.legacyPcmCache}`);
    } catch (error) {
        logger.warn(`Couldn't remove the old raw audio cache: ${error instanceof Error ? error.message : error}`);
    }
}

export async function getVideoInfo(url: string): Promise<VideoInfo> {
    const videoId = extractVideoId(url);

    if (!videoId)
        throw new Error(`Invalid YouTube URL: ${url}`);

    const cookies = cookieArgs();
    const info = await youtubedl(url, {
        dumpSingleJson: true,
        noCheckCertificates: true,
        noWarnings: true,
        preferFreeFormats: true,
        ...(cookies.cookiesFile ? { cookies: cookies.cookiesFile } : {}),
    }).catch((error: { stderr?: string, message?: string }) => {
        checkYtDlpOutput(String(error?.stderr ?? error?.message ?? ''), false);
        throw error;
    }).finally(cookies.cleanup) as { title?: string, duration?: number };

    return {
        title: info.title || 'Unknown',
        videoId: videoId,
        duration: info.duration || 0,
    };
}

/** Records that a cached file was just used, so the size cap evicts it last. */
function markUsed(file: string): void {
    try {
        const now = new Date();
        utimesSync(file, now, now);
    } catch {
        // Gone or locked; it'll simply be re-downloaded if needed
    }
}

/**
 * Deletes the least recently used cached files until the cache fits in `maxBytes`.
 * `keep` (the file just downloaded) is never evicted. Files that can't be deleted
 * (open on Windows) are skipped.
 */
export function enforceCacheLimit(maxBytes = CACHE_MAX_BYTES, dir = CACHE_DIR, keep?: string): void {
    const files = readdirSync(dir)
        // yt-dlp's in-progress files
        .filter(name => !name.endsWith('.part') && !name.endsWith('.ytdl'))
        .flatMap(name => {
            const file = path.join(dir, name);
            try {
                const stats = statSync(file);
                return [{ file, size: stats.size, used: stats.mtimeMs }];
            } catch {
                return [];
            }
        })
        .sort((a, b) => a.used - b.used);

    let total = files.reduce((sum, f) => sum + f.size, 0);
    for (const { file, size } of files) {
        if (total <= maxBytes)
            break;
        if (file === keep)
            continue;
        try {
            unlinkSync(file);
            total -= size;
            logger.info(`Cache full: removed ${path.basename(file)}`);
        } catch {
            // In use; try the next one
        }
    }
}

/**
 * Downloads a video's audio into the cache (once) and returns the file path.
 * The file keeps YouTube's own format; ffmpeg decodes it during playback.
 */
export async function downloadAudio(url: string): Promise<string> {
    const videoId = extractVideoId(url);
    if (!videoId)
        throw new Error(`Invalid YouTube URL: ${url}`);

    const outputPath = path.join(CACHE_DIR, `${videoId}.opus`);
    try {
        if (existsSync(outputPath)) {
            if (statSync(outputPath).size > 0) {
                logger.info(`Using cached audio for video: ${videoId}`);
                return outputPath;
            }
            unlinkSync(outputPath);
        }
    } catch {
        // Deleted between check and stat: download again
    }

    const pending = activeDownloads.get(videoId);
    if (pending) {
        logger.info(`Download already in progress for: ${videoId}`);
        return pending;
    }

    const download = withDownloadSlot(() => runDownload(url, videoId, outputPath))
        .finally(() => activeDownloads.delete(videoId));
    activeDownloads.set(videoId, download);
    return download;
}

function runDownload(url: string, videoId: string, outputPath: string): Promise<string> {
    logger.info(`Starting download for video: ${videoId}`);
    return new Promise<string>((resolve, reject) => {
        // yt-dlp writes to a .part file and renames it when done, so a partial download never looks finished
        const cookies = cookieArgs();
        const ytdlp = spawn(ytDlpPath(), [
            ...cookies.args,
            '-f', 'bestaudio',
            '-o', outputPath,
            '--no-warnings',
            '--no-playlist',
            '--retries', '10',
            '--fragment-retries', '10',
            url,
        ]);

        let stderr = '';
        ytdlp.stderr.on('data', (data) => {
            const msg = data.toString();
            stderr += msg;
            if (msg.trim())
                logger.debug(`yt-dlp download: ${msg.trim()}`);
        });

        ytdlp.on('error', (error) => {
            cookies.cleanup();
            logger.error(`yt-dlp download error: ${error.message}`);
            reject(error);
        });

        ytdlp.on('close', (code) => {
            cookies.cleanup();
            const succeeded = code === 0 && existsSync(outputPath);
            checkYtDlpOutput(stderr, succeeded);
            if (succeeded) {
                logger.info(`Download complete for video: ${videoId}`);
                enforceCacheLimit(CACHE_MAX_BYTES, CACHE_DIR, outputPath);
                resolve(outputPath);
            } else {
                reject(new Error(`yt-dlp exited with code ${code}: ${lastLine(stderr)}`));
            }
        });
    });
}

/** The last non-empty line of yt-dlp's output, usually the actual error. */
function lastLine(output: string): string {
    return output.trim().split('\n').pop()?.trim() ?? '';
}

/** The cached audio file for a video, downloading it first if needed. */
export async function getAudioFile(url: string): Promise<string> {
    const file = await downloadAudio(url);
    markUsed(file);
    return file;
}

/** Downloads a track ahead of time, so it starts without a wait when played. */
export async function prefetchAudio(url: string): Promise<void> {
    await downloadAudio(url);
}

export function extractVideoId(url: string): string | null {
    // Handle various YouTube URL formats
    const patterns = [
        /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/v\/)([a-zA-Z0-9_-]{11})/,
        /^([a-zA-Z0-9_-]{11})$/, // Direct video ID
    ];

    for (const pattern of patterns) {
        const match = url.match(pattern);
        if (match)
            return match[1];
    }

    return null;
}

export function isYouTubeUrl(url: string): boolean {
    return extractVideoId(url) !== null;
}

/** Removes one video's cached audio. */
export function clearCache(videoId: string): boolean {
    const file = path.join(CACHE_DIR, `${videoId}.opus`);
    if (!existsSync(file))
        return false;
    unlinkSync(file);
    logger.info(`Cleared cache for: ${videoId}`);
    return true;
}

/** Empties the download cache (files in use are skipped). */
export function clearAllCache(): void {
    for (const name of readdirSync(CACHE_DIR))
        try {
            unlinkSync(path.join(CACHE_DIR, name));
        } catch {
            // In use or already gone
        }
    logger.info('Cleared all audio cache');
}

export default {
    getVideoInfo,
    getAudioFile,
    downloadAudio,
    extractVideoId,
    clearCache,
    clearAllCache,
};
