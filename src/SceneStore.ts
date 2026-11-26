import fs from 'fs';
import path from 'path';
import { paths } from './utils/paths';
import logger from './utils/logger';
import { Track } from './Track';
import { DEFAULT_VOLUME } from './utils/volume';

export interface SceneMusic {
    tracks: Track[];
    currentTrack: number;
    loop: boolean;
    volume: number;
    wasPlaying: boolean;
}

export interface SceneEffect {
    name: string;
    url: string;
    loop: boolean;
    volume: number;
    /** Missing in scenes saved before fades existed */
    fadeIn?: boolean;
    fadeOut?: boolean;
}

export interface Scene {
    name: string;
    savedAt: string;
    masterVolume: number;
    music: SceneMusic;
    effects: SceneEffect[];
}

interface Project {
    name: string;
    createdAt: string;
    scenes: Record<string, Scene>;
}

interface GuildSceneFile {
    version: 1;
    activeProject: string;
    projects: Record<string, Project>;
}

export interface SceneSummary {
    name: string;
    savedAt: string;
}

const DEFAULT_PROJECT = 'default';
const MAX_NAME_LENGTH = 50;

/** Trims and validates a scene or project name. */
export const normalizeName = (raw: string, kind: 'Scene' | 'Project'): string => {
    const name = raw.trim();
    if (name.length === 0 || name.length > MAX_NAME_LENGTH)
        throw new Error(`${kind} name must be 1-${MAX_NAME_LENGTH} characters`);
    return name;
};

// Names are matched case-insensitively; the original spelling is kept for display
const keyOf = (name: string): string => name.trim().toLowerCase();

/**
 * Per-guild store of projects and their scenes, one JSON file per guild.
 * Writes go to a temp file first and are then renamed, so a crash mid-write
 * can't leave a half-written file.
 */
export class SceneStore {
    constructor(
        private readonly baseDir = paths.scenes,
        private readonly legacyDirs = { music: 'musicplayer', effects: 'semanager' },
    ) {}

