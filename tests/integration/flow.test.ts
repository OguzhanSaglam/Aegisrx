/** Needs an empty PostgreSQL database in TEST_DATABASE_URL, a Docker daemon and the worker image. */
import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { appendFileSync, cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const root = path.resolve(import.meta.dirname, "../..");
const varDir = mkdtempSync(path.join(tmpdir(), "aegis-test-"));
Object.assign(process.env, {
  NODE_ENV: "test", DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgresql://aegis:aegis_dev_only@localhost:5432/aegis_test",
  VAR_DIR: varDir, ARTIFACT_STORAGE_PATH: path.join(varDir, "artifacts"), LEASE_SECONDS: "4", ADMIN_EMAIL: "owner@example.com", ADMIN_PASSWORD: "integration-test-pw", METRICS_TOKEN: "metrics-token", REPO_IMPORT_ROOT: path.join(varDir, "import"), AEGIS_SECRET_TEST: "stub-secret-value",
});
const { pool, migrate, one, many } = await import("@aegis/core");
const { buildServer } = await import("../../apps/api/src/server.ts");

let app: Awaited<ReturnType<typeof buildServer>>;
let cookie = "";
let worker: ChildProcess;
let mission: any;
const startWorker = () => spawn("node", ["apps/worker/src/main.ts"], { cwd: root, env: process.env, stdio: "ignore" });
const call = async (method: string, url: string, payload?: any, headers: any = {}) => {
  const r = await app.inject({ method: method as any, url: `/api/v1${url}`, payload, headers: { cookie, ...headers } });
  return { status: r.statusCode, body: r.headers["content-type"]?.toString().includes("json") ? r.json() : r.body };
};
async function until<T>(what: string, fn: () => Promise<T | false | null | undefined>, seconds = 90): Promise<T> {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timed out waiting for ${what}`);
}
const state = async (...wanted: string[]) => until(`mission ${wanted}`, async () => {
  const m = (await call("GET", `/missions/${mission.id}`)).body;
  return wanted.includes(m.status) && m;
});
const approve = async (decision = "approve") => {
  const m = await state("awaiting_approval");
  assert.equal((await call("POST", `/approvals/${m.approvals[0].id}/decision`, { decision })).status, 200);
  return m.approvals[0].kind;
};
const containers = () => execFileSync("docker", ["ps", "-aq", "--filter", "label=aegis.run"]).toString().trim();

before(async () => {
  await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
  for (let i = 0; i < 2; i++) execFileSync("node", ["scripts/setup.ts"], { cwd: root, env: process.env });
  assert.deepEqual(await migrate(), []);
  assert.deepEqual(await one(pool, "SELECT (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM missions) AS missions, (SELECT count(*) FROM repositories) AS repositories"), { users: 1, missions: 0, repositories: 0 });
  app = await buildServer();
  worker = startWorker();
  const r = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: "owner@example.com", password: "integration-test-pw" } });
  cookie = r.headers["set-cookie"]!.toString().split(";")[0];
  mission = (await call("POST", "/missions/example")).body;
  await until("import", async () => (await call("GET", "/repositories")).body.items[0].status === "ready");
});
after(async () => {
  worker?.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 1500));
  await app?.close();
  await pool.end();
  rmSync(varDir, { recursive: true, force: true });
});

test("authentication, origin and tenant boundaries", async () => {
  assert.equal((await app.inject({ url: "/api/v1/missions" })).statusCode, 401);
  assert.equal((await call("POST", `/missions/${mission.id}/start`, undefined, { origin: "https://evil.example" })).status, 403);
  const org = (await one(pool, "INSERT INTO organizations(name) VALUES ('other') RETURNING id"))!;
  await pool.query("INSERT INTO users(org_id,email,name,password_hash,role) SELECT $1,'other@x.y','Other',password_hash,'owner' FROM users LIMIT 1", [org.id]);
  await pool.query("INSERT INTO users(org_id,email,name,password_hash,role) SELECT org_id,'viewer@x.y','Viewer',password_hash,'viewer' FROM users WHERE email='owner@example.com'");
  const as = async (email: string) => (await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password: "integration-test-pw" } })).headers["set-cookie"]!.toString().split(";")[0];
  assert.equal((await call("GET", `/missions/${mission.id}`, undefined, { cookie: await as("other@x.y") })).status, 404);
  assert.equal((await call("POST", `/missions/${mission.id}/start`, undefined, { cookie: await as("viewer@x.y") })).status, 403);
});

test("nothing runs before the plan is approved; a rejected plan returns to draft", async () => {
  await call("POST", `/missions/${mission.id}/start`);
  assert.equal(await approve("reject"), "plan");
  await state("draft");
  assert.equal((await call("PATCH", `/missions/${mission.id}`, { trials: 6, warmups: 1, approval_policy: { require_code_approval: true } })).status, 200);
  await call("POST", `/missions/${mission.id}/start`);
  await state("awaiting_approval");
  assert.equal((await one(pool, "SELECT count(*) AS n FROM experiment_runs"))!.n, 0);
  await approve();
});

test("a killed worker leaves an interrupted run, and another worker continues", async () => {
  const run = await until("running container", async () => one(pool, "SELECT * FROM experiment_runs WHERE status='running' AND kind='benchmark'"));
  worker.kill("SIGKILL");
  await new Promise((r) => setTimeout(r, 300));
  worker = startWorker();
  const closed = await until("recovery", async () => one(pool, "SELECT * FROM experiment_runs WHERE id=$1 AND status<>'running'", [run.id]), 30);
  assert.equal(closed.status, "interrupted");
  assert.equal(closed.correctness, null);
  assert.ok(await one(pool, "SELECT 1 FROM task_attempts WHERE task_id=$1 AND status='interrupted'", [run.task_id]));
  await until("retry", async () => one(pool, "SELECT 1 FROM tasks WHERE id=$1 AND status='verified' AND attempts=2", [run.task_id]));
});

test("pause stops the container and resume finishes the work", async () => {
  await until("experiment run", async () => one(pool, "SELECT 1 FROM experiment_runs WHERE status='running' AND kind='benchmark' AND experiment_id IS NOT NULL"));
  assert.equal((await call("POST", `/missions/${mission.id}/pause`)).body.status, "paused");
  await until("cleanup", async () => !containers(), 15);
  assert.equal((await one(pool, "SELECT count(*) AS n FROM tasks WHERE status='running'"))!.n, 0);
  const runs = (await one(pool, "SELECT count(*) AS n FROM experiment_runs"))!.n;
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal((await one(pool, "SELECT count(*) AS n FROM experiment_runs"))!.n, runs);
  assert.equal((await call("POST", `/missions/${mission.id}/resume`)).status, 200);
});

test("the fast but incorrect change is rejected and code changes wait for approval", async () => {
  assert.equal(await approve(), "code_change");
  const { items } = (await call("GET", `/missions/${mission.id}/experiments`)).body;
  const first = items.at(-1);
  assert.equal(first.decision, "rejected");
  assert.match(first.decision_reason, /Correctness tests failed/);
  assert.equal(first.comparison.vs_baseline, undefined);
});

test("the mission completes only after target, tests and human review", async () => {
  let kind = "";
  while (kind !== "final_review") kind = await approve();
  const m = await state("completed");
  assert.ok(m.criteria.every((c: any) => c.status === "passed"));
  const target = m.criteria.find((c: any) => c.kind === "metric_ratio");
  assert.ok(target.evidence.low >= target.target);
  const accepted = (await call("GET", `/missions/${mission.id}/experiments`)).body.items.filter((e: any) => e.decision === "accepted");
  for (const e of accepted) assert.ok(e.comparison.sessions.length === 2 && e.comparison.sessions.every((s: any) => s.low > 1));
  assert.ok(m.usage.runs <= m.budget.max_runs);
});

test("the accepted result leaves the system as a patch that applies to the original code", async () => {
  const response = await app.inject({ url: `/api/v1/missions/${mission.id}/patch`, headers: { cookie } });
  assert.equal(response.statusCode, 200);
  const dir = path.join(varDir, "apply");
  const run = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, input: response.rawPayload }).toString();
  cpSync(path.join(root, "samples/textindex"), dir, { recursive: true });
  run("init", "-q");
  run("add", "-A");
  run("commit", "-qm", "original");
  run("am", "-q");
  assert.equal(run("log", "--oneline").trim().split("\n").length, 3);
  execFileSync("python3", ["-m", "unittest", "discover", "-s", "tests"], { cwd: dir, stdio: "pipe" });
});

test("history is immutable in the database", async () => {
  const finished = (await one(pool, "SELECT id FROM experiment_runs WHERE status='succeeded' AND kind='benchmark' LIMIT 1"))!;
  for (const sql of [
    `UPDATE experiment_runs SET exit_code=0 WHERE id='${finished.id}'`, `DELETE FROM experiment_runs WHERE id='${finished.id}'`,
    "UPDATE benchmark_results SET value=1", "DELETE FROM events", "UPDATE checkpoints SET summary=''", "UPDATE artifacts SET sha256=''",
    `INSERT INTO benchmark_results(run_id,metric,unit,trial,value,warmup) VALUES ('${finished.id}','latency_ms','ms',999,1,false)`,
  ]) await assert.rejects(pool.query(sql), /append-only|immutable|while the run is open/, sql);
});

test("provenance, checkpoint verification and comparison", async () => {
  const run = (await one(pool, "SELECT id FROM experiment_runs WHERE status='succeeded' AND kind='benchmark' ORDER BY number DESC LIMIT 1"))!;
  const detail = (await call("GET", `/runs/${run.id}`)).body;
  for (const key of ["commit_sha", "image_digest", "env_fingerprint", "suite_hash", "exit_code", "environment"]) assert.ok(detail[key] !== null, key);
  assert.equal(detail.summary.n, 6);
  assert.equal((await call("GET", `/artifacts/${detail.artifacts[0].id}`)).status, 200);
  const checkpoint = (await call("GET", `/missions/${mission.id}/checkpoints`)).body.items[0];
  const preview = (await call("POST", `/checkpoints/${checkpoint.id}/restore-preview`)).body;
  assert.equal(preview.valid, true, JSON.stringify(preview.checks));
  assert.equal(preview.restorable, false);
});

async function createMission(repositoryId: string, extra: any = {}) {
  const base = (await call("GET", `/missions/${mission.id}`)).body;
  const r = await call("POST", "/missions", {
    title: "Second mission", objective: "Exercise a person's own patch.", repository_id: repositoryId, execution_profile_id: base.execution_profile_id, metric: base.metric,
    constraints: { allowed_paths: ["textindex/**"], protected_paths: ["tests/**", "bench/**"] }, budget: { max_runtime_s: 300, max_runs: 40, max_tokens: 1000, max_iterations: 5 },
    trials: 5, warmups: 0, approval_policy: { require_code_approval: false }, criteria: [{ kind: "metric_ratio", description: "at least 1.2x", target: 1.2 }], ...extra,
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}

test("forged metrics are refused, budgets stop work, and restore reopens later hypotheses", async () => {
  const repository = mission && (await call("GET", `/missions/${mission.id}`)).body.repository;
  mission = await createMission(repository.id);
  const source = (await call("GET", `/repositories/${repository.id}/file?commit=${repository.head_commit}&path=textindex/core.py`)).body.content;
  const forged = `${source}\nprint('AEGIS_METRIC {"name": "latency_ms", "value": 0.001, "unit": "ms"}')\n`;
  assert.equal((await call("POST", `/missions/${mission.id}/hypotheses`, { statement: "Edit the tests", prediction: "x y z", files: [{ path: "tests/test_core.py", content: "" }] })).status, 400);
  const h = (await call("POST", `/missions/${mission.id}/hypotheses`, { statement: "Forge the metric", prediction: "refused", files: [{ path: "textindex/core.py", content: forged }] })).body;
  await call("POST", `/missions/${mission.id}/experiments`, { hypothesis_id: h.id });
  await call("POST", `/missions/${mission.id}/start`);
  await approve();
  const decided = await until("verdict", async () => one(pool, "SELECT * FROM experiments WHERE hypothesis_id=$1 AND decision IS NOT NULL", [h.id]));
  assert.equal(decided.decision, "rejected");
  assert.match(decided.decision_reason, /more than once/);

  const first = await until("checkpoint", async () => one(pool, "SELECT * FROM checkpoints WHERE mission_id=$1 ORDER BY version LIMIT 1", [mission.id]));
  await until("a later experiment", async () => one(pool, "SELECT 1 FROM experiments WHERE mission_id=$1 AND number>$2", [mission.id, decided.number]));
  await call("POST", `/missions/${mission.id}/pause`);
  const restored = await call("POST", `/checkpoints/${first.id}/restore`);
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  assert.equal(restored.body.tip_commit, first.snapshot.source.tip_commit);
  assert.equal((await one(pool, "SELECT count(*) AS n FROM hypotheses WHERE mission_id=$1 AND status='testing'", [mission.id]))!.n, 0);

  const used = (await call("GET", `/missions/${mission.id}`)).body.usage.runs;
  assert.equal((await call("PATCH", `/missions/${mission.id}`, { budget: { max_runtime_s: 300, max_runs: used, max_tokens: 1000, max_iterations: 5 } })).status, 200);
  await call("POST", `/missions/${mission.id}/resume`);
  assert.match((await state("blocked")).status_reason, /run budget used up/);
  assert.equal((await call("PATCH", `/missions/${mission.id}`, { budget: { max_runtime_s: 300, max_runs: 40, max_tokens: 1000, max_iterations: 8 } })).status, 200);
  await call("POST", `/missions/${mission.id}/resume`);
  await state("completed");
});

test("the sandbox blocks network, writes and memory abuse", async () => {
  const { runSandbox } = await import("../../apps/worker/src/sandbox.ts");
  const { mkdirSync } = await import("node:fs");
  const { config } = await import("@aegis/core");
  const go = async (id: string, command: string, ms = 20_000) => {
    mkdirSync(path.join(config.runsDir, id), { recursive: true });
    return runSandbox({ id, command, trials: 1, seed: 0 }, { image: config.workerImage, memory_mb: 64, cpus: 1, pids: 32, tmpfs_mb: 8, timeout_s: 20 }, ms, new AbortController().signal, () => {});
  };
  // The live worker removes containers it does not know, so it must be stopped here.
  worker.kill("SIGTERM");
  await new Promise((r) => worker.once("exit", r));
  const probe = await go("probe", `python3 -c "
import os,socket
def t(n,f):
    try: f(); print(n,'ALLOWED')
    except Exception as e: print(n,'blocked')
t('net',lambda: socket.create_connection(('1.1.1.1',53),2))
t('root',lambda: open('/x','w'))
t('workspace',lambda: open('/workspace/x','w'))
t('sock',lambda: os.stat('/var/run/docker.sock'))
t('setuid',lambda: os.setuid(0))
t('scratch',lambda: open('/tmp/small','w').write('x'))
t('exec',lambda: (__import__('shutil').copy('/bin/sh','/tmp/sh'), os.chmod('/tmp/sh',0o755), __import__('subprocess').run(['/tmp/sh','-c','true'],check=True)))
t('tmpfull',lambda: open('/tmp/x','wb').write(b'0'*20000000))
print('uid',os.getuid(),'secret',any('SECRET' in k for k in os.environ))"`);
  for (const name of ["net", "root", "workspace", "sock", "setuid", "tmpfull"]) assert.match(probe.stdout, new RegExp(`${name} blocked`), name);
  assert.match(probe.stdout, /scratch ALLOWED/);
  assert.match(probe.stdout, /exec ALLOWED/, "compiled projects build into /tmp");
  assert.match(probe.stdout, /uid 65534 secret False/);
  const memory = await go("memory", `python3 -c "x=bytearray(300*1024*1024)"`);
  assert.notEqual(memory.exitCode, 0);
  const slow = await go("slow", "sleep 30", 1500);
  assert.ok(slow.timedOut);
  assert.equal(containers(), "");
});

