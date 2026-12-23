import Fastify from "fastify";
import type pg from "pg";

/** POST /messages needs an Idempotency-Key header. Same key twice returns the same message and sends once. */
export function buildApp(pool: pg.Pool) {
  const app = Fastify();

  app.post<{ Body: { to: string; payload?: unknown }; Headers: { "idempotency-key"?: string; "x-tenant-id"?: string } }>("/messages", async (req, reply) => {
    const key = req.headers["idempotency-key"], tenant = req.headers["x-tenant-id"] ?? "default";
    if (!key) return reply.code(400).send({ error: "Idempotency-Key header is required" });
    if (!req.body?.to) return reply.code(400).send({ error: "to is required" });
    // insert-or-ignore on the unique key: no check-then-insert race
    const ins = await pool.query(
      `insert into messages (tenant_id, idempotency_key, to_addr, payload) values ($1,$2,$3,$4)
       on conflict (tenant_id, idempotency_key) do nothing returning id`,
      [tenant, key, req.body.to, JSON.stringify(req.body.payload ?? {})]);
    if (ins.rows[0]) return reply.code(202).send({ id: ins.rows[0].id, duplicate: false });
    const { rows } = await pool.query(`select id from messages where tenant_id=$1 and idempotency_key=$2`, [tenant, key]);
    return reply.code(200).send({ id: rows[0].id, duplicate: true });
  });

  app.get<{ Params: { id: string } }>("/messages/:id", async (req, reply) => {
    const { rows } = await pool.query(`select id,status,attempts,last_error,sent_at from messages where id=$1`, [req.params.id]);
    return rows[0] ?? reply.code(404).send({ error: "not found" });
  });

  app.get("/metrics", async () => {
    const { rows } = await pool.query(`select status, count(*)::int as n from messages group by status`);
    return Object.fromEntries(rows.map((r) => [r.status, r.n]));
  });
  return app;
}
