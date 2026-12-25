import { pool } from "@aegis/core";
import { log, Worker } from "./scheduler.ts";

const worker = new Worker();
await worker.start();

let closing = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    if (closing) return;
    closing = true;
    log("info", "stopping; running tasks return to the queue");
    await worker.stop();
    await pool.end();
    process.exit(0);
  });
}
