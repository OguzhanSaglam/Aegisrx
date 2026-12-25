import { randomUUID } from "node:crypto";
import os from "node:os";
import { ACTIVE, callAgent, config, emit, insert, lockMission, many, must, one, pool, redact, type Row, TASK_STATE, transition, tx } from "@aegis/core";
import { type Context, FatalTask } from "./context.ts";
import { clearStaleSnapshots, importRepository } from "./repos.ts";
import { workerInfo } from "./runs.ts";
import { docker, removeContainer } from "./sandbox.ts";
import { HANDLERS } from "./tasks.ts";

export const log = (level: string, msg: string, extra: Row = {}) => console.log(JSON.stringify({ time: new Date().toISOString(), level, service: "worker", msg, ...extra }));

const RUNNABLE = `t.status='pending'
  AND (m.status = ANY($1) OR (t.kind='rerun' AND m.status NOT IN ('draft','paused','cancelled')))
  AND NOT EXISTS (SELECT 1 FROM task_dependencies d JOIN tasks p ON p.id=d.depends_on
    WHERE d.task_id=t.id AND NOT (p.status IN ('verified','skipped') OR (p.status='failed' AND coalesce(p.result ? 'rejected', false))))`;

export class Worker {
  id = `${os.hostname()}-${randomUUID().slice(0, 8)}`;
  running = new Map<string, { abort: AbortController; done: Promise<void> }>();
  stopping = false;
  timers: NodeJS.Timeout[] = [];

  async start() {
    await insert(pool, "workers", { id: this.id, hostname: os.hostname(), info: await workerInfo() });
    log("info", "worker started", { worker: this.id });
    this.every(5000, () => pool.query("UPDATE workers SET heartbeat_at=now() WHERE id=$1", [this.id]));
    this.every(Math.max(1000, (config.leaseSeconds * 1000) / 4), () => this.recover());
    this.every(500, () => this.tick());
    this.every(1000, () => this.importNext());
    this.every(1000, () => this.checkProvider());
  }

  /** Run fn repeatedly, never overlapping itself. */
  every(ms: number, fn: () => Promise<unknown>) {
    const loop = async () => {
      if (this.stopping) return;
      await fn().catch((error) => log("error", "loop failed", { error: (error as Error).message }));
      if (!this.stopping) this.timers.push(setTimeout(loop, ms));
      if (this.timers.length > 50) this.timers.splice(0, 40);
    };
    void loop();
  }

  async stop() {
    this.stopping = true;
    this.timers.forEach(clearTimeout);
    for (const { abort } of this.running.values()) abort.abort(new Error("worker shutdown"));
    await Promise.allSettled([...this.running.values()].map((r) => r.done));
    await pool.query("DELETE FROM workers WHERE id=$1", [this.id]);
  }

  async tick() {
    while (!this.stopping && this.running.size < config.concurrency) {
      const claimed = await this.claim();
      if (!claimed) return;
      const abort = new AbortController();
      const done = this.execute(claimed, abort).catch((error) => log("error", "task crashed", { error: (error as Error).message })).finally(() => this.running.delete(claimed.lease_token));
      this.running.set(claimed.lease_token, { abort, done });
    }
  }

  async claim(): Promise<Row | null> {
    const found = await one(pool, `SELECT t.id, t.mission_id FROM tasks t JOIN missions m ON m.id=t.mission_id WHERE ${RUNNABLE} ORDER BY t.priority DESC, t.seq LIMIT 1`, [ACTIVE]);
    if (!found) return null;
    return tx(async (db) => {
      // Mission first, then task: the same lock order as pause and cancel.
      const mission = await lockMission(db, found.mission_id);
      const task = await one(db, `SELECT t.* FROM tasks t JOIN missions m ON m.id=t.mission_id WHERE t.id=$2 AND ${RUNNABLE} FOR UPDATE OF t`, [ACTIVE, found.id]);
      if (!task) return null;
      const state = TASK_STATE[task.kind];
      if (state) await transition(db, mission, state, "orchestrator", task.title, { task_id: task.id });
      const row = await must(
        db,
        `UPDATE tasks SET status='running', attempts=attempts+1, lease_token=gen_random_uuid(), lease_expires_at=now()+$2*interval '1 second',
           worker_id=$3, started_at=coalesce(started_at,now()), error=NULL WHERE id=$1 RETURNING *`,
        [task.id, config.leaseSeconds, this.id],
      );
      await db.query("INSERT INTO task_attempts(task_id,attempt,worker_id) VALUES ($1,$2,$3)", [task.id, row.attempts, this.id]);
      await emit(db, { org_id: mission.org_id, mission_id: mission.id, type: "task.started", actor: task.role, message: `Started: ${task.title}`, payload: { task_id: task.id, attempt: row.attempts } });
      return row;
    });
  }

