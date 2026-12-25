import { sha256 } from "./artifacts.ts";
import { type Db, emit, insert, many, must, one, type Row } from "./db.ts";
import { ACTIVE, canTransition, type MissionState } from "./fsm.ts";

export const missionKey = (m: Row) => `RX-${String(m.number).padStart(4, "0")}`;
export const CHECKPOINT_SCHEMA = 1;

const STATE_WORDS: Partial<Record<MissionState, string>> = { draft: "a draft again", awaiting_approval: "waiting for approval", checkpointing: "saving a checkpoint", continuing: "choosing the next step" };

export class Conflict extends Error {}

export async function lockMission(db: Db, id: string): Promise<Row> {
  const mission = await one(db, "SELECT * FROM missions WHERE id=$1 FOR UPDATE", [id]);
  if (!mission) throw new Conflict("mission not found");
  return mission;
}

/** Change state and record the event in the same transaction. The mission row must be locked. */
export async function transition(db: Db, mission: Row, to: MissionState, actor: string, reason: string, payload: Row = {}): Promise<void> {
  const from = mission.status as MissionState;
  if (from === to) {
    await db.query("UPDATE missions SET status_reason=$2, updated_at=now() WHERE id=$1", [mission.id, reason]);
    return;
  }
  if (!canTransition(from, to)) throw new Conflict(`mission cannot go from ${from} to ${to}`);
  const resume = to === "paused" ? from : null;
  await db.query("UPDATE missions SET status=$2, status_reason=$3, resume_status=$4, updated_at=now() WHERE id=$1", [mission.id, to, reason, resume]);
  mission.status = to;
  mission.status_reason = reason;
  mission.resume_status = resume;
  await emit(db, {
    org_id: mission.org_id, mission_id: mission.id, type: "mission.state", actor,
    message: `Mission is ${STATE_WORDS[to] ?? to}. ${reason}`, payload: { from, to, reason, ...payload },
  });
}

export async function addTask(db: Db, mission: Row, task: Row, dependsOn: string[] = []): Promise<Row> {
  const row = await insert(db, "tasks", { mission_id: mission.id, iteration: mission.iteration, ...task });
  for (const id of dependsOn) await db.query("INSERT INTO task_dependencies VALUES ($1,$2)", [row.id, id]);
  await emit(db, { org_id: mission.org_id, mission_id: mission.id, type: "task.created", actor: "orchestrator", message: `Task created: ${row.title}`, payload: { task_id: row.id, kind: row.kind } });
  return row;
}

export async function requestApproval(db: Db, approval: Row): Promise<Row> {
  const row = await insert(db, "approvals", approval);
  await emit(db, { org_id: row.org_id, mission_id: row.mission_id, type: "approval.requested", actor: "orchestrator", message: `Approval needed: ${row.title}`, payload: { approval_id: row.id, kind: row.kind } });
  return row;
}

export async function usage(db: Db, missionId: string): Promise<{ runtime_s: number; runs: number; tokens: number; iterations: number }> {
  const row = await must(
    db,
    `SELECT (SELECT coalesce(sum(coalesce(duration_ms, extract(epoch FROM now()-started_at)*1000)),0) FROM experiment_runs WHERE mission_id=$1)::float8 / 1000 AS runtime_s,
            (SELECT count(*) FROM experiment_runs WHERE mission_id=$1) AS runs,
            (SELECT coalesce(sum(tokens_in+tokens_out),0) FROM agent_sessions WHERE mission_id=$1) AS tokens,
            (SELECT iteration FROM missions WHERE id=$1) AS iterations`,
    [missionId],
  );
  return row as any;
}

export async function budgetProblem(db: Db, mission: Row): Promise<string | null> {
  const used = await usage(db, mission.id);
  const { budget } = mission;
  if (used.runtime_s >= budget.max_runtime_s) return `runtime budget used up (${Math.round(used.runtime_s)} of ${budget.max_runtime_s} s)`;
  if (used.runs >= budget.max_runs) return `run budget used up (${used.runs} of ${budget.max_runs})`;
  if (used.tokens > budget.max_tokens) return `token budget used up (${used.tokens} of ${budget.max_tokens})`;
  return null;
}

export const priorityScore = (h: Row) => (h.impact * h.confidence) / (0.5 + h.cost + h.risk);

