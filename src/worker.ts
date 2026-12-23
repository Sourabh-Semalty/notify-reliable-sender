import type pg from "pg";
import type { Provider } from "./provider.js";

export interface Message { id: string; payload: unknown; attempts: number; }
export const MAX_ATTEMPTS = 5;

/** Take one due message. FOR UPDATE SKIP LOCKED lets many workers run without taking the same row.
 *  A message stuck in 'sending' with an expired lease (its worker crashed) is taken again. */
export async function claim(pool: pg.Pool, leaseMs = 60_000): Promise<Message | null> {
  const { rows } = await pool.query(
    `update messages
        set status = 'sending', attempts = attempts + 1, locked_until = now() + $1 * interval '1 millisecond'
      where id = (
        select id from messages
         where (status = 'queued' and next_attempt_at <= now())
            or (status = 'sending' and locked_until < now())
         order by next_attempt_at
         for update skip locked
         limit 1)
      returning id, payload, attempts`, [leaseMs]);
  return rows[0] ?? null;
}

/** Exponential backoff with jitter: 1s, 2s, 4s, 8s ... (scaled by baseMs), +-25%. */
export function backoffMs(attempts: number, baseMs = 1000, rng = Math.random): number {
  return Math.round(baseMs * 2 ** (attempts - 1) * (0.75 + rng() * 0.5));
}

/** Claim one message and try to send it. Returns false when nothing was due. */
export async function processOne(pool: pg.Pool, provider: Provider, opts: { leaseMs?: number; baseMs?: number } = {}): Promise<boolean> {
  const m = await claim(pool, opts.leaseMs);
  if (!m) return false;
  try {
    await provider.send(m.id, m.payload);     // m.id is the provider-side idempotency key: a retry after a timeout cannot double-send
    await pool.query(`update messages set status='sent', sent_at=now(), locked_until=null, last_error=null where id=$1`, [m.id]);
  } catch (e) {
    const err = String((e as Error).message).slice(0, 200);
    if (m.attempts >= MAX_ATTEMPTS) {
      await pool.query(`update messages set status='dead', locked_until=null, last_error=$2 where id=$1`, [m.id, err]);
    } else {
      await pool.query(
        `update messages set status='queued', locked_until=null, last_error=$3,
                next_attempt_at = now() + $2 * interval '1 millisecond' where id=$1`,
        [m.id, backoffMs(m.attempts, opts.baseMs), err]);
    }
  }
  return true;
}

/** Long-running loop for one worker. */
export async function runWorker(pool: pg.Pool, provider: Provider, stop: { stopped: boolean }, opts = {}) {
  while (!stop.stopped) {
    const did = await processOne(pool, provider, opts);
    if (!did) await new Promise((r) => setTimeout(r, 200));
  }
}
