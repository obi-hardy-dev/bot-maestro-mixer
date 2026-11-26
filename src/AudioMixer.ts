import { AudioPlayerStatus, createAudioPlayer, createAudioResource, StreamType, VoiceConnection } from '@discordjs/voice';
import { Readable, Transform, TransformCallback } from 'stream';
import { spawn, ChildProcess } from 'child_process';
import EventEmitter from 'events';
import { getAudioStreamReliable, isYouTubeUrl } from './utils/youtube';
import logger from './utils/logger';
import { FFMPEG_PATH } from './utils/ffmpeg';
import { isUploadUrl, soundLibrary } from './SoundLibrary';
import { createReadStream } from 'fs';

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

    // An uploaded file: stored as Opus, decoded by ffmpeg like any other non-PCM source
    if (isUploadUrl(url)) {
        const file = soundLibrary.resolve(url);
        if (!file)
            throw new Error(`Uploaded sound file is missing: ${url}`);
        return { stream: createReadStream(file), isPcm: false };
    }

    if (isYouTubeUrl(url)) {
        // Use yt-dlp to download first, convert to PCM, then stream from file
        // The stream is already raw PCM - no ffmpeg needed during playback!
        logger.info('Using yt-dlp download for YouTube URL');
        const stream = await getAudioStreamReliable(url);
        return { stream, isPcm: true };
    } else {
        // For direct audio URLs (mp3, wav, etc.), fetch directly
        // These still need ffmpeg to convert to PCM
        logger.info(`Fetching direct audio URL: ${url}`);
        const response = await fetch(url);
        logger.info(`Fetch response status: ${response.status}`);
        if (!response.ok || !response.body)
            throw new Error(`Failed to fetch audio stream: ${response.status}`);

        return { stream: Readable.fromWeb(response.body as any), isPcm: false };
    }
}

const MB = 1024 * 1024;

// Audio queued ahead of Discord's playback when the mixer starts. Every volume change
// and trigger waits behind this, so it's kept small; it only needs to cover timer jitter.
export const MIX_LEAD_MS = 200;

// Volume changes ramp linearly over this long to avoid audible clicks
const GAIN_RAMP_MS = 50;

export interface GainRamp {
    from: number;
    to: number;
}

/** Converts a 0-100 volume to a 0.0-1.0 gain, clamping out-of-range input. */
export const volumeToGain = (volume: number): number =>
    Math.max(0, Math.min(100, volume)) / 100;

// How long music (and effects marked to fade) take to fade in or out
export const FADE_MS = 1000;

/** Moves `current` toward `target` by at most the step allowed for `elapsedMs` (a full 0-1 swing takes `rampMs`). */
export const stepGain = (current: number, target: number, elapsedMs: number, rampMs = GAIN_RAMP_MS): number => {
    const maxStep = elapsedMs / rampMs;
    if (Math.abs(target - current) <= maxStep + 1e-9)
        return target;
    return current + Math.sign(target - current) * maxStep;
};

/** What happens once a fade out finishes. */
type FadeEnd = 'pause' | 'remove';

class AudioBuffer {
    public targetGain = 1;
    public currentGain = 1;
    // Fade level, multiplied with the volume gain; ramps over fadeMs rather than GAIN_RAMP_MS
    public fadeGain = 1;
    public fadeTarget = 1;
    public fadeMs = FADE_MS;
    public fadeEnd: FadeEnd | undefined;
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

        this.sourceStream.on('end', () => {
            logger.info(`Source stream ended for ${streamId}, buffer length: ${this.buffer.length}`);
            this.readyToFlush = true;
            this.isFull = false;
        });

        this.sourceStream.on('error', (error) => {
            logger.error(`Source stream error for ${streamId}: ${error.message}`);
        });

