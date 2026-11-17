import { Readable } from 'stream';
import { existsSync, unlinkSync, mkdirSync } from 'fs';
import path from 'path';
import {
    getVideoInfo,
    getAudioStream,
    getAudioStreamReliable,
    downloadAudio,
    extractVideoId,
    clearCache,
    clearAllCache,
    isYouTubeUrl,
} from '../src/utils/youtube';

// Test video - using a well-known, stable video that's unlikely to be removed
const TEST_VIDEO_ID = 'dQw4w9WgXcQ'; // Rick Astley - Never Gonna Give You Up
const TEST_VIDEO_URL = `https://www.youtube.com/watch?v=${TEST_VIDEO_ID}`;

// Cache directory path (matches youtube.ts)
const CACHE_DIR = path.join(process.cwd(), '.audio-cache');

// Ensure cache directory exists for tests
beforeAll(() => {
    if (!existsSync(CACHE_DIR)) {
        mkdirSync(CACHE_DIR, { recursive: true });
    }
});

// Note: We don't clean up cache in afterAll because the downloadedFiles Set
// may be out of sync with actual files due to individual clearCache calls.
// The cache files are small and will be reused in future test runs.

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

describe('YouTube Utility - getVideoInfo', () => {
    // These tests actually hit YouTube API, so they need longer timeout
    jest.setTimeout(30000);

    it('should fetch video info for a valid URL', async () => {
        const info = await getVideoInfo(TEST_VIDEO_URL);

        expect(info).toBeDefined();
        expect(info.videoId).toBe(TEST_VIDEO_ID);
        expect(info.title).toBeTruthy();
        expect(typeof info.title).toBe('string');
        expect(info.duration).toBeGreaterThan(0);
    });

    it('should fetch video info using short URL', async () => {
        const info = await getVideoInfo(`https://youtu.be/${TEST_VIDEO_ID}`);

        expect(info).toBeDefined();
        expect(info.videoId).toBe(TEST_VIDEO_ID);
        expect(info.title).toBeTruthy();
    });

    it('should throw error for invalid URL', async () => {
        await expect(getVideoInfo('https://google.com')).rejects.toThrow('Invalid YouTube URL');
    });

    it('should throw error for non-existent video', async () => {
        // Using a video ID that doesn't exist
        await expect(getVideoInfo('https://www.youtube.com/watch?v=xxxxxxxxxxx')).rejects.toThrow();
    });
});

describe('YouTube Utility - downloadAudio', () => {
    // Downloads take time
    jest.setTimeout(120000);

    it('should download audio and return file path', async () => {
        // Clear cache first to ensure fresh download
        clearCache(TEST_VIDEO_ID);

        const filePath = await downloadAudio(TEST_VIDEO_URL);

        expect(filePath).toBeDefined();
        expect(typeof filePath).toBe('string');
        expect(filePath).toContain(TEST_VIDEO_ID);
        expect(existsSync(filePath)).toBe(true);
    });

    it('should use cache on subsequent downloads', async () => {
        // First download (or use existing cache)
        const filePath1 = await downloadAudio(TEST_VIDEO_URL);

        // Second download should be instant (from cache)
        const startTime = Date.now();
        const filePath2 = await downloadAudio(TEST_VIDEO_URL);
        const elapsed = Date.now() - startTime;

        expect(filePath1).toBe(filePath2);
        // Cache hit should be nearly instant (< 100ms)
        expect(elapsed).toBeLessThan(100);
    });

    it('should throw error for invalid URL', async () => {
        await expect(downloadAudio('not a valid url')).rejects.toThrow('Invalid YouTube URL');
    });

    it('should throw error for non-existent video', async () => {
        await expect(downloadAudio('https://www.youtube.com/watch?v=xxxxxxxxxxx')).rejects.toThrow();
    });
});

describe('YouTube Utility - getAudioStreamReliable', () => {
    // This downloads first, so needs longer timeout
    jest.setTimeout(120000);

    it('should return a readable stream for a valid video', async () => {
        const stream = await getAudioStreamReliable(TEST_VIDEO_URL);

        expect(stream).toBeDefined();
        expect(stream).toBeInstanceOf(Readable);

        // Clean up
        stream.destroy();
    });

    it('should actually receive audio data from the stream', async () => {
        const stream = await getAudioStreamReliable(TEST_VIDEO_URL);

        let bytesReceived = 0;

        await new Promise<void>((resolve, reject) => {
            const timeout = setTimeout(() => {
                stream.destroy();
                resolve();
            }, 5000);

            stream.on('data', (chunk: Buffer) => {
                bytesReceived += chunk.length;
                if (bytesReceived > 10000) {
                    clearTimeout(timeout);
                    stream.destroy();
                    resolve();
                }
            });

            stream.on('error', (err) => {
                clearTimeout(timeout);
                reject(err);
            });
        });

        expect(bytesReceived).toBeGreaterThan(0);
    });

    it('should throw error for invalid URL', async () => {
        await expect(getAudioStreamReliable('not a valid url')).rejects.toThrow('Invalid YouTube URL');
    });
});

