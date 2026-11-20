export const MIN_VOLUME = 0;
export const MAX_VOLUME = 100;
export const DEFAULT_VOLUME = 100;

/** Throws unless `volume` is a whole number from 0 to 100. */
export const assertVolume = (volume: number): number => {
    if (!Number.isInteger(volume) || volume < MIN_VOLUME || volume > MAX_VOLUME)
        throw new Error(`Volume must be a whole number from ${MIN_VOLUME} to ${MAX_VOLUME} (got ${volume})`);
    return volume;
};
