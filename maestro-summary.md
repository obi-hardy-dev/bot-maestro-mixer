# Existing Project Summary: Maestro (Discord bot)

## Overview
**Project Name:** maestro-bot (v0.1.0)
**Type:** Discord Bot + embedded REST/WebSocket API
**Purpose:** Discord bot for storytelling and ambient sound. It mixes a music playlist with layered, loopable sound effects into one voice stream. The companion dashboard is `../maestro-web`.
**Last Updated:** 2026-11-16

## Tech Stack

### Core
- **Language:** TypeScript (^5.4), CommonJS output to `dist/`
- **Framework:** discord.js ^14.14, @discordjs/voice ^0.19
- **Runtime:** Node (types pinned to @types/node ^20)

### Dependencies
- @discordjs/voice, @discordjs/opus, prism-media, sodium-native, libsodium-wrappers, @snazzah/davey: voice transport and encryption
- ffmpeg-static: converts direct audio URLs to PCM
- youtube-dl-exec (yt-dlp): downloads YouTube audio, cached in `.audio-cache/` and `.audio-cache-pcm/`
- spotify-url-info: resolves Spotify links, which are then searched on YouTube
- express ^5 + cors + socket.io ^4.8: control API and live events for the web dashboard
- winston: logging
- dotenv: config

### Build/Dev Tools
- **Build:** `tsc` (`npm run build`), **dev:** `nodemon` (`npm start`), **prod:** `node dist/index.js`
- **Tests:** Jest + ts-jest (`npm test`), with a `coverage/` dir present
- **Package Manager:** npm
- **Linting/Formatting:** none

## Project Structure
```
Maestro/
├── src/
│   ├── index.ts              Client setup, button + slash-command dispatch, starts API on ready
│   ├── config.ts             Requires DISCORD_TOKEN, DISCORD_CLIENT_ID (throws if missing)
│   ├── deploy-commands.ts    Per-guild slash-command registration
│   ├── ConnectionManager.ts  Per-guild state: voice conn + MusicPlayer + SoundEffectManager + mixer
│   ├── AudioMixer.ts         DynamicAudioMixer: buffers and mixes PCM streams, emits song-done / silence-timeout
│   ├── MusicPlayer.ts        Playlist, loop, prev/next, save/load
│   ├── SoundEffectManager.ts Named effects, loop/pause, save/load
│   ├── api/server.ts         Express + Socket.IO control API (default port 3001)
│   ├── commands/             musicplayer, soundeffects, management (save/load/clear/showcontrols/clearcache), ping, stop
│   ├── types/api.ts          GuildState / ApiResponse / WSEvent shared shapes
│   └── utils/                youtube (yt-dlp + cache), spotify, logger, RingBuffer, Interaction helper
├── tests/                    AudioMixer, MusicPlayer, SoundEffectManager, spotify, youtube
└── semanager/                Saved per-guild state JSON (`<guildId>-save.json`)
```

## Current State

### What Works (per code and commit history)
- Joining voice and playing a YouTube/Spotify/direct-URL playlist with loop, prev and next
- Layered sound effects mixed on top of music
- Save/load of guild setups, plus button controls via `/showcontrols`
- Auto-disconnect after a silence timeout (through the mixer)
- API endpoints: `/health`, `/guilds`, `/state/:guildId`, `/music/:guildId/:action`, `/effects/...`, `/state/:guildId/apply`

### Known Issues
- No `.env` yet: copy `.env.example` and fill in. `config.ts` throws without DISCORD_TOKEN and DISCORD_CLIENT_ID.
- npm blocks install scripts until approved, so @discordjs/opus, ffmpeg-static and youtube-dl-exec haven't run theirs. Run `npm approve-scripts ...` then `npm rebuild`.
- `convertToPcm` in `utils/youtube.ts` spawns `ffmpeg` from PATH rather than using ffmpeg-static.
- If `BOT_API_SECRET` is unset, the API runs unauthenticated (it only logs a warning).
- The youtube and spotify tests hit the network and download real audio (~30s, ~39MB PCM cache).

### Tech Debt
- `ephemeral: true` is deprecated in discord.js 14 (use `flags: MessageFlags.Ephemeral`)
- Types are duplicated by hand between the bot (`src/types/api.ts`) and the web app (`lib/botApi.ts`)
- No ESLint/Prettier

## Improvement Opportunities

### Done (2026-11-16, branch `cleanup`)
- [x] Restored tsconfig, jest and nodemon configs; clean `npm ci`; committed the API and yt-dlp work
- [x] Expanded `.gitignore`; deleted root junk (player-script dumps, logs, empty mp3s and folders)
- [x] Jest loads `tests/setup.ts` and ignores `dist/`; added `.env.example`
- [x] Removed dead `stop.ts`/`reload.ts` and unused youtube stream variants
- [x] Fixed the empty-channel auto-disconnect (now uses ConnectionManager and ignores bots)

### Next
- [ ] Approve install scripts; use ffmpeg-static in `convertToPcm`
- [ ] Require `BOT_API_SECRET` (fail closed)
- [ ] Replace deprecated `ephemeral` replies
- [ ] Add ESLint + Prettier aligned with `Jarvis/config/coding-styles.yaml`
- [ ] Split network tests out of the default `npm test`
- [ ] Share the API types with maestro-web; finish the dashboard (parked)

## Environment & Configuration
- `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`: required
- `BOT_API_PORT` (default 3001), `BOT_API_SECRET`, `WEB_URL` (CORS origin, default http://localhost:3000)
- `.env.example`: missing
- External binaries: yt-dlp (via youtube-dl-exec) and ffmpeg (ffmpeg-static)

## Testing
- 139 Jest tests in 5 suites, all passing as of 2026-11-16 (`npm test`, ~30s, needs network)

## Deployment
- No deployment config found. Running it is manual (`npm run build && npm run start:prod`).

## Next Steps (Prioritized)
1. Create `.env` and approve install scripts; do a live smoke test in Discord
2. API auth fail-closed; ephemeral deprecation
3. Linting and formatting
4. maestro-web (parked)

---
**Usage:** `Based on maestro-summary.md: [task]. Follow Jarvis/config/coding-styles.yaml`
