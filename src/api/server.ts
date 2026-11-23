import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import { timingSafeEqual } from 'crypto';
import { createServer } from 'http';
import { Server as SocketIOServer } from 'socket.io';
import ConnectionManager from '../ConnectionManager';
import logger from '../utils/logger';
import { ApiResponse, GuildState, WSEvent } from '../types/api';
import { DEFAULT_VOLUME } from '../utils/volume';

let connectionManager: ConnectionManager;
let io: SocketIOServer;

/** Constant-time comparison of a provided credential against the expected one. */
export const credentialMatches = (provided: unknown, expected: string): boolean => {
    if (typeof provided !== 'string')
        return false;
    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
};

/**
 * API Authentication middleware
 * Validates the shared secret in the Authorization header
 */
const createAuthMiddleware = (secret: string) => {
    return (req: Request, res: Response, next: NextFunction): void => {
        if (!credentialMatches(req.headers.authorization, `Bearer ${secret}`)) {
            res.status(401).json({ success: false, error: 'Unauthorized' } as ApiResponse);
            return;
        }

        next();
    };
};

/**
 * Start the API server. Refuses to start without BOT_API_SECRET so the
 * control API is never exposed unauthenticated.
 */
export function startApiServer(connManager: ConnectionManager, port: number = 3001): void {
    const secret = process.env.BOT_API_SECRET;
    if (!secret) {
        logger.warn('BOT_API_SECRET not set - control API disabled (bot still runs)');
        return;
    }

    connectionManager = connManager;

    const app = express();
    const httpServer = createServer(app);

    // Socket.io setup
    io = new SocketIOServer(httpServer, {
        cors: {
            origin: process.env.WEB_URL || 'http://localhost:3000',
            methods: ['GET', 'POST'],
        },
    });

    // Middleware
    app.use(cors({
        origin: process.env.WEB_URL || 'http://localhost:3000',
    }));
    app.use(express.json());
    app.use(createAuthMiddleware(secret));

    // Health check endpoint
    app.get('/health', (_req: Request, res: Response) => {
        res.json({ success: true, data: { status: 'ok' } });
    });

    // Get guild state
    app.get('/state/:guildId', (req: Request, res: Response) => {
        const { guildId } = req.params;

        try {
            const state = connectionManager.getGuildState(guildId);
            if (!state) {
                res.status(404).json({ success: false, error: 'Guild not found or not connected' } as ApiResponse);
                return;
            }
            res.json({ success: true, data: state } as ApiResponse<GuildState>);
        } catch (error) {
            logger.error(`API Error getting state: ${error instanceof Error ? error.message : error}`);
            res.status(500).json({ success: false, error: 'Internal server error' } as ApiResponse);
        }
    });

    // Get all connected guilds
    app.get('/guilds', (_req: Request, res: Response) => {
        try {
            const guildIds = connectionManager.getConnectedGuildIds();
            res.json({ success: true, data: guildIds } as ApiResponse<string[]>);
        } catch (error) {
            logger.error(`API Error getting guilds: ${error instanceof Error ? error.message : error}`);
            res.status(500).json({ success: false, error: 'Internal server error' } as ApiResponse);
        }
    });

    // Music control endpoints
    app.post('/music/:guildId/:action', (req: Request, res: Response) => {
        const { guildId, action } = req.params;
        const { trackNum, url, name } = req.body;

        try {
            const connection = connectionManager.getConnection(guildId);
            const musicPlayer = connection.musicPlayer;

            switch (action) {
                case 'play':
                    musicPlayer.play(trackNum);
                    break;
                case 'pause':
                    musicPlayer.togglePause();
                    break;
                case 'next':
                    musicPlayer.next();
                    break;
                case 'prev':
                    musicPlayer.prev();
                    break;
                case 'stop':
                    musicPlayer.stop();
                    break;
                case 'add':
                    if (!url) {
                        res.status(400).json({ success: false, error: 'URL required' } as ApiResponse);
                        return;
                    }
                    musicPlayer.addFromUrl(url, name);
                    break;
                case 'remove':
                    musicPlayer.remove(trackNum);
                    break;
                case 'loop':
                    musicPlayer.toggleLoop();
                    break;
                default:
                    res.status(400).json({ success: false, error: 'Unknown action' } as ApiResponse);
                    return;
            }

            res.json({ success: true, data: musicPlayer.getState() });
        } catch (error) {
            logger.error(`API Error music/${action}: ${error instanceof Error ? error.message : error}`);
            res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'Internal server error' } as ApiResponse);
        }
    });

    // Effect control endpoints
    app.post('/effects/:guildId/:action', (req: Request, res: Response) => {
        const { guildId, action } = req.params;
        const { name, url, loop, volume } = req.body;

        try {
            const connection = connectionManager.getConnection(guildId);
            const effectPlayer = connection.effectPlayer;

            switch (action) {
                case 'play':
                    if (!name) {
                        res.status(400).json({ success: false, error: 'Effect name required' } as ApiResponse);
                        return;
                    }
                    effectPlayer.play(name);
                    break;
                case 'stop':
                    if (!name) {
                        res.status(400).json({ success: false, error: 'Effect name required' } as ApiResponse);
                        return;
                    }
                    effectPlayer.stop(name);
                    break;
                case 'pause':
                    if (!name) {
                        res.status(400).json({ success: false, error: 'Effect name required' } as ApiResponse);
                        return;
                    }
                    effectPlayer.togglePause(name);
                    break;
                case 'add':
                    if (!url || !name) {
                        res.status(400).json({ success: false, error: 'URL and name required' } as ApiResponse);
                        return;
                    }
                    effectPlayer.add(url, name, loop ?? false, volume ?? DEFAULT_VOLUME);
                    break;
                case 'remove':
                    if (!name) {
                        res.status(400).json({ success: false, error: 'Effect name required' } as ApiResponse);
                        return;
                    }
                    effectPlayer.remove(name);
                    break;
                case 'loop':
                    if (!name) {
                        res.status(400).json({ success: false, error: 'Effect name required' } as ApiResponse);
                        return;
                    }
                    effectPlayer.toggleLoop(name);
                    break;
                default:
                    res.status(400).json({ success: false, error: 'Unknown action' } as ApiResponse);
                    return;
            }

            res.json({ success: true, data: effectPlayer.getState() });
        } catch (error) {
            logger.error(`API Error effects/${action}: ${error instanceof Error ? error.message : error}`);
            res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'Internal server error' } as ApiResponse);
        }
    });

    // Set master, music or effect volume (0-100)
    app.post('/volume/:guildId', (req: Request, res: Response) => {
        const { guildId } = req.params;
        const { target, name, volume } = req.body as { target?: string, name?: string, volume?: number };

        try {
            if (typeof volume !== 'number') {
                res.status(400).json({ success: false, error: 'volume (0-100) required' } as ApiResponse);
                return;
            }
            const connection = connectionManager.getConnection(guildId);
            switch (target) {
                case 'master':
                    connectionManager.setMasterVolume(guildId, volume);
                    break;
                case 'music':
                    connection.musicPlayer.setVolume(volume);
                    break;
                case 'effect':
                    if (!name) {
                        res.status(400).json({ success: false, error: 'Effect name required' } as ApiResponse);
                        return;
                    }
                    connection.effectPlayer.setVolume(name, volume);
                    break;
                default:
                    res.status(400).json({ success: false, error: 'target must be master, music or effect' } as ApiResponse);
                    return;
            }
            res.json({ success: true, data: connectionManager.getGuildState(guildId) } as ApiResponse<GuildState>);
        } catch (error) {
            logger.error(`API Error setting volume: ${error instanceof Error ? error.message : error}`);
            res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Bad request' } as ApiResponse);
        }
    });

    // Scenes in the guild's active project
    app.get('/scenes/:guildId', (req: Request, res: Response) => {
        const { guildId } = req.params;
        const store = connectionManager.scenes;
        try {
            res.json({
                success: true,
                data: {
                    activeProject: store.getActiveProject(guildId),
                    projects: store.listProjects(guildId),
                    scenes: store.listScenes(guildId),
                },
            });
        } catch (error) {
            logger.error(`API Error listing scenes: ${error instanceof Error ? error.message : error}`);
            res.status(500).json({ success: false, error: 'Internal server error' } as ApiResponse);
        }
    });

    app.post('/scenes/:guildId/:action', (req: Request, res: Response) => {
        const { guildId, action } = req.params;
        const { name } = req.body as { name?: string };
        const store = connectionManager.scenes;
        if (!name) {
            res.status(400).json({ success: false, error: 'Scene name required' } as ApiResponse);
            return;
        }

        try {
            switch (action) {
                case 'save': {
                    const replaced = store.saveScene(guildId, connectionManager.captureScene(guildId, name));
                    res.json({ success: true, data: { name, replaced } });
                    return;
                }
                case 'load': {
                    const playing = connectionManager.applyScene(guildId, store.getScene(guildId, name));
                    res.json({ success: true, data: { playing, state: connectionManager.getGuildState(guildId) } });
                    return;
                }
                case 'delete':
                    res.json({ success: true, data: { name: store.deleteScene(guildId, name) } });
                    return;
                default:
                    res.status(400).json({ success: false, error: 'Unknown action' } as ApiResponse);
            }
        } catch (error) {
            logger.error(`API Error scenes/${action}: ${error instanceof Error ? error.message : error}`);
            res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Bad request' } as ApiResponse);
        }
    });

    app.post('/projects/:guildId/:action', (req: Request, res: Response) => {
        const { guildId, action } = req.params;
        const { name } = req.body as { name?: string };
        const store = connectionManager.scenes;
        if (!name) {
            res.status(400).json({ success: false, error: 'Project name required' } as ApiResponse);
            return;
        }

        try {
            switch (action) {
                case 'create':
                    res.json({ success: true, data: { name: store.createProject(guildId, name) } });
                    return;
                case 'switch':
                    res.json({ success: true, data: { name: store.switchProject(guildId, name) } });
                    return;
                case 'delete':
                    res.json({ success: true, data: { name: store.deleteProject(guildId, name) } });
                    return;
                default:
                    res.status(400).json({ success: false, error: 'Unknown action' } as ApiResponse);
            }
        } catch (error) {
            logger.error(`API Error projects/${action}: ${error instanceof Error ? error.message : error}`);
            res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Bad request' } as ApiResponse);
        }
    });

    // Apply full state (for loading soundscapes)
    app.post('/state/:guildId/apply', (req: Request, res: Response) => {
        const { guildId } = req.params;
        const state: Partial<GuildState> = req.body;

        try {
            const success = connectionManager.applyGuildState(guildId, state);
            if (!success) {
                res.status(404).json({ success: false, error: 'Guild not found or not connected' } as ApiResponse);
                return;
            }
            const newState = connectionManager.getGuildState(guildId);
            res.json({ success: true, data: newState });
        } catch (error) {
            logger.error(`API Error applying state: ${error instanceof Error ? error.message : error}`);
            res.status(500).json({ success: false, error: 'Internal server error' } as ApiResponse);
        }
    });

    // Socket.io: same shared secret as the REST API, sent as { auth: { token } }
    io.use((socket, next) => {
        if (credentialMatches(socket.handshake.auth?.token, secret))
            return next();
        logger.warn(`Rejected unauthenticated WebSocket client: ${socket.id}`);
        next(new Error('Unauthorized'));
    });

    io.on('connection', (socket) => {
        logger.info(`WebSocket client connected: ${socket.id}`);

        socket.on('subscribe', (guildId: unknown) => {
            if (typeof guildId !== 'string')
                return;
            socket.join(`guild:${guildId}`);
            logger.debug(`Client ${socket.id} subscribed to guild: ${guildId}`);
            // Send the current state straight away so the client doesn't wait for a change
            const state = connectionManager.getGuildState(guildId);
            if (state)
                socket.emit('event', { type: 'state-update', guildId, data: state } as WSEvent);
        });

        socket.on('unsubscribe', (guildId: unknown) => {
            if (typeof guildId !== 'string')
                return;
            socket.leave(`guild:${guildId}`);
            logger.debug(`Client ${socket.id} unsubscribed from guild: ${guildId}`);
        });

        socket.on('disconnect', () => {
            logger.info(`WebSocket client disconnected: ${socket.id}`);
        });
    });

    // Forward guild changes to subscribed clients
    connManager.on('state-change', (guildId: string) => {
        const state = connManager.getGuildState(guildId);
        if (state)
            broadcastEvent(guildId, 'state-update', state);
    });
    connManager.on('player-event', (guildId: string, type: WSEvent['type'], data: unknown) => {
        broadcastEvent(guildId, type, data);
    });

    httpServer.listen(port, () => {
        logger.info(`API server running on port ${port}`);
    });
}

/**
 * Broadcast a state change event to all subscribed clients
 */
export function broadcastEvent(guildId: string, type: WSEvent['type'], data: unknown): void {
    if (!io)
        return;

    const event: WSEvent = { type, guildId, data };
    io.to(`guild:${guildId}`).emit('event', event);
}

export default { startApiServer, broadcastEvent };
