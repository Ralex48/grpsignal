alter table public.entitlements
  add column if not exists expires_at timestamptz;

alter table public.licenses
  add column if not exists pilot_ends_at timestamptz;

alter table public.licenses
  drop constraint if exists licenses_state_check;

alter table public.licenses
  add constraint licenses_state_check
    check (state in (
      'free_sandbox',
      'trial_limited',
      'pending_payment',
      'active_paid',
      'past_due_grace',
      'canceled',
      'locked',
      'upgrade_required'
    ));

create index if not exists licenses_pilot_ends_at_idx
  on public.licenses (pilot_ends_at)
  where access_path = 'free';

create index if not exists entitlements_expires_at_idx
  on public.entitlements (expires_at)
  where tier = 'free_sandbox';

update public.entitlements
set expires_at = now() + interval '90 days',
    updated_at = now()
where tier = 'free_sandbox'
  and status = 'active'
  and expires_at is null;

update public.licenses
set pilot_ends_at = now() + interval '90 days',
    updated_at = now()
where access_path = 'free'
  and state = 'free_sandbox'
  and pilot_ends_at is null;

create or replace function public.grant_free_sandbox_on_approval()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  pilot_end timestamptz := now() + interval '90 days';
begin
  if new.status = 'approved' and old.status is distinct from new.status then
    insert into public.entitlements (user_id, tier, status, limits, expires_at)
    values (
      new.user_id,
      'free_sandbox',
      'active',
      jsonb_build_object(
        'telegram_monitoring', true,
        'reports', true,
        'exports', true,
        'ai_review', false,
        'local_ai_connection', true,
        'signal_bot', true,
        'max_devices', 2,
        'max_sources', 1,
        'max_matches', 5000,
        'sources', 1,
        'searches', 5,
        'source_mode', 'single_source',
        'cloud_storage', false,
        'pilot_ends_at', pilot_end
      ),
      pilot_end
    )
    on conflict (user_id, tier) do update
      set status = 'active',
          limits = excluded.limits,
          expires_at = excluded.expires_at,
          updated_at = now();

    insert into public.licenses (user_id, access_path, state, max_devices, pilot_ends_at)
    values (new.user_id, 'free', 'free_sandbox', 2, pilot_end)
    on conflict do nothing;
  end if;

  return new;
end;
$$;
