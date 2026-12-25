import { config, pool } from "@aegis/core";
import { buildServer } from "./server.ts";

const app = await buildServer();
await app.listen({ port: config.apiPort, host: config.apiHost });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    setTimeout(() => process.exit(0), 3000).unref();
    await app.close();
    await pool.end();
    process.exit(0);
  });
}