/** Create the task chain that tests one hypothesis against the current accepted tip. */
export async function startExperiment(db: Db, mission: Row, hypothesis: Row): Promise<Row> {
  mission.iteration += 1;
  await db.query("UPDATE missions SET iteration=$2, updated_at=now() WHERE id=$1", [mission.id, mission.iteration]);
  await db.query("UPDATE hypotheses SET status='testing', priority=0 WHERE id=$1", [hypothesis.id]);
  const experiment = await insert(db, "experiments", {
    mission_id: mission.id, hypothesis_id: hypothesis.id,
    question: `Does this change improve ${mission.metric.name} without breaking correctness?`,
    independent_variable: hypothesis.statement,
    baseline_commit: mission.baseline_commit, parent_commit: mission.tip_commit,
    trials: mission.trials, warmups: mission.warmups, metric: mission.metric,
  });
  const link = { hypothesis_id: hypothesis.id, experiment_id: experiment.id };
  const implement = await addTask(db, mission, { ...link, kind: "implement", role: "engineer", title: "Implement the candidate patch", acceptance: "A commit that only touches allowed paths" });
  const review = await addTask(db, mission, { ...link, kind: "review", role: "reviewer", title: "Review the patch", acceptance: "Policy checks pass and the reviewer approves" }, [implement.id]);
  const test = await addTask(db, mission, { ...link, kind: "test", role: "verifier", title: "Run correctness tests on the candidate", acceptance: "The test command exits with 0 in isolation" }, [review.id]);
  const bench = await addTask(db, mission, { ...link, kind: "benchmark", role: "benchmark_runner", title: "Benchmark baseline and candidate", acceptance: `Two mirrored sessions of ${mission.trials} trials per variant in matching environments` }, [test.id]);
  const evaluate = await addTask(db, mission, { ...link, kind: "evaluate", role: "verifier", title: "Evaluate the evidence", acceptance: "A verdict linked to runs" }, [bench.id]);
  await addTask(db, mission, { ...link, kind: "checkpoint", role: "memory_curator", title: "Update memory and checkpoint", acceptance: "A checkpoint whose digest verifies" }, [evaluate.id]);
  await emit(db, { org_id: mission.org_id, mission_id: mission.id, type: "experiment.planned", actor: "experiment_designer", message: `EXP-${experiment.number} planned: ${hypothesis.statement}`, payload: { experiment_id: experiment.id } });
  return experiment;
}

const openTasks = (db: Db, missionId: string) =>
  must(db, "SELECT count(*) AS n FROM tasks WHERE mission_id=$1 AND kind<>'rerun' AND status IN ('pending','running')", [missionId]).then((r) => r.n as number);

/** Decide the next safe step once no work is open. Ends in exactly one of: new tasks, approval, completed, blocked. */
export async function planNext(db: Db, mission: Row, actor = "orchestrator"): Promise<void> {
  if (await openTasks(db, mission.id)) return;
  if (mission.status !== "continuing") await transition(db, mission, "continuing", actor, "Selecting the next safe task");

  if (!mission.baseline_commit) {
    const repository = await must(db, "SELECT * FROM repositories WHERE id=$1", [mission.repository_id]);
    mission.baseline_commit = mission.tip_commit = repository.head_commit;
    await db.query("UPDATE missions SET baseline_commit=$2, tip_commit=$2 WHERE id=$1", [mission.id, repository.head_commit]);
  }
  const baseline = await one(db, "SELECT id FROM tasks WHERE mission_id=$1 AND kind='baseline' AND status='verified' LIMIT 1", [mission.id]);
  if (!baseline) {
    const survey = await addTask(db, mission, { kind: "survey", role: "researcher", title: "Survey the repository", acceptance: "Source files recorded with content hashes" });
    const measure = await addTask(db, mission, { kind: "baseline", role: "benchmark_runner", title: "Test, profile and measure the baseline", acceptance: "Tests pass and all baseline trials are recorded" });
    await addTask(db, mission, { kind: "hypothesize", role: "hypothesis_analyst", title: "Form falsifiable hypotheses", acceptance: "Hypotheses with predictions" }, [survey.id, measure.id]);
    return transition(db, mission, "researching", actor, "Establishing the baseline before any change");
  }

  const criteria = await many(db, "SELECT * FROM acceptance_criteria WHERE mission_id=$1 AND mandatory", [mission.id]);
  const open = criteria.filter((c) => c.status !== "passed");
  if (!open.length) return transition(db, mission, "completed", actor, "All mandatory acceptance criteria passed with evidence");
  if (open.every((c) => c.kind === "human_review")) {
    await requestApproval(db, {
      org_id: mission.org_id, mission_id: mission.id, kind: "final_review", title: `Final review of ${missionKey(mission)}`,
      detail: { baseline_commit: mission.baseline_commit, tip_commit: mission.tip_commit },
    });
    return transition(db, mission, "awaiting_approval", actor, "Target reached; a person must review the result");
  }

  const problem = await budgetProblem(db, mission);
  if (problem) return transition(db, mission, "blocked", actor, `Stopped: ${problem}`);
  if (mission.iteration >= mission.budget.max_iterations) {
    return transition(db, mission, "blocked", actor, `Stopped: iteration budget used up (${mission.iteration} of ${mission.budget.max_iterations})`);
  }

  const candidates = await many(db, "SELECT * FROM hypotheses WHERE mission_id=$1 AND status='proposed'", [mission.id]);
  candidates.sort((a, b) => b.priority - a.priority || priorityScore(b) - priorityScore(a) || a.created_at - b.created_at);
  if (candidates.length) {
    await startExperiment(db, mission, candidates[0]);
    return transition(db, mission, "implementing", actor, "Testing the highest-ranked open hypothesis", { hypothesis_id: candidates[0].id, score: priorityScore(candidates[0]) });
  }

  // Ask for new ideas once per set of results; an empty answer means a person is needed.
  const last = await one(db, "SELECT * FROM tasks WHERE mission_id=$1 AND kind='hypothesize' ORDER BY seq DESC LIMIT 1", [mission.id]);
  if (!last || last.iteration < mission.iteration) {
    await addTask(db, mission, { kind: "hypothesize", role: "hypothesis_analyst", title: "Look for further hypotheses", acceptance: "New hypotheses, or an explicit statement that there are none" });
    return transition(db, mission, "researching", actor, "No open hypothesis is left");
  }
  return transition(db, mission, "blocked", actor, "No untested hypothesis is left. Add one on the Research page, then resume.");
}

