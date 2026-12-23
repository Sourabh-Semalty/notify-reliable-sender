/** 2000 messages, 4 workers, a provider that rejects 30% of calls and times out after accepting 10%.
 *  Prints what happened. Nothing here is hard-coded: run it and read the numbers. */
import { makePool, migrate } from "../src/db.js";
import { FakeProvider } from "../src/provider.js";
import { processOne } from "../src/worker.js";

const N = Number(process.env.N ?? 2000), pool = makePool(10), provider = new FakeProvider(0.3, 0.1);
await migrate(pool); await pool.query("truncate messages");
await pool.query(`insert into messages (tenant_id, idempotency_key, to_addr, payload) select 't', 'k'||g, 'x@y.z', '{}' from generate_series(1,$1) g`, [N]);
const t0 = Date.now(); const stop = { stopped: false };
const worker = async () => { while (!stop.stopped) { if (!(await processOne(pool, provider, { baseMs: 5 }))) await new Promise((r) => setTimeout(r, 20)); } };
const workers = Array.from({ length: 4 }, worker);
while (true) {
  const { rows } = await pool.query(`select count(*) filter (where status in ('sent','dead'))::int done from messages`);
  if (rows[0].done === N) break; await new Promise((r) => setTimeout(r, 200));
}
stop.stopped = true; await Promise.all(workers);
const { rows: by } = await pool.query(`select status, count(*)::int n, avg(attempts)::float a from messages group by status`);
const s = Object.fromEntries(by.map((r) => [r.status, r.n]));
const { rows: dd } = await pool.query(`select id from messages where status='dead'`);
const deadButDelivered = dd.filter((r) => provider.accepted.has(r.id)).length;
const { rows: ss } = await pool.query(`select id from messages where status='sent'`);
console.log(JSON.stringify({
  messages: N, seconds: +((Date.now() - t0) / 1000).toFixed(1), sent: s.sent ?? 0, dead: s.dead ?? 0, stillOpen: N - (s.sent ?? 0) - (s.dead ?? 0),
  providerCalls: provider.calls, duplicateCallsThatTheIdBlocked: provider.duplicateCallsIgnored,
  sentButNeverAccepted: ss.filter((r) => !provider.accepted.has(r.id)).length, deadButAcceptedByProvider: deadButDelivered,
}, null, 2));
await pool.end();
