import { DiscordGatewayAdapterCreator, VoiceConnection, VoiceConnectionStatus, entersState, joinVoiceChannel } from '@discordjs/voice';
import { Guild, VoiceBasedChannel } from 'discord.js';
import { EventEmitter } from 'events';
import DynamicAudioMixer from './AudioMixer';
import MusicPlayer from './MusicPlayer';
import SoundEffectManager from './SoundEffectManager';
import logger from './utils/logger';
import { GuildState, WSEventType } from './types/api';
import { assertVolume, DEFAULT_VOLUME } from './utils/volume';
import SceneStore, { Scene } from './SceneStore';
import { soundLibrary } from './SoundLibrary';

export type Connection = {
    voiceConnection: VoiceConnection | undefined,
    guild: Guild,
    musicPlayer: MusicPlayer,
    effectPlayer: SoundEffectManager,
    mixer: DynamicAudioMixer | undefined;
    masterVolume: number;
};

/** How long to gather changes before sending one combined state update. */
export const STATE_CHANGE_DEBOUNCE_MS = 50;

// Player events that are also forwarded on their own, for UI cues like "now playing"
const NOTIFY_EVENTS: { music: WSEventType[], effects: WSEventType[] } = {
    music: ['track-change'],
    effects: ['effect-started', 'effect-stopped'],
};
const MUSIC_EVENTS = ['state-change', 'queue-update', 'playback-status', 'track-change'];
const EFFECT_EVENTS = ['state-change', 'effects-update', 'playback-status', 'effect-started', 'effect-stopped'];

/**
 * Owns each guild's players and voice connection.
 *
 * Events:
 * - `state-change (guildId)`: something in the guild changed. Bursts of changes
 *   are combined into one event; read the new state with getGuildState().
 * - `player-event (guildId, type, data)`: track changes and effect start/stop.
 */
class ConnectionManager extends EventEmitter {
    voiceConnections: Map<string, Connection>;
    readonly scenes: SceneStore;
    private pendingStateChanges = new Map<string, NodeJS.Timeout>();

    constructor(sceneStore: SceneStore = new SceneStore()) {
        super();
        this.voiceConnections = new Map<string, Connection>();
        this.scenes = sceneStore;
    }

    /** Queues one combined state-change event for the guild. */
    private notifyStateChange(guildId: string): void {
        if (this.pendingStateChanges.has(guildId))
            return;
        const timer = setTimeout(() => {
            this.pendingStateChanges.delete(guildId);
            this.emit('state-change', guildId);
        }, STATE_CHANGE_DEBOUNCE_MS);
        timer.unref();
        this.pendingStateChanges.set(guildId, timer);
    }

    private watchPlayers(guildId: string, musicPlayer: MusicPlayer, effectPlayer: SoundEffectManager): void {
        for (const event of MUSIC_EVENTS)
            musicPlayer.on(event, () => this.notifyStateChange(guildId));
        for (const event of EFFECT_EVENTS)
            effectPlayer.on(event, () => this.notifyStateChange(guildId));
        for (const type of NOTIFY_EVENTS.music)
            musicPlayer.on(type, (data) => this.emit('player-event', guildId, type, data));
        for (const type of NOTIFY_EVENTS.effects)
            effectPlayer.on(type, (data) => this.emit('player-event', guildId, type, data));
    }

    getGuild(guild: Guild) : Connection {
        let connection = this.voiceConnections.get(guild.id);
        if (!connection) {
            logger.debug(`Creating connection for guild: ${guild.id}`);
            connection = {
                guild: guild,
                musicPlayer: new MusicPlayer(guild.id),
                effectPlayer: new SoundEffectManager(guild.id),
                masterVolume: DEFAULT_VOLUME,
            } as Connection;

            this.watchPlayers(guild.id, connection.musicPlayer, connection.effectPlayer);
            this.voiceConnections.set(guild.id, connection);
        }
        return connection;
    }

