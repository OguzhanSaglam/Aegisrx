import { createHash, timingSafeEqual } from "node:crypto";
import { config, many, must, pool, VERSION } from "@aegis/core";
import { type App, HttpError } from "./server.ts";

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Prometheus text format. Off unless METRICS_TOKEN is set. */
export function metricsRoute(app: App) {
  app.get("/metrics", { schema: { hide: true } }, async (request, reply) => {
    if (!config.metricsToken) throw new HttpError(404, "not_found", "Metrics are disabled");
    if (!timingSafeEqual(digest(request.headers.authorization ?? ""), digest(`Bearer ${config.metricsToken}`))) throw new HttpError(401, "unauthenticated", "Bearer token required");
    const [missions, tasks, runs, other] = await Promise.all([
      many(pool, "SELECT status, count(*) AS n FROM missions WHERE NOT archived GROUP BY status"),
      many(pool, "SELECT status, count(*) AS n FROM tasks GROUP BY status"),
      many(pool, "SELECT kind, status, count(*) AS n, coalesce(sum(duration_ms),0)::float8/1000 AS seconds FROM experiment_runs GROUP BY kind, status"),
      must(pool, `SELECT (SELECT count(*) FROM workers WHERE heartbeat_at > now()-interval '15 seconds') AS workers,
        (SELECT coalesce(extract(epoch FROM now()-min(t.created_at)),0)::float8 FROM tasks t JOIN missions m ON m.id=t.mission_id WHERE t.status='pending' AND m.status IN ('planning','researching','implementing','testing','evaluating','checkpointing','continuing')) AS oldest,
        (SELECT count(*) FROM approvals WHERE status='pending') AS approvals, (SELECT coalesce(sum(tokens_in),0) FROM agent_sessions) AS tin, (SELECT coalesce(sum(tokens_out),0) FROM agent_sessions) AS tout`),
    ]);
    const lines: string[] = [];
    const metric = (name: string, type: string, help: string, rows: [string, number][]) => {
      lines.push(`# HELP aegis_${name} ${help}`, `# TYPE aegis_${name} ${type}`, ...rows.map(([labels, value]) => `aegis_${name}${labels && `{${labels}}`} ${value}`));
    };
    metric("info", "gauge", "Version", [[`version="${VERSION}"`, 1]]);
    metric("workers_online", "gauge", "Workers seen in the last 15 seconds", [["", other.workers]]);
    metric("missions", "gauge", "Missions by status", missions.map((m) => [`status="${m.status}"`, m.n]));
    metric("tasks", "gauge", "Tasks by status", tasks.map((t) => [`status="${t.status}"`, t.n]));
    metric("oldest_pending_task_seconds", "gauge", "Age of the oldest waiting task of an active mission", [["", other.oldest]]);
    metric("approvals_pending", "gauge", "Decisions waiting for a person", [["", other.approvals]]);
    metric("runs_total", "counter", "Sandbox runs", runs.map((r) => [`kind="${r.kind}",status="${r.status}"`, r.n]));
    metric("run_seconds_total", "counter", "Time spent in sandbox runs", runs.map((r) => [`kind="${r.kind}",status="${r.status}"`, r.seconds]));
    metric("model_tokens_total", "counter", "Model tokens", [['direction="in"', other.tin], ['direction="out"', other.tout]]);
    reply.type("text/plain; version=0.0.4; charset=utf-8");
    return reply.send(`${lines.join("\n")}\n`);
  });
}
