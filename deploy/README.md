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

If you're blocked, try YouTube cookies:

1. **(Windows)** In a **new private/incognito window**, sign in to YouTube with a **throwaway**
   Google account. In that same tab, go to `https://www.youtube.com/robots.txt`, export the
   cookies with a browser extension ("Get cookies.txt LOCALLY" for Chrome/Edge, "cookies.txt"
   for Firefox), then **close the private window right away**. Don't sign out or keep browsing:
   either one makes YouTube rotate the cookies and the exported file stops working.
2. **(Windows)** Copy it up (the extension may name it `www.youtube.com_cookies.txt`):
   ```powershell
   scp "$HOME\Downloads\www.youtube.com_cookies.txt" root@SERVER_IP:/root/cookies.txt
   ```
3. Retry with cookies and Deno (yt-dlp uses it to solve YouTube's checks):
   ```bash
   apt install -y unzip && curl -fsSL https://deno.land/install.sh | sh -s -- -y
   export PATH="$HOME/.deno/bin:$PATH"
   yt-dlp --cookies /root/cookies.txt -f bestaudio -o '/tmp/test.%(ext)s' 'https://www.youtube.com/watch?v=VIDEO_ID'
   ```

If that works, keep the file; step 6 gives it to the bot. Treat it like a password.

## 3. Install Docker

```bash
curl -fsSL https://get.docker.com | sh
docker --version
```

**On a 1 GB server, add swap** (building the dashboard needs more memory than running it):
```bash
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
free -h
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
On the server (master is the version to run):
```bash
mkdir -p ~/maestro && cd ~/maestro
git clone -b master ~/maestro.bundle Maestro
git clone -b master ~/maestro-web.bundle maestro-web
```

## 6. Settings

```bash
cd ~/maestro/Maestro/deploy
cp .env.example .env && cp bot.env.example bot.env && cp web.env.example web.env
nano .env       # MAESTRO_DOMAIN=maestro.yourdomain.com
nano bot.env    # DISCORD_TOKEN, DISCORD_CLIENT_ID, BOT_API_SECRET (copy from your local Maestro .env)
nano web.env    # DISCORD_CLIENT_ID/SECRET, NEXTAUTH_SECRET, BOT_API_SECRET (from your local maestro-web .env)
chmod 600 bot.env web.env

# YouTube cookies, if you needed them in step 2
mkdir -p secrets && mv /root/cookies.txt secrets/cookies.txt
chmod 644 secrets/cookies.txt   # readable by the bot inside its container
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

Commit your changes, then **(Windows)** from the Maestro folder:
```powershell
.\deploy\deploy.ps1 -Server root@SERVER_IP   # the first time; the server is remembered
.\deploy\deploy.ps1                          # after that
.\deploy\deploy.ps1 -Only bot                # just the bot (or -Only web)
.\deploy\deploy.ps1 -Branch feature/x        # try a branch other than master
```
It bundles the branch from both repos, copies them up, rebuilds one service at a time,
clears build leftovers, and waits until everything is healthy (or shows the logs if not).
Only committed code is deployed.

It also sends your settings: `Maestro\prod.env` becomes the server's `bot.env` and
`maestro-web\prod.env` its `web.env` (both gitignored). They're checked first: required
values present, `BOT_API_SECRET` the same in both, `OWNER_ID` a real user ID. Your local
files win, so make setting changes there rather than on the server. To leave the
server's settings alone: `.\deploy\deploy.ps1 -SkipEnv`.

If Windows refuses to run scripts, allow your own once:
`Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.

### Automatic cookies

Exported cookies stop working once YouTube rotates the session (here, within days). The
`browser` service avoids re-exporting by hand: it keeps a real Chromium profile signed in
to the throwaway account, opens YouTube for a minute every 6 hours (`REFRESH_HOURS` in
`docker-compose.yml`), then writes the current cookies to the `browser-cookies` volume.
The bot uses whichever is newer: that file or one sent with `cookies.ps1`.

Sign in once (and again only if Google signs it out; the bot DMs you). The server has no
screen, so the browser's window is shown in your own browser over an SSH tunnel:

1. Deploy as usual (`.\deploy\deploy.ps1`); that builds and starts `browser`.
2. **(Windows)** From the Maestro folder:
   ```powershell
   .\deploy\browser-signin.ps1
   ```
   `http://localhost:6080` opens with the server's Chromium in it. Sign in to the
   **throwaway** Google account, check YouTube shows the account, then close that
   Chromium window with its X (top right). The script exports the cookies and checks
   YouTube accepts them.

   **If Google asks for a phone number** (common when signing in from a server), close
   the window and sign in from your PC instead. Start Docker Desktop, then:
   ```powershell
   .\deploy\browser-signin.ps1 -Local
   ```
   The same browser runs in Docker on your PC, so Google sees your home connection. After
   you close its window, the signed-in profile (without caches) is copied to the server,
   which opens YouTube with it and exports the cookies. The local copy is deleted. If the
   server then logs "NOT SIGNED IN", Google ended the session when it moved.

Check on it with `docker compose logs browser`: each refresh logs "Exported fresh
cookies", or "NOT SIGNED IN" when it needs you. The tunnel and port 6080 exist only
while the sign-in script runs, and only on the server's localhost. The `browser-profile`
volume holds a signed-in session: treat it like a password.

### When YouTube downloads start failing

The bot DMs you when YouTube starts rejecting its cookies (then at most every 6 hours
until it's fixed). First try `.\deploy\browser-signin.ps1` (above). Or by hand:

1. **(Windows)** Export fresh cookies as in step 2, point 1.
2. **(Windows)** From the Maestro folder:
   ```powershell
   .\deploy\cookies.ps1
   ```
   It takes the newest `*cookies*.txt` from Downloads, swaps it in on the server (no
   restart needed), checks that YouTube accepts it, and deletes the local copy.

If downloads fail without that DM, yt-dlp may be out of date: it updates itself each
time the bot starts, so try `docker compose restart bot`.

### Switching back to running the bot on your PC

`docker compose stop bot` on the server first, for the same one-token reason.
