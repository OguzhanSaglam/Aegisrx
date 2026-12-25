import {
  callAgent, containsSecret, createCheckpoint, decideExperiment, diff, emit, git, insert, listFiles, many, matches, missionKey, ModelOutputError, type ModelRole,
  must, one, planNext, pool, readFileAt, redact, repoDir, requestApproval, type Row, saveArtifact, sha256, store, speedup, summarize, transition, usage, writeViolation,
} from "@aegis/core";
import { type Context, FatalTask, type Outcome } from "./context.ts";
import { commitCandidate, metricLabel, PolicyViolation } from "./repos.ts";
import { executeRun, measured } from "./runs.ts";

async function agent(ctx: Context, role: ModelRole, input: Row): Promise<any> {
  const { mission, task } = ctx;
  const profile = await must(pool, "SELECT * FROM agent_profiles WHERE org_id=$1 AND role=$2", [mission.org_id, role]);
  const provider = await must(pool, "SELECT * FROM provider_configs WHERE id=$1", [profile.provider_id]);
  if (provider.kind !== "builtin" && !provider.allow_repository_content) {
    throw new FatalTask(`provider "${provider.name}" is not authorized to receive repository content`);
  }
  const spent = await must(pool, "SELECT coalesce(sum(tokens_in+tokens_out),0) AS n FROM agent_sessions WHERE mission_id=$1 AND agent_id=$2", [mission.id, profile.id]);
  if (spent.n >= profile.token_budget) throw new FatalTask(`${profile.name} used up its token budget (${spent.n} of ${profile.token_budget})`);
  if ((await usage(pool, mission.id)).tokens > mission.budget.max_tokens) throw new FatalTask("token budget used up");

  const started = Date.now();
  const base = {
    mission_id: mission.id, task_id: task.id, agent_id: profile.id, role, provider_kind: provider.kind, model: provider.model,
    prompt_version: profile.version, input_sha256: sha256(JSON.stringify(input)),
  };
  try {
    const answer = await callAgent(provider as any, { role, system: profile.system_prompt, input }, ctx.signal);
    await insert(pool, "agent_sessions", {
      ...base, status: "succeeded", tokens_in: answer.tokensIn, tokens_out: answer.tokensOut, duration_ms: Date.now() - started,
      output: JSON.stringify(answer.output),
    });
    return answer.output;
  } catch (error) {
    await insert(pool, "agent_sessions", { ...base, status: "failed", duration_ms: Date.now() - started, error: redact((error as Error).message).slice(0, 1000) });
    throw error;
  }
}

/** Text files of a commit, bounded so a large repository cannot flood a model. */
async function sourceFiles(ctx: Context, role: ModelRole, commit: string) {
  const { mission, repository: { id: repositoryId } } = ctx;
  const provider = await must(pool, "SELECT p.max_input_chars FROM agent_profiles a JOIN provider_configs p ON p.id=a.provider_id WHERE a.org_id=$1 AND a.role=$2", [mission.org_id, role]);
  const limit = Math.floor(provider.max_input_chars * 0.8);
  const files: { path: string; content: string }[] = [];
  let total = 0;
  // Files the agents may change come first, then what protects them, then the rest.
  const rank = (file: string) => (matches(file, mission.constraints.allowed_paths) ? 0 : matches(file, mission.constraints.protected_paths) ? 1 : 2);
  const entries = (await listFiles(repositoryId, commit)).sort((a, b) => rank(a.path) - rank(b.path));
  for (const entry of entries) {
    if (entry.size > 60_000 || total + entry.size > limit || files.length >= 80) continue;
    const content = await readFileAt(repositoryId, commit, entry.path).catch(() => null);
    if (content === null || content.includes("\0")) continue;
    files.push({ path: entry.path, content });
    total += entry.size;
  }
  return files;
}

const brief = (mission: Row) => ({ objective: mission.objective, outcome: mission.outcome, metric: mission.metric, constraints: mission.constraints });
const number = (value: number) => value.toPrecision(4);
const experimentOf = (task: Row) => must(pool, "SELECT * FROM experiments WHERE id=$1", [task.experiment_id]);

