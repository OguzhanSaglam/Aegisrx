import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { config, ROOT } from "./config.ts";

pg.types.setTypeParser(20, Number); // bigint
pg.types.setTypeParser(1700, Number); // numeric

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 12 });
pool.on("error", (error) => console.error(JSON.stringify({ level: "error", msg: "idle database client", error: error.message })));

export type Row = Record<string, any>;
export interface Db {
  query(sql: string, params?: unknown[]): Promise<{ rows: Row[]; rowCount: number | null }>;
}

export async function many(db: Db, sql: string, params: unknown[] = []): Promise<Row[]> {
  return (await db.query(sql, params)).rows;
}

export async function one(db: Db, sql: string, params: unknown[] = []): Promise<Row | null> {
  return (await db.query(sql, params)).rows[0] ?? null;
}

export async function must(db: Db, sql: string, params: unknown[] = []): Promise<Row> {
  const row = await one(db, sql, params);
  if (!row) throw new Error("expected a database row");
  return row;
}

export async function tx<T>(fn: (db: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/** Insert a row from an object. Column names come from code, never from input. */
export async function insert(db: Db, table: string, values: Row): Promise<Row> {
  const keys = Object.keys(values);
  const params = keys.map((key) => values[key]);
  return must(
    db,
    `INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(",")}) RETURNING *`,
    params,
  );
}

export async function migrate(): Promise<string[]> {
  const applied: string[] = [];
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock(727001)");
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
    const dir = path.join(ROOT, "db/migrations");
    for (const name of (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort()) {
      if ((await client.query("SELECT 1 FROM schema_migrations WHERE name=$1", [name])).rowCount) continue;
      await client.query("BEGIN");
      try {
        await client.query(await readFile(path.join(dir, name), "utf8"));
        await client.query("INSERT INTO schema_migrations(name) VALUES ($1)", [name]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
      applied.push(name);
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock(727001)").catch(() => {});
    client.release();
  }
  return applied;
}

export async function emit(
  db: Db,
  event: { org_id: string; mission_id?: string | null; type: string; actor: string; message: string; payload?: Row },
): Promise<void> {
  await db.query("INSERT INTO events (org_id, mission_id, type, actor, message, payload) VALUES ($1,$2,$3,$4,$5,$6)", [
    event.org_id,
    event.mission_id ?? null,
    event.type,
    event.actor,
    event.message,
    event.payload ?? {},
  ]);
}
