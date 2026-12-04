// Reading YouTube links. Kept apart from youtube.ts (downloads) so it has no side
// effects and tests that mock youtube.ts still get the real thing.

export function extractVideoId(url: string): string | null {
    // Handle various YouTube URL formats
    const patterns = [
        /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/v\/)([a-zA-Z0-9_-]{11})/,
        /^([a-zA-Z0-9_-]{11})$/, // Direct video ID
    ];

    for (const pattern of patterns) {
        const match = url.match(pattern);
        if (match)
            return match[1];
    }

    return null;
}

/**
 * A YouTube video link reduced to watch?v=<id>, dropping extras such as a Mix's
 * &list=...&start_radio=1 or a share link's &si=. Other links, including playlist
 * pages (youtube.com/playlist?list=...), are returned unchanged.
 */
export function cleanYouTubeUrl(url: string): string {
    const videoId = extractVideoId(url);
    return videoId ? `https://www.youtube.com/watch?v=${videoId}` : url;
}
