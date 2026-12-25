import cookie from "@fastify/cookie";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import { config, Conflict, login, one, pool, type Row, sessionUser, sha256, VERSION } from "@aegis/core";
import Fastify, { type FastifyInstance } from "fastify";
import { hasZodFastifySchemaValidationErrors, jsonSchemaTransform, serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { streamRoutes } from "./events.ts";
import { metricsRoute } from "./metrics.ts";
import { missionRoutes } from "./missions.ts";
import { recordRoutes } from "./records.ts";
import { settingsRoutes } from "./settings.ts";
import { userRoutes } from "./users.ts";

export class HttpError extends Error {
  statusCode: number;
  code: string;
  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}
export const notFound = (what: string) => new HttpError(404, "not_found", `${what} not found`);

declare module "fastify" {
  interface FastifyRequest {
    user: Row;
  }
}
export type App = ReturnType<typeof createApp>;
export const idParam = z.object({ id: z.uuid() });

export const COOKIE = "aegis_session";
/** Allowed for every signed-in person, including viewers. */
const SELF_SERVICE = new Set(["/api/v1/auth/logout", "/api/v1/auth/password"]);

function createApp() {
  return Fastify({
    logger: process.env.NODE_ENV === "test" ? false : { redact: ["req.headers.cookie", "req.headers.authorization"] },
    bodyLimit: 2 * 1024 * 1024,
  }).withTypeProvider<ZodTypeProvider>();
}

export async function buildServer(): Promise<FastifyInstance> {
  const app = createApp();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(cookie);
  await app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: { title: "AEGIS-RX API", version: VERSION, description: "Autonomous research and engineering control plane." },
      components: { securitySchemes: { session: { type: "apiKey", in: "cookie", name: COOKIE } } },
      security: [{ session: [] }],
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: "/api/docs" });

  app.setErrorHandler((error: any, request, reply) => {
    if (hasZodFastifySchemaValidationErrors(error)) {
      const issue = error.validation[0];
      const field = String(issue.instancePath ?? "").replace(/^\//, "").replaceAll("/", ".");
      return reply.code(400).send({ error: { code: "invalid_request", message: `${field ? `${field}: ` : ""}${issue.message}` } });
    }
    if (error instanceof Conflict) return reply.code(409).send({ error: { code: "conflict", message: error.message } });
    const status = error.statusCode ?? 500;
    if (status >= 500) request.log.error(error);
    reply.code(status).send({ error: { code: error.code ?? "error", message: status >= 500 ? "Internal error" : error.message } });
  });
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: { code: "not_found", message: "Route not found" } }));

  const origins = new Set([new URL(config.appUrl).origin, `http://localhost:${config.apiPort}`, `http://127.0.0.1:${config.apiPort}`]);
  app.addHook("onRequest", async (request) => {
    const path = request.url.split("?")[0];
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
      const origin = request.headers.origin;
      if (origin && !origins.has(origin)) throw new HttpError(403, "bad_origin", "Cross-origin request refused");
    }
    if (path === "/api/v1/health" || path === "/metrics" || path === "/api/v1/auth/login" || path === "/api/docs" || path.startsWith("/api/docs/")) return;
    const token = request.cookies[COOKIE];
    const user = token ? await sessionUser(pool, token) : null;
    if (!user) throw new HttpError(401, "unauthenticated", "Sign in first");
    request.user = user;
    if (request.method !== "GET" && request.method !== "HEAD" && user.role !== "owner" && !SELF_SERVICE.has(path)) {
      throw new HttpError(403, "forbidden", "Your role is read-only");
    }
  });

  app.get("/api/v1/health", { schema: { tags: ["system"], summary: "Liveness and database check", security: [] } }, async () => {
    await one(pool, "SELECT 1");
    return { status: "ok" };
  });

  const failures = new Map<string, { count: number; until: number }>();
  app.post(
    "/api/v1/auth/login",
    { schema: { tags: ["auth"], summary: "Sign in", security: [], body: z.object({ email: z.string().max(200), password: z.string().max(200) }) } },
    async (request, reply) => {
      const key = `${request.ip}|${request.body.email.toLowerCase()}`;
      const now = Date.now();
      if (failures.size > 10_000) failures.clear();
      const entry = failures.get(key);
      if (entry && entry.count >= 8 && entry.until > now) throw new HttpError(429, "rate_limited", "Too many attempts; wait a few minutes");
      const session = await login(pool, request.body.email, request.body.password);
      if (!session) {
        failures.set(key, { count: (entry && entry.until > now ? entry.count : 0) + 1, until: now + 5 * 60_000 });
        throw new HttpError(401, "bad_credentials", "Email or password is wrong");
      }
      failures.delete(key);
      reply.setCookie(COOKIE, session.token, { path: "/", httpOnly: true, sameSite: "lax", secure: config.appUrl.startsWith("https:"), maxAge: 7 * 86400 });
      return { email: session.user.email, name: session.user.name, role: session.user.role };
    },
  );
  app.post("/api/v1/auth/logout", { schema: { tags: ["auth"], summary: "Sign out" } }, async (request, reply) => {
    await pool.query("DELETE FROM sessions WHERE token_hash=$1", [sha256(request.cookies[COOKIE]!)]);
    reply.clearCookie(COOKIE, { path: "/" });
    return { ok: true };
  });
  app.get("/api/v1/auth/me", { schema: { tags: ["auth"], summary: "Current user" } }, async (request) => request.user);

  missionRoutes(app);
  recordRoutes(app);
  settingsRoutes(app);
  userRoutes(app);
  streamRoutes(app);
  metricsRoute(app);
  await app.ready();
  return app as unknown as FastifyInstance;
}
