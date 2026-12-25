import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
if (existsSync(path.join(ROOT, ".env"))) process.loadEnvFile(path.join(ROOT, ".env"));

const num = (name: string, fallback: number) => {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`);
  return value;
};

const varDir = path.resolve(ROOT, process.env.VAR_DIR ?? "./var");

export const VERSION: string = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")).version;

export const config = {
  production: process.env.NODE_ENV === "production",
  databaseUrl: process.env.DATABASE_URL ?? "postgresql://aegis:aegis_dev_only@localhost:5432/aegis",
  appUrl: process.env.APP_URL ?? "http://localhost:3000",
  apiPort: num("API_PORT", 4000),
  apiHost: process.env.API_HOST ?? "127.0.0.1",
  varDir,
  reposDir: path.join(varDir, "repos"),
  worktreesDir: path.join(varDir, "worktrees"),
  runsDir: path.join(varDir, "runs"),
  artifactsDir: path.resolve(ROOT, process.env.ARTIFACT_STORAGE_PATH ?? "./var/artifacts"),
  repoImportRoot: process.env.REPO_IMPORT_ROOT ? path.resolve(process.env.REPO_IMPORT_ROOT) : null,
  workerImage: process.env.WORKER_IMAGE ?? "aegis-worker:dev",
  // When the dispatcher itself runs in a container, run snapshots are mounted from this named volume.
  runsVolume: process.env.RUNS_VOLUME ?? null,
  leaseSeconds: num("LEASE_SECONDS", 20),
  concurrency: num("WORKER_CONCURRENCY", 2),
  metricsToken: process.env.METRICS_TOKEN || null,
  maxRuntimeSeconds: num("MAX_MISSION_RUNTIME_SECONDS", 86400),
  maxMemoryMb: num("MAX_RUN_MEMORY_MB", 8192),
  maxDiskMb: num("MAX_RUN_SCRATCH_MB", 20480),
};