        this.sourceStream.on('close', () => {
            logger.debug(`Source stream closed for ${streamId}`);
        });
    }

    append(data: Buffer) {
        if (!this.sourceStream)
            return;
        this.buffer = Buffer.concat([this.buffer, data]);
        if (this.buffer.length + data.length > this.maxSize * 0.5 || this.dataSentInSec > this.timeProcessedInSec + 1) {
            this.isFull = true;
            this.sourceStream.pause();
        }
    }

    getChunk(size: number): Buffer | undefined {
        //console.log(`${size} :  ${this.buffer.length} / ${this.maxSize} | ${this.dataSentInSec} - ${this.timeProcessedInSec}`);
        if (this.isPaused)
            return undefined;
        const now = process.hrtime.bigint();

        // Log heartbeat every 60 seconds
        const currentMinute = Math.floor(this.dataSentInSec / 60);
        if (currentMinute > this.lastHeartbeat) {
            this.lastHeartbeat = currentMinute;
            const bufferKB = (this.buffer.length / 1024).toFixed(1);
            logger.info(`[${this.id}] Heartbeat: ${currentMinute}min played, buffer: ${bufferKB}KB, readyToFlush: ${this.readyToFlush}, done: ${this.done}, isFull: ${this.isFull}`);
        }

        // Warn if buffer is getting low (under 1MB and not flushing)
        if (this.buffer.length < MB && !this.readyToFlush && !this.done)
            logger.warn(`[${this.id}] Buffer underrun warning: only ${(this.buffer.length / 1024).toFixed(1)}KB remaining`);



        if (size > this.buffer.length)
            if (this.readyToFlush) {
                const flush = this.buffer.subarray(0, size);
                logger.debug(`Flushing buffer: ${this.buffer.length} bytes`);
                this.buffer = Buffer.alloc(0);
                this.done = true;
                return flush;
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
        if (this.isPaused === pause)
            return pause;
        logger.debug(`Pause: ${pause}`);
        if (pause) {
            this.lastProcessedTime = process.hrtime.bigint();
        } else {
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
    private pendingFrames = 0;
    private silenceInterval: NodeJS.Timeout | undefined;
    private silenceTimeout: number;
    private bytesPerSample = this.bitDepth / 8;
    private masterTargetGain = 1;
    private masterCurrentGain = 1;
    private pendingGains = new Map<string, number>();

    constructor() {
        super();
        this.buffers = new Map<string, AudioBuffer>();
        this.mixingInterval = 10; // milliseconds, adjust as needed
        this.silenceTimeout = 1000 * 60 * 5;
        this.interval = setInterval(() => {
            this.mixAndOutput();
        }, this.mixingInterval);
    }

    /**
     * Bytes of audio to produce for the time since the last call. The first call returns
     * MIX_LEAD_MS of audio; after that output keeps pace with the clock. Fractions of a frame
     * carry over so the lead doesn't slowly drain, and sizes stay whole stereo frames.
     */
    getBufferSize() {
        const now = process.hrtime.bigint();
        const elapsedMs = this.lastTimestamp ? Number(now - this.lastTimestamp) / 1e6 : MIX_LEAD_MS;
        this.lastTimestamp = now;

        this.pendingFrames += this.sampleRate * elapsedMs / 1000;
        const frames = Math.floor(this.pendingFrames);
        this.pendingFrames -= frames;
        return frames * this.channels * this.bytesPerSample;
    }

    mixAndOutput() {
        const bs = this.getBufferSize();
        const chunkMs = (bs / (this.channels * this.bytesPerSample)) / this.sampleRate * 1000;
        const pipes: Buffer[] = [];
        const gains: GainRamp[] = [];
        const fadesDone: [string, FadeEnd][] = [];
        for (const [key, buffer] of this.buffers) {
            const buf = buffer.getChunk(bs);
            if (!buf)
                continue;
            const from = buffer.currentGain * buffer.fadeGain;
            buffer.currentGain = stepGain(buffer.currentGain, buffer.targetGain, chunkMs);
            // A fade in waits for audio so it's heard; a fade out moves on regardless so it can't get stuck
            if (buf.length > 0 || buffer.fadeTarget < buffer.fadeGain)
                buffer.fadeGain = stepGain(buffer.fadeGain, buffer.fadeTarget, chunkMs, buffer.fadeMs);
            if (buf.length > 0) {
                pipes.push(buf);
                gains.push({ from, to: buffer.currentGain * buffer.fadeGain });
            }
            if (buffer.done)
                this.removeStream(key, true);
            else if (buffer.fadeEnd && buffer.fadeGain === buffer.fadeTarget)
                fadesDone.push([key, buffer.fadeEnd]);
        }
        for (const [key, end] of fadesDone)
            this.finishFade(key, end);

        const masterFrom = this.masterCurrentGain;
        this.masterCurrentGain = stepGain(masterFrom, this.masterTargetGain, chunkMs);

        if (pipes.length > 0) {

            if (this.silenceInterval) {
                clearTimeout(this.silenceInterval);
                this.silenceInterval = undefined;
                logger.debug('Silence timeout cleared');
            }
            const mix = this.mixChunk(pipes, gains, { from: masterFrom, to: this.masterCurrentGain });
            this.push(mix);
        } else {
            if (!this.silenceInterval) {
                logger.debug('Silence timeout started');
                this.silenceInterval = setTimeout(() => {
                    this.emit('silence-timeout');
                }, this.silenceTimeout);
            }
            this.push(Buffer.alloc(bs).fill(0));
        }
    }

    addStream(stream: Readable, identifier: string, fadeInMs = 0) {
        const buffer = new AudioBuffer(stream, MB * 10, identifier);
        // A new stream starts at its target volume rather than ramping up from 100%
        const gain = this.pendingGains.get(identifier) ?? 1;
        buffer.targetGain = buffer.currentGain = gain;
        if (fadeInMs > 0) {
            buffer.fadeGain = 0;
            buffer.fadeMs = fadeInMs;
        }
        this.buffers.set(identifier, buffer);

        // Only feed this buffer; a replacement stream with the same id gets its own
        stream.on('data', chunk => {
            if (this.buffers.get(identifier) === buffer)
                buffer.append(chunk);
        });
        stream.on('end', () => {
            logger.debug(`Stream ended: ${identifier}`);
        });
    }

    canAddStreams(): boolean {
        return this.buffers.size < 10;
    }

    /** Sets a stream's gain (0.0-1.0). Applies to a stream that hasn't started yet once it arrives. */
    setStreamGain(identifier: string, gain: number) {
        this.pendingGains.set(identifier, gain);
        const buffer = this.buffers.get(identifier);
        if (buffer)
            buffer.targetGain = gain;
    }

    clearStreamGain(identifier: string) {
        this.pendingGains.delete(identifier);
    }

    setMasterGain(gain: number) {
        this.masterTargetGain = gain;
    }

    /** Sets master gain with no ramp; used when a mixer is first created. */
    initMasterGain(gain: number) {
        this.masterTargetGain = this.masterCurrentGain = gain;
    }

    hasStream(name: string): boolean {
        return this.buffers.has(name);
    }

    /** Fades a stream out over `fadeMs`, then pauses or removes it. Paused streams act at once. */
    fadeOut(name: string, fadeMs: number, end: FadeEnd) {
        const buffer = this.buffers.get(name);
        if (!buffer)
            throw new Error('Unable to find stream.');
        if (fadeMs <= 0 || buffer.getPaused()) {
            this.finishFade(name, end);
            return;
        }
        buffer.fadeTarget = 0;
        buffer.fadeMs = fadeMs;
        buffer.fadeEnd = end;
    }

    private finishFade(name: string, end: FadeEnd) {
        const buffer = this.buffers.get(name);
        if (!buffer)
            return;
        buffer.fadeEnd = undefined;
        if (end === 'remove')
            this.removeStream(name);
        else
            buffer.setPause(true);
    }

    pauseStream(name: string, fadeMs = 0) {
        this.fadeOut(name, fadeMs, 'pause');
    }

    /** Resumes a stream; with `fadeMs` it fades back in, also cancelling a fade out in progress. */
    playStream(name: string, fadeMs = 0) {
        const buffer = this.buffers.get(name);
        if (!buffer)
            throw new Error('Unable to find stream.');
        buffer.fadeEnd = undefined;
        if (fadeMs > 0) {
            if (buffer.getPaused())
                buffer.fadeGain = 0;
            buffer.fadeMs = fadeMs;
        } else {
            buffer.fadeGain = 1;
        }
        buffer.fadeTarget = 1;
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
        for (const stream of this.buffers.values())
            stream.setPause(false);

        return true;
    }


    pauseAll(): boolean {
        for (const stream of this.buffers.values())
            stream.setPause(true);


        return false;
    }

    _transform(chunk: any, encoding: BufferEncoding, callback: TransformCallback): void {
        callback();
    }

    /**
     * Sums 16-bit PCM buffers. Each buffer's gain ramps linearly from `from` to `to`
     * across the chunk (per stereo frame, so both channels share a gain), then the
     * master gain is applied and the result is clamped. Gains default to 1.
     */
    mixChunk(pipes: Buffer[], gains?: GainRamp[], master: GainRamp = { from: 1, to: 1 }): Buffer {
        const maxSize = Math.max(...pipes.map(m => m.length));
        const mixedChunk = Buffer.alloc(maxSize);
        const frameBytes = this.channels * this.bytesPerSample;
        const totalFrames = Math.max(1, Math.floor(maxSize / frameBytes));
        for (let i = 0; i < maxSize - 1; i += 2) { // Iterate by 2 bytes for 16-bit samples
            const progress = Math.floor(i / frameBytes) / totalFrames;
            let sum = 0;
            for (let j = 0; j < pipes.length; j++) {
                const pipe = pipes[j];
                if (i + 1 >= pipe.length)
                    continue;
                const ramp = gains?.[j];
                const gain = ramp ? ramp.from + (ramp.to - ramp.from) * progress : 1;
                sum += pipe.readInt16LE(i) * gain;
            }
            const masterGain = master.from + (master.to - master.from) * progress;
            const mixedSample = Math.trunc(Math.max(-32768, Math.min(32767, sum * masterGain)));

            mixedChunk.writeInt16LE(mixedSample, i);
        }
        return mixedChunk;
    }

    destroy(error?: Error | undefined): this {
        clearInterval(this.interval);
        for (const [key, stream] of this.buffers) {
            stream.destroy();
            this.buffers.delete(key);
        }
        if (error)
            logger.error(`AudioMixingTransform error: ${error.message}`);
        super.destroy(error);
        return this;
    }
}

interface StreamInfo {
    url: string;
    loop: boolean;
    volume: number;
    fadeInMs: number;
}

class DynamicAudioMixer extends EventEmitter {
    private streams = new Map<string, StreamInfo>();
    private ffmpegProcesses = new Map<string, ChildProcess>();
    private mixer: AudioMixingTransform;
    constructor() {
        super();
        this.mixer = new AudioMixingTransform();
        this.mixer.on('silence-timeout', () => {
            this.emit('silence-timeout');
        });
        this.mixer.on('streamdelete', (id: string, ended: boolean) => {
            const stream = this.streams.get(id);

            logger.debug(`Stream deleted: ${id}`);
            this.killFfmpeg(id);
            this.streams.delete(id);
            if (ended && id.includes('track')) {
                this.mixer.clearStreamGain(id);
                this.emit('song-done', stream?.loop);
            } else if (ended && stream?.loop) {
                // Each repeat of a loop starts straight away; only the first play fades in
                this.addStream(stream.url, id, stream.loop, stream.volume);
            } else {
                this.mixer.clearStreamGain(id);
                // A one-shot stream finished on its own (not stopped by the user)
                if (ended)
                    this.emit('stream-ended', id);
            }

        });
        this.mixer.on('error', (error) => {
            logger.error(`Error in mixer: ${error.message}`);
        });
        this.mixer.on('close', () => {
            logger.debug('Mixer closed');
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
                logger.debug('Mixer idling');
            });
            player.on('error', (error) => {
                logger.error(`Audio player error: ${error.message}`);
            });
        }

        return this;
    }

    /** Stops a stream, fading it out first when `fadeMs` is given. */
    stopById(id: string, fadeMs = 0) {
        const info = this.streams.get(id);
        if (fadeMs > 0 && info && this.mixer.hasStream(id)) {
            // Stop it looping now; the fade's end removes it (and its ffmpeg) through streamdelete
            info.loop = false;
            this.mixer.fadeOut(id, fadeMs, 'remove');
            return;
        }
        this.removeStream(id);
    }

    pauseById(id: string, fadeMs = 0): boolean {
        this.mixer.pauseStream(id, fadeMs);
        return false;
    }

    playById(id: string, fadeMs = 0): boolean {
        this.mixer.playStream(id, fadeMs);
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

    /** Sets a stream's volume (0-100), immediately if it's playing. */
    setVolume(id: string, volume: number) {
        const info = this.streams.get(id);
        if (info)
            info.volume = volume;
        this.mixer.setStreamGain(id, volumeToGain(volume));
    }

    /** Sets the whole mix's volume (0-100). */
    setMasterVolume(volume: number, immediate = false) {
        if (immediate)
            this.mixer.initMasterGain(volumeToGain(volume));
        else
            this.mixer.setMasterGain(volumeToGain(volume));
    }

    addStream(url: string, id: string, loop: boolean = false, volume: number = 100, fadeInMs = 0) {
        if (!this.mixer.canAddStreams())
            throw new Error('Maximum number of streams reached');


        // Kill any existing ffmpeg process for this id before creating new one
        this.killFfmpeg(id);

        logger.info(`DynamicAudioMixer.addStream called - id: ${id}, url: ${url}, loop: ${loop}, volume: ${volume}`);

        // Replacing a stream with the same id (e.g. replaying a track, even mid fade-out): drop the old one first
        this.mixer.removeStream(id);

        // Store stream info early so retry logic works
        const info: StreamInfo = { url, loop, volume, fadeInMs };
        this.streams.set(id, info);
        this.mixer.setStreamGain(id, volumeToGain(volume));

        const setupStream = (stream: Readable, isPcm: boolean) => {
            // Stopped or replaced while it was loading (e.g. skipped quickly): don't start it
            if (this.streams.get(id) !== info) {
                logger.debug(`Discarding stream for ${id}; it was stopped while loading`);
                stream.destroy();
                return;
            }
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

                this.mixer.addStream(stream, id, info.fadeInMs);
                this.emit('stream-ready', id);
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
                    if (msg && !msg.includes('size=') && !msg.includes('time='))
                        logger.debug(`FFmpeg stderr for ${id}: ${msg}`);

                });

                // Handle EPIPE and other write errors on ffmpeg stdin
                ffmpeg.stdin.on('error', (error) => {
                    if (error.message.includes('EPIPE'))
                        logger.debug(`FFmpeg stdin closed for ${id} (EPIPE - normal during cleanup)`);
                    else
                        logger.error(`FFmpeg stdin error for ${id}: ${error.message}`);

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

                this.mixer.addStream(ffmpeg.stdout, id, info.fadeInMs);
                this.emit('stream-ready', id);
            }
        };

        // fetchAudioStream is always async now (downloads file first for YouTube)
        // Returns { stream, isPcm } to indicate if ffmpeg is needed
        fetchAudioStream(url)
            .then(result => setupStream(result.stream, result.isPcm))
            .catch((error) => {
                logger.error(`Failed to get audio stream for ${id}: ${error.message}`);
                if (this.streams.get(id) === info) {
                    this.streams.delete(id);
                    this.emit('stream-failed', id, error.message);
                }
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
        if (this.mixer.hasStream(id))
            this.mixer.removeStream(id);
        else
            // Still loading: forget it so setupStream discards it when it arrives
            this.streams.delete(id);
    }


    destroy() {
        // Kill all ffmpeg processes
        for (const [id] of this.ffmpegProcesses)
            this.killFfmpeg(id);

        this.mixer.destroy();
        this.streams = new Map<string, StreamInfo>();
    }

}

export default DynamicAudioMixer;


