import {
  addTask, canonical, cancelMission, commitExists, config, Conflict, createCheckpoint, createExample, emit, formatPatch, insert, lockMission, many, missionKey, must, one,
  pauseMission, planNext, pool, resumeMission, type Row, sha256, startMission, store, summarize, transition, tx, updateCriteria, usage, writeViolation,
} from "@aegis/core";
import { z } from "zod";
import { type App, HttpError, idParam, notFound } from "./server.ts";

const glob = z.string().min(1).max(200);
const criterion = z.object({
  kind: z.enum(["metric_ratio", "correctness", "human_review"]),
  description: z.string().min(3).max(500),
  target: z.number().gt(1).max(1000).nullish(),
  mandatory: z.boolean().default(true),
});
const budgetSchema = z.object({
  max_runtime_s: z.number().int().min(10).max(config.maxRuntimeSeconds),
  max_runs: z.number().int().min(1).max(10_000),
  max_tokens: z.number().int().min(0).max(100_000_000),
  max_iterations: z.number().int().min(1).max(500),
});
const missionBody = z.object({
  title: z.string().trim().min(3).max(120),
  objective: z.string().trim().min(10).max(2000),
  outcome: z.string().max(2000).default(""),
  repository_id: z.uuid(),
  execution_profile_id: z.uuid(),
  metric: z.object({ name: z.string().regex(/^[A-Za-z0-9_.-]{1,60}$/), unit: z.string().min(1).max(20), direction: z.enum(["lower", "higher"]) }),
  constraints: z.object({ allowed_paths: z.array(glob).min(1).max(50), protected_paths: z.array(glob).max(50), exclusions: z.string().max(2000).default("") }),
  budget: budgetSchema,
  trials: z.number().int().min(3).max(200),
  warmups: z.number().int().min(0).max(50),
  approval_policy: z.object({ require_code_approval: z.boolean() }),
  criteria: z.array(criterion).min(1).max(20),
});

// Without the default: Zod fills defaults even in partial objects, which would turn every edit into an outcome change.
const missionPatch = missionBody.extend({ outcome: z.string().max(2000) });

const checkCriteria = (criteria: z.infer<typeof criterion>[]) => {
  if (criteria.some((c) => c.kind === "metric_ratio" && !c.target)) throw new HttpError(400, "invalid_request", "a metric criterion needs a target ratio above 1");
  if (!criteria.some((c) => c.mandatory && c.kind !== "human_review")) throw new HttpError(400, "invalid_request", "at least one mandatory metric or correctness criterion is required");
  for (const kind of ["correctness", "human_review"]) if (criteria.filter((c) => c.kind === kind).length > 1) throw new HttpError(400, "invalid_request", `only one ${kind} criterion is allowed`);
};

export const ownMission = async (db: any, user: Row, id: string): Promise<Row> => {
  const mission = await one(db, "SELECT * FROM missions WHERE id=$1 AND org_id=$2", [id, user.org_id]);
  if (!mission) throw notFound("mission");
  return { ...mission, key: missionKey(mission) };
};
const owned = async (user: Row, id: string, fn: (db: any, mission: Row) => Promise<unknown>) => {
  await ownMission(pool, user, id);
  await tx(async (db) => fn(db, await lockMission(db, id)));
  return ownMission(pool, user, id);
};

async function insertCriteria(db: any, missionId: string, criteria: z.infer<typeof criterion>[]) {
  for (const c of criteria) await insert(db, "acceptance_criteria", { mission_id: missionId, kind: c.kind, description: c.description, target: c.kind === "metric_ratio" ? c.target : null, mandatory: c.mandatory });
}
async function checkReferences(db: any, user: Row, body: { repository_id?: string; execution_profile_id?: string }) {
  if (body.repository_id && !(await one(db, "SELECT 1 FROM repositories WHERE id=$1 AND org_id=$2", [body.repository_id, user.org_id]))) throw notFound("repository");
  if (body.execution_profile_id && !(await one(db, "SELECT 1 FROM execution_profiles WHERE id=$1 AND org_id=$2", [body.execution_profile_id, user.org_id]))) throw notFound("execution profile");
}

