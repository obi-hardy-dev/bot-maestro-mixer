import { AudioPlayerStatus, createAudioPlayer, createAudioResource, StreamType, VoiceConnection, } from '@discordjs/voice';
import { Readable, Transform, TransformCallback, } from 'stream';
import { spawn, ChildProcess } from 'child_process';
import EventEmitter from 'events';
import { getAudioStreamReliable, isYouTubeUrl } from './utils/youtube';
import logger from './utils/logger';
import { FFMPEG_PATH } from './utils/ffmpeg';

interface FetchResult {
    stream: Readable;
    isPcm: boolean;
}

/**
 * Fetches audio stream from URL.
 * For YouTube URLs: Downloads file first (cached), converts to PCM, then streams from local file.
 * For direct URLs: Fetches directly via HTTP (needs ffmpeg conversion).
 */
async function fetchAudioStream(url: string): Promise<FetchResult> {
    logger.info(`fetchAudioStream called with URL: ${url}`);
    logger.info(`Is YouTube URL: ${isYouTubeUrl(url)}`);

    if (isYouTubeUrl(url)) {
        // Use yt-dlp to download first, convert to PCM, then stream from file
        // The stream is already raw PCM - no ffmpeg needed during playback!
        logger.info(`Using yt-dlp download for YouTube URL`);
        const stream = await getAudioStreamReliable(url);
        return { stream, isPcm: true };
    } else {
        // For direct audio URLs (mp3, wav, etc.), fetch directly
        // These still need ffmpeg to convert to PCM
        logger.info(`Fetching direct audio URL: ${url}`);
        const response = await fetch(url);
        logger.info(`Fetch response status: ${response.status}`);
        if (!response.ok || !response.body) {
            throw new Error(`Failed to fetch audio stream: ${response.status}`);
        }
        return { stream: Readable.fromWeb(response.body as any), isPcm: false };
    }
}

const MB = 1024 * 1024;
class AudioBuffer {
    private buffer: Buffer;
    private maxSize: number;
    private isFull: boolean;
    private sourceStream: Readable | null;
    private readyToFlush: boolean;
    private isPaused: boolean;
    public done: boolean;
    private dataSentInSec: number;
    private lastProcessedTime: bigint | undefined;
    private timeProcessedInSec: number;
    private lastHeartbeat: number = 0;
    private id: string = 'unknown';

    constructor(sourceStream: Readable, maxSize: number = MB * 10, id?: string) {
        this.buffer = Buffer.alloc(0);
        this.maxSize = maxSize;
        this.isFull = false;
        this.isPaused = false;
        this.dataSentInSec = 0;
        this.timeProcessedInSec = 0;
        this.sourceStream = sourceStream;
        this.readyToFlush = false;
        this.done = false;
        this.id = id || 'unknown';
        const streamId = this.id;

        this.sourceStream.on("end", () => {
            logger.info(`Source stream ended for ${streamId}, buffer length: ${this.buffer.length}`);
            this.readyToFlush = true;
            this.isFull = false;
        });

        this.sourceStream.on("error", (error) => {
            logger.error(`Source stream error for ${streamId}: ${error.message}`);
        });

        this.sourceStream.on("close", () => {
            logger.debug(`Source stream closed for ${streamId}`);
        });
    }

    append(data: Buffer) {
        if (!this.sourceStream) return;
        this.buffer = Buffer.concat([this.buffer, data]);
        if (this.buffer.length + data.length > this.maxSize * 0.5 || this.dataSentInSec > this.timeProcessedInSec + 1) {
            this.isFull = true;
            this.sourceStream.pause();
        }
    }

