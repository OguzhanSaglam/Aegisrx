import { hashPassword } from "./auth.ts";
import { config } from "./config.ts";
import { type Db, emit, insert, must, one, type Row } from "./db.ts";
import { missionKey } from "./workflow.ts";

const AGENTS: [string, string, string[], string][] = [
  ["orchestrator", "Orchestrator", ["mission:read", "task:create"], "You decompose an engineering objective into a short, controlled plan. Establish a baseline first. Change one variable at a time."],
  ["researcher", "Researcher", ["repository:read"], "You read source files and extract verifiable claims with the file they come from. State unknowns as questions. Do not guess."],
  ["hypothesis_analyst", "Hypothesis Analyst", ["repository:read", "evidence:read"], "You propose falsifiable hypotheses with a prediction. Rate impact, confidence, cost and risk between 0 and 1. Do not repeat hypotheses that were already tested."],
  ["engineer", "Engineer", ["repository:read", "worktree:write"], "You implement exactly one hypothesis with the smallest correct change. Return complete files. Never edit tests or benchmarks."],
  ["experiment_designer", "Experiment Designer", ["experiment:create"], "Deterministic service: control, parent and candidate with equal trials and one independent variable."],
  ["benchmark_runner", "Benchmark Runner", ["sandbox:execute"], "Deterministic service: runs pinned commands in isolated containers and records raw values."],
  ["verifier", "Verifier", ["sandbox:execute", "evidence:read"], "Deterministic service: correctness gate, environment check and interval-based comparison."],
  ["reviewer", "Reviewer", ["repository:read"], "You review a diff for correctness, security, maintainability and scope. Reject when in doubt and say why."],
  ["memory_curator", "Memory Curator", ["memory:write", "evidence:read"], "You summarize decided experiments in a few plain sentences. Only use the facts you are given. Mark inference as inference."],
];

async function ensure(db: Db, table: string, unique: string[], row: Row): Promise<Row> {
  const keys = Object.keys(row);
  await db.query(`INSERT INTO ${table}(${keys}) VALUES (${keys.map((_, i) => `$${i + 1}`)}) ON CONFLICT (${unique}) DO NOTHING`, Object.values(row));
  return must(db, `SELECT * FROM ${table} WHERE ${unique.map((key, i) => `${key}=$${i + 1}`).join(" AND ")}`, unique.map((key) => row[key]));
}

/** Everything a new installation needs. Running it again changes nothing that already exists. */
export async function setupWorkspace(db: Db, owner: { email: string; password: string }): Promise<{ createdOwner: boolean }> {
  const org = (await one(db, "SELECT * FROM organizations ORDER BY created_at LIMIT 1")) ?? (await insert(db, "organizations", { name: "Workspace" }));
  const provider = await ensure(db, "provider_configs", ["org_id", "name"], {
    org_id: org.id, name: "Built-in rules", kind: "builtin", model: "no model", allow_repository_content: true, max_input_chars: 4_000_000,
  });
  for (const [role, name, permissions, prompt] of AGENTS) {
    await ensure(db, "agent_profiles", ["org_id", "role"], { org_id: org.id, role, name, provider_id: provider.id, system_prompt: prompt, permissions });
  }
  if (!(await one(db, "SELECT 1 FROM execution_profiles WHERE org_id=$1", [org.id]))) {
    await insert(db, "execution_profiles", { org_id: org.id, name: "Standard", image: config.workerImage, memory_mb: Math.min(2048, config.maxMemoryMb), cpus: 1, pids: 256, tmpfs_mb: Math.min(512, config.maxDiskMb), timeout_s: 600 });
  }
  if (await one(db, "SELECT 1 FROM users WHERE org_id=$1", [org.id])) return { createdOwner: false };
  await insert(db, "users", { org_id: org.id, email: owner.email.toLowerCase(), name: "Owner", password_hash: await hashPassword(owner.password), role: "owner" });
  return { createdOwner: true };
}

/** A guided tour on a small bundled repository. Created only when somebody asks for it. */
export async function createExample(db: Db, user: Row): Promise<Row> {
  const repository = await ensure(db, "repositories", ["org_id", "name"], {
    org_id: user.org_id, name: "textindex (example)", source_type: "sample", source_ref: "textindex", status: "importing",
    test_cmd: "python3 -m unittest discover -s tests", bench_cmd: "python3 bench/run.py", profile_cmd: "python3 -m cProfile -s tottime bench/run.py", suite_paths: ["bench"],
  });
  const profile = await must(db, "SELECT * FROM execution_profiles WHERE org_id=$1 ORDER BY name='Standard' DESC, name LIMIT 1", [user.org_id]);
  const mission = await insert(db, "missions", {
    org_id: user.org_id, title: "Speed up the text index", objective: "Reduce the latency of top_terms() on the bundled benchmark without changing its results.",
    outcome: "At least 2.5× faster than the original code, with every correctness test passing.", repository_id: repository.id, execution_profile_id: profile.id,
    metric: { name: "latency_ms", unit: "ms", direction: "lower" },
    constraints: { allowed_paths: ["textindex/**"], protected_paths: ["tests/**", "bench/**"], exclusions: "No third-party dependencies." },
    budget: { max_runtime_s: 900, max_runs: 60, max_tokens: 500_000, max_iterations: 8 }, trials: 20, warmups: 2,
    approval_policy: { require_code_approval: false }, created_by: user.id,
  });
  for (const c of [
    { kind: "metric_ratio", description: "latency_ms at least 2.5× better than the original baseline (lower bound of the 95% interval)", target: 2.5 },
    { kind: "correctness", description: "The full test suite passes on the accepted code", target: null },
    { kind: "human_review", description: "A person reviewed the final diff", target: null },
  ]) await insert(db, "acceptance_criteria", { mission_id: mission.id, ...c });
  await emit(db, { org_id: user.org_id, mission_id: mission.id, type: "mission.created", actor: user.email, message: `${missionKey(mission)} created: ${mission.title}` });
  return mission;
}
