import { DiscordGatewayAdapterCreator, VoiceConnection, VoiceConnectionStatus, entersState, joinVoiceChannel } from '@discordjs/voice';
import { Guild, VoiceBasedChannel } from 'discord.js';
import DynamicAudioMixer from './AudioMixer';
import MusicPlayer from './MusicPlayer';
import SoundEffectManager from './SoundEffectManager';
import logger from './utils/logger';
import { GuildState } from './types/api';
import { assertVolume, DEFAULT_VOLUME } from './utils/volume';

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

    constructor() {
        this.voiceConnections = new Map<string, Connection>();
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