    connect(guild: Guild, voiceChannel: VoiceBasedChannel) : Connection {
        let connection = this.voiceConnections.get(guild.id);
        if (!connection)
            connection = this.getGuild(guild);

        if (!connection?.voiceConnection) {
            logger.debug(`Creating voice connection for guild: ${guild.id}`);
            const voiceConnection = this.createConnection(voiceChannel);
            voiceConnection.on(VoiceConnectionStatus.Disconnected, async () => {
                try {
                    await Promise.race([
                        entersState(voiceConnection, VoiceConnectionStatus.Signalling, 5_000),
                        entersState(voiceConnection, VoiceConnectionStatus.Connecting, 5_000),
                    ]);
                    // Seems to be reconnecting to a new channel - ignore disconnect
                } catch {
                    // Seems to be a real disconnect which SHOULDN'T be recovered from
                    logger.info(`Disconnected from guild: ${guild.id}`);
                    this.disconnect(guild.id);
                }
            });
            connection.voiceConnection = voiceConnection;
            connection.mixer = new DynamicAudioMixer().connect(voiceConnection);
            connection.mixer.setMasterVolume(connection.masterVolume, true);
            connection.musicPlayer.player = connection.mixer;
            connection.effectPlayer.player = connection.mixer;
            connection.mixer.on('song-done', () => {
                if (connection?.musicPlayer.loop)
                    // A looping track restarts straight away, without a fade in
                    connection?.musicPlayer.play(undefined, false);
                else
                    connection?.musicPlayer.next();
            });
            connection.mixer.on('silence-timeout', () => {
                logger.info(`Silence timeout - disconnecting from guild: ${guild.id}`);
                this.disconnect(guild.id);
            });
            connection.mixer.on('stream-ended', (id: string) => {
                if (id.startsWith('effect'))
                    connection?.effectPlayer.markEnded(id.slice('effect'.length));
            });
            // Long downloads: the UI shows a spinner until the audio actually starts
            connection.mixer.on('stream-ready', (id: string) => {
                if (id.startsWith('effect'))
                    connection?.effectPlayer.markReady(id.slice('effect'.length));
                else
                    connection?.musicPlayer.markReady(id);
            });
            connection.mixer.on('stream-failed', (id: string) => {
                if (id.startsWith('effect'))
                    connection?.effectPlayer.markFailed(id.slice('effect'.length));
                else
                    connection?.musicPlayer.markFailed(id);
            });
            this.notifyStateChange(guild.id);
        }

        return connection;
    }

    disconnect(id: string) {
        const connection = this.voiceConnections.get(id);

        if (!connection)
            throw new Error('No connection to disconnect');

        // Nothing keeps playing once we leave, so clear the playing flags
        connection.musicPlayer.stop();
        connection.effectPlayer.stopAll();
        connection.mixer?.destroy();
        try {
            connection.voiceConnection?.destroy();
        } catch (error) {
            logger.error(`Error destroying voice connection: ${error instanceof Error ? error.message : error}`);
        }
        connection.voiceConnection = undefined;
        connection.mixer = undefined;
        connection.musicPlayer.player = undefined;
        connection.effectPlayer.player = undefined;
        this.notifyStateChange(id);
    }

    createConnection(voiceChannel: VoiceBasedChannel) : VoiceConnection {
        const connection = joinVoiceChannel({
            channelId: voiceChannel.id,
            guildId: voiceChannel.guild.id,
            adapterCreator: voiceChannel.guild.voiceAdapterCreator as DiscordGatewayAdapterCreator,
        });

        // Add new 'Disconnected' listener
        connection.on(VoiceConnectionStatus.Disconnected, async () => {
            try {
                await Promise.race([
                    entersState(connection!, VoiceConnectionStatus.Signalling, 5_000),
                    entersState(connection!, VoiceConnectionStatus.Connecting, 5_000),
                ]);
                // Connection is reconnecting
            } catch {
                // Connection has fully disconnected
                connection.destroy();
            }
        });
        return connection;
    }