const plan = async (ctx: Context): Promise<Outcome> => {
  const files = await listFiles(ctx.repository.id, ctx.repository.head_commit);
  const output = await agent(ctx, "orchestrator", { ...brief(ctx.mission), budget: ctx.mission.budget, file_list: files.slice(0, 400).map((f) => f.path) });
  return {
    result: output,
    apply: async (db, mission) => {
      await db.query("UPDATE missions SET plan=$2 WHERE id=$1", [mission.id, output]);
      await requestApproval(db, {
        org_id: mission.org_id, mission_id: mission.id, kind: "plan", title: `Execution plan for ${missionKey(mission)}`,
        detail: {
          ...output, budget: mission.budget, constraints: mission.constraints,
          permissions: { commands: [ctx.repository.test_cmd, ctx.repository.bench_cmd, ctx.repository.profile_cmd].filter(Boolean), network: "none", image: ctx.profile.image },
        },
      });
      await transition(db, mission, "awaiting_approval", ctx.actor, "The plan needs approval before anything runs");
    },
  };
};

const survey = async (ctx: Context): Promise<Outcome> => {
  const commit = ctx.mission.baseline_commit;
  const files = await sourceFiles(ctx, "researcher", commit);
  const output = await agent(ctx, "researcher", { ...brief(ctx.mission), files });
  return {
    result: { files: files.length, claims: output.claims.length },
    apply: async (db, mission) => {
      const ids = new Map<string, string>();
      for (const file of files) {
        const row = await must(
          db,
          `INSERT INTO research_sources(mission_id,kind,url,title,content_sha256,trust,added_by) VALUES ($1,'repository_file',$2,$3,$4,$5,'researcher')
           ON CONFLICT (mission_id,url,content_sha256) DO UPDATE SET title=excluded.title RETURNING id`,
          [mission.id, `repo:${file.path}@${commit.slice(0, 12)}`, file.path, sha256(file.content), "Primary source: read from the pinned commit"],
        );
        ids.set(file.path, row.id);
      }
      for (const claim of output.claims) {
        await insert(db, "research_notes", { mission_id: mission.id, kind: "claim", body: claim.body, basis: "inferred", source_id: ids.get(claim.file) ?? null, author: "researcher" });
      }
      for (const question of output.questions) {
        await insert(db, "research_notes", { mission_id: mission.id, kind: "question", body: question, basis: "inferred", author: "researcher" });
      }
    },
  };
};