  async execute(task: Row, abort: AbortController): Promise<void> {
    const mission = await must(pool, "SELECT * FROM missions WHERE id=$1", [task.mission_id]);
    const ctx: Context = {
      mission, task, actor: task.role, signal: abort.signal, runs: new Set(),
      repository: await must(pool, "SELECT * FROM repositories WHERE id=$1", [mission.repository_id]),
      profile: await must(pool, "SELECT * FROM execution_profiles WHERE id=$1", [mission.execution_profile_id]),
    };
    let cancelledRun = false;
    let renewed = Date.now();
    const beat = setInterval(async () => {
      try {
        const kept = await pool.query("UPDATE tasks SET lease_expires_at=now()+$3*interval '1 second' WHERE id=$1 AND lease_token=$2 AND status='running'", [task.id, task.lease_token, config.leaseSeconds]);
        if (!kept.rowCount) return abort.abort(new Error("lease lost"));
        renewed = Date.now();
        if (ctx.runs.size && (await one(pool, "SELECT 1 FROM experiment_runs WHERE id = ANY($1) AND cancel_requested", [[...ctx.runs]]))) {
          cancelledRun = true;
          abort.abort(new Error("run cancelled"));
        }
      } catch {
        // Database unreachable: stop before another worker may take over.
        if (Date.now() - renewed > config.leaseSeconds * 800) abort.abort(new Error("lease could not be renewed"));
      }
    }, 1000);

    try {
      const outcome = await HANDLERS[task.kind](ctx);
      await this.finish(task, async (db, m) => {
        await outcome.apply?.(db, m);
        const result = outcome.rejected ? { ...outcome.result, rejected: outcome.rejected } : outcome.result;
        await db.query("UPDATE tasks SET status=$2, result=$3, lease_token=NULL, lease_expires_at=NULL, finished_at=now() WHERE id=$1", [task.id, outcome.rejected ? "failed" : "verified", result]);
        await db.query("UPDATE task_attempts SET status='succeeded', finished_at=now() WHERE task_id=$1 AND status='running'", [task.id]);
        if (outcome.rejected) {
          await db.query("UPDATE tasks SET status='skipped', finished_at=now() WHERE experiment_id=$1 AND status='pending' AND kind IN ('review','test','benchmark')", [task.experiment_id]);
        }
        await emit(db, {
          org_id: m.org_id, mission_id: m.id, type: outcome.rejected ? "task.rejected" : "task.verified", actor: task.role,
          message: outcome.rejected ? `${task.title}: ${outcome.rejected}` : `Verified: ${task.title}`, payload: { task_id: task.id },
        });
        await outcome.after?.(db, m);
      });
    } catch (error) {
      const message = redact((error as Error).message).slice(0, 1000);
      if (this.stopping) return this.release(task, "worker shutdown");
      if (abort.signal.aborted && !cancelledRun) return log("info", "task stopped", { task: task.id, reason: message });
      await this.fail(task, cancelledRun ? "a run was cancelled by the user" : message, cancelledRun || error instanceof FatalTask);
    } finally {
      clearInterval(beat);
    }
  }

  /** Close a task only while this worker still holds its lease. */
  async finish(task: Row, fn: (db: any, mission: Row) => Promise<void>): Promise<void> {
    await tx(async (db) => {
      const mission = await lockMission(db, task.mission_id);
      const held = await one(db, "SELECT 1 FROM tasks WHERE id=$1 AND lease_token=$2 AND status='running' FOR UPDATE", [task.id, task.lease_token]);
      if (!held) return log("warn", "lease lost before commit; result discarded", { task: task.id });
      await fn(db, mission);
    });
  }

  fail = (task: Row, message: string, fatal: boolean) =>
    this.finish(task, async (db, mission) => {
      const retry = !fatal && task.idempotent && task.attempts < task.max_attempts;
      await db.query("UPDATE tasks SET status=$2, error=$3, lease_token=NULL, lease_expires_at=NULL, finished_at=CASE WHEN $2='failed' THEN now() END WHERE id=$1", [task.id, retry ? "pending" : "failed", message]);
      await db.query("UPDATE task_attempts SET status='failed', error=$2, finished_at=now() WHERE task_id=$1 AND status='running'", [task.id, message]);
      await emit(db, { org_id: mission.org_id, mission_id: mission.id, type: "task.failed", actor: task.role, message: `${task.title}: ${message}${retry ? " (will retry)" : ""}`, payload: { task_id: task.id, retry } });
      if (!retry && task.kind !== "rerun") await transition(db, mission, "blocked", "orchestrator", message, { task_id: task.id });
    });

  release = (task: Row, reason: string) =>
    this.finish(task, async (db, mission) => {
      await db.query("UPDATE tasks SET status='pending', attempts=attempts-1, lease_token=NULL, lease_expires_at=NULL WHERE id=$1", [task.id]);
      await db.query("UPDATE task_attempts SET status='interrupted', error=$2, finished_at=now() WHERE task_id=$1 AND status='running'", [task.id, reason]);
      await emit(db, { org_id: mission.org_id, mission_id: mission.id, type: "task.interrupted", actor: "orchestrator", message: `${task.title}: ${reason}; returned to the queue`, payload: { task_id: task.id } });
    });

