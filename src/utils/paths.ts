import path from 'path';

/**
 * Where Maestro keeps what it writes. In production set DATA_DIR (e.g. a Docker
 * volume) and everything lives under it; without it, the original local layout is used.
 */
const DATA_DIR = process.env.DATA_DIR;

export const paths = {
    /** Projects and scenes (keep and back up) */
    scenes: DATA_DIR ? path.join(DATA_DIR, 'scenes') : path.join('data', 'scenes'),
    /** Uploaded sound files (keep and back up) */
    sounds: DATA_DIR ? path.join(DATA_DIR, 'sounds') : path.join(process.cwd(), '.sounds'),
    /** Downloaded YouTube audio (disposable; size-capped) */
    audioCache: DATA_DIR ? path.join(DATA_DIR, 'cache') : path.join(process.cwd(), '.audio-cache'),
    /** Raw PCM cache from older versions; removed on startup */
    legacyPcmCache: path.join(DATA_DIR ?? process.cwd(), '.audio-cache-pcm'),
};
