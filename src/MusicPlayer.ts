import DynamicAudioMixer, { FADE_MS } from './AudioMixer';
import { Track } from './Track';
import logger from './utils/logger';
import { getVideoInfo } from './utils/youtube';
import { MusicPlayerState } from './types/api';
import EventEmitter from 'events';
import { assertVolume, DEFAULT_VOLUME } from './utils/volume';

export enum MusicType {
    YouTube,
}

export class MusicPlayer extends EventEmitter {
    guildId: string;
    tracks: Track[];
    player: DynamicAudioMixer | undefined;
    isPlaying: boolean;
    currentTrack: number;
    playingId: string | undefined;
    loop: boolean;
    length: number;
    volume: number = DEFAULT_VOLUME;

    constructor(guildId: string) {
        super();
        this.guildId = guildId;
        this.tracks = [];
        this.currentTrack = -1;
        this.length = 0;
        this.loop = false;
        this.isPlaying = false;
    }

    /**
     * Get current state for API
     */
    getState(): MusicPlayerState {
        const currentTrackData = this.tracks[this.currentTrack];
        return {
            tracks: this.tracks.map(t => ({ ...t })),
            currentTrack: this.currentTrack,
            isPlaying: this.isPlaying,
            loop: this.loop,
            volume: this.volume,
            currentTrackInfo: currentTrackData ? {
                name: currentTrackData.trackName || currentTrackData.name || 'Unknown',
                url: currentTrackData.url,
            } : undefined,
        };
    }

    /**
     * Apply state from API (for loading soundscapes)
     */
    setState(state: Partial<MusicPlayerState>): void {
        if (state.tracks !== undefined) {
            this.tracks = state.tracks.map(t => ({ ...t }));
            this.length = this.tracks.length;
        }
        if (state.currentTrack !== undefined)
            this.currentTrack = state.currentTrack;

        if (state.loop !== undefined)
            this.loop = state.loop;

        if (state.volume !== undefined)
            this.setVolume(state.volume);

        this.emit('state-change', this.getState());
    }

    /** Sets the music volume (0-100); applies to the playing track and every later one. */
    setVolume(volume: number): void {
        this.volume = assertVolume(volume);
        if (this.playingId)
            this.player?.setVolume(this.playingId, this.volume);
        this.emit('state-change', this.getState());
    }

    /** Pauses or resumes the current track, or starts the playlist if nothing is loaded. */
    togglePlay(): void {
        if (this.playingId)
            this.togglePause();
        else
            this.play(Math.max(0, this.currentTrack));
    }

    /** Toggles looping of the current track; returns the new setting. */
    toggleLoop(): boolean {
        this.loop = !this.loop;
        this.emit('state-change', this.getState());
        return this.loop;
    }

    remove(trackNum?: number): void {
        if (trackNum === undefined)
            trackNum = this.currentTrack;
        this.tracks.splice(trackNum, 1);
        this.length = this.tracks.length;
        this.emit('queue-update', this.tracks);
    }

    private setInfoFromUrl(url: string, callback: (title: string) => void): void {
        getVideoInfo(url)
            .then(info => {
                callback(info.title);
            })
            .catch(err => {
                logger.error(`Error fetching video info: ${err instanceof Error ? err.message : err}`);
                callback('Unknown');
            });
    }

    add(track: Track): void {
        this.length++;

        if (!track.name && track.url)
            this.setInfoFromUrl(track.url, (title) => {
                track.trackName = title;
                this.emit('queue-update', this.tracks);
            });

        this.tracks.push(track);
        this.emit('queue-update', this.tracks);
    }

    addFromUrl(url: string, name?: string): void {
        const track: Track = {
            url: url,
            trackName: name || 'Loading...',
            name: name,
        };

        this.length++;

        if (!name)
            this.setInfoFromUrl(url, (title) => {
                track.trackName = title;
                this.emit('queue-update', this.tracks);
            });


        this.tracks.push(track);
        this.emit('queue-update', this.tracks);
    }

