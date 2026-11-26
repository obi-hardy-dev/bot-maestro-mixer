import youtubedl from 'youtube-dl-exec';
import { Readable } from 'stream';
import { spawn } from 'child_process';
import { createReadStream, existsSync, mkdirSync, unlinkSync, statSync, readdirSync, renameSync } from 'fs';
import path from 'path';
import logger from './logger';
import { FFMPEG_PATH } from './ffmpeg';

export interface VideoInfo {
    title: string;
    videoId: string;
    duration: number;
}

// Cache directory for downloaded audio
const CACHE_DIR = path.join(process.cwd(), '.audio-cache');
// Cache directory for converted PCM audio (ready to play)
const PCM_CACHE_DIR = path.join(process.cwd(), '.audio-cache-pcm');

// Ensure cache directories exist
if (!existsSync(CACHE_DIR))
    mkdirSync(CACHE_DIR, { recursive: true });

if (!existsSync(PCM_CACHE_DIR))
    mkdirSync(PCM_CACHE_DIR, { recursive: true });


// Track active downloads to avoid duplicates
const activeDownloads = new Map<string, Promise<string>>();
// Same for PCM conversions, so a prefetch and a play never convert one video twice
const activeConversions = new Map<string, Promise<string>>();

// Track downloaded files for cleanup
const downloadedFiles = new Set<string>();

export async function getVideoInfo(url: string): Promise<VideoInfo> {
    const videoId = extractVideoId(url);

    if (!videoId)
        throw new Error(`Invalid YouTube URL: ${url}`);


    const info = await youtubedl(url, {
        dumpSingleJson: true,
        noCheckCertificates: true,
        noWarnings: true,
        preferFreeFormats: true,
    }) as any;

    return {
        title: info.title || 'Unknown',
        videoId: videoId,
        duration: info.duration || 0,
    };
}

/**
 * Downloads audio to a local file and returns the file path.
 * Uses caching to avoid re-downloading the same video.
 */
export async function downloadAudio(url: string): Promise<string> {
    const videoId = extractVideoId(url);

    if (!videoId)
        throw new Error(`Invalid YouTube URL: ${url}`);


    const outputPath = path.join(CACHE_DIR, `${videoId}.opus`);

    // Check if already downloaded
    try {
        if (existsSync(outputPath)) {
            const stats = statSync(outputPath);
            if (stats.size > 0) {
                logger.info(`Using cached audio for video: ${videoId}`);
                return outputPath;
            }
            // Empty file, delete and re-download
            unlinkSync(outputPath);
        }
    } catch {
        // File may have been deleted between check and stat, proceed with download
    }

    // Check if download is already in progress
    if (activeDownloads.has(videoId)) {
        logger.info(`Download already in progress for: ${videoId}`);
        return activeDownloads.get(videoId)!;
    }

    logger.info(`Starting download for video: ${videoId}`);

    const downloadPromise = new Promise<string>((resolve, reject) => {
        const ytdlpPath = path.join(
            process.cwd(),
            'node_modules',
            'youtube-dl-exec',
            'bin',
            process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp',
        );

        const ytdlp = spawn(ytdlpPath, [
            '-f', 'bestaudio',
            '-o', outputPath,
            '--no-warnings',
            '--no-playlist',
            '--retries', '10',
            '--fragment-retries', '10',
            url,
        ]);

        ytdlp.stderr.on('data', (data) => {
            const msg = data.toString().trim();
            if (msg)
                logger.debug(`yt-dlp download: ${msg}`);
        });

        ytdlp.on('error', (error) => {
            logger.error(`yt-dlp download error: ${error.message}`);
            activeDownloads.delete(videoId);
            reject(error);
        });

        ytdlp.on('close', (code) => {
            activeDownloads.delete(videoId);
            if (code === 0 && existsSync(outputPath)) {
                logger.info(`Download complete for video: ${videoId}`);
                downloadedFiles.add(outputPath);
                resolve(outputPath);
            } else {
                reject(new Error(`yt-dlp exited with code ${code}`));
            }
        });
    });

    activeDownloads.set(videoId, downloadPromise);
    return downloadPromise;
}

/**
 * Convert opus file to raw PCM format for direct playback.
 * This eliminates the need for ffmpeg during playback.
 */
async function convertToPcm(opusPath: string, videoId: string): Promise<string> {
    const pending = activeConversions.get(videoId);
    if (pending)
        return pending;
    const conversion = runConversion(opusPath, videoId).finally(() => activeConversions.delete(videoId));
    activeConversions.set(videoId, conversion);
    return conversion;
}

