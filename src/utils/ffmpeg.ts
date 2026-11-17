import ffmpegStatic from 'ffmpeg-static';

// Prefer the bundled ffmpeg binary; fall back to PATH if it isn't available for this platform
export const FFMPEG_PATH: string = ffmpegStatic ?? 'ffmpeg';

export default FFMPEG_PATH;