    currentlyPlaying(): string {
        const curTrack = this.tracks[this.currentTrack];
        if (!curTrack)
            return 'No currently playing track';

        return `${this.currentTrack + 1}: ${curTrack.trackName} - ${curTrack.url}`;
    }

    list(): string[] {
        return this.tracks
            .map((track: Track, i: number) => {
                return `${i + 1}: ${track.trackName} ${i === this.currentTrack ? 'Playing' : ''}`;
            });
    }

    togglePause(): boolean {
        if (!this.player)
            throw new Error('Music Player | Unable to pause, no player created');
        if (!this.playingId)
            throw new Error('Music Player | No track currently playing');
        if (this.isPlaying)
            this.isPlaying = this.player.pauseById(this.playingId, FADE_MS);
        else
            this.isPlaying = this.player.playById(this.playingId, FADE_MS);

        this.emit('playback-status', this.isPlaying);
        return this.isPlaying;
    }

    playFromUrl(url: string): void {
        if (!this.player)
            throw new Error('Music Player | No player available');
        this.fadeOutCurrent('urltrack');
        this.playingId = 'urltrack';
        this.player.addStream(url, 'urltrack', false, this.volume, FADE_MS);
        this.isPlaying = true;
        this.emit('track-change', { index: -1, url });
        this.emit('playback-status', true);
    }

    /** `fadeIn` is off only when a looping track restarts, so the repeat is seamless. */
    play(trackNum?: number, fadeIn = true): void {
        if (!this.player)
            throw new Error('Music Player | No player available');
        if (trackNum !== undefined && (trackNum < 0 || trackNum > this.length))
            throw new Error('Music Player | Track number was not found.');


        logger.debug(`Play called with trackNum: ${trackNum}`);
        if (trackNum !== undefined && trackNum >= 0)
            this.currentTrack = trackNum;

        if (this.currentTrack < 0)
            return this.prev();

        logger.debug(`Playing track: ${this.currentTrack}`);

        const track = this.tracks[this.currentTrack];
        if (!track)
            throw new Error('Music Player | No track found');
        const id = `track${track.url}`;
        this.fadeOutCurrent(id);
        this.player.addStream(track.url, id, false, this.volume, fadeIn ? FADE_MS : 0);
        this.playingId = id;
        this.isPlaying = true;
        this.emit('track-change', { index: this.currentTrack, track });
        this.emit('playback-status', true);
    }

    /**
     * Fades out whatever is playing before `nextId` starts. The same id (replaying a track)
     * is replaced straight away by addStream instead, since two streams can't share an id.
     */
    private fadeOutCurrent(nextId: string): void {
        if (this.playingId && this.playingId !== nextId)
            this.player?.stopById(this.playingId, FADE_MS);
    }

    stop() {
        if (this.playingId)
            this.player?.stopById(this.playingId, FADE_MS);
        this.playingId = undefined;
        this.isPlaying = false;
        this.emit('playback-status', false);
    }

    next(): void {
        logger.debug(`Next track from: ${this.currentTrack}`);
        this.currentTrack++;
        if (this.currentTrack >= this.tracks.length)
            this.currentTrack = 0;

        // Only play if there are tracks in the queue
        if (this.tracks.length > 0) {
            this.play(this.currentTrack);
        } else {
            this.stop();
            logger.debug('No more tracks to play');
        }
    }

    prev(): void {
        this.currentTrack--;
        if (this.currentTrack < 0)
            this.currentTrack = 0;


        // Only play if there are tracks in the queue
        if (this.tracks.length > 0) {
            this.play(this.currentTrack);
        } else {
            this.stop();
            logger.debug('No tracks to play');
        }
    }

    clear() {
        this.stop();
        this.tracks = [];
        this.currentTrack = -1;
        this.length = 0;
        this.loop = false;
        this.isPlaying = false;
        this.emit('state-change', this.getState());
    }

}

export default MusicPlayer;