  /** Reconcile work whose worker disappeared. Nothing uncertain is ever counted as a success. */
  async recover() {
    for (const lost of await many(pool, "SELECT id, mission_id FROM tasks WHERE status='running' AND lease_expires_at < now()")) {
      const runs = await tx(async (db) => {
        const mission = await lockMission(db, lost.mission_id);
        const task = await one(db, "SELECT * FROM tasks WHERE id=$1 AND status='running' AND lease_expires_at < now() FOR UPDATE", [lost.id]);
        if (!task) return [];
        const retry = task.idempotent && task.attempts < task.max_attempts;
        await db.query("UPDATE tasks SET status=$2, error=$3, lease_token=NULL, lease_expires_at=NULL WHERE id=$1", [task.id, retry ? "pending" : "failed", "worker lost"]);
        await db.query("UPDATE task_attempts SET status='interrupted', error='worker lost', finished_at=now() WHERE task_id=$1 AND status='running'", [task.id]);
        const open = await many(db, "UPDATE experiment_runs SET status='interrupted', error='worker lost; outcome unknown', finished_at=now(), duration_ms=extract(epoch FROM now()-started_at)*1000 WHERE task_id=$1 AND status='running' RETURNING id, number", [task.id]);
        await emit(db, {
          org_id: mission.org_id, mission_id: mission.id, type: "task.interrupted", actor: "orchestrator",
          message: `${task.title}: worker lost, ${retry ? "returned to the queue" : "no attempts left"}${open.length ? `; interrupted ${open.map((r) => `RUN-${r.number}`).join(", ")}` : ""}`, payload: { task_id: task.id, retry },
        });
        if (!retry && task.kind !== "rerun" && ACTIVE.includes(mission.status)) await transition(db, mission, "blocked", "orchestrator", "Repeated infrastructure failure");
        return open;
      });
      for (const run of runs) await removeContainer(run.id);
    }
    // Runs left open by a released task (pause, cancel) whose worker died before closing them.
    await pool.query(
      `UPDATE experiment_runs r SET status='interrupted', error='worker lost; outcome unknown', finished_at=now(), duration_ms=extract(epoch FROM now()-r.started_at)*1000
       FROM tasks t WHERE t.id=r.task_id AND r.status='running' AND t.status<>'running' AND NOT EXISTS
         (SELECT 1 FROM workers w WHERE w.id=t.worker_id AND w.heartbeat_at > now()-interval '30 seconds')`,
    );
    const live = new Set((await many(pool, "SELECT id FROM experiment_runs WHERE status='running'")).map((r) => r.id as string));
    const containers = (await docker(["ps", "-a", "--filter", "label=aegis.run", "--format", '{{.Label "aegis.run"}}'])).split("\n").filter(Boolean);
    for (const id of containers) if (!live.has(id)) await removeContainer(id);
    if (!this.running.size) await clearStaleSnapshots(live);
    await pool.query("DELETE FROM workers WHERE heartbeat_at < now()-interval '1 day'");
  }

  /** Connection tests run here because only the worker holds the keys. */
  async checkProvider() {
    const provider = await one(pool, "UPDATE provider_configs SET check_status='running' WHERE id=(SELECT id FROM provider_configs WHERE check_status='requested' LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *");
    if (!provider) return;
    const started = Date.now();
    let status = "ok";
    let message = "";
    try {
      await callAgent(provider as any, { role: "memory_curator", system: "Summarize the facts in one sentence.", input: { facts: ["This is a connection test."] } }, AbortSignal.timeout(120_000));
      message = `Answered in the required format after ${((Date.now() - started) / 1000).toFixed(1)} s`;
    } catch (error) {
      const e = error as Error & { cause?: Error };
      [status, message] = ["failed", redact(e.cause?.message ? `${e.message}: ${e.cause.message}` : e.message).slice(0, 500)];
    }
    await pool.query("UPDATE provider_configs SET check_status=$2, check_message=$3, checked_at=now() WHERE id=$1", [provider.id, status, message]);
    await emit(pool, { org_id: provider.org_id, type: "provider.checked", actor: "worker", message: `${provider.name}: ${message}`, payload: { provider_id: provider.id, status } });
  }

  async importNext() {
    await tx(async (db) => {
      const repository = await one(db, "SELECT * FROM repositories WHERE status='importing' LIMIT 1 FOR UPDATE SKIP LOCKED");
      if (!repository) return;
      try {
        const { branch, head } = await importRepository(repository);
        await db.query("UPDATE repositories SET status='ready', default_branch=$2, head_commit=$3, synced_at=now(), error=NULL WHERE id=$1", [repository.id, branch, head]);
        await emit(db, { org_id: repository.org_id, type: "repository.imported", actor: "worker", message: `${repository.name} imported at ${head.slice(0, 8)}`, payload: { repository_id: repository.id } });
      } catch (error) {
        const message = redact((error as Error).message).slice(0, 500);
        // A failed synchronization keeps the last good import usable.
        await db.query("UPDATE repositories SET status=CASE WHEN head_commit IS NULL THEN 'failed' ELSE 'ready' END, error=$2 WHERE id=$1", [repository.id, message]);
        await emit(db, { org_id: repository.org_id, type: "repository.failed", actor: "worker", message: `${repository.name}: ${message}`, payload: { repository_id: repository.id } });
      }
    });
  }
}
