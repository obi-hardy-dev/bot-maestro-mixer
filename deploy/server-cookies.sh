#!/usr/bin/env bash
# Runs on the server; cookies.ps1 copies it up with ~/cookies.txt.new.
# Swaps in the new cookies and checks that YouTube accepts them. The bot reads the
# file fresh for every download, so no restart is needed.
set -euo pipefail

deploy=~/maestro/Maestro/deploy
mkdir -p "$deploy/secrets"
chmod 644 ~/cookies.txt.new
mv ~/cookies.txt.new "$deploy/secrets/cookies.txt"

cd "$deploy"
# A video that has been up since 2005; --simulate checks access without downloading
test='d=$(mktemp -d) && cp /secrets/cookies.txt "$d/c.txt" && node_modules/youtube-dl-exec/bin/yt-dlp --cookies "$d/c.txt" --simulate -f bestaudio "https://www.youtube.com/watch?v=jNQXAC9IVRw"; s=$?; rm -rf "$d"; exit $s'
if output=$(docker compose exec -T bot sh -c "$test" 2>&1); then ok=1; else ok=0; fi
if grep -qiE 'no longer valid|confirm you.re not a bot' <<< "$output"; then ok=0; fi

grep -E 'ERROR|WARNING' <<< "$output" | head -5 || true
if [ "$ok" = 1 ]; then
    echo "COOKIES OK"
else
    echo "COOKIES REJECTED"
    exit 1
fi