    getConnection(id: string) : Connection {
        const connection = this.voiceConnections.get(id);

        if (!connection)
            throw new Error('No connection for server');

        return connection;
    }

    /**
     * Get the full state of a guild for API
     */
    getGuildState(guildId: string): GuildState | null {
        const connection = this.voiceConnections.get(guildId);
        if (!connection)
            return null;


        const voiceChannelId = connection.voiceConnection?.joinConfig?.channelId ?? undefined;
        return {
            guildId: guildId,
            connected: connection.voiceConnection !== undefined,
            voiceChannelId,
            voiceChannelName: voiceChannelId ? connection.guild.channels?.cache.get(voiceChannelId)?.name : undefined,
            masterVolume: connection.masterVolume,
            music: connection.musicPlayer.getState(),
            effects: connection.effectPlayer.getState(),
        };
    }

    /** Snapshot of the guild's current mix, ready to save as a scene. */
    captureScene(guildId: string, name: string): Scene {
        const { musicPlayer, effectPlayer, masterVolume } = this.getConnection(guildId);
        return {
            name,
            savedAt: new Date().toISOString(),
            masterVolume,
            music: {
                tracks: musicPlayer.tracks.map(({ name, url, trackName }) => ({ name, url, trackName })),
                currentTrack: musicPlayer.currentTrack,
                loop: musicPlayer.loop,
                volume: musicPlayer.volume,
                // Only queued tracks can be resumed; a one-off /playurl track isn't in the queue
                wasPlaying: musicPlayer.isPlaying && (musicPlayer.playingId?.startsWith('track') ?? false),
            },
            // Effects are always triggered by the user, so their play state isn't saved
            effects: effectPlayer.effects.map(({ name, url, loop, volume, fadeIn, fadeOut }) => ({ name, url, loop, volume, fadeIn, fadeOut })),
        };
    }

    /**
     * Replaces the guild's mix with a scene: stops current audio, applies the
     * playlist, effects and volumes, then resumes the music if it was playing
     * when the scene was saved. Effects are loaded stopped; the user triggers
     * them. Returns false if there's no voice connection to play on.
     */
    applyScene(guildId: string, scene: Scene): boolean {
        const connection = this.getConnection(guildId);
        const { musicPlayer, effectPlayer } = connection;

        musicPlayer.stop();
        effectPlayer.stopAll();

        musicPlayer.setState({
            tracks: scene.music.tracks,
            currentTrack: scene.music.currentTrack,
            loop: scene.music.loop,
            volume: scene.music.volume,
        });
        effectPlayer.setState({
            effects: scene.effects.map(({ name, url, loop, volume, fadeIn, fadeOut }) => ({
                name, url, loop, volume, fadeIn: fadeIn ?? false, fadeOut: fadeOut ?? false, isPlaying: false,
            })),
        });
        this.setMasterVolume(guildId, scene.masterVolume);

        if (!connection.mixer)
            return false;

        const { music } = scene;
        if (music.wasPlaying && music.currentTrack >= 0 && music.currentTrack < music.tracks.length)
            musicPlayer.play(music.currentTrack);

        return true;
    }

    /** Deletes a server's uploaded files that no current effect or saved scene uses. */
    pruneUploads(guildId: string, library = soundLibrary): number {
        const current = this.voiceConnections.get(guildId)?.effectPlayer.effects.map(e => e.url) ?? [];
        return library.prune(guildId, new Set([...current, ...this.scenes.effectUrls(guildId)]));
    }

    /** Sets the whole mix's volume (0-100) for a guild. */
    setMasterVolume(guildId: string, volume: number): void {
        const connection = this.getConnection(guildId);
        connection.masterVolume = assertVolume(volume);
        connection.mixer?.setMasterVolume(connection.masterVolume);
        this.notifyStateChange(guildId);
    }
}

export default ConnectionManager;
