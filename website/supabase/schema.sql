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
  provider_order_id text,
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

create unique index if not exists subscriptions_provider_order_unique
  on public.subscriptions (provider, provider_order_id)
  where provider_order_id is not null;

create index if not exists subscriptions_user_id_idx
  on public.subscriptions (user_id);

create table if not exists public.payment_orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  license_id uuid not null references public.licenses(id) on delete cascade,
  provider text not null,
  provider_customer_id text,
  provider_subscription_id text,
  provider_order_id text not null,
  provider_event_id text,
  access_path text not null,
  provider_status text not null default 'created',
  amount_cents integer,
  currency text not null default 'USD',
  captured_at timestamptz,
  payload_json jsonb not null default '{}'::jsonb,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  constraint payment_orders_provider_check
    check (provider in ('stripe', 'paypal')),
  constraint payment_orders_access_path_check
    check (access_path in ('monthly', 'annual', 'lifetime')),
  constraint payment_orders_amount_cents_check
    check (amount_cents is null or amount_cents >= 0)
);

create unique index if not exists payment_orders_provider_order_unique
  on public.payment_orders (provider, provider_order_id);

create index if not exists payment_orders_user_id_idx
  on public.payment_orders (user_id);

create index if not exists payment_orders_license_id_idx
  on public.payment_orders (license_id);

create table if not exists public.payment_events (
  provider text not null,
  event_id text not null,
  provider_event_id text not null,
  event_type text not null,
  provider_subscription_id text,
  provider_order_id text,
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
  device_name text,
  activation_token_hash text not null unique,
  last_seen_at timestamptz default now(),
  revoked_at timestamptz,
  created_at timestamptz default now(),
  unique (license_id, device_id)
);

create index if not exists license_activations_license_id_idx
  on public.license_activations (license_id);

create table if not exists public.activation_tickets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  license_id uuid not null references public.licenses(id) on delete cascade,
  ticket_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  used_device_id text,
  used_device_name text,
  created_at timestamptz default now(),
  constraint activation_tickets_expires_after_created
    check (expires_at > created_at),
  constraint activation_tickets_used_device_name_length
    check (used_device_name is null or char_length(used_device_name) <= 120)
);

create index if not exists activation_tickets_license_created_idx
  on public.activation_tickets (license_id, created_at desc);

create index if not exists activation_tickets_user_created_idx
  on public.activation_tickets (user_id, created_at desc);

create index if not exists activation_tickets_expires_at_idx
  on public.activation_tickets (expires_at)
  where used_at is null;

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

drop trigger if exists payment_orders_set_updated_at on public.payment_orders;
create trigger payment_orders_set_updated_at
before update on public.payment_orders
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
alter table public.payment_orders enable row level security;
alter table public.payment_events enable row level security;
alter table public.license_activations enable row level security;
alter table public.activation_tickets enable row level security;

grant usage on schema public to anon, authenticated, service_role;

grant select, insert, update, delete
on public.profiles,
   public.sandbox_requests,
   public.entitlements,
   public.licenses,
   public.subscriptions,
   public.payment_orders,
   public.payment_events,
   public.license_activations,
   public.activation_tickets
to service_role;

grant select on public.profiles to authenticated;
grant select, insert on public.sandbox_requests to authenticated;
grant select on public.entitlements to authenticated;
grant select on public.licenses to authenticated;
grant select on public.subscriptions to authenticated;
grant select on public.payment_orders to authenticated;
grant select on public.license_activations to authenticated;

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

drop policy if exists payment_orders_select_own on public.payment_orders;
create policy payment_orders_select_own
on public.payment_orders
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

create table if not exists public.ai_credit_products (
  id uuid primary key default gen_random_uuid(),
  sku text not null unique,
  label text not null,
  description text,
  credits integer not null,
  price_cents integer not null,
  currency text not null default 'USD',
  paypal_item_name text not null,
  active boolean not null default false,
  sort_order integer not null default 100,
  effective_from timestamptz,
  effective_to timestamptz,
  badge text,
  is_featured boolean not null default false,
  max_purchases_per_user integer,
  paypal_product_id text,
  paypal_price_id text,
  paypal_plan_id text,
  metadata_json jsonb not null default '{}'::jsonb,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  constraint ai_credit_products_credits_check
    check (credits > 0),
  constraint ai_credit_products_price_cents_check
    check (price_cents > 0),
  constraint ai_credit_products_max_purchases_check
    check (max_purchases_per_user is null or max_purchases_per_user > 0)
);

create table if not exists public.ai_credit_accounts (
  user_id uuid not null references auth.users(id) on delete cascade,
  license_id uuid not null references public.licenses(id) on delete cascade,
  balance_cached integer not null default 0,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  primary key (user_id, license_id),
  constraint ai_credit_accounts_balance_check
    check (balance_cached >= 0)
);

