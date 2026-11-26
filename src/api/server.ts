import express, { Request, Response, NextFunction } from 'express';
import { timingSafeEqual } from 'crypto';
import { createServer, Server as HttpServer } from 'http';
import { Server as SocketIOServer, Socket } from 'socket.io';
import { Guild } from 'discord.js';
import ConnectionManager, { Connection } from '../ConnectionManager';
import logger from '../utils/logger';
import { ApiResponse, GuildState, ScenesState, WSEvent } from '../types/api';
import { DEFAULT_VOLUME } from '../utils/volume';
import { importFromUrl, importKind } from '../utils/playlist';
import { isUploadUrl, MAX_UPLOAD_MB, soundLibrary, UploadError } from '../SoundLibrary';
import { verifyWebToken } from './web-token';

/** What the API needs to know about the bot's Discord servers. */
export interface GuildDirectory {
    /** Ids of every server the bot is in */
    guildIds(): string[];
    getGuild(id: string): Guild | undefined;
}

/** An error with the HTTP status to send back. */
export class ApiError extends Error {
    constructor(readonly status: number, message: string) {
        super(message);
    }
}

let io: SocketIOServer | undefined;

/** Constant-time comparison of a provided credential against the expected one. */
export const credentialMatches = (provided: unknown, expected: string): boolean => {
    if (typeof provided !== 'string')
        return false;
    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
};

const createAuthMiddleware = (secret: string) =>
    (req: Request, res: Response, next: NextFunction): void => {
        if (!credentialMatches(req.headers.authorization, `Bearer ${secret}`)) {
            res.status(401).json({ success: false, error: 'Unauthorized' } as ApiResponse);
            return;
        }
        next();
    };

type Handler = (req: Request) => unknown;

/** Wraps a (possibly async) handler: its result becomes `data`; a thrown error becomes `error`. */
const route = (label: string, handler: Handler) => async (req: Request, res: Response): Promise<void> => {
    try {
        res.json({ success: true, data: await handler(req) } as ApiResponse<unknown>);
    } catch (error) {
        const status = error instanceof ApiError ? error.status : 400;
        const message = error instanceof Error ? error.message : 'Bad request';
        logger.warn(`API ${label} failed: ${message}`);
        res.status(status).json({ success: false, error: message } as ApiResponse);
    }
};

const param = (req: Request, name: string): string => {
    const value = req.params[name];
    return Array.isArray(value) ? value[0] : value;
};

const requireString = (value: unknown, field: string): string => {
    if (typeof value !== 'string' || value.trim() === '')
        throw new ApiError(400, `${field} required`);
    return value;
};

/**
 * Builds the control API: REST for the dashboard's server (shared secret) and
 * Socket.IO for live events (shared secret or a short-lived web token).
 */
