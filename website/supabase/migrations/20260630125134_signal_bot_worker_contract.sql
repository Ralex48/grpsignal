alter table public.signal_bot_delivery_tasks
  add column if not exists max_attempts integer not null default 5,
  add column if not exists dead_letter_reason text;

update public.signal_bot_delivery_tasks
set target_type = 'telegram_bot'
where target_type = 'signal_bot_connection';

alter table public.signal_bot_delivery_tasks
  alter column target_type set default 'telegram_bot';

alter table public.signal_bot_delivery_tasks
  drop constraint if exists signal_bot_delivery_tasks_target_type_check;

alter table public.signal_bot_delivery_tasks
  add constraint signal_bot_delivery_tasks_target_type_check
  check (target_type in ('telegram_bot'));

alter table public.signal_bot_delivery_tasks
  drop constraint if exists signal_bot_delivery_tasks_max_attempts_check;

alter table public.signal_bot_delivery_tasks
  add constraint signal_bot_delivery_tasks_max_attempts_check
  check (max_attempts between 1 and 25);

create or replace function public.claim_signal_bot_delivery_tasks(
  worker_id text,
  batch_size integer default 5,
  lease_seconds integer default 60
)
returns setof public.signal_bot_delivery_tasks
language sql
as $$
  with claimable as (
    select id
    from public.signal_bot_delivery_tasks
    where target_type = 'telegram_bot'
      and status in ('queued', 'retryable')
      and (next_attempt_at is null or next_attempt_at <= now())
      and (locked_until is null or locked_until <= now())
    order by next_attempt_at asc, created_at asc
    for update skip locked
    limit greatest(1, least(coalesce(batch_size, 5), 25))
  )
  update public.signal_bot_delivery_tasks task
  set locked_by = left(coalesce(nullif(worker_id, ''), 'signal-relay-worker'), 120),
      locked_until = now() + make_interval(secs => greatest(30, least(coalesce(lease_seconds, 60), 300))),
      updated_at = now()
  from claimable
  where task.id = claimable.id
  returning task.*;
$$;

revoke all on function public.claim_signal_bot_delivery_tasks(text, integer, integer)
from public, anon, authenticated;
grant execute on function public.claim_signal_bot_delivery_tasks(text, integer, integer)
to service_role;
