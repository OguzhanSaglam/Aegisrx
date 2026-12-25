import { randomBytes } from "node:crypto";
import { type Db, emit, hashPassword, insert, many, MIN_PASSWORD, must, one, pool, type Row, sha256, tx, verifyPassword } from "@aegis/core";
import { z } from "zod";
import { type App, COOKIE, HttpError, idParam, notFound } from "./server.ts";

const COLUMNS = "id, email, name, role, disabled, created_at";
const role = z.enum(["owner", "viewer"]);
const temporary = () => randomBytes(12).toString("base64url");

/** Locks all owners of the workspace, so two parallel requests cannot remove the last one. */
async function keepOneOwner(db: Db, orgId: string) {
  const owners = await many(db, "SELECT id FROM users WHERE org_id=$1 AND role='owner' AND NOT disabled FOR UPDATE", [orgId]);
  if (!owners.length) throw new HttpError(409, "conflict", "the workspace needs at least one active owner");
}
const ownUser = async (db: Db, user: Row, id: string) => {
  await db.query("SELECT 1 FROM organizations WHERE id=$1 FOR UPDATE", [user.org_id]);
  const found = await one(db, "SELECT * FROM users WHERE id=$1 AND org_id=$2 FOR UPDATE", [id, user.org_id]);
  if (!found) throw notFound("user");
  return found;
};

export function userRoutes(app: App) {
  const tags = ["users"];

  app.post(
    "/api/v1/auth/password",
    { schema: { tags: ["auth"], summary: "Change your own password; other sessions end", body: z.object({ current: z.string().max(200), next: z.string().min(MIN_PASSWORD).max(200) }) } },
    async (request) => {
      const { user, body } = request;
      const row = await must(pool, "SELECT password_hash FROM users WHERE id=$1", [user.id]);
      if (!(await verifyPassword(body.current, row.password_hash))) throw new HttpError(400, "bad_credentials", "The current password is wrong");
      const hash = await hashPassword(body.next);
      await tx(async (db) => {
        await db.query("UPDATE users SET password_hash=$2 WHERE id=$1", [user.id, hash]);
        await db.query("DELETE FROM sessions WHERE user_id=$1 AND token_hash<>$2", [user.id, sha256(request.cookies[COOKIE]!)]);
        await emit(db, { org_id: user.org_id, type: "user.password_changed", actor: user.email, message: `${user.email} changed their password` });
      });
      return { ok: true };
    },
  );

  app.get("/api/v1/users", { schema: { tags, summary: "People in this workspace" } }, async (request) => ({ items: await many(pool, `SELECT ${COLUMNS} FROM users WHERE org_id=$1 ORDER BY created_at`, [request.user.org_id]) }));

  app.post(
    "/api/v1/users",
    { schema: { tags, summary: "Add a person; the temporary password is returned once", body: z.object({ email: z.email().max(200), name: z.string().trim().min(1).max(100), role }) } },
    async (request, reply) => {
      const email = request.body.email.toLowerCase();
      if (await one(pool, "SELECT 1 FROM users WHERE email=$1", [email])) throw new HttpError(409, "conflict", "an account with this email exists");
      const password = temporary();
      const row = await tx(async (db) => {
        const created = await insert(db, "users", { org_id: request.user.org_id, email, name: request.body.name, role: request.body.role, password_hash: await hashPassword(password) });
        await emit(db, { org_id: created.org_id, type: "user.added", actor: request.user.email, message: `Added ${email} as ${created.role}` });
        return created;
      });
      reply.code(201);
      return { id: row.id, email, name: row.name, role: row.role, temporary_password: password };
    },
  );

  app.patch(
    "/api/v1/users/:id",
    { schema: { tags, summary: "Change role or access; disabling ends all sessions", params: idParam, body: z.object({ role, disabled: z.boolean() }).partial() } },
    async (request) =>
      tx(async (db) => {
        const old = await ownUser(db, request.user, request.params.id);
        const next = { ...old, ...request.body } as Row;
        const row = await must(db, `UPDATE users SET role=$2, disabled=$3 WHERE id=$1 RETURNING ${COLUMNS}`, [old.id, next.role, next.disabled]);
        await keepOneOwner(db, old.org_id);
        if (next.disabled) await db.query("DELETE FROM sessions WHERE user_id=$1", [old.id]);
        await emit(db, { org_id: old.org_id, type: "user.updated", actor: request.user.email, message: `${old.email} is now ${next.disabled ? "disabled" : `an active ${next.role}`}` });
        return row;
      }),
  );

  app.post("/api/v1/users/:id/reset-password", { schema: { tags, summary: "Set a temporary password, returned once; all sessions end", params: idParam } }, async (request) => {
    const password = temporary();
    const hash = await hashPassword(password);
    return tx(async (db) => {
      const found = await ownUser(db, request.user, request.params.id);
      await db.query("UPDATE users SET password_hash=$2 WHERE id=$1", [found.id, hash]);
      await db.query("DELETE FROM sessions WHERE user_id=$1", [found.id]);
      await emit(db, { org_id: found.org_id, type: "user.password_reset", actor: request.user.email, message: `Password of ${found.email} was reset` });
      return { email: found.email, temporary_password: password };
    });
  });
}
