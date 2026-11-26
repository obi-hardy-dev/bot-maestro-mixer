import MusicPlayer, { TrackLookup } from '../src/MusicPlayer';
import DynamicAudioMixer from '../src/AudioMixer';
import SoundEffectManager from '../src/SoundEffectManager';
import { importFromUrl, importKind, spotifyTrack } from '../src/utils/playlist';
import { getSpotifyTrackInfo, listYouTubeEntries } from '../src/utils/spotify';

const mockGetTracks = jest.fn();
const mockGetData = jest.fn();
// playlist.ts sets this up on import, before the mocks above are initialised; look them up per call
jest.mock('spotify-url-info', () => () => ({
    getTracks: (url: string) => mockGetTracks(url),
    getData: (url: string) => mockGetData(url),
}));
jest.mock('../src/utils/spotify', () => ({
    getSpotifyTrackInfo: jest.fn(),
    listYouTubeEntries: jest.fn(),
    searchYouTube: jest.fn(),
}));
jest.mock('../src/utils/youtube', () => ({
    getVideoInfo: jest.fn().mockResolvedValue({ title: 'Looked up' }),
    isYouTubeUrl: jest.fn().mockReturnValue(true),
    prefetchAudio: jest.fn().mockResolvedValue(undefined),
}));

describe('importKind', () => {
    it.each([
        ['https://open.spotify.com/playlist/37i9dQZF1DX4UtSsGT1Sbe', 'spotify-playlist'],
        ['https://open.spotify.com/intl-de/album/4aawyAB9vmqN3uQ7FjRGTy?si=x', 'spotify-album'],
        ['https://open.spotify.com/track/6OmhkSOpvYBokMKQxpIGx2', 'spotify-track'],
        ['https://www.youtube.com/playlist?list=PLabc_123-x', 'youtube-playlist'],
        ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLabc', undefined],
        ['https://example.com/song.mp3', undefined],
    ])('%s -> %s', (url, kind) => {
        expect(importKind(url)).toBe(kind);
    });
});

describe('importFromUrl', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('reads a Spotify playlist as tracks to find on YouTube, skipping episodes and local files', async () => {
        mockGetTracks.mockResolvedValue([
            { name: 'Take On Me', artist: 'a-ha', uri: 'spotify:track:AAA' },
            { name: 'Some Podcast', artist: 'Host', uri: 'spotify:episode:BBB' },
            { name: 'Under Pressure', artist: 'Queen, David Bowie', uri: 'spotify:track:CCC' },
            { name: 'My File', uri: 'spotify:local:xyz' },
        ]);
        mockGetData.mockResolvedValue({ name: 'All Out 80s' });

        const result = await importFromUrl('https://open.spotify.com/playlist/37i9dQZF1DX4UtSsGT1Sbe');

        expect(result.title).toBe('All Out 80s');
        expect(result.tracks).toEqual([
            { url: 'https://open.spotify.com/track/AAA', name: 'a-ha - Take On Me', trackName: 'a-ha - Take On Me', search: 'a-ha - Take On Me' },
            { url: 'https://open.spotify.com/track/CCC', name: 'Queen - Under Pressure', trackName: 'Queen - Under Pressure', search: 'Queen - Under Pressure' },
        ]);
    });

    it('explains a Spotify link it cannot read', async () => {
        mockGetTracks.mockRejectedValue(new Error('404'));
        mockGetData.mockRejectedValue(new Error('404'));
        await expect(importFromUrl('https://open.spotify.com/playlist/private')).rejects.toThrow('Is the playlist public?');
    });

    it('reads a single Spotify track', async () => {
        jest.mocked(getSpotifyTrackInfo).mockResolvedValue({ title: 'Take On Me', artist: 'a-ha', spotifyUrl: 'x' });
        const { tracks } = await importFromUrl('https://open.spotify.com/track/AAA');
        expect(tracks).toEqual([expect.objectContaining({ search: 'a-ha - Take On Me' })]);
    });

    it('reads a YouTube playlist as ready-to-play tracks', async () => {
        jest.mocked(listYouTubeEntries).mockResolvedValue([
            { videoId: 'v1', title: 'One', url: 'https://www.youtube.com/watch?v=v1' },
            { videoId: 'v2', title: 'Two', url: 'https://www.youtube.com/watch?v=v2' },
        ]);
        const { tracks } = await importFromUrl('https://www.youtube.com/playlist?list=PLx');
        expect(tracks).toEqual([
            { url: 'https://www.youtube.com/watch?v=v1', name: 'One', trackName: 'One' },
            { url: 'https://www.youtube.com/watch?v=v2', name: 'Two', trackName: 'Two' },
        ]);
    });

    it('refuses links that are not playlists', async () => {
        await expect(importFromUrl('https://example.com/a.mp3')).rejects.toThrow('isn\'t a Spotify playlist');
    });
});

