import spotifyUrlInfo from 'spotify-url-info';
import { Track } from '../Track';
import { getSpotifyTrackInfo, listYouTubeEntries } from './spotify';

const { getData, getTracks } = spotifyUrlInfo(fetch);

// open.spotify.com/playlist/ID, /album/ID or /track/ID, with an optional /intl-xx/ prefix
const SPOTIFY_LINK = /open\.spotify\.com\/(?:intl-[a-z-]+\/)?(playlist|album|track)\/([A-Za-z0-9]+)/;
// Only a playlist page; a watch?v=...&list=... link is one video being played from a playlist
const YOUTUBE_PLAYLIST = /youtube\.com\/playlist\?(?:.*&)?list=[\w-]+/;

export type ImportKind = 'spotify-playlist' | 'spotify-album' | 'spotify-track' | 'youtube-playlist';

export interface ImportResult {
    title?: string;
    tracks: Track[];
}

/** What kind of import a link is, or undefined for an ordinary single-track link. */
export function importKind(url: string): ImportKind | undefined {
    const spotify = url.match(SPOTIFY_LINK);
    if (spotify)
        return `spotify-${spotify[1]}` as ImportKind;
    if (YOUTUBE_PLAYLIST.test(url))
        return 'youtube-playlist';
    return undefined;
}

/** A track known only by name: matched on YouTube when it's about to play. */
export function spotifyTrack(artist: string, title: string, spotifyUrl: string): Track {
    // Several artists come comma-separated; the first one searches best
    const label = `${artist.split(',')[0].trim()} - ${title}`;
    return { url: spotifyUrl, name: label, trackName: label, search: label };
}

/**
 * Reads the tracks behind a Spotify playlist, album or track, or a YouTube playlist.
 * Spotify only exposes the first 100 tracks of a playlist this way.
 */
export async function importFromUrl(url: string): Promise<ImportResult> {
    const kind = importKind(url);
    if (!kind)
        throw new Error('That isn\'t a Spotify playlist, album or track, or a YouTube playlist link');

    if (kind === 'spotify-track') {
        const info = await getSpotifyTrackInfo(url);
        return { tracks: [spotifyTrack(info.artist, info.title, url)] };
    }

    if (kind === 'youtube-playlist') {
        const entries = await listYouTubeEntries(url);
        if (entries.length === 0)
            throw new Error('Couldn\'t read that YouTube playlist. Is it public?');
        return { tracks: entries.map(e => ({ url: e.url, name: e.title, trackName: e.title })) };
    }

    const [items, data] = await Promise.all([
        getTracks(url).catch(() => {
            throw new Error('Couldn\'t read that Spotify link. Is the playlist public?');
        }),
        getData(url).catch(() => undefined),
    ]);
    const tracks = items
        // Skip podcast episodes and local files, which have no track id to link to
        .filter(item => item.uri?.startsWith('spotify:track:') && item.name)
        .map(item => spotifyTrack(item.artist ?? '', item.name, `https://open.spotify.com/track/${item.uri.split(':')[2]}`));
    if (tracks.length === 0)
        throw new Error('No playable tracks found at that Spotify link');
    return { title: data?.name, tracks };
}
