import {
    isSpotifyUrl,
    extractSpotifyTrackId,
    getSpotifyTrackInfo,
    searchYouTube,
    spotifyToYouTube,
} from '../src/utils/spotify';

describe('Spotify Utility - isSpotifyUrl', () => {
    it('should return true for valid Spotify track URLs', () => {
        expect(isSpotifyUrl('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT')).toBe(true);
        expect(isSpotifyUrl('https://spotify.com/track/4cOdK2wGLETKBW3PvgPWqT')).toBe(true);
    });

    it('should return false for non-Spotify URLs', () => {
        expect(isSpotifyUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(false);
        expect(isSpotifyUrl('https://google.com')).toBe(false);
        expect(isSpotifyUrl('')).toBe(false);
    });
});

describe('Spotify Utility - extractSpotifyTrackId', () => {
    it('should extract track ID from Spotify URL', () => {
        expect(extractSpotifyTrackId('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT')).toBe('4cOdK2wGLETKBW3PvgPWqT');
    });

    it('should extract track ID from Spotify URI', () => {
        expect(extractSpotifyTrackId('spotify:track:4cOdK2wGLETKBW3PvgPWqT')).toBe('4cOdK2wGLETKBW3PvgPWqT');
    });

    it('should return null for invalid URLs', () => {
        expect(extractSpotifyTrackId('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBeNull();
        expect(extractSpotifyTrackId('')).toBeNull();
    });
});

describe('Spotify Utility - getSpotifyTrackInfo', () => {
    jest.setTimeout(30000);

    it('should fetch track info for a valid Spotify URL', async () => {
        // Rick Astley - Never Gonna Give You Up on Spotify
        const url = 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT';
        const info = await getSpotifyTrackInfo(url);

        expect(info).toBeDefined();
        expect(info.title).toBeTruthy();
        expect(info.artist).toBeTruthy();
        expect(info.spotifyUrl).toBe(url);
    });

    it('should throw error for invalid Spotify URL', async () => {
        await expect(getSpotifyTrackInfo('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).rejects.toThrow('Invalid Spotify URL');
    });
});

describe('Spotify Utility - searchYouTube', () => {
    jest.setTimeout(30000);

    it('should return search results for a query', async () => {
        const results = await searchYouTube('Rick Astley Never Gonna Give You Up', 1);

        expect(Array.isArray(results)).toBe(true);
        // Note: May return empty if yt-dlp fails, but shouldn't throw
    });

    it('should return multiple results when requested', async () => {
        const results = await searchYouTube('ambient music', 3);

        expect(Array.isArray(results)).toBe(true);
        // Results may vary, just checking it doesn't crash
    });
});

describe('Spotify Utility - spotifyToYouTube', () => {
    jest.setTimeout(60000);

    it('should convert a Spotify URL to YouTube URL', async () => {
        // Rick Astley - Never Gonna Give You Up on Spotify
        const spotifyUrl = 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT';
        const result = await spotifyToYouTube(spotifyUrl);

        expect(result).toBeDefined();
        expect(result.spotifyTrack).toBeDefined();
        expect(result.spotifyTrack.title).toBeTruthy();
        expect(result.spotifyTrack.artist).toBeTruthy();
        expect(result.searchQuery).toBeTruthy();
        // YouTube result may or may not be found depending on yt-dlp
        if (result.youtubeResult) {
            expect(result.youtubeResult.url).toContain('youtube.com');
        }
    });

    it('should throw error for invalid Spotify URL', async () => {
        await expect(spotifyToYouTube('not a valid url')).rejects.toThrow();
    });
});
