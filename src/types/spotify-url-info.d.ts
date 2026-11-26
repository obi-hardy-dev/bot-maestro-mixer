declare module 'spotify-url-info' {
    export interface SpotifyPreview {
        title: string;
        artist: string;
        track?: string;
        image?: string;
        audio?: string;
        link?: string;
        embed?: string;
        date?: string;
        description?: string;
    }

    export interface SpotifyData {
        type: string;
        name: string;
        uri: string;
        id: string;
        title?: string;
        artists?: Array<{ name: string }>;
        album?: { name: string };
        duration_ms?: number;
    }

    /** One entry of getTracks (read from the embed page) */
    export interface SpotifyTrackItem {
        name: string;
        /** Comma-separated artist names */
        artist?: string;
        uri: string;
        duration?: number;
        previewUrl?: string;
    }

    interface SpotifyUrlInfoApi {
        getPreview(url: string, options?: object): Promise<SpotifyPreview>;
        getData(url: string, options?: object): Promise<SpotifyData>;
        getTracks(url: string, options?: object): Promise<SpotifyTrackItem[]>;
    }

    function spotifyUrlInfo(fetch: typeof globalThis.fetch): SpotifyUrlInfoApi;

    export default spotifyUrlInfo;
}
