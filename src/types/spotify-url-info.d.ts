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

    interface SpotifyUrlInfoApi {
        getPreview(url: string, options?: object): Promise<SpotifyPreview>;
        getData(url: string, options?: object): Promise<SpotifyData>;
        getTracks(url: string, options?: object): Promise<SpotifyData[]>;
    }

    function spotifyUrlInfo(fetch: typeof globalThis.fetch): SpotifyUrlInfoApi;

    export default spotifyUrlInfo;
}
