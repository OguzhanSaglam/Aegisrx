import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "./config.ts";
import { type Db, insert, type Row } from "./db.ts";
import { redact } from "./policy.ts";

export const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

/** Storage boundary. An object-storage adapter implements the same two methods. */
export interface ArtifactStore {
  put(data: Buffer): Promise<string>;
  get(digest: string): Promise<Buffer>;
}

export class LocalStore implements ArtifactStore {
  root: string;
  constructor(root: string) {
    this.root = root;
  }
  file(digest: string) {
    if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error("invalid digest");
    return path.join(this.root, digest.slice(0, 2), digest);
  }
  async put(data: Buffer) {
    const digest = sha256(data);
    const target = this.file(digest);
    await mkdir(path.dirname(target), { recursive: true });
    const temp = `${target}.${randomUUID()}`;
    await writeFile(temp, data, { mode: 0o444 });
    await rename(temp, target);
    return digest;
  }
  async get(digest: string) {
    const data = await readFile(this.file(digest));
    if (sha256(data) !== digest) throw new Error("artifact content does not match its digest");
    return data;
  }
}

export const store: ArtifactStore = new LocalStore(config.artifactsDir);

export async function saveArtifact(
  db: Db,
  meta: { mission_id: string; run_id?: string | null; task_id?: string | null; kind: string; name: string },
  content: string,
): Promise<Row> {
  const data = Buffer.from(redact(content), "utf8");
  return insert(db, "artifacts", { ...meta, sha256: await store.put(data), size: data.length });
}
