import { config, many, pool } from "@aegis/core";
import pg from "pg";
import { z } from "zod";
import type { App } from "./server.ts";

type Listener = () => void;
const listeners = new Set<Listener>();
let source: pg.Client | null = null;

/** One LISTEN connection per process. Notifications only wake readers; the events table is the source of truth. */
async function connect() {
  if (source) return;
  const client = new pg.Client({ connectionString: config.databaseUrl });
  source = client;
  const retry = () => {
    if (source !== client) return;
    source = null;
    if (listeners.size) setTimeout(() => void connect(), 1000).unref();
  };
  client.on("error", retry);
  client.on("end", retry);
  client.on("notification", () => listeners.forEach((fn) => fn()));
  try {
    await client.connect();
    await client.query("LISTEN aegis_events");
    listeners.forEach((fn) => fn());
  } catch {
    retry();
  }
}

export function streamRoutes(app: App) {
  app.addHook("onClose", async () => {
    const client = source;
    source = null;
    await client?.end().catch(() => {});
  });

  app.get(
    "/api/v1/events",
    {
      schema: {
        tags: ["events"], summary: "Event history, newest first",
        querystring: z.object({ mission_id: z.uuid().optional(), before: z.coerce.number().int().positive().optional(), type: z.string().max(60).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }),
      },
    },
    async (request) => {
      const { mission_id, before, type, limit } = request.query;
      const items = await many(
        pool,
        `SELECT id, mission_id, type, actor, message, payload, created_at FROM events WHERE org_id=$1 AND ($2::uuid IS NULL OR mission_id=$2)
         AND ($3::bigint IS NULL OR id < $3) AND ($4::text IS NULL OR type LIKE $4 || '%') ORDER BY id DESC LIMIT $5`,
        [request.user.org_id, mission_id ?? null, before ?? null, type ?? null, limit],
      );
      return { items, next_cursor: items.length === limit ? items.at(-1)!.id : null };
    },
  );

  app.get("/api/v1/events/stream", { schema: { tags: ["events"], summary: "Server-sent events; resumes from Last-Event-ID" } }, async (request, reply) => {
    reply.hijack();
    const { raw } = reply;
    raw.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" });
    let last = Number(request.headers["last-event-id"]) || (await many(pool, "SELECT coalesce(max(id),0) AS id FROM events"))[0].id;
    let busy = false;
    let again = false;
    const push: Listener = async () => {
      if (busy) return void (again = true);
      busy = true;
      try {
        do {
          again = false;
          const rows = await many(pool, "SELECT id, mission_id, type, actor, message, created_at FROM events WHERE org_id=$1 AND id>$2 ORDER BY id LIMIT 200", [request.user.org_id, last]);
          for (const row of rows) {
            last = row.id;
            raw.write(`id: ${row.id}\ndata: ${JSON.stringify(row)}\n\n`);
          }
          if (rows.length === 200) again = true;
        } while (again);
      } catch {
        raw.end();
      } finally {
        busy = false;
      }
    };
    listeners.add(push);
    const ping = setInterval(() => raw.write(": ping\n\n"), 15_000);
    raw.on("close", () => {
      clearInterval(ping);
      listeners.delete(push);
    });
    raw.write(": connected\n\n");
    void connect();
    void push();
  });
}