    getChunk(size: number): Buffer | undefined {
        //console.log(`${size} :  ${this.buffer.length} / ${this.maxSize} | ${this.dataSentInSec} - ${this.timeProcessedInSec}`);
        if (this.isPaused) return undefined;
        const now = process.hrtime.bigint();

        // Log heartbeat every 60 seconds
        const currentMinute = Math.floor(this.dataSentInSec / 60);
        if (currentMinute > this.lastHeartbeat) {
            this.lastHeartbeat = currentMinute;
            const bufferKB = (this.buffer.length / 1024).toFixed(1);
            logger.info(`[${this.id}] Heartbeat: ${currentMinute}min played, buffer: ${bufferKB}KB, readyToFlush: ${this.readyToFlush}, done: ${this.done}, isFull: ${this.isFull}`);
        }

        // Warn if buffer is getting low (under 1MB and not flushing)
        if (this.buffer.length < MB && !this.readyToFlush && !this.done) {
            logger.warn(`[${this.id}] Buffer underrun warning: only ${(this.buffer.length / 1024).toFixed(1)}KB remaining`);
        }


        if (size > this.buffer.length) {
            if (this.readyToFlush) {
                const flush = this.buffer.subarray(0, size);
                logger.debug(`Flushing buffer: ${this.buffer.length} bytes`);
                this.buffer = Buffer.alloc(0);
                this.done = true;
                return flush;
            }

        }

        const chunk = this.buffer.subarray(0, size);
        this.buffer = this.buffer.subarray(size);
        if (this.isFull && (this.buffer.length <= this.maxSize * 0.5 && this.dataSentInSec < this.timeProcessedInSec + .5)) { // 50% threshold
            this.isFull = false;
            this.sourceStream?.resume();
        }

        this.dataSentInSec += (chunk.length / (2 * 2)) / 48000;
        if (this.lastProcessedTime) {
            const timeElapsed = (now - this.lastProcessedTime);
            this.timeProcessedInSec += Number(timeElapsed) / 1_000_000_000;
        }

        this.lastProcessedTime = now;
        return chunk;
    }

    setPause(pause: boolean): boolean {
        if (this.isPaused === pause) return pause;
        logger.debug(`Pause: ${pause}`);
        if (pause) {
            this.lastProcessedTime = process.hrtime.bigint();
        }
        else {
            const now = process.hrtime.bigint();
            if (this.lastProcessedTime)
                logger.debug(`Pause length: ${this.getTimeElapsedInSec(this.lastProcessedTime, now)}s`);
            this.sourceStream?.resume();
            this.lastProcessedTime = now;
        }
        return this.isPaused = pause;
    }

    getTimeElapsedInSec(then: bigint, now: bigint): number {
        const timeElapsed = (now - then);
        return Number(timeElapsed) / 1_000_000_000;
    }

    getPaused() {
        return this.isPaused;
    }

    destroy() {
        this.setPause(true);
        this.buffer = Buffer.alloc(0);

        this.done = true;
        this.readyToFlush = false;
        this.sourceStream = null;
        this.lastProcessedTime = undefined;
    }
}

export class AudioMixingTransform extends Transform {
    private buffers: Map<string, AudioBuffer>;
    private mixingInterval: number;
    public isActive = false;
    private lastTimestamp: bigint | undefined;
    private interval: NodeJS.Timeout;
    private sampleRate = 48000;
    private bitDepth = 16;
    private channels = 2;
    private initialDurationMs = 500;
    private silenceInterval: NodeJS.Timeout | undefined;
    private silenceTimeout: number;
    private bytesPerSample = this.bitDepth / 8;

    constructor() {
        super();
        this.buffers = new Map<string, AudioBuffer>();
        this.mixingInterval = 10; // milliseconds, adjust as needed
        this.silenceTimeout = 1000 * 60 * 5
        this.interval = setInterval(() => {
            this.mixAndOutput();
        }, this.mixingInterval);
    }

    getBufferSize() {
        const now = process.hrtime.bigint();
        if (!this.lastTimestamp) {
            this.lastTimestamp = now;
            return this.sampleRate * this.channels * this.bytesPerSample * (this.initialDurationMs / 1000);
        }
        const elapsedTime = Number(now - this.lastTimestamp) / 1e6; // Convert to milliseconds

        this.lastTimestamp = now;

        const samples = this.sampleRate * elapsedTime / 1000;
        let bufferSize = samples * this.channels * this.bytesPerSample;
        bufferSize = bufferSize - (bufferSize % 2);
        return bufferSize;
    }

    mixAndOutput() {
        const bs = this.getBufferSize()
        const pipes: Buffer[] = [];
        for (const [key, buffer] of this.buffers) {
            const buf = buffer.getChunk(bs);
            if (!buf) continue;
            if (buf.length > 0)
                pipes.push(buf);
            if (buffer.done)
                this.removeStream(key, true);

        }


        if (pipes.length > 0) {

            if (this.silenceInterval) {
                clearTimeout(this.silenceInterval);
                this.silenceInterval = undefined;
                logger.debug("Silence timeout cleared");
            }
            const mix = this.mixChunk(pipes);
            this.push(mix);
        }
        else {
            if (!this.silenceInterval) {
                logger.debug("Silence timeout started");
                this.silenceInterval = setTimeout(() => {
                    this.emit("silence-timeout");
                }, this.silenceTimeout);
            }
            this.push(Buffer.alloc(bs).fill(0))
        }
    }

