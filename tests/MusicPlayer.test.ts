import { FADE_MS } from '../src/AudioMixer';
import MusicPlayer from '../src/MusicPlayer';
import { Track } from '../src/Track';

// Mock the youtube utils to avoid actual API calls
jest.mock('../src/utils/youtube', () => ({
    getVideoInfo: jest.fn().mockResolvedValue({ title: 'Test Video', videoId: 'test123', duration: 180 }),
    isYouTubeUrl: jest.fn().mockReturnValue(true),
}));

// Helper to create a Track object
function createTrack(url: string, name?: string): Track {
    return { url, name, trackName: name };
}

// Mock DynamicAudioMixer
const mockPlayer = {
    addStream: jest.fn(),
    removeStream: jest.fn(),
    stopById: jest.fn(),
    pauseById: jest.fn().mockReturnValue(false),
    playById: jest.fn().mockReturnValue(true),
};

describe('MusicPlayer', () => {
    let musicPlayer: MusicPlayer;

    beforeEach(() => {
        musicPlayer = new MusicPlayer('test-guild-id');
        musicPlayer.player = mockPlayer as any;
        jest.clearAllMocks();
    });

    describe('constructor', () => {
        it('should initialize with empty state', () => {
            const player = new MusicPlayer('guild-123');
            expect(player.guildId).toBe('guild-123');
            expect(player.tracks).toEqual([]);
            expect(player.currentTrack).toBe(-1);
            expect(player.length).toBe(0);
            expect(player.loop).toBe(false);
            expect(player.isPlaying).toBe(false);
        });
    });

    describe('add', () => {
        it('should add a track to the queue', () => {
            const track = createTrack('https://youtube.com/watch?v=test123', 'Test Track');
            musicPlayer.add(track);

            expect(musicPlayer.tracks.length).toBe(1);
            expect(musicPlayer.length).toBe(1);
            expect(musicPlayer.tracks[0]).toBe(track);
        });

        it('should increment length for each track added', () => {
            musicPlayer.add(createTrack('url1', 'Track 1'));
            musicPlayer.add(createTrack('url2', 'Track 2'));
            musicPlayer.add(createTrack('url3', 'Track 3'));

            expect(musicPlayer.length).toBe(3);
            expect(musicPlayer.tracks.length).toBe(3);
        });

        it('stores a YouTube Mix link as just the video', () => {
            musicPlayer.add(createTrack('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ&start_radio=1', 'Mix'));
            musicPlayer.addFromUrl('https://youtu.be/dQw4w9WgXcQ?si=share', 'Shared');

            expect(musicPlayer.tracks.map(t => t.url)).toEqual([
                'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
                'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
            ]);
        });
    });

    describe('next - empty queue handling', () => {
        it('should not crash when calling next() with empty track list', () => {
            // This was the bug: calling next() when tracks.length === 0 would crash
            expect(() => musicPlayer.next()).not.toThrow();
        });

        it('should set isPlaying to false when queue is empty', () => {
            musicPlayer.isPlaying = true;
            musicPlayer.next();

            expect(musicPlayer.isPlaying).toBe(false);
        });

        it('should clear playingId when queue is empty', () => {
            musicPlayer.playingId = 'some-track-id';
            musicPlayer.next();

            expect(musicPlayer.playingId).toBeUndefined();
        });

        it('should not call player.addStream when queue is empty', () => {
            musicPlayer.next();

            expect(mockPlayer.addStream).not.toHaveBeenCalled();
        });

        it('should play next track when tracks exist', () => {
            musicPlayer.add(createTrack('url1', 'Track 1'));
            musicPlayer.add(createTrack('url2', 'Track 2'));
            musicPlayer.currentTrack = 0;

            musicPlayer.next();

            expect(musicPlayer.currentTrack).toBe(1);
            expect(mockPlayer.addStream).toHaveBeenCalled();
        });

        it('should wrap around to first track when at end of queue', () => {
            musicPlayer.add(createTrack('url1', 'Track 1'));
            musicPlayer.add(createTrack('url2', 'Track 2'));
            musicPlayer.currentTrack = 1;

            musicPlayer.next();

            expect(musicPlayer.currentTrack).toBe(0);
        });

        it('restarts a looping track without a fade in when asked', () => {
            musicPlayer.add(createTrack('url1', 'Track 1'));
            musicPlayer.play(0);
            musicPlayer.play(undefined, false);
            expect(mockPlayer.addStream).toHaveBeenLastCalledWith('url1', 'trackurl1', false, 100, 0);
        });

        it('should fade out the previous track and fade in the next', () => {
            const track1 = createTrack('url1', 'Track 1');
            musicPlayer.add(track1);
            musicPlayer.add(createTrack('url2', 'Track 2'));
            musicPlayer.play(0);

            musicPlayer.next();

            expect(mockPlayer.addStream).toHaveBeenLastCalledWith('url2', 'trackurl2', false, 100, FADE_MS);

            expect(mockPlayer.stopById).toHaveBeenCalledWith(`track${track1.url}`, FADE_MS);
        });
    });

    describe('prev - empty queue handling', () => {
        it('should not crash when calling prev() with empty track list', () => {
            // This was the same bug as next(): calling prev() when tracks.length === 0 would crash
            expect(() => musicPlayer.prev()).not.toThrow();
        });

        it('should set isPlaying to false when queue is empty', () => {
            musicPlayer.isPlaying = true;
            musicPlayer.prev();

            expect(musicPlayer.isPlaying).toBe(false);
        });

        it('should clear playingId when queue is empty', () => {
            musicPlayer.playingId = 'some-track-id';
            musicPlayer.prev();

            expect(musicPlayer.playingId).toBeUndefined();
        });

        it('should not call player.addStream when queue is empty', () => {
            musicPlayer.prev();

            expect(mockPlayer.addStream).not.toHaveBeenCalled();
        });

        it('should play previous track when tracks exist', () => {
            musicPlayer.add(createTrack('url1', 'Track 1'));
            musicPlayer.add(createTrack('url2', 'Track 2'));
            musicPlayer.currentTrack = 1;

            musicPlayer.prev();

            expect(musicPlayer.currentTrack).toBe(0);
            expect(mockPlayer.addStream).toHaveBeenCalled();
        });

        it('should stay at first track when already at beginning', () => {
            musicPlayer.add(createTrack('url1', 'Track 1'));
            musicPlayer.add(createTrack('url2', 'Track 2'));
            musicPlayer.currentTrack = 0;

            musicPlayer.prev();

            expect(musicPlayer.currentTrack).toBe(0);
        });
    });

    describe('play', () => {
        it('should throw error when no player is available', () => {
            musicPlayer.player = undefined;
            expect(() => musicPlayer.play()).toThrow('Music Player | No player available');
        });

        it('should throw error for invalid track number', () => {
            musicPlayer.add(createTrack('url1', 'Track 1'));
            expect(() => musicPlayer.play(5)).toThrow('Music Player | Track number was not found.');
            expect(() => musicPlayer.play(-1)).toThrow('Music Player | Track number was not found.');
        });

        it('should throw error when track does not exist', () => {
            expect(() => musicPlayer.play(0)).toThrow('Music Player | No track found');
        });

        it('should play specified track', () => {
            const track = createTrack('url1', 'Track 1');
            musicPlayer.add(track);

            musicPlayer.play(0);

            expect(musicPlayer.currentTrack).toBe(0);
            expect(musicPlayer.isPlaying).toBe(true);
            expect(mockPlayer.addStream).toHaveBeenCalledWith(track.url, `track${track.url}`, false, 100, FADE_MS);
        });

        it('should remove previous stream when switching tracks', () => {
            musicPlayer.add(createTrack('url1', 'Track 1'));
            musicPlayer.add(createTrack('url2', 'Track 2'));
            musicPlayer.play(0);
            musicPlayer.playingId = 'trackurl1';

            musicPlayer.play(1);

            expect(mockPlayer.stopById).toHaveBeenCalledWith('trackurl1', FADE_MS);
        });
    });

    describe('playFromUrl - URL playback without queue', () => {
        it('should play directly from URL', () => {
            musicPlayer.playFromUrl('https://example.com/audio.mp3');

            expect(musicPlayer.playingId).toBe('urltrack');
            expect(musicPlayer.isPlaying).toBe(true);
            expect(mockPlayer.addStream).toHaveBeenCalledWith('https://example.com/audio.mp3', 'urltrack', false, 100, FADE_MS);
        });

        it('should throw error when no player is available', () => {
            musicPlayer.player = undefined;
            expect(() => musicPlayer.playFromUrl('url')).toThrow('Music Player | No player available');
        });

        it('should not add track to queue when playing from URL', () => {
            musicPlayer.playFromUrl('https://example.com/audio.mp3');

            expect(musicPlayer.tracks.length).toBe(0);
            expect(musicPlayer.length).toBe(0);
        });
    });

    describe('stop', () => {
        it('should stop playing and clear playingId', () => {
            musicPlayer.add(createTrack('url1', 'Track 1'));
            musicPlayer.play(0);
            musicPlayer.playingId = 'trackurl1';

            musicPlayer.stop();

            expect(mockPlayer.stopById).toHaveBeenCalledWith('trackurl1', FADE_MS);
            expect(musicPlayer.playingId).toBeUndefined();
        });

        it('should do nothing if nothing is playing', () => {
            musicPlayer.stop();
            expect(mockPlayer.stopById).not.toHaveBeenCalled();
        });
    });

    describe('togglePause', () => {
        it('should pause when playing', () => {
            musicPlayer.add(createTrack('url1', 'Track 1'));
            musicPlayer.play(0);
            musicPlayer.markReady('trackurl1');
            musicPlayer.isPlaying = true;

            const result = musicPlayer.togglePause();

            expect(result).toBe(false);
            expect(mockPlayer.pauseById).toHaveBeenCalled();
        });

        it('should play when paused', () => {
            musicPlayer.add(createTrack('url1', 'Track 1'));
            musicPlayer.play(0);
            musicPlayer.markReady('trackurl1');
            musicPlayer.isPlaying = false;

            const result = musicPlayer.togglePause();

            expect(result).toBe(true);
            expect(mockPlayer.playById).toHaveBeenCalled();
        });

        it('should throw error when no player exists', () => {
            musicPlayer.player = undefined;
            expect(() => musicPlayer.togglePause()).toThrow('Music Player | Unable to pause, no player created');
        });

        it('should throw error when no track is playing', () => {
            musicPlayer.playingId = undefined;
            expect(() => musicPlayer.togglePause()).toThrow('Music Player | No track currently playing');
        });
    });

    describe('clear', () => {
        it('should reset all state', () => {
            musicPlayer.add(createTrack('url1', 'Track 1'));
            musicPlayer.play(0);
            musicPlayer.loop = true;

            musicPlayer.clear();

            expect(musicPlayer.playingId).toBeUndefined();
            expect(musicPlayer.tracks).toEqual([]);
            expect(musicPlayer.currentTrack).toBe(-1);
            expect(musicPlayer.length).toBe(0);
            expect(musicPlayer.loop).toBe(false);
            expect(musicPlayer.isPlaying).toBe(false);
        });

        it('should stop the playing track', () => {
            musicPlayer.add(createTrack('url1', 'Track 1'));
            musicPlayer.play(0);

            musicPlayer.clear();

            expect(mockPlayer.stopById).toHaveBeenCalledWith('trackurl1', FADE_MS);
        });
    });

    describe('list', () => {
        it('should return formatted track list', () => {
            musicPlayer.add(createTrack('url1', 'Track 1'));
            musicPlayer.add(createTrack('url2', 'Track 2'));
            musicPlayer.currentTrack = 0;

            const list = musicPlayer.list();

            expect(list.length).toBe(2);
            expect(list[0]).toContain('1:');
            expect(list[0]).toContain('Playing');
            expect(list[1]).not.toContain('Playing');
        });

        it('should return empty array for empty queue', () => {
            expect(musicPlayer.list()).toEqual([]);
        });
    });

    describe('currentlyPlaying', () => {
        it('should return current track info', () => {
            const track = createTrack('url1', 'Track 1');
            musicPlayer.add(track);
            musicPlayer.currentTrack = 0;

            const result = musicPlayer.currentlyPlaying();

            expect(result).toContain('1:');
            expect(result).toContain(track.url);
        });

        it('should return message when no track is playing', () => {
            expect(musicPlayer.currentlyPlaying()).toBe('No currently playing track');
        });
    });

    describe('remove', () => {
        it('should remove track at specified index', () => {
            musicPlayer.add(createTrack('url1', 'Track 1'));
            musicPlayer.add(createTrack('url2', 'Track 2'));

            musicPlayer.remove(0);

            expect(musicPlayer.tracks.length).toBe(1);
            expect(musicPlayer.tracks[0].url).toBe('url2');
        });

        it('should remove current track when no index specified', () => {
            musicPlayer.add(createTrack('url1', 'Track 1'));
            musicPlayer.add(createTrack('url2', 'Track 2'));
            musicPlayer.currentTrack = 1;

            musicPlayer.remove();

            expect(musicPlayer.tracks.length).toBe(1);
            expect(musicPlayer.tracks[0].url).toBe('url1');
        });
    });
});
