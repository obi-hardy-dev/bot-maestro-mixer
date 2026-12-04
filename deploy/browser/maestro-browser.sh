#!/usr/bin/env bash
# Keeps a real Chromium profile signed in to the throwaway YouTube account and exports
# its cookies to /cookies/cookies.txt, which the bot reads (YTDLP_COOKIES).
#
# YouTube rotates the session cookies while YouTube is open in a browser, which is why a
# one-off export stops working. Here the browser and the export stay in step: every
# refresh opens YouTube for a minute (letting it rotate), closes Chromium, then exports.
# Between refreshes nothing is open, so the exported file stays valid.
#
#   loop     (default) refresh now, then every REFRESH_HOURS
#   refresh  one refresh and export
#   signin   show the browser on port 6080 (noVNC) to sign in; exports when you close it
#   import   replace the profile with /import/profile.tgz (signed in on your PC), then refresh
set -euo pipefail

PROFILE=/profile
OUT=/cookies/cookies.txt
REFRESH_HOURS="${REFRESH_HOURS:-6}"
VISIT_SECONDS="${VISIT_SECONDS:-60}"
export DISPLAY=:99

log() { echo "[browser] $(date -u +%FT%TZ) $*"; }

# One Chromium at a time on the profile, across containers (the loop and a sign-in run)
lock_profile() {
    exec 9> "$PROFILE/.maestro.lock"
    if ! flock -w 300 9; then
        log "The profile is busy (another refresh or sign-in); try again shortly"
        exit 1
    fi
    # Left behind if Chromium was killed; it refuses to start while they name another host
    rm -f "$PROFILE"/Singleton*
}

start_display() {
    Xvfb :99 -screen 0 1280x800x24 -nolisten tcp > /dev/null 2>&1 &
    for _ in $(seq 50); do
        [ -e /tmp/.X11-unix/X99 ] && return
        sleep 0.1
    done
    log "The virtual screen didn't start"
    exit 1
}

stop_display() {
    pkill -x Xvfb 2> /dev/null || true
    sleep 0.5
    rm -f /tmp/.X99-lock /tmp/.X11-unix/X99
}

# --password-store=basic: cookies are encrypted with Chromium's fixed key rather than a
# desktop keyring (there is none here), which yt-dlp reads as "basictext".
# --no-sandbox: Chromium's sandbox needs privileges a container doesn't have; the
# container is the boundary, and it only ever opens Google and YouTube.
chromium_args=(
    --user-data-dir="$PROFILE"
    --password-store=basic
    --no-sandbox
    --disable-dev-shm-usage
    --disable-gpu
    --no-first-run
    --no-default-browser-check
    --disable-features=Translate,MediaRouter
    --window-position=0,0
    --window-size=1280,800
)

# Newer Chromium keeps cookies in Default/Network/, older in Default/
signed_in_before() { [ -f "$PROFILE/Default/Network/Cookies" ] || [ -f "$PROFILE/Default/Cookies" ]; }

# Writes the profile's cookies to $OUT. Only replaces the file when the export has a
# signed-in YouTube session, so a signed-out browser doesn't wipe a working file.
export_cookies() {
    local tmp="$OUT.tmp"
    rm -f "$tmp"
    # yt-dlp saves --cookies on exit; with no URL it exits with a usage error, which is fine
    yt-dlp --ignore-config --cookies-from-browser "chromium+basictext:$PROFILE" --cookies "$tmp" > /dev/null 2>&1 || true
    if [ ! -s "$tmp" ]; then
        log "Export failed: yt-dlp wrote no cookies"
        return 1
    fi
    if ! grep -q 'youtube\.com.*LOGIN_INFO' "$tmp" || ! grep -qE '__Secure-3PSID|SAPISID' "$tmp"; then
        rm -f "$tmp"
        log "NOT SIGNED IN: the browser has no YouTube session. Run deploy\\browser-signin.ps1 on your PC."
        return 1
    fi
    chmod 644 "$tmp"
    mv -f "$tmp" "$OUT"
    log "Exported fresh cookies to $OUT"
}

refresh() {
    if ! signed_in_before; then
        log "Not signed in yet. Run deploy\\browser-signin.ps1 on your PC."
        return 1
    fi
    lock_profile
    visit_and_export
}

# Replaces the profile with one signed in elsewhere (browser-signin.ps1 -Local), then
# refreshes, which shows straight away whether the session works from this server.
import_profile() {
    local archive=/import/profile.tgz
    if [ ! -s "$archive" ]; then
        log "No profile to import at $archive"
        return 1
    fi
    lock_profile
    find "$PROFILE" -mindepth 1 -maxdepth 1 ! -name .maestro.lock -exec rm -rf {} +
    tar xzf "$archive" -C "$PROFILE"
    rm -f "$PROFILE"/Singleton*
    log "Imported the profile"
    visit_and_export
}

# Expects the profile lock to be held
visit_and_export() {
    start_display
    log "Opening YouTube for ${VISIT_SECONDS}s"
    chromium "${chromium_args[@]}" https://www.youtube.com/ > /dev/null 2>&1 &
    local pid=$!
    sleep "$VISIT_SECONDS"
    # SIGINT, not SIGTERM: Chromium treats SIGTERM as the session ending and skips saving
    # cookies changed since its last 30-second save (tested); SIGINT saves them first.
    kill -INT "$pid" 2> /dev/null || true
    # Wait for all of Chromium's processes, since a helper process writes the cookies
    for _ in $(seq 60); do
        pgrep -x chromium > /dev/null || break
        sleep 0.5
    done
    pkill -KILL -x chromium 2> /dev/null || true
    wait "$pid" 2> /dev/null || true
    stop_display
    local status=0
    export_cookies || status=1
    flock -u 9
    return "$status"
}

signin() {
    lock_profile
    start_display
    x11vnc -display :99 -localhost -forever -shared -nopw -quiet > /dev/null 2>&1 &
    websockify --web /usr/share/novnc 6080 localhost:5900 > /dev/null 2>&1 &
    log "Browser ready on port 6080: open the localhost page browser-signin.ps1 showed (it opens by itself)"
    log "Sign in to the throwaway Google account, check YouTube shows it signed in, then close the browser window (X, top right)"
    # Runs until you close the window
    chromium "${chromium_args[@]}" \
        "https://accounts.google.com/ServiceLogin?service=youtube&continue=https://www.youtube.com/" \
        > /dev/null 2>&1 || true
    pkill -x websockify 2> /dev/null || true
    pkill -x x11vnc 2> /dev/null || true
    stop_display
    export_cookies
}

case "${1:-loop}" in
    refresh)
        refresh
        ;;
    signin)
        signin
        ;;
    import)
        import_profile
        ;;
    loop)
        log "Refreshing cookies every ${REFRESH_HOURS}h"
        while true; do
            refresh || true
            sleep "$((REFRESH_HOURS * 3600))"
        done
        ;;
    *)
        echo "Usage: maestro-browser [loop|refresh|signin|import]"
        exit 2
        ;;
esac
