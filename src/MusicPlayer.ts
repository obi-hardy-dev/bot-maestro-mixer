import DynamicAudioMixer, { FADE_MS } from './AudioMixer';
import { Track } from './Track';
import logger from './utils/logger';
import { getVideoInfo, isYouTubeUrl, prefetchAudio } from './utils/youtube';
import { cleanYouTubeUrl } from './utils/youtubeUrl';
import { searchYouTube } from './utils/spotify';
import { MusicPlayerState } from './types/api';
import EventEmitter from 'events';
import { assertVolume, DEFAULT_VOLUME } from './utils/volume';

/** How tracks known only by name get matched, and how upcoming tracks get prepared. */
export interface TrackLookup {
    /** A YouTube URL for the search terms, or null if nothing matches */
    find(search: string): Promise<string | null>;
    /** Download and convert ahead of time so the track starts without a wait */
    prefetch(url: string): void;
}

const youtubeLookup: TrackLookup = {
    find: async search => (await searchYouTube(search, 1))[0]?.url ?? null,
    prefetch: url => {
        try {
            if (isYouTubeUrl(url))
                prefetchAudio(url).catch(error => logger.warn(`Prefetch failed for ${url}: ${error instanceof Error ? error.message : error}`));
        } catch (error) {
            logger.warn(`Prefetch failed for ${url}: ${error instanceof Error ? error.message : error}`);
        }
    },
};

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
    lookup: TrackLookup = youtubeLookup;
    /** The playing track's audio is still downloading/converting (long tracks can take a while) */
    loading = false;
    // Bumped by every play or stop, so a YouTube search that finishes late can tell it's stale
    private playRequest = 0;
    private lookups = new Map<Track, Promise<boolean>>();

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
            finding: this.isFinding(),
            loading: this.loading,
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
        if (this.isFinding())
            this.stop();
        else if (this.playingId)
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
        if (track.url)
            track.url = cleanYouTubeUrl(track.url);

        if (!track.name && track.url)
            this.setInfoFromUrl(track.url, (title) => {
                track.trackName = title;
                this.emit('queue-update', this.tracks);
            });

        this.tracks.push(track);
        this.emit('queue-update', this.tracks);
    }

    /** Adds several tracks at once (e.g. an imported playlist) with one queue update. */
    addTracks(tracks: Track[]): void {
        this.tracks.push(...tracks.map(t => ({ ...t })));
        this.length = this.tracks.length;
        this.emit('queue-update', this.tracks);
    }

    /** True while the current track is being looked up on YouTube before it can play. */
    isFinding(): boolean {
        return this.isPlaying && !this.playingId && Boolean(this.tracks[this.currentTrack]?.search);
    }

    /**
     * Matches a track known only by name on YouTube. Resolves to whether it can play;
     * concurrent calls for the same track share one search.
     */
    private resolveTrack(track: Track): Promise<boolean> {
        if (!track.search)
            return Promise.resolve(!track.unavailable);
        const pending = this.lookups.get(track);
        if (pending)
            return pending;
        const search = track.search;
        const lookup = this.lookup.find(search)
            .catch(() => null)
            .then(url => {
                this.lookups.delete(track);
                if (url) {
                    track.url = url;
                    delete track.search;
                    delete track.unavailable;
                } else {
                    logger.warn(`No YouTube match for "${search}"`);
                    track.unavailable = true;
                }
                this.emit('queue-update', this.tracks);
                return url !== null;
            });
        this.lookups.set(track, lookup);
        return lookup;
    }

    /** Gets the next track ready while this one plays: matched on YouTube, downloaded and converted. */
    private prepareNext(): void {
        const next = this.tracks[(this.currentTrack + 1) % this.tracks.length];
        if (!next || next.unavailable)
            return;
        void this.resolveTrack(next).then(found => {
            if (found)
                this.lookup.prefetch(next.url);
        });
    }

    addFromUrl(url: string, name?: string): void {
        url = cleanYouTubeUrl(url);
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
        // Nothing to pause yet while it's still loading: treat it as cancelling
        if (this.loading) {
            this.stop();
            return false;
        }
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
        this.playRequest++;
        this.fadeOutCurrent('urltrack');
        this.playingId = 'urltrack';
        this.player.addStream(url, 'urltrack', false, this.volume, FADE_MS);
        this.loading = true;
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
        const request = ++this.playRequest;

        // Known only by name (e.g. from Spotify): stop what's playing, find it on YouTube, then play it
        if (track.search || track.unavailable) {
            // Choosing a track that wasn't found tries the search again
            if (track.unavailable) {
                track.search ??= track.trackName ?? track.name;
                delete track.unavailable;
            }
            const index = this.currentTrack;
            this.fadeOutCurrent(undefined);
            this.playingId = undefined;
            this.isPlaying = true;
            this.emit('track-change', { index, track });
            this.emit('playback-status', true);
            void this.resolveTrack(track).then(found => {
                if (request !== this.playRequest || !this.player)
                    return;
                if (found) {
                    this.play(index, fadeIn);
                } else {
                    this.currentTrack = index;
                    this.next();
                }
            });
            return;
        }

        const id = `track${track.url}`;
        this.fadeOutCurrent(id);
        this.player.addStream(track.url, id, false, this.volume, fadeIn ? FADE_MS : 0);
        this.playingId = id;
        this.loading = true;
        this.isPlaying = true;
        this.emit('track-change', { index: this.currentTrack, track });
        this.emit('playback-status', true);
        this.prepareNext();
    }

    /**
     * Fades out whatever is playing before `nextId` starts. The same id (replaying a track)
     * is replaced straight away by addStream instead, since two streams can't share an id.
     */
    private fadeOutCurrent(nextId: string | undefined): void {
        if (this.playingId && this.playingId !== nextId)
            this.player?.stopById(this.playingId, FADE_MS);
    }

    /** The mixer has the audio for stream `id` and it's starting. */
    markReady(id: string): void {
        if (id !== this.playingId || !this.loading)
            return;
        this.loading = false;
        this.emit('state-change', this.getState());
    }

    /** Stream `id` couldn't be loaded (e.g. download failed): stop instead of spinning forever. */
    markFailed(id: string): void {
        if (id !== this.playingId)
            return;
        logger.warn(`Music Player | Track failed to load: ${id}`);
        this.loading = false;
        this.playingId = undefined;
        this.isPlaying = false;
        this.emit('playback-status', false);
    }

    stop() {
        this.playRequest++;
        this.loading = false;
        if (this.playingId)
            this.player?.stopById(this.playingId, FADE_MS);
        this.playingId = undefined;
        this.isPlaying = false;
        this.emit('playback-status', false);
    }

    /** Moves to the next track (wrapping), skipping tracks that weren't found on YouTube. */
    next(): void {
        logger.debug(`Next track from: ${this.currentTrack}`);
        const count = this.tracks.length;
        for (let step = 1; step <= count; step++) {
            const index = (this.currentTrack + step) % count;
            if (!this.tracks[index].unavailable) {
                this.play(index);
                return;
            }
        }
        this.stop();
        logger.debug('No more playable tracks');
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
