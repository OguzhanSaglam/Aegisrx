import { branches, commitExists, decideApproval, diff, emit, history, insert, listFiles, many, one, pool, readFileAt, redact, type Row, speedup, store, summarize, tx } from "@aegis/core";
import { z } from "zod";
import { ownMission } from "./missions.ts";
import { type App, HttpError, idParam, notFound } from "./server.ts";

const ownRun = async (user: Row, id: string) => {
  const run = await one(pool, "SELECT r.*, m.metric AS mission_metric, m.number AS mission_number, e.number AS experiment_number FROM experiment_runs r JOIN missions m ON m.id=r.mission_id LEFT JOIN experiments e ON e.id=r.experiment_id WHERE r.id=$1 AND m.org_id=$2", [id, user.org_id]);
  if (!run) throw notFound("run");
  return run;
};
const ownRepository = async (user: Row, id: string) => {
  const repository = await one(pool, "SELECT * FROM repositories WHERE id=$1 AND org_id=$2", [id, user.org_id]);
  if (!repository) throw notFound("repository");
  if (repository.status !== "ready") throw new HttpError(409, "conflict", "the repository is not ready");
  return repository;
};
const sha = z.string().regex(/^[0-9a-f]{40}$/, "must be a full commit id");

export function recordRoutes(app: App) {
  app.get("/api/v1/runs/:id", { schema: { tags: ["experiments"], summary: "Run provenance, samples and annotations", params: idParam } }, async (request) => {
    const run = await ownRun(request.user, request.params.id);
    const [results, annotations, artifacts] = await Promise.all([
      many(pool, "SELECT metric, unit, trial, value, warmup FROM benchmark_results WHERE run_id=$1 ORDER BY metric, trial", [run.id]),
      many(pool, "SELECT * FROM run_annotations WHERE run_id=$1 ORDER BY created_at", [run.id]),
      many(pool, "SELECT id, kind, name, sha256, size, created_at FROM artifacts WHERE run_id=$1 ORDER BY name", [run.id]),
    ]);
    const samples = results.filter((r) => !r.warmup && r.metric === run.mission_metric.name).map((r) => r.value);
    return { ...run, results, summary: samples.length ? summarize(samples) : null, annotations, artifacts };
  });
  app.get("/api/v1/runs/:id/artifacts", { schema: { tags: ["experiments"], summary: "Artifacts of a run", params: idParam } }, async (request) => {
    const run = await ownRun(request.user, request.params.id);
    return { items: await many(pool, "SELECT id, kind, name, sha256, size, created_at FROM artifacts WHERE run_id=$1 ORDER BY name", [run.id]) };
  });
  app.post("/api/v1/runs/:id/cancel", { schema: { tags: ["experiments"], summary: "Stop a running container", params: idParam } }, async (request) => {
    const run = await ownRun(request.user, request.params.id);
    return tx(async (db) => {
      const updated = await db.query("UPDATE experiment_runs SET cancel_requested=true WHERE id=$1 AND status='running'", [run.id]);
      if (!updated.rowCount) throw new HttpError(409, "conflict", "the run is already finished");
      await emit(db, { org_id: request.user.org_id, mission_id: run.mission_id, type: "run.cancel_requested", actor: request.user.email, message: `Cancel requested for RUN-${run.number}`, payload: { run_id: run.id } });
      return { ok: true };
    });
  });
  app.post("/api/v1/runs/:id/annotations", { schema: { tags: ["experiments"], summary: "Annotate a run; the record itself stays frozen", params: idParam, body: z.object({ body: z.string().trim().min(1).max(4000) }) } }, async (request, reply) => {
    const run = await ownRun(request.user, request.params.id);
    reply.code(201);
    return insert(pool, "run_annotations", { run_id: run.id, author: request.user.email, body: request.body.body });
  });

  app.get("/api/v1/artifacts/:id", { schema: { tags: ["experiments"], summary: "Artifact content as plain text; the digest is verified on read", params: idParam } }, async (request, reply) => {
    const artifact = await one(pool, "SELECT a.* FROM artifacts a JOIN missions m ON m.id=a.mission_id WHERE a.id=$1 AND m.org_id=$2", [request.params.id, request.user.org_id]);
    if (!artifact) throw notFound("artifact");
    reply.type("text/plain; charset=utf-8").header("x-content-type-options", "nosniff").header("x-artifact-sha256", artifact.sha256);
    reply.header("content-disposition", `inline; filename="${artifact.name.replace(/[^A-Za-z0-9._-]/g, "_")}"`);
    return reply.send(await store.get(artifact.sha256));
  });

  app.get("/api/v1/benchmarks", { schema: { tags: ["benchmarks"], summary: "Suites and benchmark runs", querystring: z.object({ mission_id: z.uuid().optional() }) } }, async (request) => {
    const suites = await many(pool, "SELECT s.*, r.name AS repository FROM benchmark_suites s JOIN repositories r ON r.id=s.repository_id WHERE r.org_id=$1 ORDER BY s.created_at", [request.user.org_id]);
    const rows = await many(
      pool,
      `SELECT r.id, r.number, r.mission_id, r.variant, r.commit_sha, r.env_fingerprint, r.suite_hash, r.environment, r.image_digest, r.usage, r.duration_ms, r.started_at, m.metric, e.number AS experiment_number, e.decision,
         (SELECT json_agg(b.value ORDER BY b.trial) FROM benchmark_results b WHERE b.run_id=r.id AND NOT b.warmup AND b.metric=m.metric->>'name') AS values
       FROM experiment_runs r JOIN missions m ON m.id=r.mission_id LEFT JOIN experiments e ON e.id=r.experiment_id
       WHERE m.org_id=$1 AND ($2::uuid IS NULL OR m.id=$2) AND r.kind='benchmark' AND r.status='succeeded' ORDER BY r.number DESC LIMIT 200`,
      [request.user.org_id, request.query.mission_id ?? null],
    );
    return { suites, runs: rows.map((r) => ({ ...r, summary: summarize(r.values) })) };
  });
  app.get("/api/v1/benchmarks/compare", { schema: { tags: ["benchmarks"], summary: "Compare two benchmark runs, with compatibility warnings", querystring: z.object({ control: z.uuid(), candidate: z.uuid() }) } }, async (request) => {
    const [a, b] = [await ownRun(request.user, request.query.control), await ownRun(request.user, request.query.candidate)];
    if ([a, b].some((r) => r.kind !== "benchmark" || r.status !== "succeeded")) throw new HttpError(409, "conflict", "both runs must be successful benchmarks");
    const [ma, mb] = [a.mission_metric, b.mission_metric];
    if (ma.name !== mb.name || ma.unit !== mb.unit || ma.direction !== mb.direction) throw new HttpError(409, "incompatible", "the runs measure different metrics");
    const warnings: string[] = [];
    if (a.suite_hash !== b.suite_hash) warnings.push("The benchmark suite differs, so the workload may not be the same.");
    if (a.env_fingerprint !== b.env_fingerprint) warnings.push("The environment fingerprint differs (image, runtime, CPU or limits).");
    if (Math.abs(a.started_at - b.started_at) > 3600_000) warnings.push("The runs are more than an hour apart; host load may have drifted.");
    const values = async (id: string) => (await many(pool, "SELECT value FROM benchmark_results WHERE run_id=$1 AND metric=$2 AND NOT warmup ORDER BY trial", [id, ma.name])).map((r) => r.value as number);
    const [va, vb] = [await values(a.id), await values(b.id)];
    return { metric: ma, compatible: a.suite_hash === b.suite_hash && a.env_fingerprint === b.env_fingerprint, warnings, control: { number: a.number, summary: summarize(va), values: va }, candidate: { number: b.number, summary: summarize(vb), values: vb }, speedup: speedup(va, vb, ma.direction) };
  });

  // Code: read-only git plumbing. Nothing from the repository is executed here.
  const code = ["code"];
  app.get("/api/v1/repositories/:id/branches", { schema: { tags: code, summary: "Branches", params: idParam } }, async (request) => ({ items: await branches((await ownRepository(request.user, request.params.id)).id) }));
  app.get("/api/v1/repositories/:id/tree", { schema: { tags: code, summary: "Files of a commit", params: idParam, querystring: z.object({ commit: sha }) } }, async (request) => {
    const repository = await ownRepository(request.user, request.params.id);
    if (!(await commitExists(repository.id, request.query.commit))) throw notFound("commit");
    return { items: await listFiles(repository.id, request.query.commit) };
  });
  app.get("/api/v1/repositories/:id/file", { schema: { tags: code, summary: "One file of a commit", params: idParam, querystring: z.object({ commit: sha, path: z.string().min(1).max(1000) }) } }, async (request) => {
    const repository = await ownRepository(request.user, request.params.id);
    const content = await readFileAt(repository.id, request.query.commit, request.query.path).catch(() => {
      throw notFound("file");
    });
    return { path: request.query.path, content: content.includes("\0") ? null : redact(content) };
  });
  app.get("/api/v1/repositories/:id/diff", { schema: { tags: code, summary: "Unified diff between two commits", params: idParam, querystring: z.object({ from: sha, to: sha }) } }, async (request) => {
    const repository = await ownRepository(request.user, request.params.id);
    if (!(await commitExists(repository.id, request.query.from)) || !(await commitExists(repository.id, request.query.to))) throw notFound("commit");
    return { diff: redact(await diff(repository.id, request.query.from, request.query.to)) };
  });
  app.get("/api/v1/repositories/:id/commits", { schema: { tags: code, summary: "Commit history", params: idParam, querystring: z.object({ ref: sha }) } }, async (request) => {
    const repository = await ownRepository(request.user, request.params.id);
    if (!(await commitExists(repository.id, request.query.ref))) throw notFound("commit");
    return { items: await history(repository.id, request.query.ref) };
  });

  // Approvals ------------------------------------------------------------------
  app.get("/api/v1/approvals", { schema: { tags: ["approvals"], summary: "Approval requests", querystring: z.object({ status: z.enum(["pending", "all"]).default("pending"), mission_id: z.uuid().optional() }) } }, async (request) => ({
    items: await many(
      pool,
      `SELECT a.*, m.title AS mission_title, m.number AS mission_number, u.name AS decided_by_name FROM approvals a LEFT JOIN missions m ON m.id=a.mission_id LEFT JOIN users u ON u.id=a.decided_by
       WHERE a.org_id=$1 AND ($2='all' OR a.status='pending') AND ($3::uuid IS NULL OR a.mission_id=$3) ORDER BY a.created_at DESC LIMIT 200`,
      [request.user.org_id, request.query.status, request.query.mission_id ?? null],
    ),
  }));
  app.post("/api/v1/approvals/:id/decision", { schema: { tags: ["approvals"], summary: "Approve or reject", params: idParam, body: z.object({ decision: z.enum(["approve", "reject"]), note: z.string().max(2000).default("") }) } }, async (request) => {
    const found = await one(pool, "SELECT mission_id FROM approvals WHERE id=$1 AND org_id=$2", [request.params.id, request.user.org_id]);
    if (!found) throw notFound("approval");
    if (found.mission_id) await ownMission(pool, request.user, found.mission_id);
    await tx(async (db) => {
      if (found.mission_id) await db.query("SELECT 1 FROM missions WHERE id=$1 FOR UPDATE", [found.mission_id]);
      const approval = (await one(db, "SELECT * FROM approvals WHERE id=$1 FOR UPDATE", [request.params.id]))!;
      await decideApproval(db, approval, request.body.decision === "approve", request.body.note, request.user);
    });
    return one(pool, "SELECT * FROM approvals WHERE id=$1", [request.params.id]);
  });
}
