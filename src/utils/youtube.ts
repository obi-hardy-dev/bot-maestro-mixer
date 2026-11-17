import youtubedl from 'youtube-dl-exec';
import { Readable } from 'stream';
import { spawn, ChildProcess } from 'child_process';
import { createReadStream, existsSync, mkdirSync, unlinkSync, statSync, readdirSync } from 'fs';
import path from 'path';
import logger from './logger';
import EventEmitter from 'events';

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
if (!existsSync(CACHE_DIR)) {
    mkdirSync(CACHE_DIR, { recursive: true });
}
if (!existsSync(PCM_CACHE_DIR)) {
    mkdirSync(PCM_CACHE_DIR, { recursive: true });
}

// Track active downloads to avoid duplicates
const activeDownloads = new Map<string, Promise<string>>();

// Track downloaded files for cleanup
const downloadedFiles = new Set<string>();

export async function getVideoInfo(url: string): Promise<VideoInfo> {
    const videoId = extractVideoId(url);

    if (!videoId) {
        throw new Error(`Invalid YouTube URL: ${url}`);
    }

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

    if (!videoId) {
        throw new Error(`Invalid YouTube URL: ${url}`);
    }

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
    } catch (err) {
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
            process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp'
        );

        const ytdlp = spawn(ytdlpPath, [
            '-f', 'bestaudio',
            '-o', outputPath,
            '--no-warnings',
            '--no-playlist',
            '--retries', '10',
            '--fragment-retries', '10',
            url
        ]);

        ytdlp.stderr.on('data', (data) => {
            const msg = data.toString().trim();
            if (msg) logger.debug(`yt-dlp download: ${msg}`);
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
 * Returns a readable stream from a local audio file.
 */
export function getFileStream(filePath: string): Readable {
    if (!existsSync(filePath)) {
        throw new Error(`Audio file not found: ${filePath}`);
    }
    logger.info(`Creating file stream from: ${filePath}`);
    return createReadStream(filePath);
}

/**
 * Hybrid approach: Start streaming immediately while downloading in background.
 * Returns an object with the stream and events for download progress.
 */
export function getAudioStreamHybrid(url: string): { stream: Readable; events: EventEmitter; downloadPromise: Promise<string> } {
    const videoId = extractVideoId(url);

    if (!videoId) {
        throw new Error(`Invalid YouTube URL: ${url}`);
    }

    const events = new EventEmitter();
    const outputPath = path.join(CACHE_DIR, `${videoId}.opus`);

    // Check if already cached - use file stream directly
    try {
        if (existsSync(outputPath)) {
            const stats = statSync(outputPath);
            if (stats.size > 0) {
                logger.info(`Using cached audio for video: ${videoId}`);
                const fileStream = createReadStream(outputPath);
                return {
                    stream: fileStream,
                    events,
                    downloadPromise: Promise.resolve(outputPath)
                };
            }
        }
    } catch (err) {
        // File may have been deleted, proceed with download
    }

    logger.info(`Starting yt-dlp stream for video: ${videoId} (will cache to file)`);

    const ytdlpPath = path.join(
        process.cwd(),
        'node_modules',
        'youtube-dl-exec',
        'bin',
        process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp'
    );

    // Download to file (not stdout) - this is more reliable
    const ytdlp = spawn(ytdlpPath, [
        '-f', 'bestaudio',
        '-o', outputPath,
        '--no-warnings',
        '--no-playlist',
        '--retries', '10',
        '--fragment-retries', '10',
        '--newline',  // Progress on new lines
        url
    ]);

    const downloadPromise = new Promise<string>((resolve, reject) => {
        ytdlp.on('error', (error) => {
            logger.error(`yt-dlp error: ${error.message}`);
            events.emit('error', error);
            reject(error);
        });

        ytdlp.stderr.on('data', (data) => {
            const msg = data.toString().trim();
            if (msg) {
                logger.debug(`yt-dlp: ${msg}`);
                // Parse progress if available
                const progressMatch = msg.match(/(\d+\.?\d*)%/);
                if (progressMatch) {
                    events.emit('progress', parseFloat(progressMatch[1]));
                }
            }
        });

        ytdlp.on('close', (code) => {
            if (code === 0 && existsSync(outputPath)) {
                logger.info(`Download complete for video: ${videoId}`);
                downloadedFiles.add(outputPath);
                events.emit('complete', outputPath);
                resolve(outputPath);
            } else {
                const error = new Error(`yt-dlp exited with code ${code}`);
                events.emit('error', error);
                reject(error);
            }
        });
    });

    // For now, wait for download to complete before returning stream
    // This is simpler and more reliable than trying to stream while downloading
    // We'll create a PassThrough that waits for download, then pipes file
    const { PassThrough } = require('stream');
    const outputStream = new PassThrough();

    downloadPromise
        .then((filePath) => {
            const fileStream = createReadStream(filePath);
            fileStream.pipe(outputStream);
            fileStream.on('error', (err: Error) => outputStream.destroy(err));
        })
        .catch((err) => {
            outputStream.destroy(err);
        });

    return {
        stream: outputStream,
        events,
        downloadPromise
    };
}

/**
 * Original streaming function - kept for backward compatibility but now uses download approach.
 * Downloads the file first, then streams from local file.
 */
export function getAudioStream(url: string): Readable {
    const videoId = extractVideoId(url);

    if (!videoId) {
        throw new Error(`Invalid YouTube URL: ${url}`);
    }

    const outputPath = path.join(CACHE_DIR, `${videoId}.opus`);

    // Check if already cached - use file stream directly
    try {
        if (existsSync(outputPath)) {
            const stats = statSync(outputPath);
            if (stats.size > 0) {
                logger.info(`Using cached audio for video: ${videoId}`);
                return createReadStream(outputPath);
            }
        }
    } catch (err) {
        // File may have been deleted, proceed with download
    }

    logger.info(`Starting yt-dlp download for video: ${videoId}`);

    const ytdlpPath = path.join(
        process.cwd(),
        'node_modules',
        'youtube-dl-exec',
        'bin',
        process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp'
    );

    // Stream to stdout while also saving to file using tee-like approach
    // Actually, let's download first then stream - more reliable
    const ytdlp = spawn(ytdlpPath, [
        '-f', 'bestaudio',
        '-o', '-',  // Output to stdout
        '--no-warnings',
        '--no-playlist',
        '--retries', '10',
        '--fragment-retries', '10',
        url
    ]);

    // Also start a background download for caching
    spawn(ytdlpPath, [
        '-f', 'bestaudio',
        '-o', outputPath,
        '--no-warnings',
        '--no-playlist',
        '--retries', '10',
        '--fragment-retries', '10',
        url
    ]).on('close', (code) => {
        if (code === 0) {
            logger.info(`Background cache complete for: ${videoId}`);
            downloadedFiles.add(outputPath);
        }
    });

    ytdlp.on('error', (error) => {
        logger.error(`yt-dlp process error: ${error.message}`);
    });

    ytdlp.stderr.on('data', (data) => {
        const msg = data.toString().trim();
        if (msg) logger.debug(`yt-dlp stderr: ${msg}`);
    });

    ytdlp.on('close', (code) => {
        logger.info(`yt-dlp exited with code ${code} for video: ${videoId}`);
    });

    logger.info(`yt-dlp process started for: ${videoId}`);
    return ytdlp.stdout;
}

/**
 * Convert opus file to raw PCM format for direct playback.
 * This eliminates the need for ffmpeg during playback.
 */
async function convertToPcm(opusPath: string, videoId: string): Promise<string> {
    const pcmPath = path.join(PCM_CACHE_DIR, `${videoId}.pcm`);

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
    } catch (err) {
        // File may have been deleted, proceed with conversion
    }

    logger.info(`Converting to PCM for video: ${videoId}`);

    return new Promise((resolve, reject) => {
        const ffmpeg = spawn('ffmpeg', [
            '-i', opusPath,
            '-f', 's16le',
            '-ar', '48000',
            '-ac', '2',
            '-y', // Overwrite output file
            pcmPath
        ]);

        ffmpeg.stderr.on('data', (data) => {
            const msg = data.toString().trim();
            // Only log non-progress messages
            if (msg && !msg.includes('size=') && !msg.includes('time=') && !msg.includes('frame=')) {
                logger.debug(`FFmpeg conversion: ${msg}`);
            }
        });

        ffmpeg.on('error', (error) => {
            logger.error(`FFmpeg conversion error: ${error.message}`);
            reject(error);
        });

        ffmpeg.on('close', (code) => {
            if (code === 0 && existsSync(pcmPath)) {
                const stats = statSync(pcmPath);
                logger.info(`PCM conversion complete for ${videoId}: ${(stats.size / 1024 / 1024).toFixed(1)}MB`);
                resolve(pcmPath);
            } else {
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
    if (!videoId) {
        throw new Error(`Invalid YouTube URL: ${url}`);
    }

    // Download opus file
    const opusPath = await downloadAudio(url);

    // Convert to PCM (cached)
    const pcmPath = await convertToPcm(opusPath, videoId);

    // Return stream from PCM file
    logger.info(`Streaming PCM file: ${pcmPath}`);
    return createReadStream(pcmPath);
}

export function extractVideoId(url: string): string | null {
    // Handle various YouTube URL formats
    const patterns = [
        /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/v\/)([a-zA-Z0-9_-]{11})/,
        /^([a-zA-Z0-9_-]{11})$/, // Direct video ID
    ];

    for (const pattern of patterns) {
        const match = url.match(pattern);
        if (match) {
            return match[1];
        }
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

    if (cleared) {
        logger.info(`Cleared cache for: ${videoId}`);
    }
    return cleared;
}

/**
 * Clean up all cached files (both opus and PCM)
 */
export function clearAllCache(): void {
    // Clear opus cache
    for (const filePath of downloadedFiles) {
        try {
            if (existsSync(filePath)) {
                unlinkSync(filePath);
            }
        } catch (err) {
            // File may have been deleted by another process, ignore
        }
    }
    downloadedFiles.clear();

    // Clear PCM cache directory
    try {
        const pcmFiles = readdirSync(PCM_CACHE_DIR);
        for (const file of pcmFiles) {
            try {
                unlinkSync(path.join(PCM_CACHE_DIR, file));
            } catch (err) {
                // Ignore errors
            }
        }
    } catch (err) {
        // PCM cache dir may not exist
    }

    logger.info('Cleared all audio cache');
}

export default {
    getVideoInfo,
    getAudioStream,
    getAudioStreamReliable,
    getAudioStreamHybrid,
    downloadAudio,
    getFileStream,
    extractVideoId,
    clearCache,
    clearAllCache,
};
