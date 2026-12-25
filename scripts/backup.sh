#!/usr/bin/env bash
# Back up a Compose installation: scripts/backup.sh [target directory]
# Pauses the worker for a moment, so the database and the files belong together.
set -euo pipefail
cd "$(dirname "$0")/.."
target="${1:-backups/$(date -u +%Y%m%dT%H%M%SZ)}"
mkdir -p "$target"
chmod 700 "$target"
running="$(docker compose ps -q worker)"
[[ -z "$running" ]] || docker compose stop worker
trap '[[ -z "$running" ]] || docker compose start worker' EXIT
docker compose exec -T db pg_dump -U aegis --format=custom aegis > "$target/database.dump"
docker compose run --rm --no-deps -T --entrypoint tar worker -C /data --exclude=./runs -czf - . > "$target/data.tar.gz"
echo "Backup written to $target. Your .env is not included; keep it separately."
