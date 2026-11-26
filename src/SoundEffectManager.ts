import DynamicAudioMixer, { FADE_MS } from './AudioMixer';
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
    /** Fade in when started or resumed; off by default so one-shots stay punchy */
    fadeIn: boolean,
    /** Fade out when stopped or paused */
    fadeOut: boolean,
    /** Started, but its audio is still downloading/converting */
    loading?: boolean,
};

/** Fade length for a start or stop: an explicit choice wins over the effect's own setting. */
const fadeMs = (enabled: boolean, override?: boolean): number => (override ?? enabled) ? FADE_MS : 0;

export type FadeDirection = 'in' | 'out';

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
                fadeIn: e.fadeIn,
                fadeOut: e.fadeOut,
                loading: Boolean(e.loading),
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
                fadeIn: e.fadeIn ?? false,
                fadeOut: e.fadeOut ?? false,
            }));

        this.emit('state-change', this.getState());
    }


    add(url: string, name: string, loop: boolean = false, volume: number = DEFAULT_VOLUME, fadeIn: boolean = false, fadeOut: boolean = false) {
        const soundEffect: SoundEffect = { url, name, loop, isPlaying: false, volume: assertVolume(volume), fadeIn, fadeOut };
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

    /**
     * What a soundboard press does: a looping effect toggles on/off, a one-shot
     * plays from the start. Returns whether the effect is playing afterwards.
     */
    trigger(name: string): boolean {
        const effect = this.effects.find((e) => e.name === name);
        if (!effect)
            throw new Error('Effect Manager | Effect not found');
        const wasPlaying = effect.isPlaying;
        if (wasPlaying)
            this.stop(name);
        if (!effect.loop || !wasPlaying)
            this.play(name);
        return effect.isPlaying;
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

    /** `fade` overrides the effect's fade-in setting for this play. */
    play(name: string, fade?: boolean) : void {
        if (!this.player)
            throw new Error('Effect Manager | No player available');
        const effect = this.effects.find((effect) => effect.name === name);
        if (!effect)
            throw new Error('Effect Manager | Effect not found');
        logger.info(`SoundEffectManager.play - name: ${name}, url: ${effect.url}, loop: ${effect.loop}`);
        effect.isPlaying = true;
        effect.loading = true;
        this.player.addStream(effect.url, `effect${effect.name}`, effect.loop, effect.volume, fadeMs(effect.fadeIn, fade));
        this.emit('effect-started', { name: effect.name, url: effect.url });
    }

    toggleLoop(name: string) : boolean {
        const se = this.effects.find((effect) => effect.name === name);
        if (!se)
            throw new Error('Effect Manager | Effect not found');

        se.loop = !se.loop;
        this.emit('effects-update', this.getState());
        return se.loop;
    }

    /** Toggles whether an effect fades in (on start) or out (on stop); returns the new setting. */
    toggleFade(name: string, direction: FadeDirection): boolean {
        const effect = this.effects.find(e => e.name === name);
        if (!effect)
            throw new Error('Effect Manager | Effect not found');
        const enabled = direction === 'in'
            ? effect.fadeIn = !effect.fadeIn
            : effect.fadeOut = !effect.fadeOut;
        this.emit('effects-update', this.getState());
        return enabled;
    }

    /** `fade` overrides the effect's fade-out setting for this stop. */
    stop(name: string, fade?: boolean) {
        if (!this.player)
            throw new Error('Effect Manager | No player available');
        const se = this.effects.find((effect) => effect.name === name);
        if (!se) {
            logger.warn(`Effect not found: ${name}`);
            return;
        }
        if (se.isPlaying) {
            logger.debug(`Stopping effect: ${name}`);
            this.player.stopById(`effect${name}`, fadeMs(se.fadeOut, fade));
            se.isPlaying = false;
            se.loading = false;
            this.emit('effect-stopped', { name: se.name });
        }
    }

    /** Stops every playing effect. Works without a player (just clears the flags). */
    stopAll(): void {
        for (const effect of this.effects) {
            if (!effect.isPlaying)
                continue;
            this.player?.stopById(`effect${effect.name}`, fadeMs(effect.fadeOut));
            effect.isPlaying = false;
            effect.loading = false;
            this.emit('effect-stopped', { name: effect.name });
        }
    }

    /** The mixer has this effect's audio and it's starting. */
    markReady(name: string): void {
        const effect = this.effects.find(e => e.name === name);
        if (!effect?.loading)
            return;
        effect.loading = false;
        this.emit('effects-update', this.getState());
    }

    /** The effect's audio couldn't be loaded: show it as stopped. */
    markFailed(name: string): void {
        const effect = this.effects.find(e => e.name === name);
        if (!effect?.isPlaying)
            return;
        logger.warn(`Effect Manager | Effect failed to load: ${name}`);
        effect.loading = false;
        effect.isPlaying = false;
        this.emit('effect-stopped', { name: effect.name });
    }

    /** Marks an effect as stopped after it finished playing on its own. */
    markEnded(name: string): void {
        const effect = this.effects.find((e) => e.name === name);
        if (!effect?.isPlaying)
            return;
        effect.isPlaying = false;
        this.emit('effect-stopped', { name: effect.name });
    }

    togglePause(name: string) : boolean {
        if (!this.player)
            throw new Error('Effect Manager | Unable to pause, no player created');

        const se = this.effects.find((effect) => effect.name === name);
        if (!se)
            throw new Error('Effect Manager | Effect not found');

        if (se.isPlaying)
            se.isPlaying = this.player.pauseById(`effect${name}`, fadeMs(se.fadeOut));
        else
            se.isPlaying = this.player.playById(`effect${name}`, fadeMs(se.fadeIn));

        this.emit('playback-status', { name: se.name, isPlaying: se.isPlaying });
        return se.isPlaying;
    }

    clear() {
        this.stopAll();
        this.effects = [];
        this.emit('effects-update', this.getState());
    }
}

export default SoundEffectManager;
