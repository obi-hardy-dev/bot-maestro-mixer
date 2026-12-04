# Existing Project Summary: Maestro (Discord bot)

## Overview
**Project Name:** maestro-bot (v0.1.0)
**Type:** Discord Bot + embedded REST/WebSocket API
**Purpose:** Discord bot for storytelling and ambient sound. It mixes a music playlist with layered, loopable sound effects into one voice stream. The companion dashboard is `../maestro-web`.
**Last Updated:** 2026-12-04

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
- express ^5 + socket.io ^4.8: control API (server-to-server) and live events for the web dashboard
- winston: logging
- dotenv: config

### Build/Dev Tools
- **Build:** `tsc` (`npm run build`), **dev:** `nodemon` (`npm start`), **prod:** `node dist/index.js`
- **Tests:** Jest + ts-jest (`npm test`), with a `coverage/` dir present
- **Package Manager:** npm
- **Linting/Formatting:** ESLint 9 + typescript-eslint + @stylistic (no Prettier: it can't keep single-statement bodies on their own line)

## Project Structure
```
Maestro/
├── src/
│   ├── index.ts              Client setup, button + slash-command dispatch, starts API on ready
│   ├── config.ts             Requires DISCORD_TOKEN, DISCORD_CLIENT_ID (throws if missing)
│   ├── deploy-commands.ts    Per-guild slash-command registration
│   ├── ConnectionManager.ts  Per-guild state: voice conn + MusicPlayer + SoundEffectManager + mixer
│   ├── AudioMixer.ts         DynamicAudioMixer: buffers and mixes PCM streams, emits song-done / silence-timeout
│   ├── MusicPlayer.ts        Playlist, loop, prev/next, music volume
│   ├── SoundEffectManager.ts Named effects, loop/pause, per-effect volume
│   ├── SceneStore.ts         Per-guild projects and scenes (JSON, atomic writes)
│   ├── Soundboard.ts         /soundboard buttons: rendering, presses, live message updates
│   ├── api/server.ts         Express + Socket.IO control API (default port 3001)
│   ├── api/web-token.ts      Signed short-lived socket tokens for dashboard browsers
│   ├── commands/             musicplayer, soundeffects, volume, scene, project, soundboard, management (clear/showcontrols/clearcache), ping
│   ├── types/api.ts          GuildState / ApiResponse / WSEvent shared shapes
│   └── utils/                youtube (yt-dlp + cache), spotify, logger, RingBuffer, Interaction helper
├── tests/                    AudioMixer, MusicPlayer, SoundEffectManager, spotify, youtube
├── docs/features/            Feature specs (Jarvis feature-spec template)
└── data/scenes/              Per-guild projects and scenes (gitignored)
```

## Current State

### What Works (per code and commit history)
- Joining voice and playing a YouTube/Spotify/direct-URL playlist with loop, prev and next
- Layered sound effects mixed on top of music
- Volume per layer (`/volume master|music|effect|show`), ramped to avoid clicks
- Projects and scenes (`/project ...`, `/scene save|load|list|delete`): saved mixes per campaign, stored in `data/scenes/<guildId>.json`
- Button controls via `/showcontrols`
- Auto-disconnect after a silence timeout (through the mixer)
- API endpoints (all return the full guild or scenes state): `/health`, `/guilds` (every server the bot is in), `/state/:guildId`, `/voice/:guildId/join|leave`, `/music/:guildId/play|toggle|next|prev|stop|add|remove|loop`, `/effects/:guildId/trigger|stop|stop-all|add|remove|loop`, `/volume/:guildId`, `/scenes/:guildId[/save|load|delete]`, `/projects/:guildId/create|switch|delete`. Works for any server the bot is in, not just ones already used.

### Known Issues

### Tech Debt
- Types are duplicated by hand between the bot (`src/types/api.ts`) and the web app (`lib/botApi.ts`)
- 9 explicit `any` types (lint warnings)

## Improvement Opportunities

### Done (2026-11-16, branch `cleanup`)
- [x] Restored tsconfig, jest and nodemon configs; clean `npm ci`; committed the API and yt-dlp work
- [x] Expanded `.gitignore`; deleted root junk (player-script dumps, logs, empty mp3s and folders)
- [x] Jest loads `tests/setup.ts` and ignores `dist/`; added `.env.example`
- [x] Removed dead `stop.ts`/`reload.ts` and unused youtube stream variants
- [x] Fixed the empty-channel auto-disconnect (now uses ConnectionManager and ignores bots)

### Next
- [x] Approved install scripts; bundled ffmpeg-static used everywhere (2026-11-17)
- [x] API refuses to start without `BOT_API_SECRET`; constant-time auth check (2026-11-17)
- [x] Socket.IO accepts the shared secret or a short-lived signed web token limited to the user's guilds (2026-11-24)
- [x] Live volume over the socket (`set-volume` with an ack), same guild rules as `subscribe` (2026-11-25)
- [x] Mixer lead cut from 500 ms to 200 ms (`MIX_LEAD_MS`); pausing no longer adds another 500 ms; output keeps fractional frames so the lead doesn't drain (2026-11-25)
- [x] Fades (`FADE_MS` = 1 s): music fades in on play/resume and out on pause/stop/skip; effects have separate `fadeIn` / `fadeOut` flags (off by default; saved in scenes; `/addeffect fadein: fadeout:`, `/togglefadeeffect direction:`, API actions `fade-in` / `fade-out`; `/playeffect` and `/stopeffect` take a one-off `fade` override); loop repeats never fade (2026-11-25)
- [x] Streams stopped or replaced while still loading are discarded instead of starting late (2026-11-25)
- [x] Looping track restarts instantly, without a fade in (2026-11-25)
- [x] Playlist import (`src/utils/playlist.ts`): Spotify playlists/albums/tracks and YouTube playlists via `/add`, `/playurl` and the API `add` action. Spotify tracks are stored by name (`Track.search`) and matched on YouTube when they come up; the next track is matched, downloaded and converted while the current one plays; tracks with no match are marked `unavailable` and skipped. Spotify's public pages expose only the first 100 tracks of a playlist (2026-11-25)
- [x] PCM conversions write to `.part` then rename, and concurrent conversions of one video are shared, so a prefetch can't hand playback a half-written file (2026-11-25)
- [x] Uploaded sound files (`src/SoundLibrary.ts`): anything ffmpeg can read (audio, or video with sound) is converted once to 48 kHz Opus in `.sounds/<uuid>.ogg` (~1 MB/min, ~20 ms to start); effect url `upload:<uuid>`. API `POST /effects/:guildId/upload?name=&loop=&volume=&fadeIn=&fadeOut=` (raw body), `/addeffect name: file:` in Discord. Limit `MAX_UPLOAD_MB` (default 100). Files are kept when an effect is removed, since scenes may still use them (2026-11-25)
- [x] Server deploy (`deploy/`): Docker Compose (bot, web, Caddy HTTPS); `deploy/deploy.ps1` ships committed code + checked `prod.env` files over SSH (git bundles, no GitHub); `deploy/cookies.ps1` swaps in fresh YouTube cookies and tests them; the bot DMs the owner when YouTube rejects its cookies (2026-11-26)
- [x] Playback starts while a track downloads: yt-dlp streams into `<id>.opus.part` and `GrowingFileReader` follows it into ffmpeg, so a new 10-hour track starts in ~2 s instead of after the full download (~105 s). Any number of listeners can follow one download; the finished file is cached as before; tracks being played jump ahead of queued prefetches (2026-11-26)
- [x] Home tunnel instead of cookies (2026-12-04): YouTube's bot check blocks the server's IP (also Cloudflare WARP; PO tokens don't help; a browser signed in on the server gets signed out by Google within minutes), but a home connection needs no cookies. `deploy/home-tunnel.ps1` sets up a restricted `maestro-tunnel` SSH login on the server and a Windows scheduled task (starts at logon, reconnects itself) that keeps `ssh -R 172.17.0.1:1080` up: a SOCKS proxy only the server's containers can reach. The bot checks `YTDLP_PROXY` every 30 s and sends yt-dlp through it without cookies while it's up, falling back to `YTDLP_COOKIES` otherwise. README "Home tunnel" covers moving it to a Raspberry Pi (systemd unit)
- [x] Title lookups and stored links use just `watch?v=<id>`: a Mix link (`&list=RD...&start_radio=1`) made `--dump-single-json` fetch the whole Mix and the title stayed "Loading..." forever. Playlist pages (`youtube.com/playlist?list=`) still import every track; URL helpers live in `src/utils/youtubeUrl.ts` (2026-12-04)
- [ ] `tests/integration/youtube.test.ts` doesn't compile (imports the removed `getAudioStreamReliable`); fix before relying on `npm run test:integration`. Don't run YouTube network tests unasked: server traffic goes through the user's home connection
- [x] Replaced deprecated `ephemeral` / `ready` (2026-11-17)
- [x] Leaves an empty voice channel after a 2-minute grace period (`EMPTY_CHANNEL_TIMEOUT_MS`)
- [x] ESLint (typescript-eslint + @stylistic) mirrors coding-styles; `npm run lint` / `lint:fix`. 9 `any` warnings left.
- [x] `npm test` is offline (~3s); `npm run test:integration` runs network tests; `test:all` runs both
- [ ] Share the API types with maestro-web; finish the dashboard (parked)

## Environment & Configuration
- `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`: required
- `BOT_API_PORT` (default 3001), `BOT_API_SECRET`, `WEB_URL` (CORS origin, default http://localhost:3000)
- `YTDLP_PROXY` (home tunnel, e.g. `socks5://host.docker.internal:1080`; used while it answers), `YTDLP_COOKIES` (fallback cookies.txt), `YTDLP_AUTO_UPDATE`
- `.env.example`: missing
- External binaries: yt-dlp (via youtube-dl-exec) and ffmpeg (ffmpeg-static)

## Testing
- `npm test`: 116 offline tests (~3s). `npm run test:integration`: 23 network tests (~30s). All passing as of 2026-11-17.

## Deployment
- Hetzner VPS (Finland, 1 vCPU / 1 GB + 2 GB swap) running `deploy/docker-compose.yml`; guide in `deploy/README.md`, plan in `docs/deployment-plan.md`. Update with `.\deploy\deploy.ps1`.

## Next Steps (Prioritized)
1. ~~Volume and scenes~~, ~~live events~~, ~~soundboard buttons~~, ~~web security + dashboard~~, ~~real-time volume~~, ~~fades~~, ~~playlist import~~ (all done)
2. ~~Uploaded sound files for effects~~ (done)
3. Share API types and web-token code between Maestro and maestro-web (currently copied)
4. ~~Start playback while a long track is still downloading~~ (done)
5. Later: Spotify developer credentials to import playlists past the first 100 tracks

---
**Usage:** `Based on maestro-summary.md: [task]. Follow Jarvis/config/coding-styles.yaml`
