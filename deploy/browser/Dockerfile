# Maestro's browser: keeps the throwaway YouTube account signed in and exports fresh
# cookies for the bot. See maestro-browser.sh and deploy/README.md ("Automatic cookies").
#
# chromium: the browser itself, with its profile in the browser-profile volume.
# xvfb: a screen in memory, so Chromium runs normally (not headless) on a server.
# x11vnc + novnc/websockify: show that screen in your own browser, for signing in.
# yt-dlp: reads the profile's cookies and writes them as cookies.txt.
FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        chromium fonts-liberation xvfb x11vnc novnc websockify ca-certificates curl procps \
    && rm -rf /var/lib/apt/lists/*
RUN case "$(uname -m)" in \
        x86_64) file=yt-dlp_linux ;; \
        aarch64) file=yt-dlp_linux_aarch64 ;; \
        *) echo "Unsupported architecture: $(uname -m)"; exit 1 ;; \
    esac \
    && curl -fsSL -o /usr/local/bin/yt-dlp "https://github.com/yt-dlp/yt-dlp/releases/latest/download/$file" \
    && chmod 755 /usr/local/bin/yt-dlp
# Same uid as the bot's node user, so the bot can read the exported file
RUN useradd -u 1000 -m browser \
    && mkdir -p /profile /cookies \
    && chown browser:browser /profile /cookies
COPY --chmod=755 maestro-browser.sh /usr/local/bin/maestro-browser
USER browser
ENTRYPOINT ["maestro-browser"]
CMD ["loop"]