    addStream(stream: Readable, identifier: string) {
        this.buffers.set(identifier, new AudioBuffer(stream, MB * 10, identifier));

        stream.on('data', chunk => {
            if (this.buffers.has(identifier)) {
                this.buffers.get(identifier)?.append(chunk);
            }
        });
        stream.on('end', () => {
            logger.debug(`Stream ended: ${identifier}`);
        });
    }

    canAddStreams(): boolean {
        return this.buffers.size < 10;
    }

    pauseStream(name: string) {
        const buffer = this.buffers.get(name);
        if (!buffer) throw new Error("Unable to find stream.")
        buffer.setPause(true);
        this.lastTimestamp = undefined;
    }

    playStream(name: string) {
        const buffer = this.buffers.get(name);
        if (!buffer) throw new Error("Unable to find stream.")
        buffer.setPause(false);
    }

    removeStream(name: string, ended = false) {
        logger.debug(`Removing stream from mixer: ${name}`);
        const buffer = this.buffers.get(name);
        if (buffer) {
            buffer.destroy();
            this.buffers.delete(name);
            this.emit('streamdelete', name, ended);
        }
    }

    playAll(): boolean {
        for (const [key, stream] of this.buffers) {
            stream.setPause(false);
        }
        return true;
    }


    pauseAll(): boolean {
        for (const [key, stream] of this.buffers) {
            stream.setPause(true);
        }

        return false;
    }

    _transform(chunk: any, encoding: BufferEncoding, callback: TransformCallback): void {
        callback();
    }

    mixChunk(pipes: Buffer[]): Buffer {
        const maxSize = Math.max(...pipes.map(m => m.length));
        const mixedChunk = Buffer.alloc(maxSize);
        for (let i = 0; i < maxSize - 1; i += 2) { // Iterate by 2 bytes for 16-bit samples
            let sum = 0;
            for (let j = 0; j < pipes.length; j++) {
                const pipe = pipes[j];
                if (i + 1 < pipe.length) {
                    const sample = pipe.readInt16LE(i);
                    sum += sample;
                }
            }
            let mixedSample = sum; // Ensure floating-point division
            mixedSample = Math.trunc(Math.max(-32768, Math.min(32767, mixedSample))); // Clamping and rounding

            mixedChunk.writeInt16LE(mixedSample, i);
        }
        return mixedChunk;
    }

    destroy(error?: Error | undefined): this {
        clearInterval(this.interval)
        for (const [key, stream] of this.buffers) {
            stream.destroy();
            this.buffers.delete(key);
        }
        if (error) logger.error(`AudioMixingTransform error: ${error.message}`);
        super.destroy(error);
        return this;
    }
}

class DynamicAudioMixer extends EventEmitter {
    private streams = new Map<string, { url: string, loop: boolean }>();
    private ffmpegProcesses = new Map<string, ChildProcess>();
    private mixer: AudioMixingTransform;
    constructor() {
        super();
        this.mixer = new AudioMixingTransform();
        this.mixer.on("silence-timeout", () => {
            this.emit("silence-timeout");
        });
        this.mixer.on("streamdelete", (id: string, ended: boolean) => {
            const stream = this.streams.get(id);

            logger.debug(`Stream deleted: ${id}`);
            this.killFfmpeg(id);
            this.streams.delete(id);
            if (ended && id.includes("track")) this.emit('song-done', stream?.loop);
            else if (ended && stream?.loop) {
                this.addStream(stream!.url, id, stream?.loop);
            }
        });
        this.mixer.on('error', (error) => {
            logger.error(`Error in mixer: ${error.message}`);
        });
        this.mixer.on('close', () => {
            logger.debug("Mixer closed");
        });
    }

    private killFfmpeg(id: string): void {
        const ffmpeg = this.ffmpegProcesses.get(id);
        if (ffmpeg) {
            ffmpeg.kill('SIGTERM');
            this.ffmpegProcesses.delete(id);
            logger.debug(`Killed ffmpeg process for: ${id}`);
        }
    }

    connect(voiceConnection: VoiceConnection): DynamicAudioMixer {
        if (voiceConnection) {
            const player = createAudioPlayer();
            const resource = createAudioResource(this.mixer, { inputType: StreamType.Raw });
            player.play(resource);
            voiceConnection.subscribe(player);
            voiceConnection.on('error', (error) => {
                logger.error(`Voice connection error: ${error.message}`);
            });
            player.on(AudioPlayerStatus.Idle, () => {
                logger.debug("Mixer idling");
            });
            player.on('error', (error) => {
                logger.error(`Audio player error: ${error.message}`);
            });
        }

        return this;
    }

    stopById(id: string) {
        this.removeStream(id);
    }
    pauseById(id: string): boolean {
        this.mixer.pauseStream(id);
        return false;
    }

