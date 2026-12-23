import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { makePool, migrate } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { FakeProvider, type Provider } from "../src/provider.js";
import { claim, processOne, MAX_ATTEMPTS } from "../src/worker.js";

const pool = makePool();
const app = buildApp(pool);
before(async () => { await migrate(pool); });
beforeEach(async () => { await pool.query("truncate messages"); });
after(async () => { await app.close(); await pool.end(); });

const post = (key: string | undefined, body: object = { to: "a@b.c" }) =>
  app.inject({ method: "POST", url: "/messages", headers: key ? { "idempotency-key": key } : {}, payload: body });
const row = async (id: string) => (await pool.query("select * from messages where id=$1", [id])).rows[0];
const seq = (...v: number[]) => { let i = 0; return () => v[Math.min(i++, v.length - 1)]; };

test("same Idempotency-Key twice gives the same message and one row", async () => {
  const a = await post("k1"), b = await post("k1");
  assert.equal(a.statusCode, 202); assert.equal(b.statusCode, 200);
  assert.equal(a.json().id, b.json().id); assert.equal(b.json().duplicate, true);
  assert.equal((await pool.query("select count(*)::int n from messages")).rows[0].n, 1);
});

test("20 parallel requests with one key still make one row", async () => {
  const rs = await Promise.all(Array.from({ length: 20 }, () => post("same")));
  assert.equal(new Set(rs.map((r) => r.json().id)).size, 1);
  assert.equal((await pool.query("select count(*)::int n from messages")).rows[0].n, 1);
});

test("missing Idempotency-Key is rejected", async () => {
  assert.equal((await post(undefined)).statusCode, 400);
});

test("10 workers claiming at once never take the same message (SKIP LOCKED)", async () => {
  for (let i = 0; i < 30; i++) await post("m" + i);
  const got = (await Promise.all(Array.from({ length: 30 }, () => claim(pool)))).filter(Boolean).map((m) => m!.id);
  assert.equal(got.length, 30); assert.equal(new Set(got).size, 30);
});

test("a failed send is retried with backoff and then succeeds", async () => {
  const id = (await post("r1")).json().id;
  let n = 0; const flaky: Provider = { send: async () => { if (++n <= 2) throw new Error("503"); } };
  for (let i = 0; i < 20 && (await row(id)).status !== "sent"; i++) { await processOne(pool, flaky, { baseMs: 1 }); await new Promise((r) => setTimeout(r, 5)); }
  const m = await row(id); assert.equal(m.status, "sent"); assert.equal(m.attempts, 3);
});

test(`a message that always fails ends dead after ${MAX_ATTEMPTS} attempts`, async () => {
  const id = (await post("d1")).json().id;
  const bad: Provider = { send: async () => { throw new Error("always down"); } };
  for (let i = 0; i < 60 && (await row(id)).status !== "dead"; i++) { await processOne(pool, bad, { baseMs: 1 }); await new Promise((r) => setTimeout(r, 5)); }
  const m = await row(id); assert.equal(m.status, "dead"); assert.equal(m.attempts, MAX_ATTEMPTS); assert.match(m.last_error, /always down/);
});

test("a worker that crashed mid-send: its message is taken again after the lease expires", async () => {
  const id = (await post("c1")).json().id;
  const first = await claim(pool, 20);                       // worker A takes it, then "crashes" (never finishes)
  assert.equal(first!.id, id); assert.equal(await claim(pool, 20), null);   // still leased: nobody else may take it
  await new Promise((r) => setTimeout(r, 40));
  const second = await claim(pool, 20);
  assert.equal(second!.id, id); assert.equal(second!.attempts, 2);
});

test("timeout AFTER the provider accepted: the retry does not send a second time", async () => {
  const id = (await post("t1")).json().id;
  const provider = new FakeProvider(0, 1, seq(0.5, 0.5));   // call 1: accepted, then times out. call 2: provider sees the same id
  for (let i = 0; i < 20 && (await row(id)).status !== "sent"; i++) { await processOne(pool, provider, { baseMs: 1 }); await new Promise((r) => setTimeout(r, 5)); }
  assert.equal((await row(id)).status, "sent");
  assert.equal(provider.accepted.size, 1); assert.equal(provider.duplicateCallsIgnored, 1);
});
