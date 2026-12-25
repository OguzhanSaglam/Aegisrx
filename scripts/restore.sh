#!/usr/bin/env bash
# Replace a Compose installation with a backup: scripts/restore.sh <backup directory> --yes
set -euo pipefail
cd "$(dirname "$0")/.."
source="${1:?usage: scripts/restore.sh <backup directory> --yes}"
[[ -s "$source/database.dump" && -s "$source/data.tar.gz" ]] || { echo "No complete backup in $source" >&2; exit 1; }
[[ "${2:-}" == "--yes" ]] || { echo "This replaces all current data. Add --yes to continue." >&2; exit 1; }
docker compose stop web api worker
docker compose up -d --wait db
docker compose exec -T db pg_restore -U aegis -d aegis --clean --if-exists --single-transaction < "$source/database.dump"
docker compose run --rm --no-deps -T --entrypoint sh worker -c 'find /data -mindepth 1 -maxdepth 1 ! -name runs -exec rm -rf {} + && tar -C /data -xzf -' < "$source/data.tar.gz"
docker compose up -d
echo "Restored $source"