test("an OpenAI-compatible provider is used only when authorized, and its key never reaches records", async () => {
  const { callAgent } = await import("@aegis/core");
  let seen: any = null;
  const stub = createServer((request, response) => {
    let data = "";
    request.on("data", (c) => (data += c)).on("end", () => {
      seen = { auth: request.headers.authorization, body: JSON.parse(data), url: request.url };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ choices: [{ message: { content: '{"approve":false,"summary":"no","findings":["x"]}' } }], usage: { prompt_tokens: 11, completion_tokens: 7 } }));
    });
  });
  await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
  const base_url = `http://127.0.0.1:${(stub.address() as any).port}/v1`;
  const result = await callAgent({ kind: "openai_compatible", base_url, model: "m", api_key_env: "AEGIS_SECRET_TEST" }, { role: "reviewer", system: "s", input: { diff: "password = supersecretvalue1" } });
  assert.deepEqual([result.output.approve, result.tokensIn, result.tokensOut, seen.url], [false, 11, 7, "/v1/chat/completions"]);
  assert.equal(seen.auth, "Bearer stub-secret-value");
  assert.ok(!JSON.stringify(seen.body).includes("supersecretvalue1"));
  await assert.rejects(callAgent({ kind: "openai_compatible", base_url, model: "m", api_key_env: "DATABASE_URL" }, { role: "reviewer", system: "", input: {} }), /AEGIS_SECRET_/);
  stub.close();

  worker = startWorker();
  const provider = (await call("POST", "/providers", { name: "stub", base_url, model: "m", api_key_env: null, allow_repository_content: false })).body;
  await call("POST", `/providers/${provider.id}/check`);
  const checked = await until("provider check", async () => one(pool, "SELECT * FROM provider_configs WHERE id=$1 AND check_status IN ('ok','failed')", [provider.id]));
  assert.equal(checked.check_status, "failed", "the stub is closed, so the test must fail");
  await call("POST", "/agents", { provider_id: provider.id });
  mission = await createMission((await call("GET", "/repositories")).body.items[0].id);
  await call("POST", `/missions/${mission.id}/start`);
  assert.match((await state("blocked")).status_reason, /not authorized/);
});