const baseline = async (ctx: Context): Promise<Outcome> => {
  const { mission, repository } = ctx;
  const common = { variant: "baseline" as const, commit: mission.baseline_commit };
  const test = await executeRun(ctx, { ...common, kind: "test", command: repository.test_cmd });
  if (test.status !== "succeeded") throw new FatalTask(`the baseline does not pass its own tests (RUN-${test.number}: ${test.error})`);
  const profile = repository.profile_cmd ? await executeRun(ctx, { ...common, kind: "profile", command: repository.profile_cmd }) : null;
  const bench = await executeRun(ctx, { ...common, kind: "benchmark", command: repository.bench_cmd, trials: mission.trials, warmups: mission.warmups });
  if (bench.status !== "succeeded") throw new FatalTask(`the baseline benchmark failed (RUN-${bench.number}: ${bench.error})`);
  const stats = summarize(await measured(bench.id, mission.metric.name));
  return {
    result: { test_run: test.id, benchmark_run: bench.id, profile_run: profile?.id ?? null, summary: stats },
    apply: async (db) => {
      await insert(db, "research_notes", {
        mission_id: mission.id, kind: "claim", basis: "measured", run_id: bench.id, author: "benchmark_runner",
        body: `Baseline ${metricLabel(mission.metric)}: mean ${number(stats.mean)}, median ${number(stats.median)}, standard deviation ${number(stats.stddev)}, n=${stats.n}.`,
      });
      await db.query(
        `INSERT INTO benchmark_suites(repository_id,suite_hash,command,paths,first_commit) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
        [repository.id, bench.suite_hash, repository.bench_cmd, repository.suite_paths, mission.baseline_commit],
      );
    },
  };
};

const hypothesize = async (ctx: Context): Promise<Outcome> => {
  const { mission, repository } = ctx;
  const known = await many(pool, "SELECT ref, statement, status FROM hypotheses WHERE mission_id=$1", [mission.id]);
  const results = await many(pool, "SELECT independent_variable, decision, decision_reason FROM experiments WHERE mission_id=$1 AND decision IS NOT NULL", [mission.id]);
  const claims = await many(pool, "SELECT body, basis FROM research_notes WHERE mission_id=$1 ORDER BY created_at LIMIT 60", [mission.id]);
  const profile = await one(
    pool,
    "SELECT a.sha256 FROM artifacts a JOIN experiment_runs r ON r.id=a.run_id WHERE r.mission_id=$1 AND r.kind='profile' AND a.name='stdout.log' ORDER BY a.created_at DESC LIMIT 1",
    [mission.id],
  );
  const output = await agent(ctx, "hypothesis_analyst", {
    ...brief(mission), files: await sourceFiles(ctx, "hypothesis_analyst", mission.tip_commit), claims, results,
    known_refs: known.map((k) => k.ref).filter(Boolean), known_statements: known.map((k) => k.statement),
    profile: profile ? (await store.get(profile.sha256)).toString("utf8").slice(0, 8000) : null,
  });
  return {
    result: { proposed: output.hypotheses.length },
    apply: async (db) => {
      for (const h of output.hypotheses) {
        await db.query(
          `INSERT INTO hypotheses(mission_id,ref,statement,rationale,prediction,impact,confidence,cost,risk,author) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'hypothesis_analyst')
           ON CONFLICT (mission_id,ref) DO NOTHING`,
          [mission.id, h.ref, h.statement, h.rationale, h.prediction, h.impact, h.confidence, h.cost, h.risk],
        );
      }
    },
    after: (db, m) => planNext(db, m),
  };
};

const implement = async (ctx: Context): Promise<Outcome> => {
  const { mission, repository, task } = ctx;
  const experiment = await experimentOf(task);
  const hypothesis = await must(pool, "SELECT * FROM hypotheses WHERE id=$1", [task.hypothesis_id]);
  await pool.query("UPDATE experiments SET status='running' WHERE id=$1", [experiment.id]);
  const output = hypothesis.proposed_files
    ? { summary: `Files supplied by ${hypothesis.author}`, files: hypothesis.proposed_files }
    : await agent(ctx, "engineer", {
        ...brief(mission), files: await sourceFiles(ctx, "engineer", experiment.parent_commit),
        hypothesis: { ref: hypothesis.ref, statement: hypothesis.statement, rationale: hypothesis.rationale },
      }).catch((error) => {
        // One idea the model cannot express must not stop the whole mission.
        if (error instanceof ModelOutputError && task.attempts >= task.max_attempts) return null;
        throw error;
      });
  if (!output) return { result: {}, rejected: `The model did not return a usable patch in ${task.attempts} attempts` };

  const violations = output.files.map((f: Row) => writeViolation(f.path, mission.constraints)).filter(Boolean) as string[];
  if (output.files.some((f: Row) => containsSecret(f.content))) violations.push("the patch contains something that looks like a credential");
  if (violations.length) return { result: { violations }, rejected: `Policy violation: ${violations.join("; ")}` };

  const branch = `aegis/${missionKey(mission).toLowerCase()}/exp-${experiment.number}`;
  let commit: string | null;
  try {
    commit = await commitCandidate(repository.id, experiment.parent_commit, branch, `EXP-${experiment.number}: ${output.summary}`.slice(0, 500), output.files);
  } catch (error) {
    if (error instanceof PolicyViolation) return { result: { violations: [error.message] }, rejected: `Policy violation: ${error.message}` };
    throw error;
  }
  if (!commit) return { result: {}, rejected: "The patch does not change anything" };
  const patch = await diff(repository.id, experiment.parent_commit, commit);
  return {
    result: { summary: output.summary, commit, branch, files: output.files.map((f: Row) => f.path) },
    apply: async (db) => {
      await db.query("UPDATE experiments SET candidate_commit=$2, branch=$3 WHERE id=$1", [experiment.id, commit, branch]);
      await saveArtifact(db, { mission_id: mission.id, task_id: task.id, kind: "diff", name: `exp-${experiment.number}.diff` }, patch);
      await emit(db, { org_id: mission.org_id, mission_id: mission.id, type: "code.changed", actor: ctx.actor, message: `Candidate ${commit.slice(0, 8)} on ${branch}: ${output.summary}`, payload: { experiment_id: experiment.id, commit } });
    },
  };
};

const review = async (ctx: Context): Promise<Outcome> => {
  const { mission, repository, task } = ctx;
  const experiment = await experimentOf(task);
  // Checked again from git, independently of what the engineer reported.
  const changed = (await git(["diff", "--name-only", "-z", "--no-renames", experiment.parent_commit, experiment.candidate_commit], { cwd: repoDir(repository.id) })).split("\0").filter(Boolean);
  const violations = changed.map((f) => writeViolation(f, mission.constraints)).filter(Boolean) as string[];
  if (violations.length) return { result: { changed, violations }, rejected: `Policy violation: ${violations.join("; ")}` };
  const output = await agent(ctx, "reviewer", { ...brief(mission), hypothesis: experiment.independent_variable, diff: (await diff(repository.id, experiment.parent_commit, experiment.candidate_commit)).slice(0, 100_000) });
  const result = { ...output, changed, automatic_checks: ["allowed paths", "protected paths", "credential patterns"] };
  return output.approve ? { result } : { result, rejected: `Reviewer rejected the patch: ${output.summary}` };
};

const test = async (ctx: Context): Promise<Outcome> => {
  const experiment = await experimentOf(ctx.task);
  const run = await executeRun(ctx, { variant: "candidate", kind: "test", commit: experiment.candidate_commit, command: ctx.repository.test_cmd, experiment_id: experiment.id });
  const result = { run_id: run.id, correctness: run.correctness };
  return run.status === "succeeded" ? { result } : { result, rejected: `Correctness tests failed on the candidate (RUN-${run.number}: ${run.error})` };
};

const benchmark = async (ctx: Context): Promise<Outcome> => {
  const { mission, repository, task } = ctx;
  const experiment = await experimentOf(task);
  const spec = { kind: "benchmark" as const, command: repository.bench_cmd, trials: experiment.trials, warmups: experiment.warmups, experiment_id: experiment.id };
  const variants = [
    { variant: "baseline" as const, commit: experiment.baseline_commit },
    ...(experiment.parent_commit === experiment.baseline_commit ? [] : [{ variant: "parent" as const, commit: experiment.parent_commit }]),
    { variant: "candidate" as const, commit: experiment.candidate_commit },
  ];
  // Two sessions in mirrored order (A B C, C B A), so that slow drift of the host does not favour one variant.
  const runs: Record<string, string[]> = { baseline: [], parent: [], candidate: [] };
  for (const session of [variants, [...variants].reverse()]) {
    for (const v of session) {
      const run = await executeRun(ctx, { ...spec, ...v });
      runs[v.variant].push(run.id);
      if (run.status === "succeeded") continue;
      if (v.variant !== "candidate") throw new Error(`control RUN-${run.number} failed: ${run.error}`);
      return { result: { metric: mission.metric.name, runs }, rejected: `The candidate benchmark is not usable (RUN-${run.number}: ${run.error})` };
    }
  }
  if (!runs.parent.length) runs.parent = runs.baseline;
  return { result: { metric: mission.metric.name, runs } };
};

const evaluate = async (ctx: Context): Promise<Outcome> => {
  const { mission, task } = ctx;
  const experiment = await experimentOf(task);
  const steps = await many(pool, "SELECT kind, status, result FROM tasks WHERE experiment_id=$1 AND kind IN ('implement','review','test','benchmark') ORDER BY seq", [experiment.id]);
  const by = Object.fromEntries(steps.map((s) => [s.kind, s]));
  const findings: { gate: string; passed: boolean | null; detail: string; run_ids?: string[] }[] = [];
  const failed = steps.find((s) => s.result?.rejected);
  const testRun = by.test?.result?.run_id ?? null;
  const reviewed = by.implement.status === "verified" && by.review.status === "verified";
  findings.push({ gate: "Scope and review", passed: reviewed, detail: reviewed ? "Only allowed paths changed; review approved" : (by.implement.result?.rejected ?? by.review.result?.rejected ?? "not reached") });
  findings.push({
    gate: "Correctness", passed: testRun ? by.test.status === "verified" : null, run_ids: testRun ? [testRun] : [],
    detail: testRun ? (by.test.result.rejected ?? "The test command passed in isolation") : "Not tested because an earlier gate failed",
  });

  let decision: "accepted" | "rejected" | "inconclusive" = "rejected";
  let reason: string = failed?.result.rejected ?? "";
  let comparison: Row = { correctness: testRun ? by.test.result.correctness : null, test_run_id: testRun };
  if (!failed) {
    const ids: Record<"baseline" | "parent" | "candidate", string[]> = by.benchmark.result.runs;
    const all = [...new Set(Object.values(ids).flat())];
    const records = await many(pool, "SELECT env_fingerprint, suite_hash FROM experiment_runs WHERE id = ANY($1)", [all]);
    const values = async (list: string[]) => Promise.all(list.map((id) => measured(id, mission.metric.name)));
    const [a, p, c] = [await values(ids.baseline), await values(ids.parent), await values(ids.candidate)];
    const { direction } = mission.metric;
    const sameEnvironment = new Set(records.map((r) => `${r.env_fingerprint}:${r.suite_hash}`)).size === 1;
    const overParent = speedup(p.flat(), c.flat(), direction);
    const overBaseline = speedup(a.flat(), c.flat(), direction);
    const sessions = c.map((own, i) => speedup(p[i], own, direction));
    const improved = overParent.low > 1 && sessions.every((s) => s.low > 1);
    comparison = {
      ...comparison, runs: ids, environment_match: sameEnvironment, vs_parent: overParent, vs_baseline: overBaseline, sessions,
      summaries: { baseline: summarize(a.flat()), parent: summarize(p.flat()), candidate: summarize(c.flat()) },
    };
    const interval = `${overParent.ratio.toFixed(2)}× over the accepted code (95% interval ${overParent.low.toFixed(2)} to ${overParent.high.toFixed(2)}, ${c.flat().length} trials)`;
    const separate = sessions.map((s) => `${s.ratio.toFixed(2)}× (${s.low.toFixed(2)} to ${s.high.toFixed(2)})`).join(" and ");
    findings.push({ gate: "Comparable environment", passed: sameEnvironment, detail: sameEnvironment ? `Fingerprint ${records[0].env_fingerprint}, suite ${records[0].suite_hash}` : "Environment or benchmark suite differs between runs", run_ids: all });
    findings.push({ gate: "Measured improvement", passed: overParent.low > 1, detail: interval, run_ids: all });
    findings.push({ gate: "Repeated in both sessions", passed: sessions.every((s) => s.low > 1), detail: separate, run_ids: all });
    if (!sameEnvironment) [decision, reason] = ["inconclusive", "Runs are not comparable: environment or benchmark suite differs"];
    else if (improved) [decision, reason] = ["accepted", `Measured ${interval}, confirmed in both sessions. Correctness passed`];
    else if (overParent.high < 1) [decision, reason] = ["rejected", `Slower: measured ${interval}`];
    else if (overParent.low > 1) [decision, reason] = ["inconclusive", `Not repeatable: the two sessions gave ${separate}`];
    else [decision, reason] = ["inconclusive", `No improvement distinguishable from noise: measured ${interval}`];
  }

  return {
    result: { decision, reason },
    apply: async (db, m) => {
      await db.query("UPDATE experiments SET comparison=$2 WHERE id=$1", [experiment.id, comparison]);
      await insert(db, "evaluations", { mission_id: m.id, experiment_id: experiment.id, verdict: decision, findings: JSON.stringify(findings) });
      const current = { ...experiment, comparison };
      if (decision === "accepted" && m.approval_policy.require_code_approval) {
        await db.query("UPDATE experiments SET status='awaiting_approval' WHERE id=$1", [experiment.id]);
        await requestApproval(db, { org_id: m.org_id, mission_id: m.id, experiment_id: experiment.id, kind: "code_change", title: `Accept the code change of EXP-${experiment.number}`, detail: { reason, branch: experiment.branch, commit: experiment.candidate_commit } });
        await transition(db, m, "awaiting_approval", ctx.actor, "The verified code change needs approval");
      } else {
        await decideExperiment(db, m, current, decision, reason, "verifier");
      }
    },
  };
};

const checkpoint = async (ctx: Context): Promise<Outcome> => {
  const experiment = await experimentOf(ctx.task);
  const all = await many(pool, "SELECT number, decision, decision_reason FROM experiments WHERE mission_id=$1 AND decision IS NOT NULL ORDER BY number", [ctx.mission.id]);
  const facts = [`${all.length} experiments decided.`, ...all.map((e) => `EXP-${e.number} ${e.decision}: ${e.decision_reason}.`)];
  const { summary } = await agent(ctx, "memory_curator", { objective: ctx.mission.objective, facts });
  return {
    result: { summary },
    apply: async (db, mission) => {
      await insert(db, "memory_entries", { mission_id: mission.id, kind: "summary", title: `After EXP-${experiment.number}`, body: summary, evidence: { experiment_ids: [experiment.id] }, author: "memory_curator" });
    },
    after: async (db, mission) => {
      await createCheckpoint(db, mission, `EXP-${experiment.number} ${experiment.decision}`, "memory_curator");
      await planNext(db, mission);
    },
  };
};

const rerun = async (ctx: Context): Promise<Outcome> => {
  const { experiment_id, variant, kind } = ctx.task.input;
  const experiment = await must(pool, "SELECT * FROM experiments WHERE id=$1", [experiment_id]);
  const commit = experiment[`${variant}_commit`];
  const run = await executeRun(ctx, {
    variant, kind, commit, experiment_id, command: kind === "test" ? ctx.repository.test_cmd : ctx.repository.bench_cmd,
    ...(kind === "benchmark" ? { trials: experiment.trials, warmups: experiment.warmups } : {}),
  });
  return { result: { run_id: run.id, status: run.status } };
};

export const HANDLERS: Record<string, (ctx: Context) => Promise<Outcome>> = { plan, survey, baseline, hypothesize, implement, review, test, benchmark, evaluate, checkpoint, rerun };
