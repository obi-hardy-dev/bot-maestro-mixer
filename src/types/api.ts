import { Track } from '../Track';

// Music player state for API
export interface MusicPlayerState {
    tracks: Track[];
    currentTrack: number;
    isPlaying: boolean;
    loop: boolean;
    volume: number;
    /** The current track is being looked up on YouTube before it starts */
    finding?: boolean;
    /** The current track is downloading/converting; audio hasn't started yet */
    loading?: boolean;
    currentTrackInfo?: {
        name: string;
        url: string;
    };
}

// Sound effect for API
export interface SoundEffectState {
    name: string;
    url: string;
    loop: boolean;
    isPlaying: boolean;
    volume: number;
    fadeIn: boolean;
    fadeOut: boolean;
    /** Started, but its audio is still downloading/converting */
    loading?: boolean;
}

// Effect manager state for API
export interface EffectManagerState {
    effects: SoundEffectState[];
}

// Full guild state for API
export interface GuildState {
    guildId: string;
    connected: boolean;
    voiceChannelId?: string;
    voiceChannelName?: string;
    masterVolume: number;
    music: MusicPlayerState;
    effects: EffectManagerState;
}

// Projects and the active project's scenes
export interface ScenesState {
    activeProject: string;
    projects: string[];
    scenes: { name: string, savedAt: string }[];
}

// API request/response types
export interface ApiResponse<T = void> {
    success: boolean;
    data?: T;
    error?: string;
}

// WebSocket event types
export type WSEventType =
    | 'state-update'
    | 'track-change'
    | 'playback-status'
    | 'queue-update'
    | 'effect-started'
    | 'effect-stopped';

export interface WSEvent {
    type: WSEventType;
    guildId: string;
    data: unknown;
}