/** Record the decision for an experiment. Accepting moves the mission tip; nothing else does. */
export async function decideExperiment(db: Db, mission: Row, experiment: Row, decision: "accepted" | "rejected" | "inconclusive", reason: string, actor: string): Promise<void> {
  await db.query("UPDATE experiments SET status='decided', decision=$2, decision_reason=$3 WHERE id=$1", [experiment.id, decision, reason]);
  await db.query("UPDATE hypotheses SET status=$2 WHERE id=$1", [experiment.hypothesis_id, decision]);
  const evidence = { experiment_id: experiment.id, candidate_commit: experiment.candidate_commit };
  const title = `EXP-${experiment.number} ${decision}`;
  await insert(db, "memory_entries", { mission_id: mission.id, kind: "decision", title, body: reason, evidence, author: actor });
  await insert(db, "memory_entries", {
    mission_id: mission.id, kind: decision === "accepted" ? "finding" : "failed_approach",
    title: experiment.independent_variable, body: reason, evidence, author: actor,
  });
  if (decision === "accepted") {
    await db.query("UPDATE missions SET tip_commit=$2 WHERE id=$1", [mission.id, experiment.candidate_commit]);
    mission.tip_commit = experiment.candidate_commit;
    await updateCriteria(db, mission, experiment);
  }
  await emit(db, { org_id: mission.org_id, mission_id: mission.id, type: "experiment.decided", actor, message: `${title}: ${reason}`, payload: { ...evidence, decision } });
}

/** Criteria pass only on evidence measured for the commit that is now the tip. */
export async function updateCriteria(db: Db, mission: Row, experiment: Row | null): Promise<void> {
  const total = experiment?.comparison?.vs_baseline ?? null;
  for (const c of await many(db, "SELECT * FROM acceptance_criteria WHERE mission_id=$1", [mission.id])) {
    let status = "pending";
    let evidence: Row = {};
    if (c.kind === "metric_ratio" && total) {
      status = total.low >= c.target ? "passed" : "pending";
      evidence = { experiment_id: experiment!.id, ratio: total.ratio, low: total.low, high: total.high };
    } else if (c.kind === "correctness" && experiment) {
      status = experiment.comparison?.correctness === "passed" ? "passed" : "failed";
      evidence = { experiment_id: experiment.id, run_id: experiment.comparison?.test_run_id };
    }
    await db.query("UPDATE acceptance_criteria SET status=$2, evidence=$3, updated_at=now() WHERE id=$1", [c.id, status, evidence]);
  }
  const row = await must(
    db,
    `UPDATE missions SET target_reached = NOT EXISTS (SELECT 1 FROM acceptance_criteria WHERE mission_id=$1 AND mandatory AND kind='metric_ratio' AND status<>'passed')
     AND EXISTS (SELECT 1 FROM acceptance_criteria WHERE mission_id=$1 AND kind='metric_ratio') WHERE id=$1 RETURNING target_reached`,
    [mission.id],
  );
  mission.target_reached = row.target_reached;
}