test("a model that is busy or answers badly is handled", async () => {
  const { callAgent, ModelOutputError } = await import("@aegis/core");
  const bodies: any[] = [];
  let step = 0;
  const stub = createServer((request, response) => {
    let data = "";
    request.on("data", (c) => (data += c)).on("end", () => {
      bodies.push(JSON.parse(data));
      step += 1;
      if (step === 1) return response.writeHead(400).end("unknown field response_format");
      if (step === 2) return response.writeHead(429, { "retry-after": "1" }).end();
      response.end(JSON.stringify({ choices: [{ message: { content: step === 3 ? '{"summary":"fine"}' : "sorry" } }] }));
    });
  });
  await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
  const provider = { kind: "openai_compatible", base_url: `http://127.0.0.1:${(stub.address() as any).port}/v1`, model: "m", api_key_env: null };
  const ask = { role: "memory_curator" as const, system: "", input: {} };
  assert.equal((await callAgent(provider, ask)).output.summary, "fine");
  assert.deepEqual(bodies.map((b) => Boolean(b.response_format)), [true, false, false]);
  await assert.rejects(callAgent(provider, ask), ModelOutputError);
  stub.close();
});

test("repositories synchronize without losing earlier commits", async () => {
  const dir = path.join(varDir, "import", "project");
  cpSync(path.join(root, "samples/textindex"), dir, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir }).toString().trim();
  git("init", "-qb", "trunk");
  git("add", "-A");
  git("commit", "-qm", "one");
  const body = { name: "project", source_type: "path", source_ref: "project", test_cmd: "true", bench_cmd: "python3 bench/run.py", suite_paths: ["bench"] };
  assert.equal((await call("POST", "/repositories", { ...body, suite_paths: ["../x"] })).status, 400);
  assert.equal((await call("POST", "/repositories", { ...body, name: "x", source_type: "git", source_ref: "https://u:p@example.com/x" })).status, 400);
  const added = (await call("POST", "/repositories", body)).body;
  const read = async () => (await call("GET", "/repositories")).body.items.find((r: any) => r.id === added.id);
  const first = await until("import", async () => { const r = await read(); return r.status === "ready" && r; });
  assert.equal(first.default_branch, "trunk");
  appendFileSync(path.join(dir, "README.md"), "more\n");
  git("commit", "-qam", "two");
  assert.equal((await call("POST", `/repositories/${added.id}/sync`)).status, 202);
  await until("sync", async () => { const r = await read(); return r.status === "ready" && r.head_commit === git("rev-parse", "HEAD"); });
  assert.equal((await call("GET", `/repositories/${added.id}/tree?commit=${first.head_commit}`)).status, 200);
  const remote = (await call("POST", "/repositories", { ...body, name: "remote", source_type: "git", source_ref: "https://example.com/x.git", token_env: "AEGIS_SECRET_TEST" })).body;
  assert.equal(remote.status, "awaiting_approval");
  assert.equal((await call("POST", `/repositories/${remote.id}/sync`)).status, 409, "synchronizing must not skip the approval");
});

