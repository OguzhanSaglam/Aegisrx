import os from "node:os";
import {
  budgetProblem, config, emit, insert, many, must, one, parseMetrics, pool, redact, type Row, saveArtifact, sha256, tx, usage,
} from "@aegis/core";
import type { Context } from "./context.ts";
import { BudgetExhausted, FatalTask } from "./context.ts";
import { dropSnapshot, snapshot, suiteHash } from "./repos.ts";
import { imageDigest, runSandbox } from "./sandbox.ts";

export interface RunSpec {
  variant: "baseline" | "parent" | "candidate";
  kind: "test" | "benchmark" | "profile";
  commit: string;
  command: string;
  trials?: number;
  warmups?: number;
  experiment_id?: string | null;
}

const HARNESS_VERSION = 1;

/** One run at a time per host, so measurements do not compete for the same cores. */
async function withHostLock<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
  const client = await pool.connect();
  const key = parseInt(sha256(os.hostname()).slice(0, 7), 16);
  let held = false;
  try {
    while (!held) {
      signal.throwIfAborted();
      held = (await client.query("SELECT pg_try_advisory_lock(727002,$1) AS ok", [key])).rows[0].ok;
      if (!held) await new Promise((r) => setTimeout(r, 300));
    }
    return await fn();
  } finally {
    if (held) await client.query("SELECT pg_advisory_unlock(727002,$1)", [key]).catch(() => {});
    client.release();
  }
}