    playById(id: string): boolean {
        this.mixer.playStream(id);
        return true;
    }

    play(): boolean {
        this.mixer.playAll();
        return true;
    }

    pause(): boolean {
        this.mixer.pauseAll();
        return true;
    }

    addStream(url: string, id: string, loop: boolean = false) {
        if (!this.mixer.canAddStreams()) {
            throw new Error('Maximum number of streams reached');
        }

        // Kill any existing ffmpeg process for this id before creating new one
        this.killFfmpeg(id);

        logger.info(`DynamicAudioMixer.addStream called - id: ${id}, url: ${url}, loop: ${loop}`);

        // Store stream info early so retry logic works
        this.streams.set(id, { url: url, loop: loop });

        const setupStream = (stream: Readable, isPcm: boolean) => {
            logger.info(`Setting up stream for ${id}, stream readable: ${stream.readable}, isPcm: ${isPcm}`);

            if (isPcm) {
                // Stream is already raw PCM - pipe directly to mixer (no ffmpeg needed!)
                logger.info(`Direct PCM streaming for ${id} - no ffmpeg process needed`);

                stream.on('error', (error) => {
                    logger.error(`Stream error for ${id}: ${error.message}`);
                });

                stream.on('close', () => {
                    logger.debug(`Stream closed: ${id}`);
                });

                this.mixer.addStream(stream, id);
            } else {
                // Non-PCM stream - need ffmpeg to convert
                const ffmpeg = spawn(FFMPEG_PATH, [
                    '-i', 'pipe:0',
                    '-f', 's16le',
                    '-ar', '48000',
                    '-ac', '2',
                    'pipe:1',
                ]);

                // Track the ffmpeg process for cleanup
                this.ffmpegProcesses.set(id, ffmpeg);

                ffmpeg.on('error', (error) => {
                    logger.error(`FFmpeg error for ${id}: ${error.message}`);
                });

                ffmpeg.on('exit', (code, signal) => {
                    logger.info(`FFmpeg exited for ${id} with code ${code}, signal ${signal}`);
                    this.ffmpegProcesses.delete(id);
                    // Unpipe stream to prevent EPIPE errors
                    stream.unpipe(ffmpeg.stdin);
                });

                // Log ffmpeg stderr for debugging
                ffmpeg.stderr.on('data', (data) => {
                    const msg = data.toString().trim();
                    if (msg && !msg.includes('size=') && !msg.includes('time=')) {
                        logger.debug(`FFmpeg stderr for ${id}: ${msg}`);
                    }
                });

                // Handle EPIPE and other write errors on ffmpeg stdin
                ffmpeg.stdin.on('error', (error) => {
                    if (error.message.includes('EPIPE')) {
                        logger.debug(`FFmpeg stdin closed for ${id} (EPIPE - normal during cleanup)`);
                    } else {
                        logger.error(`FFmpeg stdin error for ${id}: ${error.message}`);
                    }
                    // Unpipe to stop sending data
                    stream.unpipe(ffmpeg.stdin);
                });

                stream.pipe(ffmpeg.stdin);

                stream.on('error', (error) => {
                    logger.error(`Stream error for ${id}: ${error.message}`);
                    stream.unpipe(ffmpeg.stdin);
                });

                stream.on('close', () => {
                    logger.debug(`Stream closed: ${id}`);
                });

                // Handle errors on ffmpeg stdout (the output we're reading from)
                ffmpeg.stdout.on('error', (error) => {
                    logger.error(`FFmpeg stdout error for ${id}: ${error.message}`);
                });

                this.mixer.addStream(ffmpeg.stdout, id);
            }
        };

        // fetchAudioStream is always async now (downloads file first for YouTube)
        // Returns { stream, isPcm } to indicate if ffmpeg is needed
        fetchAudioStream(url)
            .then(result => setupStream(result.stream, result.isPcm))
            .catch((error) => {
                logger.error(`Failed to get audio stream for ${id}: ${error.message}`);
                this.streams.delete(id);
            });
    }

    removeStream(id: string) {
        //set loop to false so it can be removed
        const s = this.streams.get(id);
        if (s) {
            s.loop = false;
            this.streams.set(id, s);
        }
        logger.debug(`Removing stream: ${id}`);
        this.killFfmpeg(id);
        this.mixer.removeStream(id);
    }


    destroy() {
        // Kill all ffmpeg processes
        for (const [id] of this.ffmpegProcesses) {
            this.killFfmpeg(id);
        }
        this.mixer.destroy();
        this.streams = new Map<string, { url: string, loop: boolean }>();
    }

}

export default DynamicAudioMixer;


