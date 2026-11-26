import { spawn } from 'child_process';
import { randomUUID } from 'crypto';
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'fs';
import path from 'path';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { FFMPEG_PATH } from './utils/ffmpeg';
import logger from './utils/logger';
import { paths } from './utils/paths';

/** Effect URLs for uploaded files look like `upload:<uuid>`. */
export const UPLOAD_PREFIX = 'upload:';

export const MAX_UPLOAD_MB = Number(process.env.MAX_UPLOAD_MB) || 100;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A problem with the uploaded file itself; the message is safe to show to the user. */
export class UploadError extends Error {
    constructor(message: string, readonly status = 400) {
        super(message);
    }
}

export const isUploadUrl = (url: string): boolean => url.startsWith(UPLOAD_PREFIX);

/** Passes bytes through, failing once more than `maxBytes` have gone by. */
const sizeLimit = (maxBytes: number) => {
    let seen = 0;
    return new Transform({
        transform(chunk: Buffer, _encoding, callback) {
            seen += chunk.length;
            if (seen > maxBytes)
                callback(new UploadError(`That file is too large (the limit is ${Math.round(maxBytes / 1024 / 1024)} MB)`, 413));
            else
                callback(null, chunk);
        },
    });
};

/**
 * Uploaded sound files. Anything ffmpeg can read (audio, or video with a sound track)
 * is converted once to Opus: small on disk and quick to start.
 */
export default class SoundLibrary {
    constructor(
        private readonly dir = paths.sounds,
        private readonly ffmpegPath = FFMPEG_PATH,
    ) {}

    /** Stores an upload and returns its effect URL (`upload:<uuid>`). */
    async save(input: Readable, maxBytes = MAX_UPLOAD_MB * 1024 * 1024): Promise<string> {
        mkdirSync(this.dir, { recursive: true });
        const id = randomUUID();
        const received = path.join(this.dir, `${id}.upload`);
        try {
            await pipeline(input, sizeLimit(maxBytes), createWriteStream(received));
            if (statSync(received).size === 0)
                throw new UploadError('That file is empty');
            await this.convert(received, this.pathFor(id));
            logger.info(`Saved uploaded sound ${id} (${(statSync(this.pathFor(id)).size / 1024).toFixed(0)} KB)`);
            return `${UPLOAD_PREFIX}${id}`;
        } catch (error) {
            if (error instanceof UploadError)
                throw error;
            logger.error(`Upload failed: ${error instanceof Error ? error.message : error}`);
            throw new UploadError('The upload didn\'t finish. Try again.');
        } finally {
            rmSync(received, { force: true });
        }
    }

    /** The stored file behind an upload URL, or undefined if it isn't one or is missing. */
    resolve(url: string): string | undefined {
        if (!isUploadUrl(url))
            return undefined;
        const id = url.slice(UPLOAD_PREFIX.length);
        if (!UUID.test(id))
            return undefined;
        const file = this.pathFor(id);
        return existsSync(file) ? file : undefined;
    }

    private pathFor(id: string): string {
        return path.join(this.dir, `${id}.ogg`);
    }

    /** First audio track to 48 kHz stereo Opus; written to .part and renamed when complete. */
    private convert(input: string, output: string): Promise<void> {
        const part = `${output}.part`;
        return new Promise((resolve, reject) => {
            const ffmpeg = spawn(this.ffmpegPath, [
                '-hide_banner', '-loglevel', 'error',
                '-i', input,
                '-map', '0:a:0', '-vn',
                '-c:a', 'libopus', '-b:a', '128k', '-ar', '48000', '-ac', '2',
                '-f', 'ogg', '-y', part,
            ]);
            let stderr = '';
            ffmpeg.stderr.on('data', data => {
                stderr += data.toString();
            });
            ffmpeg.on('error', error => {
                rmSync(part, { force: true });
                reject(error);
            });
            ffmpeg.on('close', code => {
                if (code === 0 && existsSync(part)) {
                    renameSync(part, output);
                    resolve();
                    return;
                }
                rmSync(part, { force: true });
                logger.warn(`ffmpeg couldn't convert upload: ${stderr.trim().split('\n').pop()}`);
                reject(new UploadError('Couldn\'t read that file as audio. Try mp3, wav, ogg, flac, m4a, or a video with sound.'));
            });
        });
    }
}

export const soundLibrary = new SoundLibrary();