export async function executeRun(ctx: Context, spec: RunSpec): Promise<Row> {
  const { mission, repository, profile, task, signal } = ctx;
  return withHostLock(signal, async () => {
    const problem = await budgetProblem(pool, mission);
    if (problem) throw new BudgetExhausted(problem);
    const remaining = mission.budget.max_runtime_s - (await usage(pool, mission.id)).runtime_s;
    const timeoutMs = Math.ceil(Math.min(profile.timeout_s, remaining) * 1000);
    const digest = await imageDigest(profile.image).catch(() => {
      throw new FatalTask(`worker image ${profile.image} is not available; build it with scripts/build-worker-image.sh`);
    });
    const suite = await suiteHash(repository.id, spec.commit, repository.suite_paths, repository.bench_cmd);
    const trials = spec.trials ?? 1;
    const warmups = spec.warmups ?? 0;
    const limits = { memory_mb: profile.memory_mb, cpus: profile.cpus, pids: profile.pids, tmpfs_mb: profile.tmpfs_mb, network: "none" };

    const run = await tx(async (db) => {
      const row = await insert(db, "experiment_runs", {
        mission_id: mission.id, experiment_id: spec.experiment_id ?? null, task_id: task.id, variant: spec.variant, kind: spec.kind,
        commit_sha: spec.commit, command: spec.command, image: profile.image, image_digest: digest, suite_hash: suite, seed: 0,
        config: { trials, warmups, timeout_ms: timeoutMs, limits, harness: HARNESS_VERSION, working_directory: "/workspace" },
      });
      await emit(db, {
        org_id: mission.org_id, mission_id: mission.id, type: "run.started", actor: ctx.actor,
        message: `RUN-${row.number} started: ${spec.kind} on ${spec.variant} at ${spec.commit.slice(0, 8)}`, payload: { run_id: row.id, task_id: task.id },
      });
      return row;
    });
    ctx.runs.add(run.id);

    let lastTail = 0;
    const started = Date.now();
    let outcome: Row;
    let logs: { stdout: string; stderr: string } | null = null;
    let metrics: { name: string; unit: string; value: number; trial: number }[] = [];
    let failure: unknown;
    try {
      await snapshot(repository.id, spec.commit, run.id);
      const result = await runSandbox({ id: run.id, command: spec.command, trials: trials + warmups, seed: 0 }, profile, timeoutMs, signal, (tail) => {
        if (Date.now() - lastTail < 1000) return;
        lastTail = Date.now();
        pool.query("UPDATE experiment_runs SET log_tail=$2 WHERE id=$1 AND status='running'", [run.id, redact(tail).replaceAll("\0", "")]).catch(() => {});
      });
      logs = result;
      let error: string | null = null;
      if (result.aborted) error = "stopped before completion";
      else if (result.timedOut) error = `timed out after ${Math.round(timeoutMs / 1000)} s`;
      else if (result.truncated) error = "output limit of 2 MB exceeded";
      else if (result.oom) error = `out of memory (limit ${profile.memory_mb} MB)`;
      else if (result.exitCode !== 0) error = `command exited with code ${result.exitCode}`;
      if (!error && spec.kind === "benchmark") {
        try {
          metrics = result.trials.flatMap((out, trial) => parseMetrics(out).map((m) => ({ ...m, trial })));
          const seen = metrics.filter((m) => m.name === mission.metric.name);
          if (seen.length !== trials + warmups) throw new Error(`expected ${trials + warmups} values of ${mission.metric.name}, found ${seen.length}`);
          if (seen.some((m) => m.unit !== mission.metric.unit)) throw new Error(`${mission.metric.name} was not reported in ${mission.metric.unit}`);
        } catch (e) {
          metrics = [];
          error = `invalid benchmark output: ${(e as Error).message}`;
        }
      }
      const environment = { ...result.environment, host_cpus: os.cpus().length, host_memory_mb: Math.round(os.totalmem() / 1048576) };
      outcome = {
        status: result.aborted ? "cancelled" : result.timedOut ? "timeout" : error ? "failed" : "succeeded",
        error, exit_code: result.exitCode, environment, usage: result.usage,
        env_fingerprint: sha256(JSON.stringify([digest, result.environment, limits, HARNESS_VERSION])).slice(0, 16),
        correctness: spec.kind === "test" && !result.aborted && !result.timedOut ? (error ? "failed" : "passed") : null,
      };
    } catch (e) {
      failure = e;
      outcome = { status: signal.aborted ? "cancelled" : "interrupted", error: redact((e as Error).message).slice(0, 1000), exit_code: null, environment: null, usage: null, env_fingerprint: null, correctness: null };
    } finally {
      await dropSnapshot(run.id);
      ctx.runs.delete(run.id);
    }

    const finished = await tx(async (db) => {
      // Recovery may already have closed this run after a lost lease. Its verdict stands.
      const open = await one(db, "SELECT id FROM experiment_runs WHERE id=$1 AND status='running' FOR UPDATE", [run.id]);
      if (!open) return null;
      if (logs) {
        await saveArtifact(db, { mission_id: mission.id, run_id: run.id, task_id: task.id, kind: "log", name: "stdout.log" }, logs.stdout);
        await saveArtifact(db, { mission_id: mission.id, run_id: run.id, task_id: task.id, kind: "log", name: "stderr.log" }, logs.stderr);
      }
      for (const m of metrics) {
        await db.query("INSERT INTO benchmark_results(run_id,metric,unit,trial,value,warmup) VALUES ($1,$2,$3,$4,$5,$6)", [run.id, m.name, m.unit, m.trial, m.value, m.trial < warmups]);
      }
      const row = await must(
        db,
        `UPDATE experiment_runs SET status=$2, error=$3, exit_code=$4, environment=$5, usage=$6, env_fingerprint=$7, correctness=$8, log_tail='',
           finished_at=now(), duration_ms=$9 WHERE id=$1 RETURNING *`,
        [run.id, outcome.status, outcome.error, outcome.exit_code, outcome.environment, outcome.usage, outcome.env_fingerprint, outcome.correctness, Date.now() - started],
      );
      await emit(db, {
        org_id: mission.org_id, mission_id: mission.id, type: "run.finished", actor: ctx.actor,
        message: `RUN-${row.number} ${row.status}${row.error ? `: ${row.error}` : ""}`, payload: { run_id: row.id, status: row.status },
      });
      return row;
    });
    if (failure) throw failure;
    signal.throwIfAborted();
    if (!finished) throw new Error("run was closed by recovery");
    return finished;
  });
}

export const measured = async (runId: string, metric: string): Promise<number[]> =>
  (await many(pool, "SELECT value FROM benchmark_results WHERE run_id=$1 AND metric=$2 AND NOT warmup ORDER BY trial", [runId, metric])).map((r) => r.value);

export const workerInfo = async () => ({
  image: config.workerImage, cpus: os.cpus().length, cpu: os.cpus()[0]?.model ?? "unknown", memory_mb: Math.round(os.totalmem() / 1048576),
  image_digest: await imageDigest(config.workerImage).catch(() => null), isolation: "docker",
});
