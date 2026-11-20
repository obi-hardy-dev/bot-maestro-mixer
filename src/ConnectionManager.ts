import { DiscordGatewayAdapterCreator, VoiceConnection, VoiceConnectionStatus, entersState, joinVoiceChannel } from '@discordjs/voice';
import { Guild, VoiceBasedChannel } from 'discord.js';
import DynamicAudioMixer from './AudioMixer';
import MusicPlayer from './MusicPlayer';
import SoundEffectManager from './SoundEffectManager';
import logger from './utils/logger';
import { GuildState } from './types/api';
import { assertVolume, DEFAULT_VOLUME } from './utils/volume';
import SceneStore, { Scene } from './SceneStore';

export type Connection = {
    voiceConnection: VoiceConnection | undefined,
    guild: Guild,
    musicPlayer: MusicPlayer,
    effectPlayer: SoundEffectManager,
    mixer: DynamicAudioMixer | undefined;
    masterVolume: number;
};

class ConnectionManager {
    voiceConnections: Map<string, Connection>;
    readonly scenes: SceneStore;

    constructor(sceneStore: SceneStore = new SceneStore()) {
        this.voiceConnections = new Map<string, Connection>();
        this.scenes = sceneStore;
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
                    connection?.musicPlayer.play();
                else
                    connection?.musicPlayer.next();
            });
            connection.mixer.on('silence-timeout', () => {
                logger.info(`Silence timeout - disconnecting from guild: ${guild.id}`);
                this.disconnect(guild.id);
            });
        }

        return connection;
    }

    disconnect(id: string) {
        const connection = this.voiceConnections.get(id);

        if (!connection)
            throw new Error('No connection to disconnect');

        connection.mixer?.destroy();
        try {
            connection.voiceConnection?.destroy();
        } catch (error) {
            logger.error(`Error destroying voice connection: ${error instanceof Error ? error.message : error}`);
        }
        connection.voiceConnection = undefined;
        connection.mixer = undefined;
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


        return {
            guildId: guildId,
            connected: connection.voiceConnection !== undefined,
            voiceChannelId: connection.voiceConnection?.joinConfig?.channelId ?? undefined,
            masterVolume: connection.masterVolume,
            music: connection.musicPlayer.getState(),
            effects: connection.effectPlayer.getState(),
        };
    }

    /**
     * Apply state from API (for loading soundscapes)
     */
    applyGuildState(guildId: string, state: Partial<GuildState>): boolean {
        const connection = this.voiceConnections.get(guildId);
        if (!connection)
            return false;


        if (state.music)
            connection.musicPlayer.setState(state.music);

        if (state.effects)
            connection.effectPlayer.setState(state.effects);

        if (state.masterVolume !== undefined)
            this.setMasterVolume(guildId, state.masterVolume);


        return true;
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
            effects: effectPlayer.effects.map(({ name, url, loop, volume, isPlaying }) =>
                ({ name, url, loop, volume, wasPlaying: isPlaying })),
        };
    }

    /**
     * Replaces the guild's mix with a scene: stops current audio, applies the
     * playlist, effects and volumes, then starts whatever was playing when the
     * scene was saved. Returns false if there's no voice connection to play on.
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
            effects: scene.effects.map(({ name, url, loop, volume }) => ({ name, url, loop, volume, isPlaying: false })),
        });
        this.setMasterVolume(guildId, scene.masterVolume);

        if (!connection.mixer)
            return false;

        const { music } = scene;
        if (music.wasPlaying && music.currentTrack >= 0 && music.currentTrack < music.tracks.length)
            musicPlayer.play(music.currentTrack);
        for (const effect of scene.effects.filter(e => e.wasPlaying))
            effectPlayer.play(effect.name);

        return true;
    }

    /** Sets the whole mix's volume (0-100) for a guild. */
    setMasterVolume(guildId: string, volume: number): void {
        const connection = this.getConnection(guildId);
        connection.masterVolume = assertVolume(volume);
        connection.mixer?.setMasterVolume(connection.masterVolume);
    }

    /**
     * Get all connected guild IDs
     */
    getConnectedGuildIds(): string[] {
        return Array.from(this.voiceConnections.keys());
    }

    /**
     * Check if a guild has an active connection
     */
    hasConnection(guildId: string): boolean {
        return this.voiceConnections.has(guildId);
    }

}

export default ConnectionManager;