create table if not exists public.ai_credit_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  license_id uuid not null references public.licenses(id) on delete cascade,
  activation_id uuid references public.license_activations(id) on delete set null,
  credit_source text not null,
  kind text not null,
  amount integer not null,
  request_id text,
  idempotency_key text,
  reason text,
  balance_after integer not null,
  paypal_order_id text,
  paypal_capture_id text,
  sku text,
  created_at timestamptz default now(),
  constraint ai_credit_ledger_source_check
    check (credit_source in ('starter', 'trial', 'topup', 'admin_grant', 'refund', 'purchase_adjustment')),
  constraint ai_credit_ledger_kind_check
    check (kind in ('grant', 'debit', 'refund', 'purchase', 'adjustment')),
  constraint ai_credit_ledger_amount_check
    check (amount <> 0),
  constraint ai_credit_ledger_balance_after_check
    check (balance_after >= 0)
);

create unique index if not exists ai_credit_ledger_license_idempotency_unique
  on public.ai_credit_ledger (license_id, idempotency_key)
  where idempotency_key is not null;

create index if not exists ai_credit_ledger_license_created_idx
  on public.ai_credit_ledger (license_id, created_at desc);

create index if not exists ai_credit_ledger_paypal_capture_idx
  on public.ai_credit_ledger (paypal_capture_id)
  where paypal_capture_id is not null;

create table if not exists public.ai_credit_orders (
  id uuid primary key default gen_random_uuid(),
  short_ref text not null unique,
  user_id uuid not null references auth.users(id) on delete cascade,
  license_id uuid not null references public.licenses(id) on delete cascade,
  sku text not null,
  paypal_order_id text unique,
  paypal_capture_id text,
  expected_price_cents integer not null,
  expected_currency text not null,
  expected_credits integer not null,
  status text not null default 'created',
  paypal_status text,
  failure_reason text,
  expires_at timestamptz not null,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  completed_at timestamptz,
  constraint ai_credit_orders_status_check
    check (status in (
      'created',
      'paypal_created',
      'approved',
      'captured',
      'credited',
      'expired',
      'failed',
      'failed_needs_reconciliation',
      'payment_after_expiry',
      'refunded',
      'disputed'
    )),
  constraint ai_credit_orders_price_cents_check
    check (expected_price_cents > 0),
  constraint ai_credit_orders_credits_check
    check (expected_credits > 0)
);

create unique index if not exists ai_credit_orders_paypal_capture_unique
  on public.ai_credit_orders (paypal_capture_id)
  where paypal_capture_id is not null;

create index if not exists ai_credit_orders_user_license_created_idx
  on public.ai_credit_orders (user_id, license_id, created_at desc);

create index if not exists ai_credit_orders_status_expires_idx
  on public.ai_credit_orders (status, expires_at);

create table if not exists public.paypal_webhook_events (
  id uuid primary key default gen_random_uuid(),
  paypal_event_id text not null unique,
  raw_event_type text not null,
  event_type text not null,
  resource_id text,
  received_at timestamptz default now(),
  processed_at timestamptz,
  status text not null default 'received',
  processing_error text,
  constraint paypal_webhook_events_status_check
    check (status in ('received', 'processing', 'processed', 'failed', 'retryable', 'skipped'))
);

create index if not exists paypal_webhook_events_status_received_idx
  on public.paypal_webhook_events (status, received_at desc);

create table if not exists public.ai_credit_product_audit (
  id uuid primary key default gen_random_uuid(),
  product_id uuid references public.ai_credit_products(id) on delete set null,
  sku text not null,
  action text not null,
  actor_user_id uuid,
  actor_role text,
  old_row jsonb,
  new_row jsonb,
  changed_at timestamptz default now(),
  constraint ai_credit_product_audit_action_check
    check (action in ('insert', 'update', 'delete'))
);

create index if not exists ai_credit_product_audit_sku_changed_idx
  on public.ai_credit_product_audit (sku, changed_at desc);

create or replace function public.log_ai_credit_product_audit()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  insert into public.ai_credit_product_audit (
    product_id,
    sku,
    action,
    actor_user_id,
    actor_role,
    old_row,
    new_row
  )
  values (
    case when tg_op = 'DELETE' then old.id else new.id end,
    case when tg_op = 'DELETE' then old.sku else new.sku end,
    lower(tg_op),
    auth.uid(),
    nullif(current_setting('request.jwt.claim.role', true), ''),
    case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) else null end,
    case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) else null end
  );

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists ai_credit_products_set_updated_at on public.ai_credit_products;
create trigger ai_credit_products_set_updated_at
before update on public.ai_credit_products
for each row execute function public.set_updated_at();

drop trigger if exists ai_credit_products_audit on public.ai_credit_products;
create trigger ai_credit_products_audit
after insert or update or delete on public.ai_credit_products
for each row execute function public.log_ai_credit_product_audit();

drop trigger if exists ai_credit_accounts_set_updated_at on public.ai_credit_accounts;
create trigger ai_credit_accounts_set_updated_at
before update on public.ai_credit_accounts
for each row execute function public.set_updated_at();

drop trigger if exists ai_credit_orders_set_updated_at on public.ai_credit_orders;
create trigger ai_credit_orders_set_updated_at
before update on public.ai_credit_orders
for each row execute function public.set_updated_at();

