import { spawn } from 'child_process';
import { randomUUID } from 'crypto';
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'fs';
import path from 'path';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { FFMPEG_PATH } from './utils/ffmpeg';
import logger from './utils/logger';
import { paths } from './utils/paths';

/** Effect URLs for uploaded files look like `upload:<guildId>/<uuid>`. */
export const UPLOAD_PREFIX = 'upload:';

export const MAX_UPLOAD_MB = Number(process.env.MAX_UPLOAD_MB) || 100;
/** Total converted size each server may keep. */
export const UPLOAD_QUOTA_MB = Number(process.env.UPLOAD_QUOTA_MB) || 1024;
/** Unused uploads younger than this are kept: the effect may not have been added yet. */
export const PRUNE_GRACE_MS = 10 * 60 * 1000;

const UPLOAD_URL = /^upload:(\d{5,25})\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const MB = 1024 * 1024;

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

    /**
     * Stores an upload for a server and returns its effect URL (`upload:<guildId>/<uuid>`).
     * Refused if the server's uploads would go over `quotaBytes`.
     */
    async save(guildId: string, input: Readable, maxBytes = MAX_UPLOAD_MB * MB, quotaBytes = UPLOAD_QUOTA_MB * MB): Promise<string> {
        if (!/^\d{5,25}$/.test(guildId))
            throw new UploadError('Unknown server');
        const quotaMessage = `This server has used its ${Math.round(quotaBytes / MB)} MB of uploads. Remove sounds you no longer use and try again.`;
        if (this.usage(guildId) >= quotaBytes) {
            input.resume();
            throw new UploadError(quotaMessage, 413);
        }

        const dir = path.join(this.dir, guildId);
        mkdirSync(dir, { recursive: true });
        const id = randomUUID();
        const received = path.join(dir, `${id}.upload`);
        const output = path.join(dir, `${id}.ogg`);
        try {
            await pipeline(input, sizeLimit(maxBytes), createWriteStream(received));
            if (statSync(received).size === 0)
                throw new UploadError('That file is empty');
            await this.convert(received, output);
            if (this.usage(guildId) > quotaBytes) {
                rmSync(output, { force: true });
                throw new UploadError(quotaMessage, 413);
            }
            logger.info(`Saved uploaded sound ${guildId}/${id} (${(statSync(output).size / 1024).toFixed(0)} KB)`);
            return `${UPLOAD_PREFIX}${guildId}/${id}`;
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
        const match = url.match(UPLOAD_URL);
        if (!match)
            return undefined;
        const file = path.join(this.dir, match[1], `${match[2]}.ogg`);
        return existsSync(file) ? file : undefined;
    }

    /** Whether an upload URL belongs to this server (so one server can't play another's files). */
    ownedBy(url: string, guildId: string): boolean {
        return url.match(UPLOAD_URL)?.[1] === guildId;
    }

    /** Bytes of uploads a server is keeping. */
    usage(guildId: string): number {
        return this.files(guildId).reduce((sum, f) => sum + f.size, 0);
    }

    /** Servers that have uploads. */
    guildIds(): string[] {
        if (!existsSync(this.dir))
            return [];
        return readdirSync(this.dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name);
    }

    /**
     * Deletes a server's uploads that nothing uses any more (not an effect, not in any scene).
     * Recent files are spared, in case their effect is still being added. Returns how many went.
     */
    prune(guildId: string, inUse: Set<string>, graceMs = PRUNE_GRACE_MS): number {
        let removed = 0;
        for (const { url, file, modified } of this.files(guildId)) {
            if (inUse.has(url) || Date.now() - modified < graceMs)
                continue;
            rmSync(file, { force: true });
            removed++;
        }
        if (removed)
            logger.info(`Removed ${removed} unused upload(s) for ${guildId}`);
        return removed;
    }

    /** Deletes one upload (e.g. a takedown request). Returns whether it existed. */
    remove(url: string): boolean {
        const file = this.resolve(url);
        if (!file)
            return false;
        rmSync(file, { force: true });
        logger.info(`Removed upload ${url}`);
        return true;
    }

    /** Deletes all of a server's uploads. Returns how many there were. */
    removeAll(guildId: string): number {
        const count = this.files(guildId).length;
        rmSync(path.join(this.dir, guildId), { recursive: true, force: true });
        logger.info(`Removed all ${count} upload(s) for ${guildId}`);
        return count;
    }

    private files(guildId: string): { url: string, file: string, size: number, modified: number }[] {
        const dir = path.join(this.dir, guildId);
        if (!/^\d{5,25}$/.test(guildId) || !existsSync(dir))
            return [];
        return readdirSync(dir)
            .filter(name => name.endsWith('.ogg'))
            .flatMap(name => {
                const file = path.join(dir, name);
                try {
                    const stats = statSync(file);
                    return [{ url: `${UPLOAD_PREFIX}${guildId}/${name.slice(0, -'.ogg'.length)}`, file, size: stats.size, modified: stats.mtimeMs }];
                } catch {
                    return [];
                }
            });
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
