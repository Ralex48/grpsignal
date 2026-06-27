create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  locale text default 'en',
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create table if not exists public.sandbox_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users(id) on delete cascade,
  email text not null,
  status text not null default 'pending',
  country text,
  city text,
  expected_use_case text,
  source_types text[] default '{}'::text[],
  referrer text,
  review_reason text,
  approved_by text,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  reviewed_at timestamptz,
  constraint sandbox_requests_status_check
    check (status in ('pending', 'approved', 'denied'))
);

create table if not exists public.entitlements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  tier text not null,
  status text not null default 'active',
  limits jsonb default '{}'::jsonb,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  unique (user_id, tier),
  constraint entitlements_tier_check
    check (tier in ('free_sandbox', 'founding_lifetime', 'subscription')),
  constraint entitlements_status_check
    check (status in ('active', 'inactive'))
);

create table if not exists public.licenses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  license_key_hash text unique,
  access_path text not null default 'free',
  state text not null default 'free_sandbox',
  max_devices integer not null default 2,
  trial_ends_at timestamptz,
  paid_started_at timestamptz,
  current_period_end timestamptz,
  grace_ends_at timestamptz,
  support_until timestamptz,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  constraint licenses_access_path_check
    check (access_path in ('free', 'monthly', 'annual', 'lifetime')),
  constraint licenses_state_check
    check (state in ('free_sandbox', 'trial_limited', 'pending_payment', 'active_paid', 'past_due_grace', 'canceled', 'locked')),
  constraint licenses_max_devices_check
    check (max_devices >= 1 and max_devices <= 10)
);

create unique index if not exists licenses_one_current_per_user
  on public.licenses (user_id)
  where state <> 'locked';

create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  license_id uuid not null references public.licenses(id) on delete cascade,
  provider text not null,
  provider_customer_id text,
  provider_subscription_id text,
  provider_plan_id text,
  plan text not null,
  provider_status text not null default 'created',
  next_billing_at timestamptz,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  constraint subscriptions_provider_check
    check (provider in ('stripe', 'paypal')),
  constraint subscriptions_plan_check
    check (plan in ('monthly', 'annual'))
);

create unique index if not exists subscriptions_provider_subscription_unique
  on public.subscriptions (provider, provider_subscription_id);

create index if not exists subscriptions_user_id_idx
  on public.subscriptions (user_id);

create table if not exists public.payment_events (
  provider text not null,
  event_id text not null,
  event_type text not null,
  payload_json jsonb not null default '{}'::jsonb,
  processed_at timestamptz default now(),
  primary key (provider, event_id),
  constraint payment_events_provider_check
    check (provider in ('stripe', 'paypal'))
);

create table if not exists public.license_activations (
  id uuid primary key default gen_random_uuid(),
  license_id uuid not null references public.licenses(id) on delete cascade,
  device_id text not null,
  activation_token_hash text not null unique,
  last_seen_at timestamptz default now(),
  revoked_at timestamptz,
  created_at timestamptz default now(),
  unique (license_id, device_id)
);

create index if not exists license_activations_license_id_idx
  on public.license_activations (license_id);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
before update on public.profiles
for each row execute function public.set_updated_at();

drop trigger if exists sandbox_requests_set_updated_at on public.sandbox_requests;
create trigger sandbox_requests_set_updated_at
before update on public.sandbox_requests
for each row execute function public.set_updated_at();

drop trigger if exists entitlements_set_updated_at on public.entitlements;
create trigger entitlements_set_updated_at
before update on public.entitlements
for each row execute function public.set_updated_at();

drop trigger if exists licenses_set_updated_at on public.licenses;
create trigger licenses_set_updated_at
before update on public.licenses
for each row execute function public.set_updated_at();

drop trigger if exists subscriptions_set_updated_at on public.subscriptions;
create trigger subscriptions_set_updated_at
before update on public.subscriptions
for each row execute function public.set_updated_at();

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email)
  values (new.id, coalesce(new.email, ''))
  on conflict (id) do update
    set email = excluded.email,
        updated_at = now();
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

create or replace function public.grant_free_sandbox_on_approval()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status = 'approved' and old.status is distinct from new.status then
    insert into public.entitlements (user_id, tier, status, limits)
    values (
      new.user_id,
      'free_sandbox',
      'active',
      jsonb_build_object(
        'sources', 1,
        'searches', 5,
        'source_mode', 'single_source',
        'cloud_storage', false
      )
    )
    on conflict (user_id, tier) do update
      set status = 'active',
          limits = excluded.limits,
          updated_at = now();

    insert into public.licenses (user_id, access_path, state, max_devices)
    values (new.user_id, 'free', 'free_sandbox', 2)
    on conflict do nothing;
  end if;

  return new;
end;
$$;

drop trigger if exists sandbox_requests_grant_free_sandbox on public.sandbox_requests;
create trigger sandbox_requests_grant_free_sandbox
after update of status on public.sandbox_requests
for each row execute function public.grant_free_sandbox_on_approval();

alter table public.profiles enable row level security;
alter table public.sandbox_requests enable row level security;
alter table public.entitlements enable row level security;
alter table public.licenses enable row level security;
alter table public.subscriptions enable row level security;
alter table public.payment_events enable row level security;
alter table public.license_activations enable row level security;

drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own
on public.profiles
for select
to authenticated
using (id = auth.uid());

drop policy if exists sandbox_requests_select_own on public.sandbox_requests;
create policy sandbox_requests_select_own
on public.sandbox_requests
for select
to authenticated
using (user_id = auth.uid());

drop policy if exists sandbox_requests_insert_own on public.sandbox_requests;
create policy sandbox_requests_insert_own
on public.sandbox_requests
for insert
to authenticated
with check (user_id = auth.uid());

drop policy if exists entitlements_select_own on public.entitlements;
create policy entitlements_select_own
on public.entitlements
for select
to authenticated
using (user_id = auth.uid());

drop policy if exists licenses_select_own on public.licenses;
create policy licenses_select_own
on public.licenses
for select
to authenticated
using (user_id = auth.uid());

drop policy if exists subscriptions_select_own on public.subscriptions;
create policy subscriptions_select_own
on public.subscriptions
for select
to authenticated
using (user_id = auth.uid());

drop policy if exists license_activations_select_own on public.license_activations;
create policy license_activations_select_own
on public.license_activations
for select
to authenticated
using (
  exists (
    select 1
    from public.licenses
    where public.licenses.id = public.license_activations.license_id
      and public.licenses.user_id = auth.uid()
  )
);