alter table public.ai_credit_products enable row level security;
alter table public.ai_credit_accounts enable row level security;
alter table public.ai_credit_ledger enable row level security;
alter table public.ai_credit_orders enable row level security;
alter table public.paypal_webhook_events enable row level security;
alter table public.ai_credit_product_audit enable row level security;

grant select, insert, update, delete
on public.ai_credit_products,
   public.ai_credit_accounts,
   public.ai_credit_ledger,
   public.ai_credit_orders,
   public.paypal_webhook_events,
   public.ai_credit_product_audit
to service_role;

revoke all
on public.ai_credit_products,
   public.ai_credit_accounts,
   public.ai_credit_ledger,
   public.ai_credit_orders,
   public.paypal_webhook_events,
   public.ai_credit_product_audit
from anon, authenticated;

create or replace function public.ai_credit_mutate_balance(
  p_user_id uuid,
  p_license_id uuid,
  p_activation_id uuid,
  p_credit_source text,
  p_kind text,
  p_amount integer,
  p_idempotency_key text,
  p_reason text,
  p_request_id text default null,
  p_paypal_order_id text default null,
  p_paypal_capture_id text default null,
  p_sku text default null
)
returns table (
  balance integer,
  applied boolean,
  ledger_id uuid
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_current_balance integer;
  v_next_balance integer;
  v_existing_id uuid;
  v_new_id uuid;
begin
  if p_amount = 0 then
    raise exception 'AI credit amount must not be zero.';
  end if;

  if p_credit_source not in ('starter', 'trial', 'topup', 'admin_grant', 'refund', 'purchase_adjustment') then
    raise exception 'Invalid AI credit source.';
  end if;

  if p_kind not in ('grant', 'debit', 'refund', 'purchase', 'adjustment') then
    raise exception 'Invalid AI credit ledger kind.';
  end if;

  insert into public.ai_credit_accounts (user_id, license_id, balance_cached)
  values (p_user_id, p_license_id, 0)
  on conflict (user_id, license_id) do nothing;

  select balance_cached
    into v_current_balance
  from public.ai_credit_accounts
  where user_id = p_user_id
    and license_id = p_license_id
  for update;

  if p_idempotency_key is not null then
    select id
      into v_existing_id
    from public.ai_credit_ledger
    where license_id = p_license_id
      and idempotency_key = p_idempotency_key
    limit 1;

    if v_existing_id is not null then
      return query select v_current_balance, false, v_existing_id;
      return;
    end if;
  end if;

  v_next_balance := v_current_balance + p_amount;
  if v_next_balance < 0 then
    raise exception 'AI credit balance cannot be negative.';
  end if;

  insert into public.ai_credit_ledger (
    user_id,
    license_id,
    activation_id,
    credit_source,
    kind,
    amount,
    request_id,
    idempotency_key,
    reason,
    balance_after,
    paypal_order_id,
    paypal_capture_id,
    sku
  )
  values (
    p_user_id,
    p_license_id,
    p_activation_id,
    p_credit_source,
    p_kind,
    p_amount,
    p_request_id,
    p_idempotency_key,
    p_reason,
    v_next_balance,
    p_paypal_order_id,
    p_paypal_capture_id,
    p_sku
  )
  returning id into v_new_id;

  update public.ai_credit_accounts
  set balance_cached = v_next_balance,
      updated_at = now()
  where user_id = p_user_id
    and license_id = p_license_id;

  return query select v_next_balance, true, v_new_id;
end;
$$;

revoke all on function public.ai_credit_mutate_balance(
  uuid, uuid, uuid, text, text, integer, text, text, text, text, text, text
) from public, anon, authenticated;

grant execute on function public.ai_credit_mutate_balance(
  uuid, uuid, uuid, text, text, integer, text, text, text, text, text, text
) to service_role;

revoke all on function public.log_ai_credit_product_audit() from public, anon, authenticated;
grant execute on function public.log_ai_credit_product_audit() to service_role;

insert into public.ai_credit_products (
  sku,
  label,
  description,
  credits,
  price_cents,
  currency,
  paypal_item_name,
  active,
  sort_order,
  metadata_json
)
values
  (
    'ai_reviews_small',
    'Small AI Review pack',
    'Inactive placeholder pack for managed AI Reviews.',
    200,
    1,
    'USD',
    'grpsignal AI Reviews - Small',
    false,
    10,
    jsonb_build_object('seededInactive', true)
  ),
  (
    'ai_reviews_medium',
    'Medium AI Review pack',
    'Inactive placeholder pack for managed AI Reviews.',
    600,
    1,
    'USD',
    'grpsignal AI Reviews - Medium',
    false,
    20,
    jsonb_build_object('seededInactive', true)
  ),
  (
    'ai_reviews_large',
    'Large AI Review pack',
    'Inactive placeholder pack for managed AI Reviews.',
    1500,
    1,
    'USD',
    'grpsignal AI Reviews - Large',
    false,
    30,
    jsonb_build_object('seededInactive', true)
  )
on conflict (sku) do nothing;
