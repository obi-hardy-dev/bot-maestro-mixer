import { cleanYouTubeUrl, extractVideoId, isYouTubeUrl } from '../src/utils/youtube';

describe('YouTube Utility - extractVideoId', () => {
    describe('valid URL formats', () => {
        it('should extract video ID from standard watch URL', () => {
            expect(extractVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
        });

        it('should extract video ID from watch URL with additional parameters', () => {
            expect(extractVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=120')).toBe('dQw4w9WgXcQ');
            expect(extractVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLtest')).toBe('dQw4w9WgXcQ');
        });

        it('should extract video ID from short youtu.be URL', () => {
            expect(extractVideoId('https://youtu.be/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
        });

        it('should extract video ID from youtu.be URL with timestamp', () => {
            expect(extractVideoId('https://youtu.be/dQw4w9WgXcQ?t=30')).toBe('dQw4w9WgXcQ');
        });

        it('should extract video ID from embed URL', () => {
            expect(extractVideoId('https://www.youtube.com/embed/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
        });

        it('should extract video ID from /v/ URL format', () => {
            expect(extractVideoId('https://www.youtube.com/v/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
        });

        it('should extract video ID when given just the ID', () => {
            expect(extractVideoId('dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
        });

        it('should handle video IDs with special characters (underscore, hyphen)', () => {
            expect(extractVideoId('https://www.youtube.com/watch?v=abc_def-123')).toBe('abc_def-123');
            expect(extractVideoId('abc_def-123')).toBe('abc_def-123');
        });

        it('should handle HTTP URLs (without https)', () => {
            expect(extractVideoId('http://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
        });

        it('should handle URLs without www', () => {
            expect(extractVideoId('https://youtube.com/watch?v=dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
        });
    });

    describe('invalid URL formats', () => {
        it('should return null for invalid URLs', () => {
            expect(extractVideoId('https://google.com')).toBeNull();
            expect(extractVideoId('not a url')).toBeNull();
            expect(extractVideoId('')).toBeNull();
        });

        it('should return null for YouTube URLs without video ID', () => {
            expect(extractVideoId('https://www.youtube.com/')).toBeNull();
            expect(extractVideoId('https://www.youtube.com/channel/test')).toBeNull();
        });

        it('should return null for video IDs that are too short', () => {
            expect(extractVideoId('https://www.youtube.com/watch?v=short')).toBeNull();
            expect(extractVideoId('tooshort')).toBeNull();
        });

        it('should extract first 11 chars from longer IDs in URL (yt-dlp validates)', () => {
            // The regex extracts exactly 11 characters; yt-dlp will validate if it's real
            expect(extractVideoId('https://www.youtube.com/watch?v=waytoolongvideoid')).toBe('waytoolongv');
        });
    });
});

describe('YouTube Utility - isYouTubeUrl', () => {
    it('should return true for valid YouTube URLs', () => {
        expect(isYouTubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(true);
        expect(isYouTubeUrl('https://youtu.be/dQw4w9WgXcQ')).toBe(true);
        expect(isYouTubeUrl('dQw4w9WgXcQ')).toBe(true);
    });

    it('should return false for non-YouTube URLs', () => {
        expect(isYouTubeUrl('https://google.com')).toBe(false);
        expect(isYouTubeUrl('https://example.com/video.mp3')).toBe(false);
        expect(isYouTubeUrl('')).toBe(false);
    });
});

describe('YouTube Utility - cleanYouTubeUrl', () => {
    const CLEAN = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';

    it('drops a Mix, share or playlist-position extras', () => {
        expect(cleanYouTubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ&start_radio=1')).toBe(CLEAN);
        expect(cleanYouTubeUrl('https://youtu.be/dQw4w9WgXcQ?si=abc123')).toBe(CLEAN);
        expect(cleanYouTubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLtest&index=3')).toBe(CLEAN);
    });

    it('leaves playlist pages and other links alone', () => {
        const playlist = 'https://www.youtube.com/playlist?list=PLabc_123-x';
        expect(cleanYouTubeUrl(playlist)).toBe(playlist);
        expect(cleanYouTubeUrl('https://open.spotify.com/track/abc')).toBe('https://open.spotify.com/track/abc');
        expect(cleanYouTubeUrl('https://example.com/song.mp3')).toBe('https://example.com/song.mp3');
    });
});
