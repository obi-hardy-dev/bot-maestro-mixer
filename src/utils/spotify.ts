import spotifyUrlInfo from 'spotify-url-info';
import { spawn } from 'child_process';
import path from 'path';
import logger from './logger';

// Initialize spotify-url-info with fetch
const { getData, getPreview } = spotifyUrlInfo(fetch);

export interface SpotifyTrackInfo {
    title: string;
    artist: string;
    album?: string;
    duration?: number;
    spotifyUrl: string;
}

export interface YouTubeSearchResult {
    videoId: string;
    title: string;
    url: string;
    duration?: number;
}

export interface SpotifyToYouTubeResult {
    spotifyTrack: SpotifyTrackInfo;
    youtubeResult: YouTubeSearchResult | null;
    searchQuery: string;
}

/**
 * Check if a URL is a Spotify URL
 */
export function isSpotifyUrl(url: string): boolean {
    return url.includes('spotify.com/track/') || url.includes('open.spotify.com/');
}

/**
 * Extract track ID from Spotify URL
 */
export function extractSpotifyTrackId(url: string): string | null {
    // Matches: https://open.spotify.com/track/TRACKID or spotify:track:TRACKID
    const patterns = [
        /spotify\.com\/track\/([a-zA-Z0-9]+)/,
        /spotify:track:([a-zA-Z0-9]+)/,
    ];

    for (const pattern of patterns) {
        const match = url.match(pattern);
        if (match) {
            return match[1];
        }
    }

    return null;
}

/**
 * Get track info from Spotify URL using spotify-url-info
 */
export async function getSpotifyTrackInfo(url: string): Promise<SpotifyTrackInfo> {
    if (!isSpotifyUrl(url)) {
        throw new Error('Invalid Spotify URL');
    }

    try {
        const preview = await getPreview(url);

        return {
            title: preview.title || 'Unknown Track',
            artist: preview.artist || 'Unknown Artist',
            spotifyUrl: url,
        };
    } catch (error) {
        logger.error(`Failed to get Spotify track info: ${error}`);
        throw new Error('Failed to get Spotify track info. The track may not exist or is not available.');
    }
}

/**
 * Search YouTube for a track using yt-dlp
 */
export async function searchYouTube(query: string, maxResults: number = 1): Promise<YouTubeSearchResult[]> {
    return new Promise((resolve, reject) => {
        const ytdlpPath = path.join(
            process.cwd(),
            'node_modules',
            'youtube-dl-exec',
            'bin',
            process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp'
        );

        // Use ytsearch to search YouTube
        const searchQuery = `ytsearch${maxResults}:${query}`;

        const ytdlp = spawn(ytdlpPath, [
            '--dump-json',
            '--no-download',
            '--no-warnings',
            '--flat-playlist',
            searchQuery
        ]);

        let stdout = '';
        let stderr = '';

        ytdlp.stdout.on('data', (data) => {
            stdout += data.toString();
        });

        ytdlp.stderr.on('data', (data) => {
            stderr += data.toString();
        });

        ytdlp.on('close', (code) => {
            if (code !== 0) {
                logger.error(`yt-dlp search failed: ${stderr}`);
                resolve([]); // Return empty array on failure
                return;
            }

            try {
                const results: YouTubeSearchResult[] = [];

                // Each line is a separate JSON object
                const lines = stdout.trim().split('\n').filter(line => line.trim());

                for (const line of lines) {
                    try {
                        const data = JSON.parse(line);
                        results.push({
                            videoId: data.id,
                            title: data.title,
                            url: `https://www.youtube.com/watch?v=${data.id}`,
                            duration: data.duration,
                        });
                    } catch (e) {
                        // Skip invalid JSON lines
                    }
                }

                resolve(results);
            } catch (error) {
                logger.error(`Failed to parse yt-dlp search results: ${error}`);
                resolve([]);
            }
        });

        ytdlp.on('error', (error) => {
            logger.error(`yt-dlp search process error: ${error.message}`);
            resolve([]);
        });
    });
}

/**
 * Convert a Spotify URL to a YouTube URL by searching for the track
 */
export async function spotifyToYouTube(spotifyUrl: string): Promise<SpotifyToYouTubeResult> {
    // Get Spotify track info
    const spotifyTrack = await getSpotifyTrackInfo(spotifyUrl);

    // Create search query: "Artist - Title"
    const searchQuery = `${spotifyTrack.artist} - ${spotifyTrack.title}`;

    logger.info(`Searching YouTube for: ${searchQuery}`);

    // Search YouTube
    const results = await searchYouTube(searchQuery, 1);

    return {
        spotifyTrack,
        youtubeResult: results.length > 0 ? results[0] : null,
        searchQuery,
    };
}

/**
 * Get multiple YouTube results for a Spotify track (for user selection)
 */
export async function spotifyToYouTubeMultiple(spotifyUrl: string, maxResults: number = 3): Promise<{
    spotifyTrack: SpotifyTrackInfo;
    youtubeResults: YouTubeSearchResult[];
    searchQuery: string;
}> {
    const spotifyTrack = await getSpotifyTrackInfo(spotifyUrl);
    const searchQuery = `${spotifyTrack.artist} - ${spotifyTrack.title}`;

    logger.info(`Searching YouTube for: ${searchQuery} (max ${maxResults} results)`);

    const youtubeResults = await searchYouTube(searchQuery, maxResults);

    return {
        spotifyTrack,
        youtubeResults,
        searchQuery,
    };
}

export default {
    isSpotifyUrl,
    extractSpotifyTrackId,
    getSpotifyTrackInfo,
    searchYouTube,
    spotifyToYouTube,
    spotifyToYouTubeMultiple,
};