/** Stable JSON so a digest can be recomputed after jsonb reorders keys. */
export function canonical(value: any): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export async function createCheckpoint(db: Db, mission: Row, reason: string, actor: string, summary?: string): Promise<Row> {
  const m = await must(db, "SELECT * FROM missions WHERE id=$1", [mission.id]);
  const tasks = await many(db, "SELECT id, seq, kind, title, status, attempts, experiment_id FROM tasks WHERE mission_id=$1 ORDER BY seq", [m.id]);
  const hypotheses = await many(db, "SELECT id, ref, statement, status FROM hypotheses WHERE mission_id=$1 ORDER BY created_at", [m.id]);
  const experiments = await many(db, "SELECT id, number, status, decision, candidate_commit FROM experiments WHERE mission_id=$1 ORDER BY number", [m.id]);
  const next = tasks.find((t) => ["running", "pending"].includes(t.status) && t.kind !== "checkpoint");
  const snapshot = JSON.parse(JSON.stringify({
    mission: { id: m.id, key: missionKey(m), objective: m.objective, status: m.status, iteration: m.iteration, target_reached: m.target_reached },
    source: { baseline_commit: m.baseline_commit, tip_commit: m.tip_commit },
    tasks,
    dependencies: await many(db, "SELECT d.* FROM task_dependencies d JOIN tasks t ON t.id=d.task_id WHERE t.mission_id=$1 ORDER BY d.task_id, d.depends_on", [m.id]),
    hypotheses,
    experiments,
    criteria: await many(db, "SELECT id, kind, target, status, evidence FROM acceptance_criteria WHERE mission_id=$1 ORDER BY kind, id", [m.id]),
    runs: await many(db, "SELECT id, number, status FROM experiment_runs WHERE mission_id=$1 ORDER BY number", [m.id]),
    artifacts: await many(db, "SELECT id, sha256 FROM artifacts WHERE mission_id=$1 ORDER BY created_at, id", [m.id]),
    agents: await many(db, "SELECT role, version, provider_id FROM agent_profiles WHERE org_id=$1 ORDER BY role", [m.org_id]),
    approvals: await many(db, "SELECT id, kind, status FROM approvals WHERE mission_id=$1 ORDER BY created_at", [m.id]),
    policy: { constraints: m.constraints, approval_policy: m.approval_policy },
    budget: { limits: m.budget, used: await usage(db, m.id) },
    next_action: next?.title ?? "Select the next safe task",
  }));
  const { v } = await must(db, "SELECT coalesce(max(version),0)+1 AS v FROM checkpoints WHERE mission_id=$1", [m.id]);
  const decided = experiments.filter((e) => e.decision);
  const row = await insert(db, "checkpoints", {
    mission_id: m.id, version: v, schema_version: CHECKPOINT_SCHEMA, snapshot, sha256: sha256(canonical(snapshot)), reason, created_by: actor,
    summary: summary ?? `${decided.filter((e) => e.decision === "accepted").length} of ${decided.length} tested changes accepted. Tip ${m.tip_commit?.slice(0, 8) ?? "not set"}.`,
  });
  await emit(db, { org_id: m.org_id, mission_id: m.id, type: "checkpoint.created", actor, message: `Checkpoint v${v}: ${reason}`, payload: { checkpoint_id: row.id } });
  return row;
}

/** Return in-flight work to the queue. The worker notices the lost lease and stops its container. */
export async function releaseTasks(db: Db, missionId: string, cancel: boolean): Promise<void> {
  await db.query("UPDATE task_attempts a SET status='interrupted', error='stopped by user', finished_at=now() FROM tasks t WHERE t.id=a.task_id AND t.mission_id=$1 AND a.status='running'", [missionId]);
  await db.query(
    `UPDATE tasks SET status=$2, lease_token=NULL, lease_expires_at=NULL, finished_at=CASE WHEN $2='cancelled' THEN now() END,
       attempts=greatest(attempts - CASE WHEN status='running' AND $2='pending' THEN 1 ELSE 0 END, 0)
     WHERE mission_id=$1 AND (status='running' OR ($2='cancelled' AND status='pending'))`,
    [missionId, cancel ? "cancelled" : "pending"],
  );
  await db.query("UPDATE experiment_runs SET cancel_requested=true WHERE mission_id=$1 AND status='running'", [missionId]);
}

