create table if not exists public.signal_bot_delivery_tasks (
  id uuid primary key default gen_random_uuid(),
  install_id text not null references public.signal_bot_installs(install_id) on delete cascade,
  dedupe_key_hash text not null,
  target_type text not null default 'signal_bot_connection',
  target_id text not null,
  payload_json jsonb not null default '{}'::jsonb,
  status text not null default 'queued',
  locked_by text,
  locked_until timestamptz,
  attempt_count integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  telegram_message_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  delivered_at timestamptz,
  dead_lettered_at timestamptz,
  constraint signal_bot_delivery_tasks_dedupe_hash_check
    check (dedupe_key_hash ~ '^[a-f0-9]{64}$'),
  constraint signal_bot_delivery_tasks_target_type_check
    check (target_type in ('signal_bot_connection')),
  constraint signal_bot_delivery_tasks_target_id_check
    check (target_id = install_id),
  constraint signal_bot_delivery_tasks_status_check
    check (status in ('queued', 'leased', 'delivered', 'retryable', 'dead_lettered', 'cancelled')),
  constraint signal_bot_delivery_tasks_payload_object_check
    check (jsonb_typeof(payload_json) = 'object'),
  constraint signal_bot_delivery_tasks_attempt_count_check
    check (attempt_count >= 0),
  constraint signal_bot_delivery_tasks_lock_pair_check
    check (
      (locked_by is null and locked_until is null)
      or (locked_by is not null and locked_until is not null)
    )
);

create unique index if not exists signal_bot_delivery_tasks_install_dedupe_idx
  on public.signal_bot_delivery_tasks (install_id, dedupe_key_hash);

create index if not exists signal_bot_delivery_tasks_claim_idx
  on public.signal_bot_delivery_tasks (status, next_attempt_at, created_at);

create index if not exists signal_bot_delivery_tasks_locked_until_idx
  on public.signal_bot_delivery_tasks (locked_until);

create or replace function public.claim_signal_bot_delivery_tasks(
  worker_id text,
  batch_size integer default 25,
  lease_seconds integer default 60
)
returns setof public.signal_bot_delivery_tasks
language sql
as $$
  with claimable as (
    select id
    from public.signal_bot_delivery_tasks
    where next_attempt_at <= now()
      and (
        status in ('queued', 'retryable')
        or (status = 'leased' and locked_until <= now())
      )
    order by next_attempt_at asc, created_at asc
    for update skip locked
    limit greatest(1, least(coalesce(batch_size, 25), 100))
  )
  update public.signal_bot_delivery_tasks task
  set status = 'leased',
      locked_by = left(coalesce(nullif(worker_id, ''), 'signal-relay-worker'), 120),
      locked_until = now() + make_interval(secs => greatest(10, least(coalesce(lease_seconds, 60), 3600))),
      attempt_count = task.attempt_count + 1,
      updated_at = now()
  from claimable
  where task.id = claimable.id
  returning task.*;
$$;

alter table public.signal_bot_delivery_tasks enable row level security;

revoke all on public.signal_bot_delivery_tasks from anon, authenticated;
grant select, insert, update, delete on public.signal_bot_delivery_tasks to service_role;

revoke all on function public.claim_signal_bot_delivery_tasks(text, integer, integer)
from public, anon, authenticated;
grant execute on function public.claim_signal_bot_delivery_tasks(text, integer, integer)
to service_role;
