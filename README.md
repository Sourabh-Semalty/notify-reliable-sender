# notify-reliable-sender

A small message sender built around one promise: **a message is never sent twice and never silently lost**, even when
the caller retries, the provider fails, or a worker crashes half way through.

Node.js, TypeScript, Fastify, PostgreSQL. No queue service: Postgres is the queue.

## How it works

```
client --POST /messages (Idempotency-Key)--> API --insert ... on conflict do nothing--> messages table
                                                                                         |
                workers: claim one due row with FOR UPDATE SKIP LOCKED  <----------------+
                   send via provider (message id = provider idempotency key)
                   ok -> sent | fail -> queued again with exponential backoff + jitter | 5th failure -> dead
```

- **Idempotent API.** A unique index on `(tenant_id, idempotency_key)` plus `insert ... on conflict do nothing` means 20
  parallel requests with the same key make one row. There is no "check, then insert" race.
- **Safe parallel workers.** `FOR UPDATE SKIP LOCKED` lets any number of workers pull work without taking the same row.
- **Crash recovery.** A claimed row has a lease (`locked_until`). If a worker dies, the row is taken again after the lease expires.
- **No double send after a timeout.** If the provider accepted a message but the call timed out, the retry sends the
  *same message id*, and the provider ignores the repeat. This needs a provider that supports idempotency keys.
- **Dead state.** After 5 attempts a message becomes `dead` with the last error, instead of retrying forever.

## Run it

```bash
docker compose up -d                       # Postgres on :5432
npm install
npm test                                   # 8 tests against the real database
npm run load                               # the simulation below
npm start                                  # API on :3000, 3 workers inside
curl -XPOST localhost:3000/messages -H 'Idempotency-Key: order-1' -H 'content-type: application/json' -d '{"to":"a@b.c"}'
```

## What the load run printed (2000 messages, 4 workers, provider rejects 30% of calls and times out after accepting 10%)

| | |
|---|---|
| sent | 1991 |
| dead (5 failed attempts) | 9 |
| lost (neither sent nor dead) | 0 |
| provider calls | 3149 |
| repeat calls the message id turned into no-ops | 280 |
| marked sent but the provider never accepted it | 0 |
| marked dead but the provider had accepted it | 3 |
| time | 1.4 s |

Your numbers will differ a little: the provider failures are random. Run `npm run load` and read them yourself.

## Known limits (honest)

- **3 messages were marked `dead` even though the provider had accepted them.** The last attempt timed out after the
  provider accepted, so we cannot know. A real system would ask the provider for the message status before giving up. Not built.
- It is at-least-once delivery made safe by idempotency, not "exactly once" across systems.
- One Postgres table is a good queue up to a moderate rate. At very high volume you would move to SQS or Kafka.
- The provider here is a fake. Swap `Provider` for a real email or SMS API that accepts an idempotency key.

## Tests

`npm test` covers: same key twice, 20 parallel requests with one key, missing key, 10 workers claiming at once,
retry then success, dead after 5 attempts, crash recovery by lease, and a timeout after the provider accepted.
Removing `FOR UPDATE SKIP LOCKED` makes the "10 workers" test fail, so the test does check the thing it claims to.
