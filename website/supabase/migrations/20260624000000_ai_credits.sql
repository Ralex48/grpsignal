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