    private filePath(guildId: string): string {
        // Guild IDs come from Discord or the API; never let one escape the store directory
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(guildId))
            throw new Error(`Invalid guild id: ${guildId}`);
        return path.join(this.baseDir, `${guildId}.json`);
    }

    private emptyFile(): GuildSceneFile {
        return {
            version: 1,
            activeProject: DEFAULT_PROJECT,
            projects: { [DEFAULT_PROJECT]: { name: DEFAULT_PROJECT, createdAt: new Date().toISOString(), scenes: {} } },
        };
    }

    private read(guildId: string): GuildSceneFile {
        const file = this.filePath(guildId);
        if (!fs.existsSync(file)) {
            const fresh = this.emptyFile();
            this.importLegacy(guildId, fresh);
            this.write(guildId, fresh);
            return fresh;
        }

        try {
            const data = JSON.parse(fs.readFileSync(file, 'utf8')) as GuildSceneFile;
            if (data.version !== 1 || !data.projects || !data.projects[keyOf(data.activeProject)])
                throw new Error('unexpected structure');
            return data;
        } catch (error) {
            const backup = `${file}.corrupt-${Date.now()}`;
            fs.renameSync(file, backup);
            logger.error(`Scene store for guild ${guildId} was unreadable (${error instanceof Error ? error.message : error}); moved to ${backup} and starting fresh`);
            const fresh = this.emptyFile();
            this.write(guildId, fresh);
            return fresh;
        }
    }

    private write(guildId: string, data: GuildSceneFile): void {
        const file = this.filePath(guildId);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const temp = `${file}.tmp`;
        fs.writeFileSync(temp, JSON.stringify(data, null, 2));
        fs.renameSync(temp, file);
    }

    /** One-time import of the old /save files as scene "default" in project "default". */
    private importLegacy(guildId: string, data: GuildSceneFile): void {
        const readJson = (dir: string) => {
            const legacy = path.join(dir, `${guildId}-save.json`);
            if (!fs.existsSync(legacy))
                return undefined;
            try {
                return JSON.parse(fs.readFileSync(legacy, 'utf8'));
            } catch {
                logger.warn(`Skipping unreadable legacy save: ${legacy}`);
                return undefined;
            }
        };

        const music = readJson(this.legacyDirs.music);
        const effects = readJson(this.legacyDirs.effects);
        const tracks: Track[] = music?.tracks ?? [];
        const effectList: SceneEffect[] = (effects?.effects ?? []).map((e: Partial<SceneEffect>) => ({
            name: String(e.name),
            url: String(e.url),
            loop: Boolean(e.loop),
            volume: typeof e.volume === 'number' ? e.volume : DEFAULT_VOLUME,
        }));
        if (tracks.length === 0 && effectList.length === 0)
            return;

        data.projects[DEFAULT_PROJECT].scenes[DEFAULT_PROJECT] = {
            name: DEFAULT_PROJECT,
            savedAt: new Date().toISOString(),
            masterVolume: DEFAULT_VOLUME,
            music: {
                tracks: tracks.map(({ name, url, trackName }) => ({ name, url, trackName })),
                currentTrack: music?.currentTrack ?? -1,
                loop: Boolean(music?.loop),
                volume: DEFAULT_VOLUME,
                wasPlaying: false,
            },
            effects: effectList,
        };
        logger.info(`Imported legacy save for guild ${guildId} as scene "default"`);
    }

    private project(data: GuildSceneFile, name: string): Project {
        const project = data.projects[keyOf(name)];
        if (!project)
            throw new Error(`Project not found: ${name}`);
        return project;
    }

    // Projects

    /** Every effect URL used by any scene in any of the server's projects. */
    effectUrls(guildId: string): string[] {
        return Object.values(this.read(guildId).projects)
            .flatMap(project => Object.values(project.scenes))
            .flatMap(scene => scene.effects.map(effect => effect.url));
    }

    getActiveProject(guildId: string): string {
        const data = this.read(guildId);
        return this.project(data, data.activeProject).name;
    }

    listProjects(guildId: string): string[] {
        return Object.values(this.read(guildId).projects).map(p => p.name);
    }

    createProject(guildId: string, rawName: string): string {
        const name = normalizeName(rawName, 'Project');
        const data = this.read(guildId);
        if (data.projects[keyOf(name)])
            throw new Error(`Project already exists: ${data.projects[keyOf(name)].name}`);
        data.projects[keyOf(name)] = { name, createdAt: new Date().toISOString(), scenes: {} };
        this.write(guildId, data);
        return name;
    }

    switchProject(guildId: string, name: string): string {
        const data = this.read(guildId);
        const project = this.project(data, name);
        data.activeProject = keyOf(project.name);
        this.write(guildId, data);
        return project.name;
    }

    deleteProject(guildId: string, name: string): string {
        const data = this.read(guildId);
        const project = this.project(data, name);
        if (keyOf(project.name) === keyOf(data.activeProject))
            throw new Error(`"${project.name}" is the active project; switch to another project first`);
        if (Object.keys(data.projects).length === 1)
            throw new Error('Cannot delete the only project');
        delete data.projects[keyOf(project.name)];
        this.write(guildId, data);
        return project.name;
    }

    // Scenes (always in the active project)

    listScenes(guildId: string): SceneSummary[] {
        const data = this.read(guildId);
        return Object.values(this.project(data, data.activeProject).scenes)
            .map(({ name, savedAt }) => ({ name, savedAt }))
            .sort((a, b) => a.name.localeCompare(b.name));
    }

    getScene(guildId: string, name: string): Scene {
        const data = this.read(guildId);
        const project = this.project(data, data.activeProject);
        const scene = project.scenes[keyOf(name)];
        if (!scene)
            throw new Error(`Scene "${name}" not found in project "${project.name}"`);
        return scene;
    }

    /** Saves a scene; returns true if it replaced an existing one. */
    saveScene(guildId: string, scene: Scene): boolean {
        const name = normalizeName(scene.name, 'Scene');
        const data = this.read(guildId);
        const project = this.project(data, data.activeProject);
        const existing = project.scenes[keyOf(name)];
        // Keep the original spelling when overwriting
        project.scenes[keyOf(name)] = { ...scene, name: existing?.name ?? name };
        this.write(guildId, data);
        return existing !== undefined;
    }

    deleteScene(guildId: string, name: string): string {
        const data = this.read(guildId);
        const project = this.project(data, data.activeProject);
        const scene = project.scenes[keyOf(name)];
        if (!scene)
            throw new Error(`Scene "${name}" not found in project "${project.name}"`);
        delete project.scenes[keyOf(name)];
        this.write(guildId, data);
        return scene.name;
    }
}

export default SceneStore;