export function createApiServer(manager: ConnectionManager, directory: GuildDirectory, secret: string): HttpServer {
    const app = express();
    const httpServer = createServer(app);

    // Only the dashboard's browser connects to the socket; REST is server-to-server
    io = new SocketIOServer(httpServer, {
        cors: { origin: process.env.WEB_URL || 'http://localhost:3000', methods: ['GET', 'POST'] },
    });

    app.use(express.json());
    // Public on purpose: Docker's health check calls it without the secret; it reveals nothing
    app.get('/health', (_req, res) => {
        res.json({ success: true, data: { status: 'ok' } });
    });
    app.use(createAuthMiddleware(secret));

    /** The guild's players, created on first use for any server the bot is in. */
    const guildConnection = (guildId: string): Connection => {
        const existing = manager.voiceConnections.get(guildId);
        if (existing)
            return existing;
        const guild = directory.getGuild(guildId);
        if (!guild)
            throw new ApiError(404, 'Maestro is not in that server');
        return manager.getGuild(guild);
    };

    const guildState = (guildId: string): GuildState => {
        guildConnection(guildId);
        return manager.getGuildState(guildId)!;
    };

    const requireVoice = (connection: Connection): void => {
        if (!connection.mixer)
            throw new ApiError(409, 'Maestro isn\'t in a voice channel. Join one first.');
    };

    const scenesState = (guildId: string): ScenesState => {
        guildConnection(guildId);
        const store = manager.scenes;
        return {
            activeProject: store.getActiveProject(guildId),
            projects: store.listProjects(guildId),
            scenes: store.listScenes(guildId),
        };
    };

    app.get('/guilds', route('guilds', () => directory.guildIds()));

    app.get('/state/:guildId', route('state', req => guildState(param(req, 'guildId'))));

    // Join the given user's current voice channel, or leave
    app.post('/voice/:guildId/:action', route('voice', req => {
        const guildId = param(req, 'guildId');
        const connection = guildConnection(guildId);
        switch (param(req, 'action')) {
            case 'join': {
                const userId = requireString(req.body?.userId, 'userId');
                const channel = connection.guild.voiceStates.cache.get(userId)?.channel;
                if (!channel)
                    throw new ApiError(409, 'Join a voice channel in Discord first, then try again.');
                manager.connect(connection.guild, channel);
                break;
            }
            case 'leave':
                if (connection.voiceConnection)
                    manager.disconnect(guildId);
                break;
            default:
                throw new ApiError(400, 'Unknown action');
        }
        return guildState(guildId);
    }));

    app.post('/music/:guildId/:action', route('music', async req => {
        const guildId = param(req, 'guildId');
        const connection = guildConnection(guildId);
        const { musicPlayer } = connection;
        const { trackNum, url, name } = req.body ?? {};
        switch (param(req, 'action')) {
            case 'play':
                requireVoice(connection);
                musicPlayer.play(typeof trackNum === 'number' ? trackNum : undefined);
                break;
            case 'toggle':
                requireVoice(connection);
                musicPlayer.togglePlay();
                break;
            case 'next':
                requireVoice(connection);
                musicPlayer.next();
                break;
            case 'prev':
                requireVoice(connection);
                musicPlayer.prev();
                break;
            case 'stop':
                musicPlayer.stop();
                break;
            case 'add': {
                const link = requireString(url, 'url').trim();
                // Playlists, albums and Spotify tracks are added by name and matched on YouTube as they play
                if (importKind(link))
                    musicPlayer.addTracks((await importFromUrl(link)).tracks);
                else
                    musicPlayer.addFromUrl(link, typeof name === 'string' && name ? name : undefined);
                break;
            }
            case 'remove':
                if (typeof trackNum !== 'number' || !musicPlayer.tracks[trackNum])
                    throw new ApiError(400, 'Valid trackNum required');
                musicPlayer.remove(trackNum);
                break;
            case 'loop':
                musicPlayer.toggleLoop();
                break;
            default:
                throw new ApiError(400, 'Unknown action');
        }
        return guildState(guildId);
    }));

    // Upload a sound file as a new effect (registered before /effects/:action so it isn't swallowed). Body: the raw file; options in the query string.
    app.post('/effects/:guildId/upload', route('upload', async req => {
        const guildId = param(req, 'guildId');
        const { effectPlayer } = guildConnection(guildId);
        const query = req.query as Record<string, string | undefined>;
        const effectName = requireString(query.name, 'name').trim();
        if (effectPlayer.effects.some(e => e.name === effectName))
            throw new ApiError(409, `An effect called "${effectName}" already exists`);
        const volume = query.volume === undefined ? DEFAULT_VOLUME : Number(query.volume);
        if (Number(req.headers['content-length']) > MAX_UPLOAD_MB * 1024 * 1024)
            throw new ApiError(413, `That file is too large (the limit is ${MAX_UPLOAD_MB} MB)`);

        // Free space taken by sounds nothing uses before checking the quota
        manager.pruneUploads(guildId);
        let url: string;
        try {
            url = await soundLibrary.save(guildId, req);
        } catch (error) {
            throw error instanceof UploadError ? new ApiError(error.status, error.message) : error;
        }
        // Re-check: another add may have taken the name while the file uploaded
        if (effectPlayer.effects.some(e => e.name === effectName))
            throw new ApiError(409, `An effect called "${effectName}" already exists`);
        const flag = (value: string | undefined) => value === 'true';
        effectPlayer.add(url, effectName, flag(query.loop), volume, flag(query.fadeIn), flag(query.fadeOut));
        return guildState(guildId);
    }));

    app.post('/effects/:guildId/:action', route('effects', req => {
        const guildId = param(req, 'guildId');
        const connection = guildConnection(guildId);
        const { effectPlayer } = connection;
        const { name, url, loop, volume, fadeIn, fadeOut } = req.body ?? {};
        switch (param(req, 'action')) {
            case 'trigger':
                requireVoice(connection);
                effectPlayer.trigger(requireString(name, 'name'));
                break;
            case 'stop':
                if (connection.mixer)
                    effectPlayer.stop(requireString(name, 'name'));
                break;
            case 'stop-all':
                effectPlayer.stopAll();
                break;
            case 'add': {
                const effectName = requireString(name, 'name').trim();
                if (isUploadUrl(String(url)) && !soundLibrary.ownedBy(String(url), guildId))
                    throw new ApiError(400, 'That uploaded sound belongs to another server');
                if (effectPlayer.effects.some(e => e.name === effectName))
                    throw new ApiError(409, `An effect called "${effectName}" already exists`);
                effectPlayer.add(requireString(url, 'url'), effectName, loop === true, typeof volume === 'number' ? volume : DEFAULT_VOLUME, fadeIn === true, fadeOut === true);
                break;
            }
            case 'remove': {
                const effectName = requireString(name, 'name');
                if (connection.mixer)
                    effectPlayer.stop(effectName);
                effectPlayer.remove(effectName);
                break;
            }
            case 'loop':
                effectPlayer.toggleLoop(requireString(name, 'name'));
                break;
            case 'fade-in':
                effectPlayer.toggleFade(requireString(name, 'name'), 'in');
                break;
            case 'fade-out':
                effectPlayer.toggleFade(requireString(name, 'name'), 'out');
                break;
            default:
                throw new ApiError(400, 'Unknown action');
        }
        return guildState(guildId);
    }));

    // Shared by the REST route and the live socket
    const applyVolume = (guildId: string, body: { target?: unknown, name?: unknown, volume?: unknown }): void => {
        const connection = guildConnection(guildId);
        const { target, name, volume } = body;
        if (typeof volume !== 'number')
            throw new ApiError(400, 'volume (0-100) required');
        switch (target) {
            case 'master':
                manager.setMasterVolume(guildId, volume);
                break;
            case 'music':
                connection.musicPlayer.setVolume(volume);
                break;
            case 'effect':
                connection.effectPlayer.setVolume(requireString(name, 'name'), volume);
                break;
            default:
                throw new ApiError(400, 'target must be master, music or effect');
        }
    };

    // Set master, music or effect volume (0-100)
    app.post('/volume/:guildId', route('volume', req => {
        const guildId = param(req, 'guildId');
        applyVolume(guildId, req.body ?? {});
        return guildState(guildId);
    }));

    // Projects and the active project's scenes
    app.get('/scenes/:guildId', route('scenes', req => scenesState(param(req, 'guildId'))));

    app.post('/scenes/:guildId/:action', route('scenes', req => {
        const guildId = param(req, 'guildId');
        guildConnection(guildId);
        const name = requireString(req.body?.name, 'name');
        const store = manager.scenes;
        switch (param(req, 'action')) {
            case 'save':
                store.saveScene(guildId, manager.captureScene(guildId, name));
                break;
            case 'load':
                manager.applyScene(guildId, store.getScene(guildId, name));
                break;
            case 'delete':
                store.deleteScene(guildId, name);
                break;
            default:
                throw new ApiError(400, 'Unknown action');
        }
        return scenesState(guildId);
    }));

    app.post('/projects/:guildId/:action', route('projects', req => {
        const guildId = param(req, 'guildId');
        guildConnection(guildId);
        const name = requireString(req.body?.name, 'name');
        const store = manager.scenes;
        switch (param(req, 'action')) {
            case 'create':
                store.createProject(guildId, name);
                break;
            case 'switch':
                store.switchProject(guildId, name);
                break;
            case 'delete':
                store.deleteProject(guildId, name);
                break;
            default:
                throw new ApiError(400, 'Unknown action');
        }
        return scenesState(guildId);
    }));

    // Socket.IO: the shared secret (full access) or a web token (only its guilds)
    io.use((socket, next) => {
        const token: unknown = socket.handshake.auth?.token;
        if (credentialMatches(token, secret)) {
            socket.data.allowedGuilds = undefined;
            return next();
        }
        const claims = verifyWebToken(token, secret);
        if (!claims) {
            logger.warn(`Rejected WebSocket client without a valid token: ${socket.id}`);
            return next(new Error('Unauthorized'));
        }
        socket.data.allowedGuilds = claims.guilds;
        socket.data.expiresAt = claims.exp;
        next();
    });

    io.on('connection', (socket: Socket) => {
        logger.info(`WebSocket client connected: ${socket.id}`);

        // Web tokens are short-lived; drop the socket when it expires so the client re-checks access
        const expiresAt: number | undefined = socket.data.expiresAt;
        const expiry = expiresAt ? setTimeout(() => socket.disconnect(true), Math.max(0, expiresAt - Date.now())) : undefined;

        socket.on('subscribe', (guildId: unknown) => {
            if (typeof guildId !== 'string')
                return;
            const allowed: string[] | undefined = socket.data.allowedGuilds;
            if (allowed && !allowed.includes(guildId)) {
                socket.emit('subscribe-error', { guildId, error: 'Not allowed' });
                return;
            }
            socket.join(`guild:${guildId}`);
            logger.debug(`Client ${socket.id} subscribed to guild: ${guildId}`);
            // Send the current state straight away so the client doesn't wait for a change
            try {
                socket.emit('event', { type: 'state-update', guildId, data: guildState(guildId) } as WSEvent);
            } catch {
                socket.emit('subscribe-error', { guildId, error: 'Maestro is not in that server' });
            }
        });

        // Live volume while dragging a slider: skips the web server round trip.
        // Same rules as subscribe; the result reaches everyone through the usual state-update.
        socket.on('set-volume', (payload: unknown, ack?: unknown) => {
            const reply = typeof ack === 'function' ? ack as (result: { ok: boolean, error?: string }) => void : undefined;
            const body = (payload && typeof payload === 'object' ? payload : {}) as { guildId?: unknown, target?: unknown, name?: unknown, volume?: unknown };
            const allowed: string[] | undefined = socket.data.allowedGuilds;
            if (typeof body.guildId !== 'string' || (allowed && !allowed.includes(body.guildId))) {
                reply?.({ ok: false, error: 'Not allowed' });
                return;
            }
            try {
                applyVolume(body.guildId, body);
                reply?.({ ok: true });
            } catch (error) {
                reply?.({ ok: false, error: error instanceof Error ? error.message : 'Volume change failed' });
            }
        });

        socket.on('unsubscribe', (guildId: unknown) => {
            if (typeof guildId === 'string')
                socket.leave(`guild:${guildId}`);
        });

        socket.on('disconnect', () => {
            clearTimeout(expiry);
            logger.info(`WebSocket client disconnected: ${socket.id}`);
        });
    });

    // Forward guild changes to subscribed clients
    manager.on('state-change', (guildId: string) => {
        const state = manager.getGuildState(guildId);
        if (state)
            broadcastEvent(guildId, 'state-update', state);
    });
    manager.on('player-event', (guildId: string, type: WSEvent['type'], data: unknown) => {
        broadcastEvent(guildId, type, data);
    });

    return httpServer;
}

/**
 * Starts the API server. Refuses to start without BOT_API_SECRET so the
 * control API is never exposed unauthenticated.
 */
export function startApiServer(manager: ConnectionManager, directory: GuildDirectory, port = 3001): void {
    const secret = process.env.BOT_API_SECRET;
    if (!secret) {
        logger.warn('BOT_API_SECRET not set - control API disabled (bot still runs)');
        return;
    }
    createApiServer(manager, directory, secret).listen(port, () => {
        logger.info(`API server running on port ${port}`);
    });
}

/** Broadcasts an event to every client subscribed to the guild. */
export function broadcastEvent(guildId: string, type: WSEvent['type'], data: unknown): void {
    if (!io)
        return;
    const event: WSEvent = { type, guildId, data };
    io.to(`guild:${guildId}`).emit('event', event);
}

export default { startApiServer, broadcastEvent };
