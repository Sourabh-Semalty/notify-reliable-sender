import { makePool, migrate } from "./db.js";
import { buildApp } from "./app.js";
import { FakeProvider } from "./provider.js";
import { runWorker } from "./worker.js";

const pool = makePool();
await migrate(pool);
const app = buildApp(pool);
const stop = { stopped: false };
const provider = new FakeProvider();              // swap for a real email or SMS provider
for (let i = 0; i < 3; i++) void runWorker(pool, provider, stop);
process.on("SIGTERM", async () => { stop.stopped = true; await app.close(); await pool.end(); });   // graceful shutdown
await app.listen({ port: Number(process.env.PORT ?? 3000), host: "0.0.0.0" });
