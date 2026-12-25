import { config, type Db, emit, insert, many, must, one, pool, requestApproval, type Row, tx, VERSION } from "@aegis/core";
import { z } from "zod";
import { type App, HttpError, idParam, notFound } from "./server.ts";

const command = z.string().trim().min(1).max(1000);
const secretName = z.string().regex(/^AEGIS_SECRET_[A-Z0-9_]+$/, "must start with AEGIS_SECRET_").nullish();
const suitePaths = z.array(z.string().min(1).max(200).refine((p) => !/^[-:/]/.test(p) && !p.split("/").includes(".."), "must be plain relative paths")).min(1).max(20);
const providerBody = z.object({
  name: z.string().trim().min(1).max(100), base_url: z.url({ protocol: /^https?$/ }).max(500), model: z.string().trim().min(1).max(200),
  api_key_env: secretName, allow_repository_content: z.boolean(), max_input_chars: z.number().int().min(4000).max(4_000_000),
});

async function refuseWhileActive(db: Db, column: "repository_id", id: string, message: string) {
  if (await one(db, `SELECT 1 FROM missions WHERE ${column}=$1 AND status NOT IN ('draft','paused','blocked','completed','failed','cancelled')`, [id])) throw new HttpError(409, "conflict", message);
}

export function settingsRoutes(app: App) {
  const tags = ["settings"];

  app.get("/api/v1/agents", { schema: { tags: ["agents"], summary: "Agent roster with usage and recent sessions" } }, async (request) => {
    const org = request.user.org_id;
    const [items, sessions, history] = await Promise.all([
      many(
        pool,
        `SELECT a.*, p.name AS provider_name, p.kind AS provider_kind, p.model,
           a.role NOT IN ('experiment_designer','benchmark_runner','verifier') AS uses_model,
           (SELECT count(*) FROM tasks t JOIN missions m ON m.id=t.mission_id WHERE m.org_id=a.org_id AND t.role=a.role AND t.status='verified') AS tasks_verified,
           (SELECT count(*) FROM tasks t JOIN missions m ON m.id=t.mission_id WHERE m.org_id=a.org_id AND t.role=a.role AND t.status='failed') AS tasks_failed,
           (SELECT coalesce(sum(tokens_in+tokens_out),0) FROM agent_sessions s WHERE s.agent_id=a.id) AS tokens,
           (SELECT json_build_object('title',t.title,'mission_id',t.mission_id,'mission',m.title) FROM tasks t JOIN missions m ON m.id=t.mission_id WHERE m.org_id=a.org_id AND t.role=a.role AND t.status='running' LIMIT 1) AS current
         FROM agent_profiles a JOIN provider_configs p ON p.id=a.provider_id WHERE a.org_id=$1 ORDER BY a.name`,
        [org],
      ),
      many(pool, "SELECT s.id, s.agent_id, s.mission_id, s.provider_kind, s.model, s.prompt_version, s.status, s.error, s.output, s.tokens_in, s.tokens_out, s.duration_ms, s.input_sha256, s.created_at FROM agent_sessions s JOIN missions m ON m.id=s.mission_id WHERE m.org_id=$1 ORDER BY s.created_at DESC LIMIT 100", [org]),
      many(pool, "SELECT t.id, t.role, t.title, t.status, t.result, t.error, t.finished_at, t.mission_id, m.title AS mission FROM tasks t JOIN missions m ON m.id=t.mission_id WHERE m.org_id=$1 AND t.finished_at IS NOT NULL ORDER BY t.finished_at DESC LIMIT 150", [org]),
    ]);
    return { items, sessions, tasks: history };
  });
  app.patch(
    "/api/v1/agents/:id",
    { schema: { tags: ["agents"], summary: "Change prompt, provider or token budget; the version increases", params: idParam, body: z.object({ system_prompt: z.string().trim().min(10).max(8000), provider_id: z.uuid(), token_budget: z.number().int().min(0).max(100_000_000) }).partial() } },
    async (request) => {
      const { body, user } = request;
      return tx(async (db) => {
        const old = await one(db, "SELECT * FROM agent_profiles WHERE id=$1 AND org_id=$2 FOR UPDATE", [request.params.id, user.org_id]);
        if (!old) throw notFound("agent");
        if (body.provider_id && !(await one(db, "SELECT 1 FROM provider_configs WHERE id=$1 AND org_id=$2", [body.provider_id, user.org_id]))) throw notFound("provider");
        const next = { ...old, ...body };
        const row = await must(db, "UPDATE agent_profiles SET system_prompt=$2, provider_id=$3, token_budget=$4, version=version+1 WHERE id=$1 RETURNING *", [old.id, next.system_prompt, next.provider_id, next.token_budget]);
        await emit(db, { org_id: user.org_id, type: "agent.updated", actor: user.email, message: `${old.name} is now version ${row.version}`, payload: { agent_id: old.id, previous: { version: old.version, system_prompt: old.system_prompt, provider_id: old.provider_id, token_budget: old.token_budget } } });
        return row;
      });
    },
  );
  app.post(
    "/api/v1/agents",
    { schema: { tags: ["agents"], summary: "Point every model-backed role at one provider", body: z.object({ provider_id: z.uuid() }) } },
    async (request) =>
      tx(async (db) => {
        const provider = await one(db, "SELECT * FROM provider_configs WHERE id=$1 AND org_id=$2", [request.body.provider_id, request.user.org_id]);
        if (!provider) throw notFound("provider");
        const changed = await db.query("UPDATE agent_profiles SET provider_id=$1, version=version+1 WHERE org_id=$2 AND provider_id<>$1", [provider.id, request.user.org_id]);
        await emit(db, { org_id: request.user.org_id, type: "agent.updated", actor: request.user.email, message: `All agents now use ${provider.name}`, payload: { provider_id: provider.id } });
        return { changed: changed.rowCount };
      }),
  );

  app.get("/api/v1/repositories", { schema: { tags, summary: "Repositories" } }, async (request) => ({ items: await many(pool, "SELECT * FROM repositories WHERE org_id=$1 ORDER BY created_at", [request.user.org_id]) }));
  app.post(
    "/api/v1/repositories",
    {
      schema: {
        tags, summary: "Connect a repository. A remote URL needs human approval before the worker clones it.",
        body: z.object({
          name: z.string().trim().min(1).max(100), source_type: z.enum(["path", "git"]), source_ref: z.string().trim().min(1).max(500),
          test_cmd: command, bench_cmd: command, profile_cmd: command.nullish(), suite_paths: suitePaths, token_env: secretName,
        }),
      },
    },
    async (request, reply) => {
      const { body, user } = request;
      if (body.source_type === "git") {
        const url = URL.canParse(body.source_ref) ? new URL(body.source_ref) : null;
        if (!url || url.protocol !== "https:" || url.username || url.password) throw new HttpError(400, "invalid_request", "source_ref must be an https URL without credentials");
      }
      if (body.token_env && body.source_type !== "git") throw new HttpError(400, "invalid_request", "token_env only applies to https repositories");
      if (await one(pool, "SELECT 1 FROM repositories WHERE org_id=$1 AND name=$2", [user.org_id, body.name])) throw new HttpError(409, "conflict", "a repository with this name exists");
      reply.code(201);
      return tx(async (db) => {
        const remote = body.source_type === "git";
        const row = await insert(db, "repositories", { ...body, org_id: user.org_id, status: remote ? "awaiting_approval" : "importing" });
        if (remote) await requestApproval(db, { org_id: user.org_id, repository_id: row.id, kind: "repository_import", title: `Network access to clone ${row.name}`, detail: { url: row.source_ref, token_env: row.token_env } });
        return row;
      });
    },
  );

  app.patch(
    "/api/v1/repositories/:id",
    { schema: { tags, summary: "Change the commands or the token reference; missions that already run keep their commits", params: idParam, body: z.object({ test_cmd: command, bench_cmd: command, profile_cmd: command.nullable(), suite_paths: suitePaths, token_env: secretName }).partial() } },
    async (request) =>
      tx(async (db) => {
        const old = await one(db, "SELECT * FROM repositories WHERE id=$1 AND org_id=$2 FOR UPDATE", [request.params.id, request.user.org_id]);
        if (!old) throw notFound("repository");
        await refuseWhileActive(db, "repository_id", old.id, "pause or finish the missions of this repository first");
        const n = { ...old, ...request.body } as Row;
        if (n.token_env && n.source_type !== "git") throw new HttpError(400, "invalid_request", "token_env only applies to https repositories");
        await emit(db, { org_id: old.org_id, type: "repository.updated", actor: request.user.email, message: `${old.name}: changed ${Object.keys(request.body).join(", ")}`, payload: { repository_id: old.id } });
        return must(db, "UPDATE repositories SET test_cmd=$2, bench_cmd=$3, profile_cmd=$4, suite_paths=$5, token_env=$6 WHERE id=$1 RETURNING *", [old.id, n.test_cmd, n.bench_cmd, n.profile_cmd, n.suite_paths, n.token_env]);
      }),
  );
  app.post("/api/v1/repositories/:id/sync", { schema: { tags, summary: "Fetch the newest commit of the default branch for new missions", params: idParam } }, async (request, reply) => {
    const { user } = request;
    const row = await tx(async (db) => {
      const r = await one(db, "SELECT * FROM repositories WHERE id=$1 AND org_id=$2 FOR UPDATE", [request.params.id, user.org_id]);
      if (!r) throw notFound("repository");
      if (r.source_type === "sample") throw new HttpError(409, "conflict", "the example repository has no upstream");
      if (r.source_type === "git" && !r.head_commit) {
        // Never cloned: ask again instead of treating the retry as permission to use the network.
        if (r.status !== "failed") throw new HttpError(409, "conflict", `the repository is ${r.status.replaceAll("_", " ")}`);
        await requestApproval(db, { org_id: user.org_id, repository_id: r.id, kind: "repository_import", title: `Network access to clone ${r.name}`, detail: { url: r.source_ref, token_env: r.token_env } });
        return must(db, "UPDATE repositories SET status='awaiting_approval', error=NULL WHERE id=$1 RETURNING *", [r.id]);
      }
      if (!["ready", "failed"].includes(r.status)) throw new HttpError(409, "conflict", `the repository is ${r.status.replaceAll("_", " ")}`);
      await emit(db, { org_id: user.org_id, type: "repository.sync", actor: user.email, message: `Synchronizing ${r.name}`, payload: { repository_id: r.id } });
      return must(db, "UPDATE repositories SET status='importing', error=NULL WHERE id=$1 RETURNING *", [r.id]);
    });
    reply.code(202);
    return row;
  });

  app.get("/api/v1/execution-profiles", { schema: { tags, summary: "Execution profiles" } }, async (request) => ({ items: await many(pool, "SELECT * FROM execution_profiles WHERE org_id=$1 ORDER BY name", [request.user.org_id]) }));
  app.post(
    "/api/v1/execution-profiles",
    {
      schema: {
        tags, summary: "Create an execution profile. Network access is always off.",
        body: z.object({
          name: z.string().trim().min(1).max(100), image: z.string().regex(/^[a-z0-9][A-Za-z0-9._:/@-]{0,250}$/, "is not an image name"),
          memory_mb: z.number().int().min(32).max(config.maxMemoryMb), cpus: z.number().gt(0).max(64), pids: z.number().int().min(8).max(4096),
          tmpfs_mb: z.number().int().min(1).max(config.maxDiskMb), timeout_s: z.number().int().min(1).max(config.maxRuntimeSeconds),
        }),
      },
    },
    async (request, reply) => {
      if (await one(pool, "SELECT 1 FROM execution_profiles WHERE org_id=$1 AND name=$2", [request.user.org_id, request.body.name])) throw new HttpError(409, "conflict", "a profile with this name exists");
      reply.code(201);
      return insert(pool, "execution_profiles", { ...request.body, org_id: request.user.org_id });
    },
  );

  app.get("/api/v1/providers", { schema: { tags, summary: "Model providers" } }, async (request) => ({ items: await many(pool, "SELECT * FROM provider_configs WHERE org_id=$1 ORDER BY created_at", [request.user.org_id]) }));
  app.post(
    "/api/v1/providers",
    {
      schema: {
        tags, summary: "Add an OpenAI-compatible provider. Keys stay in the worker environment; only the variable name is stored.",
        body: providerBody.extend({ max_input_chars: providerBody.shape.max_input_chars.default(120_000) }),
      },
    },
    async (request, reply) => {
      if (await one(pool, "SELECT 1 FROM provider_configs WHERE org_id=$1 AND name=$2", [request.user.org_id, request.body.name])) throw new HttpError(409, "conflict", "a provider with this name exists");
      reply.code(201);
      return tx(async (db) => {
        const row = await insert(db, "provider_configs", { ...request.body, org_id: request.user.org_id, kind: "openai_compatible" });
        await emit(db, { org_id: request.user.org_id, type: "provider.added", actor: request.user.email, message: `Provider ${row.name} added; repository content ${row.allow_repository_content ? "allowed" : "not allowed"}` });
        return row;
      });
    },
  );

  const ownProvider = async (db: Db, user: Row, id: string) => {
    const provider = await one(db, "SELECT * FROM provider_configs WHERE id=$1 AND org_id=$2 FOR UPDATE", [id, user.org_id]);
    if (!provider) throw notFound("provider");
    if (provider.kind === "builtin") throw new HttpError(409, "conflict", "the built-in rules cannot be changed or tested");
    return provider;
  };
  app.patch("/api/v1/providers/:id", { schema: { tags, summary: "Change a provider", params: idParam, body: providerBody.partial() } }, async (request) =>
    tx(async (db) => {
      const old = await ownProvider(db, request.user, request.params.id);
      const n = { ...old, ...request.body } as Row;
      if (n.name !== old.name && (await one(db, "SELECT 1 FROM provider_configs WHERE org_id=$1 AND name=$2", [old.org_id, n.name]))) throw new HttpError(409, "conflict", "a provider with this name exists");
      await emit(db, { org_id: old.org_id, type: "provider.updated", actor: request.user.email, message: `${old.name}: changed ${Object.keys(request.body).join(", ")}; repository content ${n.allow_repository_content ? "allowed" : "not allowed"}`, payload: { provider_id: old.id } });
      return must(
        db,
        "UPDATE provider_configs SET name=$2, base_url=$3, model=$4, api_key_env=$5, allow_repository_content=$6, max_input_chars=$7, check_status=NULL, check_message=NULL, checked_at=NULL WHERE id=$1 RETURNING *",
        [old.id, n.name, n.base_url, n.model, n.api_key_env, n.allow_repository_content, n.max_input_chars],
      );
    }),
  );
  app.delete("/api/v1/providers/:id", { schema: { tags, summary: "Remove a provider no agent uses", params: idParam } }, async (request) =>
    tx(async (db) => {
      const provider = await ownProvider(db, request.user, request.params.id);
      if (await one(db, "SELECT 1 FROM agent_profiles WHERE provider_id=$1", [provider.id])) throw new HttpError(409, "conflict", "agents still use this provider");
      await db.query("DELETE FROM provider_configs WHERE id=$1", [provider.id]);
      await emit(db, { org_id: provider.org_id, type: "provider.removed", actor: request.user.email, message: `Provider ${provider.name} removed` });
      return { ok: true };
    }),
  );
  app.post("/api/v1/providers/:id/check", { schema: { tags, summary: "Ask the worker to test the connection; sends no repository content", params: idParam } }, async (request, reply) => {
    const row = await tx(async (db) => {
      const provider = await ownProvider(db, request.user, request.params.id);
      return must(db, "UPDATE provider_configs SET check_status='requested', check_message=NULL, checked_at=NULL WHERE id=$1 RETURNING *", [provider.id]);
    });
    reply.code(202);
    return row;
  });

  app.get("/api/v1/system", { schema: { tags: ["system"], summary: "Workers, queue and limits" } }, async (request) => {
    const [workers, queue, storage] = await Promise.all([
      many(pool, "SELECT id, hostname, info, started_at, heartbeat_at, heartbeat_at > now()-interval '15 seconds' AS online FROM workers ORDER BY started_at DESC LIMIT 20"),
      must(pool, "SELECT count(*) FILTER (WHERE t.status='running') AS running, count(*) FILTER (WHERE t.status='pending') AS pending FROM tasks t JOIN missions m ON m.id=t.mission_id WHERE m.org_id=$1", [request.user.org_id]),
      must(pool, "SELECT count(*) AS artifacts, coalesce(sum(a.size),0) AS bytes FROM artifacts a JOIN missions m ON m.id=a.mission_id WHERE m.org_id=$1", [request.user.org_id]),
    ]);
    return { version: VERSION, workers, queue, storage, limits: { max_runtime_s: config.maxRuntimeSeconds, max_memory_mb: config.maxMemoryMb, max_disk_mb: config.maxDiskMb }, network_policy: "deny all", local_import_enabled: Boolean(config.repoImportRoot) };
  });
}
