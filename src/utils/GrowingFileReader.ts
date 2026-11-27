import { EventEmitter } from 'events';
import { FileHandle, open } from 'fs/promises';
import { Readable } from 'stream';

/** A file that's still being written, e.g. a download in progress. */
export interface GrowingFile {
    /** Where the file is now (it may be renamed when finished). */
    readonly path: string;
    /** No more data will be added. */
    readonly finished: boolean;
    /** Writing failed; readers end with this error. */
    readonly error?: Error;
    /** Emits 'progress' when data is added, and when it finishes or fails. */
    readonly events: EventEmitter;
}

const CHUNK_BYTES = 64 * 1024;
/** Fallback check for new data, in case a progress event lands between a read and the wait. */
const POLL_MS = 250;

/**
 * Reads a file from the start while it's still being written, waiting for more data
 * at the end until the writer finishes. Any number of readers can follow one file,
 * each at its own pace, so a download runs at full speed while playback reads it.
 */
export class GrowingFileReader extends Readable {
    private handle?: FileHandle;
    private position = 0;
    private pumping = false;

    constructor(private readonly source: GrowingFile) {
        super({ highWaterMark: 4 * CHUNK_BYTES });
    }

    override _read(): void {
        if (!this.pumping)
            void this.pump();
    }

    override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
        const handle = this.handle;
        this.handle = undefined;
        if (handle)
            handle.close().catch(() => undefined).finally(() => callback(error));
        else
            callback(error);
    }

    private async pump(): Promise<void> {
        this.pumping = true;
        try {
            this.handle ??= await this.openSource();
            while (!this.destroyed) {
                // Checked before reading: once finished, an empty read really is the end
                const finished = this.source.finished;
                const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
                const { bytesRead } = await this.handle.read(buffer, 0, CHUNK_BYTES, this.position);
                if (this.destroyed)
                    return;
                if (bytesRead > 0) {
                    this.position += bytesRead;
                    if (!this.push(buffer.subarray(0, bytesRead)))
                        return; // _read is called again when the consumer wants more
                    continue;
                }
                if (this.source.error)
                    throw this.source.error;
                if (finished) {
                    this.push(null);
                    return;
                }
                await this.waitForProgress();
            }
        } catch (error) {
            this.destroy(error instanceof Error ? error : new Error(String(error)));
        } finally {
            this.pumping = false;
        }
    }

    /** Opens the file; if it was renamed (finished) in the meantime, opens it at its new path. */
    private async openSource(): Promise<FileHandle> {
        try {
            return await open(this.source.path, 'r');
        } catch (error) {
            if (this.source.finished)
                return open(this.source.path, 'r');
            throw error;
        }
    }

    private waitForProgress(): Promise<void> {
        return new Promise(resolve => {
            const done = () => {
                clearTimeout(timer);
                this.source.events.off('progress', done);
                resolve();
            };
            const timer = setTimeout(done, POLL_MS);
            this.source.events.on('progress', done);
        });
    }
}
