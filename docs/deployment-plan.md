# Deployment plan: Maestro + dashboard

**Status:** proposed (2026-11-25)
**Inputs:** open to other communities but niche (well under 100 servers; Discord requires verification past 100), budget ~$5–15/month, dashboard public on a subdomain with HTTPS. The website currently runs on a small AWS instance (t2/t3/t4g micro/small).

## Recommendation

Run Maestro (bot + dashboard) on **its own small VPS**, not on the website's instance.

| | Share the website's micro instance | Own small VPS (recommended) |
|---|---|---|
| Memory | Bot ~200–300 MB + ffmpeg spikes + Next.js ~200 MB, next to the website on 1–2 GB: real risk of the OS killing something | 2–4 GB to itself |
| CPU | t-series instances run on CPU credits. The mixer works every 10 ms while connected, and ffmpeg conversions burst. Spent credits throttle **the website** too | Steady CPU, no credit system on most VPSs |
| Disk | A full disk takes down the website as well | Contained; capped by the storage limits below |
| Failures | Bot problems can affect the website | Isolated |
| Cost | $0 extra | ~$5–12/month |

### Host options

Prices are approximate. Check current pricing before choosing.

| Option | Specs to aim for | ~Cost | Notes |
|---|---|---|---|
| **Hetzner Cloud** | 2 vCPU, 4 GB, 40 GB | ~€4–6 in Germany; ~$20 in the US | Cheap only in the EU. From the US, a German server adds ~100–150 ms to playback and volume changes |
| **DigitalOcean / Vultr** | 1–2 vCPU, 2 GB, 50 GB | ~$12 | Simple, good docs |
| **AWS Lightsail** | 2 GB, 60 GB | ~$10–12 | Stays in your AWS account; flat price includes transfer |
| Home PC + Cloudflare Tunnel | — | $0 | Home IPs are rarely blocked by YouTube, but it only runs while the PC is on |

**Step 0 (go/no-go):** YouTube often blocks downloads from data-centre IPs. Before setting anything else up, create the server and run one `yt-dlp` download on it (commands in Phase 2). If it's blocked, either give yt-dlp a cookies file from a logged-in browser, or try another provider or region.

## How it fits together

```
                       maestro.yoursite.com (HTTPS)
Browser ──────────────► Caddy (ports 80/443, auto HTTPS)
                          ├── /socket.io/*  ──► bot:3001  (live updates; token-checked)
                          └── everything else ► web:3000  (Next.js dashboard)
                                                   │
                                                   └── server-to-server ──► bot:3001 REST (secret; never public)
Discord  ◄──── voice/gateway ──── bot
```

- **Docker Compose** with three services: `bot`, `web`, `caddy`. Each gets a memory limit, restarts automatically, and has its logs capped.
- **Caddy** gets and renews the HTTPS certificate on its own. It only exposes the dashboard and the bot's `/socket.io` path. The bot's REST API stays on the private Docker network.
- Live updates then share the dashboard's origin, so `NEXT_PUBLIC_BOT_WS_URL` and the bot's `WEB_URL` are both `https://maestro.yoursite.com`.

### Data

| Path (bot) | What | Keep? |
|---|---|---|
| `data/scenes/` | Projects and scenes | **Yes, back up** |
| `.sounds/` | Uploaded sound files | **Yes, back up** |
| `.audio-cache/` | Downloaded YouTube audio | Disposable (re-downloads) |
| `.audio-cache-pcm/` | Raw audio cache | Removed by the storage-limits change |

Each path is a Docker volume, so rebuilding or updating the container never loses it.

## Costs (monthly)

| Item | Estimate |
|---|---|
| VPS | $5–12 |
| Backups (provider snapshots, or a few GB in S3) | ~$1 |
| Bandwidth (voice ~64 kbps per active server; YouTube downloads and uploads are inbound) | Included in the VPS or free tier |
| Domain | Existing (one new DNS record) |
| **Total** | **~$6–13** |

## Phases

### Phase 1: code prep (Claude)
- [x] **Storage limits:** play from the Opus cache via ffmpeg and drop the raw audio cache (~12× less disk); cap the download cache (`CACHE_MAX_GB`, default 5, least recently played evicted first); cap uploads per server (`UPLOAD_QUOTA_MB`, default 1024) and clean up files no effect or scene uses
- [x] **Configurable paths:** one `DATA_DIR` for scenes, uploads and caches, so a single volume holds them
- [x] Dockerfiles for bot and web. The bot image needs `python3` for yt-dlp on Linux; ffmpeg comes from `ffmpeg-static` (x64 and ARM)
- [x] `docker-compose.yml`, `Caddyfile`, `.env.production.example` for both apps
- [x] Health checks (`/health` already exists on the bot)
- [x] **Open-use safeguards:** limit simultaneous downloads (e.g. 2) so imports can't overload the server; `BLOCKED_GUILDS` so Maestro leaves listed servers; owner-only commands to remove one uploaded file or all of a server's uploads (takedown requests)
- [x] **Terms & Privacy page** on the dashboard: what's stored (scenes, uploads, server IDs), what may be uploaded, removal contact. Link it in the Discord Developer Portal
- [ ] Build the images locally (needs Docker Desktop running)

Deploy files: `deploy/docker-compose.yml`, `deploy/Caddyfile`, `deploy/*.env.example`; Dockerfiles in both repos.

### Phase 2: server setup (you, with step-by-step notes)
- [ ] Create the VPS (Ubuntu LTS), add your SSH key, firewall: allow 22, 80, 443 only
- [ ] **Go/no-go:** `yt-dlp` test download from the server
- [ ] Install Docker
- [ ] DNS: `A` record `maestro.yoursite.com` → server IP

### Phase 3: deploy
- [ ] Clone both repos, fill in the two `.env` files on the server (never committed)
- [ ] `docker compose up -d --build`
- [ ] Discord Developer Portal: add redirect `https://maestro.yoursite.com/api/auth/callback/discord`
- [ ] Sign in, join a voice channel, play something; `!maestroupdate` in each server
- [ ] Developer Portal: turn on "Public Bot" and share the invite link where you want it

### Phase 4: safety nets
- [ ] Nightly backup of `data/scenes` and `.sounds` (provider snapshots or a small script to S3)
- [ ] Disk usage alert (provider monitoring or a cron email at 80%)
- [ ] Update routine: `git pull && docker compose up -d --build` (CI can come later)

## Later (before larger communities join)
- "DJ role" per server: admins choose who can control Maestro (today any member can)

## Open questions
- Which host (Hetzner, DigitalOcean, Lightsail, or home)?
- Where is the domain's DNS managed (Route 53, registrar, Cloudflare)?
- x64 or ARM server (Hetzner and Lightsail offer both; the images will build for either)?
