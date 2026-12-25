/** Write docs/openapi.json from the implemented routes. */
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { pool, ROOT } from "@aegis/core";
import { buildServer } from "../apps/api/src/server.ts";

const app = await buildServer();
await writeFile(path.join(ROOT, "docs/openapi.json"), `${JSON.stringify((app as any).swagger(), null, 2)}\n`);
await app.close();
await pool.end();
