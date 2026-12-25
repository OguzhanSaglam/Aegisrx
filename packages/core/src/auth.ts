import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { sha256 } from "./artifacts.ts";
import { type Db, one, type Row } from "./db.ts";

const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) => scrypt(password, salt, 32, { N: 16384, r: 8, p: 1 }, (e, key) => (e ? reject(e) : resolve(key))));

export const MIN_PASSWORD = 12;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("hex")}$${(await derive(password, salt)).toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [, salt, key] = stored.split("$");
  return timingSafeEqual(await derive(password, Buffer.from(salt, "hex")), Buffer.from(key, "hex"));
}

// Verified against when the account does not exist, so timing does not reveal which accounts do.
const decoy = hashPassword(randomBytes(12).toString("hex"));

export async function login(db: Db, email: string, password: string): Promise<{ token: string; user: Row } | null> {
  const user = await one(db, "SELECT * FROM users WHERE email=$1", [email.toLowerCase()]);
  const ok = await verifyPassword(password, user?.password_hash ?? (await decoy));
  if (!user || !ok || user.disabled) return null;
  const token = randomBytes(32).toString("base64url");
  await db.query("DELETE FROM sessions WHERE expires_at < now()");
  await db.query("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES ($1,$2, now() + interval '7 days')", [sha256(token), user.id]);
  return { token, user };
}

export const sessionUser = (db: Db, token: string) =>
  one(
    db,
    `SELECT u.id, u.org_id, u.email, u.name, u.role, o.name AS org_name FROM sessions s
     JOIN users u ON u.id=s.user_id JOIN organizations o ON o.id=u.org_id
     WHERE s.token_hash=$1 AND s.expires_at > now() AND NOT u.disabled`,
    [sha256(token)],
  );