describe('MusicPlayer with tracks found on the go', () => {
    let player: MusicPlayer;
    let mixer: { addStream: jest.Mock, stopById: jest.Mock, removeStream: jest.Mock, setVolume: jest.Mock };
    let searches: Map<string, (url: string | null) => void>;
    let lookup: { find: jest.Mock, prefetch: jest.Mock };
    const flush = () => new Promise(resolve => setImmediate(resolve));
    const answer = async (search: string, url: string | null) => {
        searches.get(search)!(url);
        await flush();
    };
    const named = (artist: string, title: string, id: string) =>
        spotifyTrack(artist, title, `https://open.spotify.com/track/${id}`);
    const yt = (id: string) => `https://www.youtube.com/watch?v=${id}`;

    beforeEach(() => {
        searches = new Map();
        lookup = {
            find: jest.fn((search: string) => new Promise<string | null>(resolve => searches.set(search, resolve))),
            prefetch: jest.fn(),
        };
        mixer = { addStream: jest.fn(), stopById: jest.fn(), removeStream: jest.fn(), setVolume: jest.fn() };
        player = new MusicPlayer('guild');
        player.lookup = lookup as TrackLookup;
        player.player = mixer as unknown as DynamicAudioMixer;
    });

    it('finds a track on YouTube before playing it', async () => {
        player.addTracks([named('a-ha', 'Take On Me', 'A')]);
        player.play(0);

        expect(lookup.find).toHaveBeenCalledWith('a-ha - Take On Me');
        expect(mixer.addStream).not.toHaveBeenCalled();
        expect(player.getState()).toMatchObject({ isPlaying: true, finding: true });

        await answer('a-ha - Take On Me', yt('aha'));

        expect(mixer.addStream).toHaveBeenCalledWith(yt('aha'), `track${yt('aha')}`, false, 100, expect.any(Number));
        expect(player.tracks[0]).toMatchObject({ url: yt('aha'), trackName: 'a-ha - Take On Me' });
        expect(player.tracks[0].search).toBeUndefined();
        expect(player.getState().finding).toBe(false);
    });

    it('does not start a track found after the user stopped', async () => {
        player.addTracks([named('a-ha', 'Take On Me', 'A')]);
        player.play(0);
        player.stop();
        await answer('a-ha - Take On Me', yt('aha'));
        expect(mixer.addStream).not.toHaveBeenCalled();
        expect(player.isPlaying).toBe(false);
    });

    it('skips a track with no match and plays the next one', async () => {
        player.addTracks([named('Nobody', 'Unfindable', 'A'), { url: yt('b'), name: 'B' }]);
        player.play(0);
        await answer('Nobody - Unfindable', null);

        expect(player.tracks[0].unavailable).toBe(true);
        expect(player.currentTrack).toBe(1);
        expect(mixer.addStream).toHaveBeenCalledWith(yt('b'), `track${yt('b')}`, false, 100, expect.any(Number));
    });

    it('moving on skips tracks already known to be missing, and stops if none are left', () => {
        player.addTracks([{ url: yt('a'), name: 'A' }, { ...named('X', 'Gone', 'G'), unavailable: true }, { url: yt('c'), name: 'C' }]);
        player.play(0);
        player.next();
        expect(player.currentTrack).toBe(2);

        player.tracks.forEach(t => t.unavailable = true);
        player.next();
        expect(player.isPlaying).toBe(false);
    });

    it('choosing a missing track searches again', () => {
        player.addTracks([{ ...named('X', 'Gone', 'G'), unavailable: true }]);
        player.play(0);
        expect(lookup.find).toHaveBeenCalledWith('X - Gone');
        expect(player.tracks[0].unavailable).toBeUndefined();
    });

    it('gets the next track ready while one plays, sharing the search with a later play', async () => {
        player.addTracks([{ url: yt('a'), name: 'A' }, named('Queen', 'Under Pressure', 'Q')]);
        player.play(0);

        expect(lookup.find).toHaveBeenCalledTimes(1);
        await answer('Queen - Under Pressure', yt('queen'));
        expect(lookup.prefetch).toHaveBeenCalledWith(yt('queen'));

        // Already matched: playing it needs no second search
        player.next();
        expect(lookup.find).toHaveBeenCalledTimes(1);
        expect(mixer.addStream).toHaveBeenLastCalledWith(yt('queen'), `track${yt('queen')}`, false, 100, expect.any(Number));
    });

    it('play/pause while a track is being found cancels it', async () => {
        player.addTracks([named('a-ha', 'Take On Me', 'A')]);
        player.play(0);
        player.togglePlay();
        expect(player.isPlaying).toBe(false);
        await answer('a-ha - Take On Me', yt('aha'));
        expect(mixer.addStream).not.toHaveBeenCalled();
    });
});

