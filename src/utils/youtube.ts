import youtubedl from 'youtube-dl-exec';
import { spawn } from 'child_process';
import { EventEmitter } from 'events';
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, utimesSync } from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { GrowingFile, GrowingFileReader } from './GrowingFileReader';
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
removeStalePartials();

// Downloads in progress, so two requests for one video share a download
const activeDownloads = new Map<string, Download>();

let runningDownloads = 0;
const waitingDownloads: (() => void)[] = [];

/** Runs `task` once a download slot is free (`urgent` ones go first). A finished task hands its slot straight to the next in line. */
async function withDownloadSlot<T>(task: () => Promise<T>, urgent = false): Promise<T> {
    if (runningDownloads < MAX_CONCURRENT_DOWNLOADS)
        runningDownloads++;
    else
        await new Promise<void>(resolve => (urgent ? waitingDownloads.unshift(resolve) : waitingDownloads.push(resolve)));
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

/** Unfinished downloads left by a crash or restart; nothing is downloading yet at startup. */
function removeStalePartials(): void {
    for (const name of readdirSync(CACHE_DIR))
        if (name.endsWith('.part'))
            rmSync(path.join(CACHE_DIR, name), { force: true });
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
    // Just this video: on a playlist or Mix link (&list=...) yt-dlp would otherwise
    // fetch every entry, which for a Mix never finishes
    const info = await youtubedl(`https://www.youtube.com/watch?v=${videoId}`, {
        dumpSingleJson: true,
        noPlaylist: true,
        noCheckCertificates: true,
        noWarnings: true,
        preferFreeFormats: true,
        ...(cookies.cookiesFile ? { cookies: cookies.cookiesFile } : {}),
        ...(cookies.proxy ? { proxy: cookies.proxy } : {}),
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

/** A download into the cache. Playback can follow it (GrowingFileReader) while it runs. */
interface Download extends GrowingFile {
    path: string;
    finished: boolean;
    error?: Error;
    readonly events: EventEmitter;
    /** Settles once audio starts arriving on disk (or the download finishes or fails). */
    readonly started: Promise<void>;
    /** The finished file. */
    done: Promise<string>;
}

/** The cached file for a video, if it's fully downloaded. */
function cachedFile(videoId: string): string | undefined {
    const file = path.join(CACHE_DIR, `${videoId}.opus`);
    try {
        if (statSync(file).size > 0)
            return file;
        unlinkSync(file); // empty: download again
    } catch {
        // Not cached
    }
    return undefined;
}

/** Starts downloading a video into the cache, or joins the download already running. */
function startDownload(url: string, videoId: string, urgent: boolean): Download {
    const existing = activeDownloads.get(videoId);
    if (existing) {
        logger.info(`Download already in progress for: ${videoId}`);
        return existing;
    }

    const outputPath = path.join(CACHE_DIR, `${videoId}.opus`);
    const events = new EventEmitter();
    events.setMaxListeners(0); // one listener per reader following it
    let markStarted = (): void => undefined;
    let failStart = (_error: Error): void => undefined;
    const started = new Promise<void>((resolve, reject) => {
        markStarted = resolve;
        failStart = reject;
    });
    started.catch(() => undefined); // nobody may be waiting on it

    const download: Download = {
        path: `${outputPath}.part`,
        finished: false,
        events,
        started,
        done: Promise.resolve(''),
    };
    download.done = withDownloadSlot(() => runDownload(url, videoId, outputPath, download, markStarted), urgent)
        .then((file) => {
            markStarted();
            return file;
        }, (error: Error) => {
            download.error = error;
            failStart(error);
            events.emit('progress');
            throw error;
        })
        .finally(() => activeDownloads.delete(videoId));
    // A listener following the download hears about failures through its stream
    download.done.catch(() => undefined);
    activeDownloads.set(videoId, download);
    return download;
}

/**
 * Runs yt-dlp with the audio sent to stdout and writes it to `<file>.part`, which is
 * renamed when done so a partial download never looks finished. Readers following the
 * download are told whenever more of it is on disk.
 */
function runDownload(url: string, videoId: string, outputPath: string, download: Download, onData: () => void): Promise<string> {
    logger.info(`Starting download for video: ${videoId}`);
    const part = `${outputPath}.part`;
    return new Promise<string>((resolve, reject) => {
        const cookies = cookieArgs();
        const out = createWriteStream(part);
        const ytdlp = spawn(ytDlpPath(), [
            ...cookies.args,
            '-f', 'bestaudio',
            '-o', '-',
            '--no-warnings',
            '--no-playlist',
            '--retries', '10',
            '--fragment-retries', '10',
            url,
        ]);

        let stderr = '';
        let bytes = 0;
        let exitCode: number | null | undefined;
        let written = false;
        let settled = false;

        const fail = (error: Error) => {
            if (settled)
                return;
            settled = true;
            cookies.cleanup();
            try {
                ytdlp.kill();
            } catch {
                // Already gone
            }
            out.destroy();
            rmSync(part, { force: true });
            reject(error);
        };

        // Done once yt-dlp has exited and everything it sent is on disk
        const finishIfDone = () => {
            if (settled || exitCode === undefined || !written)
                return;
            cookies.cleanup();
            const succeeded = exitCode === 0 && bytes > 0;
            checkYtDlpOutput(stderr, succeeded);
            if (!succeeded) {
                fail(new Error(`yt-dlp exited with code ${exitCode}: ${lastLine(stderr)}`));
                return;
            }
            try {
                renameSync(part, outputPath);
            } catch (error) {
                fail(error instanceof Error ? error : new Error(String(error)));
                return;
            }
            settled = true;
            // Set together with the rename, so a reader opening the file now finds it
            download.path = outputPath;
            download.finished = true;
            download.events.emit('progress');
            logger.info(`Download complete for video: ${videoId}`);
            enforceCacheLimit(CACHE_MAX_BYTES, CACHE_DIR, outputPath);
            resolve(outputPath);
        };

        ytdlp.stdout.on('data', (chunk: Buffer) => {
            bytes += chunk.length;
            const more = out.write(chunk, () => {
                onData();
                download.events.emit('progress');
            });
            if (!more)
                ytdlp.stdout.pause();
        });
        out.on('drain', () => ytdlp.stdout.resume());
        ytdlp.stdout.on('end', () => out.end());
        out.on('finish', () => {
            written = true;
            finishIfDone();
        });
        out.on('error', fail);

        ytdlp.stderr.on('data', (data) => {
            const msg = data.toString();
            stderr += msg;
            if (msg.trim())
                logger.debug(`yt-dlp download: ${msg.trim()}`);
        });

        ytdlp.on('error', (error) => {
            logger.error(`yt-dlp download error: ${error.message}`);
            fail(error);
        });

        ytdlp.on('close', (code) => {
            exitCode = code;
            finishIfDone();
        });
    });
}

/** The last non-empty line of yt-dlp's output, usually the actual error. */
function lastLine(output: string): string {
    return output.trim().split('\n').pop()?.trim() ?? '';
}

/**
 * Downloads a video's audio into the cache (once) and returns the file path.
 * The file keeps YouTube's own format; ffmpeg decodes it during playback.
 */
export async function downloadAudio(url: string): Promise<string> {
    const videoId = extractVideoId(url);
    if (!videoId)
        throw new Error(`Invalid YouTube URL: ${url}`);
    const cached = cachedFile(videoId);
    if (cached) {
        logger.info(`Using cached audio for video: ${videoId}`);
        return cached;
    }
    return startDownload(url, videoId, false).done;
}

/**
 * The audio for a video, ready to play: the cached file, or (while it's still
 * downloading) a stream that follows the download, so playback starts as soon as
 * the first audio arrives instead of after the whole file.
 */
export async function getAudioSource(url: string): Promise<{ file: string } | { stream: Readable }> {
    const videoId = extractVideoId(url);
    if (!videoId)
        throw new Error(`Invalid YouTube URL: ${url}`);
    const cached = cachedFile(videoId);
    if (cached) {
        markUsed(cached);
        return { file: cached };
    }

    // Played now, so it goes ahead of prefetches waiting for a download slot
    const download = startDownload(url, videoId, true);
    await download.started;
    if (download.finished) {
        markUsed(download.path);
        return { file: download.path };
    }
    return { stream: new GrowingFileReader(download) };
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
    getAudioSource,
    downloadAudio,
    extractVideoId,
    clearCache,
    clearAllCache,
};
