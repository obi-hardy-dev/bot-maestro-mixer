#!/usr/bin/env bash
# Runs on the server; deploy.ps1 copies it up with the bundles.
# Updates both repos from ~/maestro.bundle and ~/maestro-web.bundle, rebuilds and
# restarts, then waits for the health checks.
#
# Usage: server-update.sh BRANCH [all|bot|web]
set -euo pipefail

branch="$1"
only="${2:-all}"
root=~/maestro

update_repo() {
    cd "$root/$1"
    git fetch -q "$2" "$branch"
    # The server never has commits of its own, so it simply follows the bundle
    git checkout -q -B "$branch" FETCH_HEAD
    echo "$1 is now at: $(git log --oneline -1)"
    rm -f "$2"
}

case "$only" in
    all) services=(bot web) ;;
    bot|web) services=("$only") ;;
    *) echo "Unknown target: $only"; exit 1 ;;
esac
# The cookie browser lives in the bot repo and has no health check
builds=("${services[@]}")
if [ "$only" != web ]; then builds+=(browser); fi

if [ "$only" != web ]; then update_repo Maestro ~/maestro.bundle; fi
if [ "$only" != bot ]; then update_repo maestro-web ~/maestro-web.bundle; fi

cd "$root/Maestro/deploy"

# New settings, if deploy.ps1 sent them; "up -d" below recreates whatever they affect
for name in bot web; do
    if [ -f ~/maestro-$name.env ]; then
        install -m 600 ~/maestro-$name.env "$name.env"
        rm -f ~/maestro-$name.env
        echo "Updated $name.env"
    fi
done

# One at a time: building both at once can run a 1 GB server out of memory
for service in "${builds[@]}"; do
    echo "Building $service..."
    docker compose build "$service"
done
docker compose up -d

# Build leftovers and replaced images quietly fill the disk
docker builder prune -f > /dev/null
docker image prune -f > /dev/null

echo "Waiting for the health checks..."
for service in "${services[@]}"; do
    for _ in $(seq 60); do
        status=$(docker inspect --format '{{.State.Health.Status}}' "$(docker compose ps -q "$service")" 2>/dev/null || echo starting)
        [ "$status" = healthy ] && break
        sleep 3
    done
    if [ "$status" != healthy ]; then
        echo "$service is not healthy ($status). Last log lines:"
        docker compose logs --tail 40 "$service"
        exit 1
    fi
    echo "$service is healthy"
done

docker compose ps
df -h / | tail -1 | awk '{print "Disk: " $3 " used of " $2 " (" $5 ")"}'
