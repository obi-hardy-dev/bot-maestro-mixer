import DynamicAudioMixer from './AudioMixer';
import fs from 'fs';
import path from 'path';
import logger from './utils/logger';
import { EffectManagerState } from './types/api';
import EventEmitter from 'events';
import { assertVolume, DEFAULT_VOLUME } from './utils/volume';

type SoundEffect = {
    name: string,
    url: string,
    loop: boolean,
    isPlaying: boolean,
    volume: number,
};

class SoundEffectManager extends EventEmitter {
    guildId: string;
    effects: SoundEffect[];
    player: DynamicAudioMixer | undefined;

    constructor(guildId: string) {
        super();
        this.guildId = guildId;
        this.effects = [];
    }

    /**
     * Get current state for API
     */
    getState(): EffectManagerState {
        return {
            effects: this.effects.map(e => ({
                name: e.name,
                url: e.url,
                loop: e.loop,
                isPlaying: e.isPlaying,
                volume: e.volume,
            })),
        };
    }

    /**
     * Apply state from API (for loading soundscapes)
     */
    setState(state: Partial<EffectManagerState>): void {
        if (state.effects !== undefined)
            this.effects = state.effects.map(e => ({
                name: e.name,
                url: e.url,
                loop: e.loop,
                isPlaying: false, // Don't auto-play on load
                volume: e.volume ?? DEFAULT_VOLUME,
            }));

        this.emit('state-change', this.getState());
    }


    add(url: string, name: string, loop: boolean = false, volume: number = DEFAULT_VOLUME) {
        const soundEffect: SoundEffect = { url, name, loop, isPlaying: false, volume: assertVolume(volume) };
        this.effects.push(soundEffect);
        this.emit('effects-update', this.getState());
    }

    remove(name: string) : SoundEffect[] {
        const idx = this.effects.findIndex((effect) => effect.name === name);
        if (idx === -1)
            throw new Error('Effect Manager | Effect not found');

        const removed = this.effects.splice(idx, 1);
        this.emit('effects-update', this.getState());
        return removed;
    }

    /** Sets one effect's volume (0-100), immediately if it's playing. */
    setVolume(name: string, volume: number): void {
        const effect = this.effects.find((e) => e.name === name);
        if (!effect)
            throw new Error(`Effect Manager | Effect not found: ${name}`);
        effect.volume = assertVolume(volume);
        this.player?.setVolume(`effect${name}`, effect.volume);
        this.emit('effects-update', this.getState());
    }

    isCurrentlyPlaying(name: string) : boolean {
        return this.effects.find((e) => e.name === name && e.isPlaying) !== undefined;
    }

    list() : string[] {
        return this.effects.map((e, i) =>
            `${i+1}: ${e.name} - ${e.url} ${e.isPlaying && 'is playing'} ${e.loop && 'will loop'}`);
    }

    playFromUrl(url: string, loop: boolean = false) : void {
        if (!this.player)
            throw new Error('Effect Manager | No player available');
        this.player.addStream(url, `effect${url}`, loop);
    }

    play(name: string) : void {
        if (!this.player)
            throw new Error('Effect Manager | No player available');
        const effect = this.effects.find((effect) => effect.name === name);
        if (!effect)
            throw new Error('Effect Manager | Effect not found');
        logger.info(`SoundEffectManager.play - name: ${name}, url: ${effect.url}, loop: ${effect.loop}`);
        effect.isPlaying = true;
        this.player.addStream(effect.url, `effect${effect.name}`, effect.loop, effect.volume);
        this.emit('effect-started', { name: effect.name, url: effect.url });
    }

    toggleLoop(name: string) : boolean {
        const se = this.effects.find((effect) => effect.name === name);
        if (!se)
            throw new Error('Effect Manager | Effect not found');

        se.loop = !se.loop;
        return se.loop;
    }

    stop(name: string) {
        if (!this.player)
            throw new Error('Effect Manager | No player available');
        const se = this.effects.find((effect) => effect.name === name);
        if (!se) {
            logger.warn(`Effect not found: ${name}`);
            return;
        }
        if (se.isPlaying) {
            logger.debug(`Stopping effect: ${name}`);
            this.player.stopById(`effect${  name}`);
            se.isPlaying = false;
            this.emit('effect-stopped', { name: se.name });
        }
    }

    togglePause(name: string) : boolean {
        if (!this.player)
            throw new Error('Effect Manager | Unable to pause, no player created');

        const se = this.effects.find((effect) => effect.name === name);
        if (!se)
            throw new Error('Effect Manager | Effect not found');

        if (se.isPlaying)
            se.isPlaying = this.player.pauseById(`effect${  name}`);

        else
            se.isPlaying = this.player.playById(`effect${  name}`);

        this.emit('playback-status', { name: se.name, isPlaying: se.isPlaying });
        return se.isPlaying;
    }

    clear() {
        this.effects = [];
        this.emit('effects-update', this.getState());
    }

    // Save the current state to a JSON file
    async save(): Promise<void> {
        // Get the directory path for the guild's save file
        const savePath = `./semanager/${this.guildId}-save.json`;

        // Create an object to save, excluding the transient properties 'loop' and 'isPlaying'
        const savedState = {
            effects: this.effects.map(({ name, url, loop, volume }) => ({ name, url, loop, volume, isPlaying: false })),
            guildId: this.guildId,
        };

        // Write the JSON string to the save file
        await fs.promises.mkdir(path.dirname(savePath), { recursive: true });
        await fs.promises.writeFile(savePath, JSON.stringify(savedState));
    }

    // Load the state from a JSON file
    async load(): Promise<void> {
        // Get the directory path for the guild's save file
        const savePath = `./semanager/${this.guildId}-save.json`;

        // Read the JSON string from the file
        const savedState = JSON.parse(await fs.promises.readFile(savePath, 'utf8'));

        // Override the current state with the saved state
        this.effects = savedState.effects;
        this.guildId = savedState.guildId;
    }
}

export default SoundEffectManager;
