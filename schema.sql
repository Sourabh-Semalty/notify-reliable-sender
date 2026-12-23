create table if not exists messages (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       text not null,
  idempotency_key text not null,
  to_addr         text not null,
  payload         jsonb not null,
  status          text not null default 'queued' check (status in ('queued','sending','sent','dead')),
  attempts        int not null default 0,
  next_attempt_at timestamptz not null default now(),
  locked_until    timestamptz,
  last_error      text,
  created_at      timestamptz not null default now(),
  sent_at         timestamptz,
  unique (tenant_id, idempotency_key)      -- the retry-safety guarantee lives in the database
);
create index if not exists messages_due_idx on messages (status, next_attempt_at);