export async function pauseMission(db: Db, mission: Row, actor: string): Promise<void> {
  await transition(db, mission, "paused", actor, "Paused by user");
  await releaseTasks(db, mission.id, false);
}

export async function resumeMission(db: Db, mission: Row, actor: string): Promise<void> {
  if (mission.status === "blocked") {
    await db.query("UPDATE tasks SET status='pending', attempts=0, error=NULL, finished_at=NULL WHERE mission_id=$1 AND status='failed' AND NOT coalesce(result ? 'rejected', false)", [mission.id]);
    if (!mission.plan) return transition(db, mission, "planning", actor, "Resumed by user");
    await transition(db, mission, "continuing", actor, "Resumed by user");
    return planNext(db, mission);
  }
  if (mission.status !== "paused") throw new Conflict("only paused or blocked missions can be resumed");
  const target = (mission.resume_status ?? "continuing") as MissionState;
  await transition(db, mission, target, actor, "Resumed by user");
  if (ACTIVE.includes(target) && target !== "planning") await planNext(db, mission);
}

export async function cancelMission(db: Db, mission: Row, actor: string): Promise<void> {
  await transition(db, mission, "cancelled", actor, "Cancelled by user");
  await releaseTasks(db, mission.id, true);
  await db.query("UPDATE approvals SET status='withdrawn' WHERE mission_id=$1 AND status='pending'", [mission.id]);
}

export async function startMission(db: Db, mission: Row, actor: string): Promise<void> {
  const repository = await must(db, "SELECT * FROM repositories WHERE id=$1", [mission.repository_id]);
  if (repository.status !== "ready") throw new Conflict(`repository is ${repository.status.replaceAll("_", " ")}`);
  await transition(db, mission, "planning", actor, "Mission started");
  await addTask(db, mission, { kind: "plan", role: "orchestrator", title: "Draft the research and experiment plan", acceptance: "A plan a person can approve" });
}

export async function decideApproval(db: Db, approval: Row, approve: boolean, note: string, user: Row): Promise<void> {
  if (approval.status !== "pending") throw new Conflict("this approval is already decided");
  const mission = approval.mission_id ? await lockMission(db, approval.mission_id) : null;
  if (mission && mission.status !== "awaiting_approval") throw new Conflict(`mission is ${mission.status}; resume it before deciding`);
  const actor = user.email;
  await db.query("UPDATE approvals SET status=$2, note=$3, decided_by=$4, decided_at=now() WHERE id=$1", [approval.id, approve ? "approved" : "rejected", note, user.id]);
  await emit(db, { org_id: approval.org_id, mission_id: approval.mission_id, type: "approval.decided", actor, message: `${approve ? "Approved" : "Rejected"}: ${approval.title}`, payload: { approval_id: approval.id, kind: approval.kind, note } });

  if (approval.kind === "repository_import") {
    await db.query("UPDATE repositories SET status=$2, error=$3 WHERE id=$1", [approval.repository_id, approve ? "importing" : "failed", approve ? null : "network access was rejected"]);
    return;
  }
  if (!mission) throw new Conflict("approval has no mission");
  if (approval.kind === "plan") {
    if (!approve) {
      await db.query("UPDATE missions SET plan=NULL WHERE id=$1", [mission.id]);
      return transition(db, mission, "draft", actor, "Plan rejected; edit and start again");
    }
    await transition(db, mission, "continuing", actor, "Plan approved");
    return planNext(db, mission);
  }
  if (approval.kind === "code_change") {
    const experiment = await must(db, "SELECT * FROM experiments WHERE id=$1 FOR UPDATE", [approval.experiment_id]);
    const reason = approve ? approval.detail.reason : `Rejected by ${user.name}${note ? `: ${note}` : ""}`;
    await decideExperiment(db, mission, experiment, approve ? "accepted" : "rejected", reason, actor);
    return transition(db, mission, "checkpointing", actor, "Code change decided");
  }
  if (approval.kind === "final_review") {
    await db.query("UPDATE acceptance_criteria SET status=$2, evidence=$3, updated_at=now() WHERE mission_id=$1 AND kind='human_review'", [
      mission.id, approve ? "passed" : "failed", { approval_id: approval.id, reviewer: user.name, note, tip_commit: mission.tip_commit },
    ]);
    if (!approve) return transition(db, mission, "blocked", actor, `Final review rejected${note ? `: ${note}` : ""}`);
    await createCheckpoint(db, mission, "Final review approved", actor);
    await transition(db, mission, "continuing", actor, "Final review approved");
    return planNext(db, mission);
  }
}
