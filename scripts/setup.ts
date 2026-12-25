/**
 * Prepare the database and the first account. Safe to run on every deployment.
 *   node scripts/setup.ts                           migrate, create the owner on first use
 *   node scripts/setup.ts reset-password <email>    when nobody can sign in any more
 */
import { randomBytes } from "node:crypto";
import { emit, hashPassword, migrate, MIN_PASSWORD, one, pool, setupWorkspace, tx } from "@aegis/core";

const generated = () => randomBytes(12).toString("base64url");
const [command, email] = process.argv.slice(2);

if (command === "reset-password") {
  const user = await one(pool, "SELECT * FROM users WHERE email=$1", [(email ?? "").toLowerCase()]);
  if (!user) throw new Error("usage: node scripts/setup.ts reset-password <email of an existing account>");
  const password = generated();
  await tx(async (db) => {
    await db.query("UPDATE users SET password_hash=$2, disabled=false WHERE id=$1", [user.id, await hashPassword(password)]);
    await db.query("DELETE FROM sessions WHERE user_id=$1", [user.id]);
    await emit(db, { org_id: user.org_id, type: "user.password_reset", actor: "operator", message: `Password of ${user.email} was reset from the command line` });
  });
  console.log(`New password for ${user.email}: ${password}`);
} else {
  const applied = await migrate();
  console.log(applied.length ? `Applied ${applied.join(", ")}` : "Database is up to date");
  const owner = { email: process.env.ADMIN_EMAIL || "admin@example.com", password: process.env.ADMIN_PASSWORD || generated() };
  if (owner.password.length < MIN_PASSWORD) throw new Error(`ADMIN_PASSWORD needs at least ${MIN_PASSWORD} characters`);
  const { createdOwner } = await tx((db) => setupWorkspace(db, owner));
  if (createdOwner) console.log(process.env.ADMIN_PASSWORD ? `Created ${owner.email} with ADMIN_PASSWORD` : `Created ${owner.email} with password: ${owner.password}\nIt is shown only once. Change it after signing in.`);
}
await pool.end();
