# Server setup: Maestro on a small VPS

Bot + dashboard + HTTPS on one server with Docker Compose. These steps assume
Hetzner (Germany, x86) and Ubuntu 24.04, but any Ubuntu VPS works the same way.

Commands marked **(Windows)** run in PowerShell on your PC; the rest run on the server.

## 1. Create the server

1. **(Windows)** Make an SSH key if you don't have one (press Enter for the defaults):
   ```powershell
   ssh-keygen -t ed25519 -C maestro
   Get-Content $HOME\.ssh\id_ed25519.pub   # copy this line
   ```
2. Hetzner Cloud console → **Add Server**:
   - Location: Nuremberg or Falkenstein (Germany)
   - Image: **Ubuntu 24.04**
   - Type: shared vCPU, **x86 (Intel/AMD)**, 2 vCPU / 4 GB (CX22 or its current equivalent)
   - SSH key: paste the line you copied
   - Firewall: create one allowing inbound **TCP 22, 80, 443** and **UDP 443**
3. Note the server's IPv4 address. **(Windows)** Connect:
   ```powershell
   ssh root@SERVER_IP
   ```

## 2. Go/no-go: can this server download from YouTube?

```bash
apt update && apt -y upgrade
apt install -y python3
curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp
chmod +x /usr/local/bin/yt-dlp
yt-dlp -f bestaudio -o '/tmp/test.%(ext)s' 'https://www.youtube.com/watch?v=VIDEO_ID'   # a video you normally use
```

- A file appears in `/tmp`: **go**.
- "Sign in to confirm you're not a bot" or a 403: **stop here**. There are workarounds
  (a cookies file from a logged-in browser, or another region/provider).

## 3. Install Docker

```bash
curl -fsSL https://get.docker.com | sh
docker --version
```

## 4. Point a subdomain at the server

At whoever manages your domain's DNS, add an **A record**:
`maestro.yourdomain.com` → `SERVER_IP`. It can take a few minutes to work.

## 5. Copy the code (no GitHub needed)

**(Windows)** Package each repo into a single file and copy both up:
```powershell
cd C:\dev\projects\bots\Maestro;     git bundle create ..\maestro.bundle --all
cd C:\dev\projects\bots\maestro-web; git bundle create ..\maestro-web.bundle --all
cd C:\dev\projects\bots
scp maestro.bundle maestro-web.bundle root@SERVER_IP:~
```
On the server (use the branch you want to run, e.g. `feature/deploy-prep` or `master`):
```bash
mkdir -p ~/maestro && cd ~/maestro
git clone -b feature/deploy-prep ~/maestro.bundle Maestro
git clone -b feature/deploy-prep ~/maestro-web.bundle maestro-web
```

## 6. Settings

```bash
cd ~/maestro/Maestro/deploy
cp .env.example .env && cp bot.env.example bot.env && cp web.env.example web.env
nano .env       # MAESTRO_DOMAIN=maestro.yourdomain.com
nano bot.env    # DISCORD_TOKEN, DISCORD_CLIENT_ID, BOT_API_SECRET (copy from your local Maestro .env)
nano web.env    # DISCORD_CLIENT_ID/SECRET, NEXTAUTH_SECRET, BOT_API_SECRET (from your local maestro-web .env)
chmod 600 bot.env web.env
```

Discord Developer Portal → your app → OAuth2 → Redirects: add
`https://maestro.yourdomain.com/api/auth/callback/discord`.

## 7. Start it

> **Stop the bot on your PC first.** Two copies running with the same token would both
> answer every command.

```bash
cd ~/maestro/Maestro/deploy
docker compose up -d --build      # first build takes a few minutes
docker compose ps                 # all three should be "running" / "healthy"
docker compose logs -f bot        # Ctrl+C to stop watching
```

Open `https://maestro.yourdomain.com`, sign in, join a voice channel, and play something.
In each Discord server, type `!maestroupdate` once.

## Everyday commands

| What | Command (in `~/maestro/Maestro/deploy`) |
|---|---|
| Status | `docker compose ps` |
| Logs | `docker compose logs -f bot` (or `web`, `caddy`) |
| Restart | `docker compose restart bot` |
| Stop everything | `docker compose down` (data is kept in volumes) |
| Disk use | `docker system df -v` and `df -h /` |

### Updating to new code

**(Windows)** make new bundles and `scp` them up as in step 5, then on the server:
```bash
cd ~/maestro/Maestro && git pull ~/maestro.bundle feature/deploy-prep
cd ~/maestro/maestro-web && git pull ~/maestro-web.bundle feature/deploy-prep
cd ~/maestro/Maestro/deploy && docker compose up -d --build
```

### Switching back to running the bot on your PC

`docker compose stop bot` on the server first, for the same one-token reason.