export function missionRoutes(app: App) {
  const tags = ["missions"];

  app.get("/api/v1/missions", { schema: { tags, summary: "List missions", querystring: z.object({ archived: z.enum(["true", "false"]).default("false") }) } }, async (request) => {
    const rows = await many(
      pool,
      `SELECT m.id, m.number, m.title, m.objective, m.status, m.status_reason, m.target_reached, m.iteration, m.budget, m.archived, m.created_at, m.updated_at,
         u.name AS owner, r.name AS repository,
         (SELECT count(*) FROM acceptance_criteria c WHERE c.mission_id=m.id AND mandatory) AS criteria_total,
         (SELECT count(*) FROM acceptance_criteria c WHERE c.mission_id=m.id AND mandatory AND c.status='passed') AS criteria_passed,
         (SELECT coalesce(sum(duration_ms),0)::float8/1000 FROM experiment_runs x WHERE x.mission_id=m.id) AS runtime_s,
         (SELECT title FROM tasks t WHERE t.mission_id=m.id AND t.status IN ('running','pending') ORDER BY t.status DESC, t.seq LIMIT 1) AS next_action,
         (SELECT max(created_at) FROM events e WHERE e.mission_id=m.id) AS last_activity
       FROM missions m JOIN users u ON u.id=m.created_by JOIN repositories r ON r.id=m.repository_id
       WHERE m.org_id=$1 AND m.archived=$2 ORDER BY m.number DESC`,
      [request.user.org_id, request.query.archived === "true"],
    );
    return { items: rows.map((m) => ({ ...m, key: missionKey(m) })) };
  });

  app.post("/api/v1/missions", { schema: { tags, summary: "Create a draft mission", body: missionBody } }, async (request, reply) => {
    const { criteria, ...fields } = request.body;
    checkCriteria(criteria);
    const mission = await tx(async (db) => {
      await checkReferences(db, request.user, fields);
      const row = await insert(db, "missions", { ...fields, org_id: request.user.org_id, created_by: request.user.id });
      await insertCriteria(db, row.id, criteria);
      await emit(db, { org_id: row.org_id, mission_id: row.id, type: "mission.created", actor: request.user.email, message: `${missionKey(row)} created: ${row.title}` });
      return row;
    });
    reply.code(201);
    return ownMission(pool, request.user, mission.id);
  });

  app.post("/api/v1/missions/example", { schema: { tags, summary: "Create the guided example mission" } }, async (request, reply) => {
    const mission = await tx((db) => createExample(db, request.user));
    reply.code(201);
    return ownMission(pool, request.user, mission.id);
  });

  app.get("/api/v1/missions/:id/patch", { schema: { tags, summary: "All accepted changes as one patch file for git am", params: idParam } }, async (request, reply) => {
    const mission = await ownMission(pool, request.user, request.params.id);
    if (!mission.tip_commit || mission.tip_commit === mission.baseline_commit) throw new Conflict("no change has been accepted yet");
    reply.type("text/x-patch; charset=utf-8").header("x-content-type-options", "nosniff").header("content-disposition", `attachment; filename="${mission.key.toLowerCase()}.patch"`);
    return reply.send(await formatPatch(mission.repository_id, mission.baseline_commit, mission.tip_commit));
  });

  app.get("/api/v1/missions/:id", { schema: { tags, summary: "Mission with everything Mission Control shows", params: idParam } }, async (request) => {
    const mission = await ownMission(pool, request.user, request.params.id);
    const id = [mission.id];
    const [repository, profile, criteria, used, hypothesis, active, best, approvals, latestRuns] = await Promise.all([
      must(pool, "SELECT * FROM repositories WHERE id=$1", [mission.repository_id]),
      must(pool, "SELECT * FROM execution_profiles WHERE id=$1", [mission.execution_profile_id]),
      many(pool, "SELECT * FROM acceptance_criteria WHERE mission_id=$1 ORDER BY kind DESC", id),
      usage(pool, mission.id),
      one(pool, "SELECT * FROM hypotheses WHERE mission_id=$1 AND status='testing'", id),
      many(pool, "SELECT t.id, t.role, t.title, t.kind, t.status, t.started_at, a.name AS agent FROM tasks t JOIN agent_profiles a ON a.role=t.role AND a.org_id=$2 WHERE t.mission_id=$1 AND t.status='running'", [mission.id, mission.org_id]),
      one(pool, "SELECT id, number, comparison->'vs_baseline' AS speedup FROM experiments WHERE mission_id=$1 AND candidate_commit=$2 AND decision='accepted'", [mission.id, mission.tip_commit]),
      many(pool, "SELECT * FROM approvals WHERE mission_id=$1 AND status='pending'", id),
      many(pool, `SELECT r.id, r.number, r.variant, r.kind, r.status, r.commit_sha, r.correctness, r.error, r.finished_at,
          (SELECT avg(value) FROM benchmark_results b WHERE b.run_id=r.id AND NOT warmup AND b.metric=$2) AS mean FROM experiment_runs r WHERE mission_id=$1 ORDER BY number DESC LIMIT 5`, [mission.id, mission.metric.name]),
    ]);
    const nextTask = await one(pool, "SELECT title FROM tasks WHERE mission_id=$1 AND status='pending' ORDER BY seq LIMIT 1", id);
    return { ...mission, repository, execution_profile: profile, criteria, usage: used, hypothesis, active_tasks: active, best, approvals, latest_runs: latestRuns, next_action: nextTask?.title ?? null };
  });

  app.patch(
    "/api/v1/missions/:id",
    { schema: { tags, summary: "Edit a draft; budget and archive flag can change later", params: idParam, body: missionPatch.partial().extend({ archived: z.boolean().optional() }) } },
    async (request) =>
      owned(request.user, request.params.id, async (db, mission) => {
        const { criteria, ...fields } = request.body;
        const late = Object.keys(request.body).filter((k) => !["budget", "archived"].includes(k));
        if (mission.status !== "draft" && late.length) throw new Conflict(`only budget and archived can change after start (got ${late.join(", ")})`);
        if (fields.archived && !["draft", "completed", "failed", "cancelled"].includes(mission.status)) throw new Conflict("cancel or finish the mission before archiving it");
        await checkReferences(db, request.user, fields);
        const keys = Object.keys(fields);
        if (keys.length) await db.query(`UPDATE missions SET ${keys.map((k, i) => `${k}=$${i + 2}`)}, updated_at=now() WHERE id=$1`, [mission.id, ...keys.map((k) => (fields as Row)[k])]);
        if (criteria) {
          checkCriteria(criteria);
          await db.query("DELETE FROM acceptance_criteria WHERE mission_id=$1", [mission.id]);
          await insertCriteria(db, mission.id, criteria);
        }
        await emit(db, { org_id: mission.org_id, mission_id: mission.id, type: "mission.updated", actor: request.user.email, message: `Changed ${Object.keys(request.body).join(", ")}`, payload: fields.budget ? { from: mission.budget, to: fields.budget } : {} });
      }),
  );

  const action = (name: string, summary: string, fn: (db: any, mission: Row, actor: string) => Promise<void>) =>
    app.post(`/api/v1/missions/:id/${name}`, { schema: { tags, summary, params: idParam } }, async (request) => owned(request.user, request.params.id, (db, m) => fn(db, m, request.user.email)));
  action("start", "Draft the plan and ask for approval", startMission);
  action("pause", "Stop work; running containers are removed and tasks return to the queue", pauseMission);
  action("resume", "Continue a paused or blocked mission", resumeMission);
  action("cancel", "Cancel for good", cancelMission);

  app.get("/api/v1/missions/:id/tasks", { schema: { tags, summary: "Task graph", params: idParam } }, async (request) => {
    const mission = await ownMission(pool, request.user, request.params.id);
    const [items, edges, attempts] = await Promise.all([
      many(pool, "SELECT id, seq, kind, title, role, status, iteration, hypothesis_id, experiment_id, acceptance, attempts, max_attempts, result, error, started_at, finished_at FROM tasks WHERE mission_id=$1 ORDER BY seq", [mission.id]),
      many(pool, "SELECT d.task_id, d.depends_on FROM task_dependencies d JOIN tasks t ON t.id=d.task_id WHERE t.mission_id=$1", [mission.id]),
      many(pool, "SELECT a.* FROM task_attempts a JOIN tasks t ON t.id=a.task_id WHERE t.mission_id=$1 AND a.status IN ('failed','interrupted') ORDER BY a.started_at", [mission.id]),
    ]);
    return { items, dependencies: edges, troubled_attempts: attempts };
  });

  // Research -----------------------------------------------------------------
  const research = ["research"];
  app.get("/api/v1/missions/:id/research", { schema: { tags: research, summary: "Sources, notes and hypotheses", params: idParam } }, async (request) => {
    const mission = await ownMission(pool, request.user, request.params.id);
    const [sources, notes, hypotheses] = await Promise.all([
      many(pool, "SELECT * FROM research_sources WHERE mission_id=$1 ORDER BY retrieved_at, title", [mission.id]),
      many(pool, "SELECT n.*, s.title AS source_title, r.number AS run_number FROM research_notes n LEFT JOIN research_sources s ON s.id=n.source_id LEFT JOIN experiment_runs r ON r.id=n.run_id WHERE n.mission_id=$1 ORDER BY n.created_at", [mission.id]),
      many(pool, `SELECT h.*, (h.impact*h.confidence)/(0.5+h.cost+h.risk) AS score, e.id AS experiment_id, e.number AS experiment_number, e.decision_reason
        FROM hypotheses h LEFT JOIN LATERAL (SELECT * FROM experiments x WHERE x.hypothesis_id=h.id ORDER BY number DESC LIMIT 1) e ON true WHERE h.mission_id=$1 ORDER BY h.created_at, h.id`, [mission.id]),
    ]);
    return { sources, notes, hypotheses };
  });

  app.post(
    "/api/v1/missions/:id/sources",
    { schema: { tags: research, summary: "Record a source you read; the server does not fetch it", params: idParam, body: z.object({ url: z.url({ protocol: /^https?$/ }).max(2000), title: z.string().trim().min(1).max(300), trust: z.string().trim().min(1).max(500) }) } },
    async (request, reply) => {
      const mission = await ownMission(pool, request.user, request.params.id);
      const url = new URL(request.body.url);
      url.hash = "";
      if (await one(pool, "SELECT 1 FROM research_sources WHERE mission_id=$1 AND url=$2", [mission.id, url.href])) throw new Conflict("this source is already recorded");
      reply.code(201);
      return insert(pool, "research_sources", { mission_id: mission.id, kind: "url", url: url.href, title: request.body.title, trust: request.body.trust, added_by: request.user.email });
    },
  );
  app.post(
    "/api/v1/missions/:id/notes",
    { schema: { tags: research, summary: "Add a note, question or claim", params: idParam, body: z.object({ kind: z.enum(["claim", "question", "note"]), body: z.string().trim().min(1).max(4000), source_id: z.uuid().nullish() }) } },
    async (request, reply) => {
      const mission = await ownMission(pool, request.user, request.params.id);
      const { source_id } = request.body;
      if (source_id && !(await one(pool, "SELECT 1 FROM research_sources WHERE id=$1 AND mission_id=$2", [source_id, mission.id]))) throw notFound("source");
      reply.code(201);
      return insert(pool, "research_notes", { ...request.body, mission_id: mission.id, basis: "user", author: request.user.email });
    },
  );
  const unit = z.number().min(0).max(1).default(0.5);
  app.post(
    "/api/v1/missions/:id/hypotheses",
    {
      schema: {
        tags: research, summary: "Add a hypothesis, optionally with complete replacement files", params: idParam,
        body: z.object({
          statement: z.string().trim().min(5).max(2000), rationale: z.string().max(4000).default(""), prediction: z.string().trim().min(3).max(2000),
          impact: unit, confidence: unit, cost: unit, risk: unit,
          files: z.array(z.object({ path: z.string().min(1).max(400), content: z.string().max(400_000) })).min(1).max(20).optional(),
        }),
      },
    },
    async (request, reply) => {
      const mission = await ownMission(pool, request.user, request.params.id);
      const { files, ...fields } = request.body;
      const problems = (files ?? []).map((f) => writeViolation(f.path, mission.constraints)).filter(Boolean);
      if (problems.length) throw new HttpError(400, "policy_violation", problems.join("; "));
      const row = await tx(async (db) => {
        const h = await insert(db, "hypotheses", { ...fields, mission_id: mission.id, author: request.user.email, proposed_files: files ? JSON.stringify(files) : null });
        await emit(db, { org_id: mission.org_id, mission_id: mission.id, type: "hypothesis.added", actor: request.user.email, message: `Hypothesis added: ${h.statement}`, payload: { hypothesis_id: h.id } });
        return h;
      });
      reply.code(201);
      return row;
    },
  );

  // Experiments and evaluation -----------------------------------------------
  app.get("/api/v1/missions/:id/experiments", { schema: { tags: ["experiments"], summary: "Experiments with run summaries", params: idParam } }, async (request) => {
    const mission = await ownMission(pool, request.user, request.params.id);
    const items = await many(pool, "SELECT e.*, h.statement, h.prediction FROM experiments e LEFT JOIN hypotheses h ON h.id=e.hypothesis_id WHERE e.mission_id=$1 ORDER BY e.number DESC", [mission.id]);
    const runs = await many(
      pool,
      `SELECT r.id, r.number, r.experiment_id, r.variant, r.kind, r.status, r.commit_sha, r.env_fingerprint, r.suite_hash, r.correctness, r.error, r.duration_ms, r.started_at, r.cancel_requested,
         (SELECT json_agg(b.value ORDER BY b.trial) FROM benchmark_results b WHERE b.run_id=r.id AND NOT b.warmup AND b.metric=$2) AS values
       FROM experiment_runs r WHERE r.mission_id=$1 ORDER BY r.number DESC`,
      [mission.id, mission.metric.name],
    );
    return { items, runs: runs.map((run) => ({ ...run, summary: run.values ? summarize(run.values) : null })) };
  });
  app.post(
    "/api/v1/missions/:id/experiments",
    { schema: { tags: ["experiments"], summary: "Test this open hypothesis next", params: idParam, body: z.object({ hypothesis_id: z.uuid() }) } },
    async (request, reply) => {
      const mission = await owned(request.user, request.params.id, async (db, m) => {
        const h = await one(db, "SELECT * FROM hypotheses WHERE id=$1 AND mission_id=$2 FOR UPDATE", [request.body.hypothesis_id, m.id]);
        if (!h) throw notFound("hypothesis");
        if (h.status !== "proposed") throw new Conflict(`this hypothesis is already ${h.status}`);
        await db.query("UPDATE hypotheses SET priority=(SELECT max(priority)+1 FROM hypotheses WHERE mission_id=$2) WHERE id=$1", [h.id, m.id]);
        await emit(db, { org_id: m.org_id, mission_id: m.id, type: "hypothesis.prioritized", actor: request.user.email, message: `Next to test: ${h.statement}`, payload: { hypothesis_id: h.id } });
      });
      reply.code(202);
      return { hypothesis_id: request.body.hypothesis_id, mission_status: mission.status };
    },
  );
  app.get("/api/v1/missions/:id/evaluation", { schema: { tags: ["evaluation"], summary: "Criteria, verdicts and risks", params: idParam } }, async (request) => {
    const mission = await ownMission(pool, request.user, request.params.id);
    const [criteria, evaluations, troubled] = await Promise.all([
      many(pool, "SELECT * FROM acceptance_criteria WHERE mission_id=$1 ORDER BY kind DESC", [mission.id]),
      many(pool, "SELECT v.*, e.number AS experiment_number, e.status AS experiment_status, e.decision, e.independent_variable FROM evaluations v JOIN experiments e ON e.id=v.experiment_id WHERE v.mission_id=$1 ORDER BY v.created_at DESC", [mission.id]),
      many(pool, "SELECT id, number, status, error FROM experiment_runs WHERE mission_id=$1 AND status IN ('interrupted','timeout') ORDER BY number", [mission.id]),
    ]);
    const open = criteria.filter((c) => c.mandatory && c.status !== "passed");
    const recommendation = !open.length ? "complete" : mission.target_reached ? "target_reached" : "continue";
    return { mission: { id: mission.id, key: mission.key, status: mission.status, target_reached: mission.target_reached }, criteria, evaluations, recommendation, open_criteria: open.map((c) => c.id), unresolved_runs: troubled };
  });

  // Memory and checkpoints ---------------------------------------------------
  const memory = ["memory"];
  app.get("/api/v1/missions/:id/memory", { schema: { tags: memory, summary: "Memory entries, including superseded ones", params: idParam } }, async (request) => {
    const mission = await ownMission(pool, request.user, request.params.id);
    return { items: await many(pool, "SELECT m.*, (SELECT n.id FROM memory_entries n WHERE n.supersedes_id=m.id ORDER BY created_at DESC LIMIT 1) AS superseded_by FROM memory_entries m WHERE mission_id=$1 ORDER BY created_at DESC", [mission.id]) };
  });
  app.post(
    "/api/v1/missions/:id/memory",
    { schema: { tags: memory, summary: "Add an entry or a correction; nothing is overwritten", params: idParam, body: z.object({ kind: z.enum(["summary", "decision", "finding", "failed_approach", "procedure"]), title: z.string().trim().min(1).max(300), body: z.string().trim().min(1).max(8000), supersedes_id: z.uuid().nullish() }) } },
    async (request, reply) => {
      const mission = await ownMission(pool, request.user, request.params.id);
      const { supersedes_id } = request.body;
      const row = await tx(async (db) => {
        await lockMission(db, mission.id);
        if (supersedes_id) {
          if (!(await one(db, "SELECT 1 FROM memory_entries WHERE id=$1 AND mission_id=$2", [supersedes_id, mission.id]))) throw notFound("memory entry");
          if (await one(db, "SELECT 1 FROM memory_entries WHERE supersedes_id=$1", [supersedes_id])) throw new Conflict("this entry already has a newer version");
        }
        const entry = await insert(db, "memory_entries", { ...request.body, mission_id: mission.id, author: request.user.email });
        await emit(db, { org_id: mission.org_id, mission_id: mission.id, type: "memory.added", actor: request.user.email, message: `${supersedes_id ? "Corrected" : "Added"} memory: ${entry.title}`, payload: { memory_id: entry.id } });
        return entry;
      });
      reply.code(201);
      return row;
    },
  );
  app.get("/api/v1/missions/:id/checkpoints", { schema: { tags: memory, summary: "Checkpoints, newest first", params: idParam } }, async (request) => {
    const mission = await ownMission(pool, request.user, request.params.id);
    return { items: await many(pool, "SELECT * FROM checkpoints WHERE mission_id=$1 ORDER BY version DESC", [mission.id]) };
  });
  app.post("/api/v1/missions/:id/checkpoints", { schema: { tags: memory, summary: "Create a checkpoint now", params: idParam } }, async (request, reply) => {
    const mission = await ownMission(pool, request.user, request.params.id);
    reply.code(201);
    return tx(async (db) => createCheckpoint(db, await lockMission(db, mission.id), "Requested by user", request.user.email));
  });

  const preview = async (user: Row, id: string) => {
    const c = await one(pool, "SELECT c.* FROM checkpoints c JOIN missions m ON m.id=c.mission_id WHERE c.id=$1 AND m.org_id=$2", [id, user.org_id]);
    if (!c) throw notFound("checkpoint");
    const mission = await ownMission(pool, user, c.mission_id);
    const s = c.snapshot;
    const artifacts = await Promise.all(s.artifacts.map((a: Row) => store.get(a.sha256).then(() => true, () => false)));
    const commits = [s.source.baseline_commit, s.source.tip_commit].filter(Boolean);
    const present = await Promise.all(commits.map((sha: string) => commitExists(mission.repository_id, sha)));
    const later = await many(pool, "SELECT number, decision FROM experiments WHERE mission_id=$1 AND NOT (id = ANY($2)) ORDER BY number", [mission.id, s.experiments.map((e: Row) => e.id)]);
    const checks = [
      { name: "Digest matches the snapshot", ok: sha256(canonical(s)) === c.sha256 },
      { name: "Schema version is supported", ok: c.schema_version === 1 },
      { name: `${artifacts.length} referenced artifacts are intact`, ok: artifacts.every(Boolean) },
      { name: "Referenced commits exist", ok: present.every(Boolean) },
      { name: "Policy is unchanged", ok: canonical(s.policy) === canonical(JSON.parse(JSON.stringify({ constraints: mission.constraints, approval_policy: mission.approval_policy }))) },
    ];
    return {
      checkpoint: c, mission, checks, valid: checks.every((k) => k.ok),
      restorable: ["paused", "blocked"].includes(mission.status) && checks.every((k) => k.ok) && Boolean(s.source.tip_commit),
      changes: { tip_from: mission.tip_commit, tip_to: s.source.tip_commit, experiments_after: later, next_action: s.next_action },
    };
  };
  app.post("/api/v1/checkpoints/:id/restore-preview", { schema: { tags: memory, summary: "Verify a checkpoint and show what restoring would change", params: idParam } }, async (request) => {
    const { mission, ...rest } = await preview(request.user, request.params.id);
    return { ...rest, mission_status: mission.status };
  });
  app.post("/api/v1/checkpoints/:id/restore", { schema: { tags: memory, summary: "Return a paused or blocked mission to this checkpoint; history is kept", params: idParam } }, async (request) => {
    const p = await preview(request.user, request.params.id);
    if (!p.valid) throw new Conflict("the checkpoint did not pass verification");
    const s = p.checkpoint.snapshot;
    return owned(request.user, p.mission.id, async (db, mission) => {
      if (!["paused", "blocked"].includes(mission.status)) throw new Conflict("pause the mission before restoring");
      if (!s.source.tip_commit) throw new Conflict("this checkpoint has no accepted code yet");
      await db.query("UPDATE tasks SET status='cancelled', finished_at=now() WHERE mission_id=$1 AND status IN ('pending','running') OR (mission_id=$1 AND status='failed' AND NOT coalesce(result ? 'rejected', false))", [mission.id]);
      await db.query("UPDATE approvals SET status='withdrawn' WHERE mission_id=$1 AND status='pending'", [mission.id]);
      await db.query("UPDATE experiments SET status='rolled_back' WHERE mission_id=$1 AND (status<>'decided' OR (decision='accepted' AND NOT (id = ANY($2))))", [mission.id, s.experiments.map((e: Row) => e.id)]);
      // Hypotheses tested only after the checkpoint are open again; earlier verdicts stay.
      const decided = s.hypotheses.filter((h: Row) => ["accepted", "rejected", "inconclusive"].includes(h.status)).map((h: Row) => h.id);
      await db.query("UPDATE hypotheses SET status='proposed' WHERE mission_id=$1 AND NOT (id = ANY($2))", [mission.id, decided]);
      await db.query("UPDATE missions SET tip_commit=$2, resume_status=CASE WHEN status='paused' THEN 'continuing' END WHERE id=$1", [mission.id, s.source.tip_commit]);
      for (const c of s.criteria) await db.query("UPDATE acceptance_criteria SET status=$2, evidence=$3, updated_at=now() WHERE id=$1", [c.id, c.status, c.evidence]);
      await db.query("UPDATE missions SET target_reached=$2 WHERE id=$1", [mission.id, s.mission.target_reached]);
      await insert(db, "memory_entries", { mission_id: mission.id, kind: "decision", title: `Restored checkpoint v${p.checkpoint.version}`, body: `Accepted code is ${s.source.tip_commit.slice(0, 8)} again. Later experiments stay on record.`, evidence: { checkpoint_id: p.checkpoint.id }, author: request.user.email });
      await emit(db, { org_id: mission.org_id, mission_id: mission.id, type: "checkpoint.restored", actor: request.user.email, message: `Restored checkpoint v${p.checkpoint.version}`, payload: { checkpoint_id: p.checkpoint.id } });
    });
  });

  app.post("/api/v1/experiments/:id/rollback", { schema: { tags: ["code"], summary: "Undo the newest accepted change; the experiment stays on record", params: idParam } }, async (request) => {
    const found = await one(pool, "SELECT e.mission_id FROM experiments e JOIN missions m ON m.id=e.mission_id WHERE e.id=$1 AND m.org_id=$2", [request.params.id, request.user.org_id]);
    if (!found) throw notFound("experiment");
    return owned(request.user, found.mission_id, async (db, mission) => {
      if (!["paused", "blocked", "awaiting_approval"].includes(mission.status)) throw new Conflict("pause the mission before rolling back");
      const e = await must(db, "SELECT * FROM experiments WHERE id=$1 FOR UPDATE", [request.params.id]);
      if (e.status !== "decided" || e.decision !== "accepted" || e.candidate_commit !== mission.tip_commit) throw new Conflict("only the newest accepted change can be rolled back");
      if (await one(db, "SELECT 1 FROM tasks WHERE mission_id=$1 AND kind<>'rerun' AND status IN ('pending','running')", [mission.id])) throw new Conflict("an experiment on top of this change is still open; restore a checkpoint instead");
      await db.query("UPDATE experiments SET status='rolled_back' WHERE id=$1", [e.id]);
      await db.query("UPDATE hypotheses SET status='rejected' WHERE id=$1", [e.hypothesis_id]);
      await db.query("UPDATE missions SET tip_commit=$2 WHERE id=$1", [mission.id, e.parent_commit]);
      mission.tip_commit = e.parent_commit;
      const previous = await one(db, "SELECT * FROM experiments WHERE mission_id=$1 AND candidate_commit=$2 AND status='decided' AND decision='accepted'", [mission.id, e.parent_commit]);
      await updateCriteria(db, mission, previous);
      await db.query("UPDATE approvals SET status='withdrawn' WHERE mission_id=$1 AND status='pending'", [mission.id]);
      await insert(db, "memory_entries", { mission_id: mission.id, kind: "decision", title: `EXP-${e.number} rolled back`, body: `Accepted code returned to ${e.parent_commit.slice(0, 8)}.`, evidence: { experiment_id: e.id }, author: request.user.email });
      await emit(db, { org_id: mission.org_id, mission_id: mission.id, type: "code.rolled_back", actor: request.user.email, message: `EXP-${e.number} rolled back`, payload: { experiment_id: e.id } });
      if (mission.status === "awaiting_approval") {
        await transition(db, mission, "continuing", request.user.email, "The reviewed change was rolled back");
        await planNext(db, mission);
      }
    });
  });

  app.get("/api/v1/experiments/:id/runs", { schema: { tags: ["experiments"], summary: "Runs of an experiment", params: idParam } }, async (request) => ({
    items: await many(pool, "SELECT r.* FROM experiment_runs r JOIN missions m ON m.id=r.mission_id WHERE r.experiment_id=$1 AND m.org_id=$2 ORDER BY r.number DESC", [request.params.id, request.user.org_id]),
  }));
  app.post(
    "/api/v1/experiments/:id/runs",
    { schema: { tags: ["experiments"], summary: "Queue an extra run; it is evidence and never changes the recorded verdict", params: idParam, body: z.object({ variant: z.enum(["baseline", "parent", "candidate"]), kind: z.enum(["test", "benchmark"]) }) } },
    async (request, reply) => {
      const e = await one(pool, "SELECT e.* FROM experiments e JOIN missions m ON m.id=e.mission_id WHERE e.id=$1 AND m.org_id=$2", [request.params.id, request.user.org_id]);
      if (!e) throw notFound("experiment");
      if (!e[`${request.body.variant}_commit`]) throw new Conflict("this variant has no commit yet");
      reply.code(202);
      return tx(async (db) => {
        const mission = await lockMission(db, e.mission_id);
        if (["draft", "paused", "cancelled"].includes(mission.status)) throw new Conflict(`mission is ${mission.status}`);
        return addTask(db, mission, { kind: "rerun", role: "benchmark_runner", title: `Extra ${request.body.kind} run: EXP-${e.number} ${request.body.variant}`, input: { experiment_id: e.id, ...request.body } });
      });
    },
  );
}
