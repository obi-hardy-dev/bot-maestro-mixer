import { isSpotifyUrl, extractSpotifyTrackId } from '../src/utils/spotify';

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