describe('YouTube Utility - getAudioStream (legacy)', () => {
    // Tests for backward compatibility
    jest.setTimeout(60000);

    it('should return a readable stream for a valid video', () => {
        const stream = getAudioStream(TEST_VIDEO_URL);

        expect(stream).toBeDefined();
        expect(stream).toBeInstanceOf(Readable);

        stream.destroy();
    });

    it('should throw error for invalid URL', () => {
        expect(() => getAudioStream('not a valid url')).toThrow('Invalid YouTube URL');
    });
});

describe('YouTube Utility - Cache Management', () => {
    // Note: These tests verify cache management functions work correctly.
    // In production, cache should only be cleared by explicit user command (/clearcache).
    // Tests use a separate test video to avoid interfering with cached videos from other tests.

    const CACHE_TEST_VIDEO_ID = 'L_jWHffIx5E'; // Short video for cache testing
    const CACHE_TEST_VIDEO_URL = `https://www.youtube.com/watch?v=${CACHE_TEST_VIDEO_ID}`;

    jest.setTimeout(120000);

    it('should return false when clearing non-existent cache', () => {
        const result = clearCache('nonexistentvideo');
        expect(result).toBe(false);
    });

    it('should clear cache for specific video when requested', async () => {
        // Download a test video specifically for cache testing
        const filePath = await downloadAudio(CACHE_TEST_VIDEO_URL);
        expect(existsSync(filePath)).toBe(true);

        // Clear cache for this specific video
        const result = clearCache(CACHE_TEST_VIDEO_ID);
        expect(result).toBe(true);
        expect(existsSync(filePath)).toBe(false);
    });

    it('should not throw when clearing all cache', () => {
        // Just verify clearAllCache doesn't throw (actual deletion tested above)
        expect(() => clearAllCache()).not.toThrow();
    });
});

describe('YouTube Utility - Integration', () => {
    jest.setTimeout(120000);

    it('should be able to get info and stream for the same video', async () => {
        const info = await getVideoInfo(TEST_VIDEO_URL);
        expect(info.title).toBeTruthy();
        expect(info.videoId).toBe(TEST_VIDEO_ID);

        const stream = await getAudioStreamReliable(TEST_VIDEO_URL);
        expect(stream).toBeInstanceOf(Readable);

        // Verify we can read from it
        let bytesReceived = 0;
        await new Promise<void>((resolve) => {
            const timeout = setTimeout(() => {
                stream.destroy();
                resolve();
            }, 5000);

            stream.on('data', (chunk: Buffer) => {
                bytesReceived += chunk.length;
                if (bytesReceived > 5000) {
                    clearTimeout(timeout);
                    stream.destroy();
                    resolve();
                }
            });

            stream.on('error', () => {
                clearTimeout(timeout);
                stream.destroy();
                resolve();
            });
        });

        expect(bytesReceived).toBeGreaterThan(0);
    });

    it('should work with various real YouTube videos', async () => {
        const testVideos = [
            'dQw4w9WgXcQ', // Rick Astley
            'jNQXAC9IVRw', // First YouTube video ever
        ];

        for (const videoId of testVideos) {
            const url = `https://www.youtube.com/watch?v=${videoId}`;

            const info = await getVideoInfo(url);
            expect(info.videoId).toBe(videoId);
            expect(info.title).toBeTruthy();

            // Download and verify file exists
            const filePath = await downloadAudio(url);
            expect(existsSync(filePath)).toBe(true);
        }
    });

    it('should handle long ambient audio (D&D soundscape use case)', async () => {
        // This test verifies that downloaded files can be streamed multiple times
        // which is the key benefit for D&D soundscapes

        // First, download the audio
        const filePath = await downloadAudio(TEST_VIDEO_URL);
        expect(existsSync(filePath)).toBe(true);

        // Stream from cache multiple times
        for (let i = 0; i < 3; i++) {
            const stream = await getAudioStreamReliable(TEST_VIDEO_URL);
            expect(stream).toBeInstanceOf(Readable);

            let bytesReceived = 0;
            await new Promise<void>((resolve) => {
                stream.on('data', (chunk: Buffer) => {
                    bytesReceived += chunk.length;
                    if (bytesReceived > 1000) {
                        stream.destroy();
                        resolve();
                    }
                });

                stream.on('end', () => resolve());
                stream.on('error', () => {
                    stream.destroy();
                    resolve();
                });
            });

            expect(bytesReceived).toBeGreaterThan(0);
        }
    });
});
