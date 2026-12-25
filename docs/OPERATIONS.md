# Operations

## Before you expose it

1. Run the installation on a dedicated machine or VM. The worker holds the Docker socket, which equals root there.
2. Put a TLS proxy in front of port 3000 and set `APP_URL=https://…`. This also makes the session cookie `Secure`.
   Both ports listen on 127.0.0.1 only. Do not publish port 4000.
3. Do not buffer `/api/v1/events/stream` in the proxy.
4. Change the first password, and give people who only read the viewer role.
5. Schedule `scripts/backup.sh`, copy the result to another machine, and try a restore once.

Example for Caddy, which streams by default: `aegis.example.com { reverse_proxy 127.0.0.1:3000 }`

## Trust boundaries

| Process | Trust | Can reach |
|---|---|---|
| web | public edge | API |
| api | trusted | Database; repositories and artifacts read-only. No Docker, no model or repository keys |
| worker | trusted, privileged | Database, repositories, Docker, git remotes, model endpoints, keys |
| sandbox | untrusted | One read-only commit export and a size-limited `/tmp` |

Sandboxes have no network, no capabilities, `no-new-privileges`, uid 65534, a read-only root, and limits for memory, CPU,
processes, scratch space, time and output (2 MB). They share the host kernel. For stronger isolation, configure
gVisor or Kata Containers as Docker's default runtime on the worker host.

Owners are administrators: they choose where the worker clones from and which endpoint receives code and keys.

## Secrets

Keys live in `worker.env` as `AEGIS_SECRET_*`. The database stores only their names. Known values and common key formats
are removed from logs, artifacts, prompts and file views. This is pattern-based and can miss unusual formats, so do
not connect repositories that contain secrets. After changing `worker.env`: `docker compose up -d worker`.

## Updates

```bash
scripts/backup.sh
git pull
docker compose up --build -d
```

Migrations run before the services start. There is no downgrade; restore the backup instead.

## Backup and restore

`scripts/backup.sh [directory]` stops the worker briefly and saves the database, repositories and artifacts.
`scripts/restore.sh <directory> --yes` replaces everything with that backup. Keep `.env` and `worker.env` separately.

## Monitoring

- `GET /api/v1/health` checks the API and its database connection.
- `GET /metrics` serves Prometheus metrics when `METRICS_TOKEN` is set, with that token as bearer.
- All services write to standard output; API and worker as JSON. Compose keeps 5 files of 10 MB each.

Useful alerts: `aegis_workers_online == 0`, `aegis_oldest_pending_task_seconds > 600`, `aegis_approvals_pending > 0`.

Artifacts are kept forever, because verdicts refer to them. Watch the size of the `data` volume.

## Locked out

```bash
docker compose run --rm setup node scripts/setup.ts reset-password admin@example.com
```

## Without Compose

Node.js 22.18, PostgreSQL 16, Docker and git. Set the variables from `.env.example`, then:

```bash
npm ci && npm run build
docker build -t aegis-worker:dev worker-image
npm run setup
npm run api & npm run worker & npm run web
```

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Mission stays in "Planning" | No worker is online. See Settings, then `docker compose logs worker`. |
| "worker image … is not available" | `docker compose build worker-image` |
| "the baseline does not pass its own tests" | Open the run and read `stderr.log`. Usually the sandbox image lacks a tool. |
| "expected N values of …" | Each trial must print exactly one `AEGIS_METRIC` line for the mission's metric. |
| Everything is "No clear gain" | More trials, a quieter host or a longer benchmark. |
| "provider … is not authorized" | Allow repository content for that provider in Settings. |
| "worker lost; outcome unknown" | The worker stopped. The task was queued again; the interrupted run stays on record. |
| "Too many attempts" | Wait five minutes. |