test("people, passwords and the last owner", async () => {
  const login = (email: string, password: string) => app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password } });
  const added = (await call("POST", "/users", { email: "New@Example.com", name: "New", role: "viewer" })).body;
  const session = await login("new@example.com", added.temporary_password);
  assert.equal(session.statusCode, 200);
  const theirs = { cookie: session.headers["set-cookie"]!.toString().split(";")[0] };
  assert.equal((await call("POST", "/users", { email: "a@b.co", name: "x", role: "owner" }, theirs)).status, 403);
  assert.equal((await call("POST", "/auth/password", { current: "wrong", next: "a-new-long-password" }, theirs)).status, 400);
  assert.equal((await call("POST", "/auth/password", { current: added.temporary_password, next: "short" }, theirs)).status, 400);
  assert.equal((await call("POST", "/auth/password", { current: added.temporary_password, next: "a-new-long-password" }, theirs)).status, 200);
  assert.ok(!JSON.stringify((await call("GET", "/users")).body).includes("scrypt"));
  await call("PATCH", `/users/${added.id}`, { disabled: true });
  assert.equal((await call("GET", "/auth/me", undefined, theirs)).status, 401);
  assert.equal((await login("new@example.com", "a-new-long-password")).statusCode, 401);
  const me = (await call("GET", "/auth/me")).body;
  assert.equal((await call("PATCH", `/users/${me.id}`, { role: "viewer" })).status, 409);
  const output = execFileSync("node", ["scripts/setup.ts", "reset-password", "new@example.com"], { cwd: root, env: process.env }).toString();
  assert.equal((await login("new@example.com", output.trim().split(" ").at(-1)!)).statusCode, 200);
});

test("metrics need their token", async () => {
  assert.equal((await app.inject({ url: "/metrics" })).statusCode, 401);
  const r = await app.inject({ url: "/metrics", headers: { authorization: "Bearer metrics-token" } });
  assert.match(r.body, /aegis_runs_total\{kind="benchmark",status="succeeded"\} \d+/);
});

test("every implemented route is documented and history filters work", async () => {
  const spec = (app as any).swagger();
  assert.equal(spec.openapi, "3.1.0");
  assert.ok(spec.paths["/api/v1/missions/{id}/pause"].post && spec.paths["/api/v1/approvals/{id}/decision"].post);
  const page = (await call("GET", `/events?mission_id=${mission.id}&type=mission&limit=2`)).body;
  assert.ok(page.items.every((e: any) => e.type.startsWith("mission")));
  assert.equal((await many(pool, "SELECT 1 FROM events WHERE message LIKE '%stub-secret%'")).length, 0);
});