/**
 * Converts to a temporary file and renames it when complete, so a half-written
 * file is never mistaken for a finished one (which would cut the track short).
 */
async function runConversion(opusPath: string, videoId: string): Promise<string> {
    const pcmPath = path.join(PCM_CACHE_DIR, `${videoId}.pcm`);
    const partPath = `${pcmPath}.part`;

    // Check if PCM file already exists and is valid
    try {
        if (existsSync(pcmPath)) {
            const stats = statSync(pcmPath);
            if (stats.size > 0) {
                logger.info(`Using cached PCM for video: ${videoId}`);
                return pcmPath;
            }
            // Empty file, delete and reconvert
            unlinkSync(pcmPath);
        }
    } catch {
        // File may have been deleted, proceed with conversion
    }

    logger.info(`Converting to PCM for video: ${videoId}`);

    return new Promise((resolve, reject) => {
        const ffmpeg = spawn(FFMPEG_PATH, [
            '-i', opusPath,
            '-f', 's16le',
            '-ar', '48000',
            '-ac', '2',
            '-y', // Overwrite output file
            partPath,
        ]);

        ffmpeg.stderr.on('data', (data) => {
            const msg = data.toString().trim();
            // Only log non-progress messages
            if (msg && !msg.includes('size=') && !msg.includes('time=') && !msg.includes('frame='))
                logger.debug(`FFmpeg conversion: ${msg}`);

        });

        ffmpeg.on('error', (error) => {
            logger.error(`FFmpeg conversion error: ${error.message}`);
            reject(error);
        });

        ffmpeg.on('close', (code) => {
            if (code === 0 && existsSync(partPath)) {
                renameSync(partPath, pcmPath);
                const stats = statSync(pcmPath);
                logger.info(`PCM conversion complete for ${videoId}: ${(stats.size / 1024 / 1024).toFixed(1)}MB`);
                resolve(pcmPath);
            } else {
                if (existsSync(partPath))
                    unlinkSync(partPath);
                reject(new Error(`FFmpeg conversion exited with code ${code}`));
            }
        });
    });
}

/**
 * New recommended function: Download first, convert to PCM, then return file stream.
 * Much more reliable for long audio files - no ffmpeg process during playback.
 */
export async function getAudioStreamReliable(url: string): Promise<Readable> {
    const videoId = extractVideoId(url);
    if (!videoId)
        throw new Error(`Invalid YouTube URL: ${url}`);


    // Download opus file
    const opusPath = await downloadAudio(url);

    // Convert to PCM (cached)
    const pcmPath = await convertToPcm(opusPath, videoId);

    // Return stream from PCM file
    logger.info(`Streaming PCM file: ${pcmPath}`);
    return createReadStream(pcmPath);
}

/** Downloads and converts a track ahead of time, so it starts without a wait when played. */
export async function prefetchAudio(url: string): Promise<void> {
    const videoId = extractVideoId(url);
    if (!videoId)
        return;
    await convertToPcm(await downloadAudio(url), videoId);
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

/**
 * Clean up a specific cached file (both opus and PCM)
 */
export function clearCache(videoId: string): boolean {
    let cleared = false;

    const opusPath = path.join(CACHE_DIR, `${videoId}.opus`);
    if (existsSync(opusPath)) {
        unlinkSync(opusPath);
        downloadedFiles.delete(opusPath);
        cleared = true;
    }

    const pcmPath = path.join(PCM_CACHE_DIR, `${videoId}.pcm`);
    if (existsSync(pcmPath)) {
        unlinkSync(pcmPath);
        cleared = true;
    }

    if (cleared)
        logger.info(`Cleared cache for: ${videoId}`);

    return cleared;
}

/**
 * Clean up all cached files (both opus and PCM)
 */
export function clearAllCache(): void {
    // Clear opus cache
    for (const filePath of downloadedFiles)
        try {
            if (existsSync(filePath))
                unlinkSync(filePath);

        } catch {
            // File may have been deleted by another process, ignore
        }

    downloadedFiles.clear();

    // Clear PCM cache directory
    try {
        const pcmFiles = readdirSync(PCM_CACHE_DIR);
        for (const file of pcmFiles)
            try {
                unlinkSync(path.join(PCM_CACHE_DIR, file));
            } catch {
                // Ignore errors
            }

    } catch {
        // PCM cache dir may not exist
    }

    logger.info('Cleared all audio cache');
}

export default {
    getVideoInfo,
    getAudioStreamReliable,
    downloadAudio,
    extractVideoId,
    clearCache,
    clearAllCache,
};