describe('loading state for long downloads', () => {
    const mixer = () => ({ addStream: jest.fn(), stopById: jest.fn(), removeStream: jest.fn(), setVolume: jest.fn(), pauseById: jest.fn() });

    it('music shows loading until its audio is ready', () => {
        const player = new MusicPlayer('guild');
        player.lookup = { find: jest.fn(), prefetch: jest.fn() };
        player.player = mixer() as unknown as DynamicAudioMixer;
        player.addTracks([{ url: 'https://www.youtube.com/watch?v=long', name: 'Long mix' }]);

        player.play(0);
        expect(player.getState()).toMatchObject({ isPlaying: true, loading: true });
        player.markReady('trackhttps://www.youtube.com/watch?v=other');
        expect(player.loading).toBe(true);
        player.markReady('trackhttps://www.youtube.com/watch?v=long');
        expect(player.getState().loading).toBe(false);
    });

    it('pausing while loading cancels instead of failing', () => {
        const player = new MusicPlayer('guild');
        player.lookup = { find: jest.fn(), prefetch: jest.fn() };
        const m = mixer();
        player.player = m as unknown as DynamicAudioMixer;
        player.addTracks([{ url: 'https://www.youtube.com/watch?v=long', name: 'Long mix' }]);
        player.play(0);

        expect(player.togglePause()).toBe(false);
        expect(m.pauseById).not.toHaveBeenCalled();
        expect(player.getState()).toMatchObject({ isPlaying: false, loading: false });
    });

    it('a track that fails to load stops rather than spinning forever', () => {
        const player = new MusicPlayer('guild');
        player.lookup = { find: jest.fn(), prefetch: jest.fn() };
        player.player = mixer() as unknown as DynamicAudioMixer;
        player.addTracks([{ url: 'https://www.youtube.com/watch?v=gone', name: 'Gone' }]);
        player.play(0);

        player.markFailed('trackhttps://www.youtube.com/watch?v=gone');
        expect(player.getState()).toMatchObject({ isPlaying: false, loading: false });
    });

    it('effects show loading until ready, and stop if they fail', () => {
        const effects = new SoundEffectManager('guild');
        effects.player = mixer() as unknown as DynamicAudioMixer;
        effects.add('https://www.youtube.com/watch?v=rain', 'rain', true);
        effects.add('https://www.youtube.com/watch?v=wind', 'wind', true);

        effects.play('rain');
        effects.play('wind');
        expect(effects.getState().effects.map(e => e.loading)).toEqual([true, true]);

        effects.markReady('rain');
        effects.markFailed('wind');
        expect(effects.getState().effects).toEqual([
            expect.objectContaining({ name: 'rain', isPlaying: true, loading: false }),
            expect.objectContaining({ name: 'wind', isPlaying: false, loading: false }),
        ]);
    });
});
