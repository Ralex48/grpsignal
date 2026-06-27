alter table public.subscriptions
  add column if not exists provider_order_id text;

create unique index if not exists subscriptions_provider_order_unique
  on public.subscriptions (provider, provider_order_id)
  where provider_order_id is not null;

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

drop trigger if exists payment_orders_set_updated_at on public.payment_orders;
create trigger payment_orders_set_updated_at
before update on public.payment_orders
for each row execute function public.set_updated_at();

alter table public.payment_events
  add column if not exists provider_event_id text,
  add column if not exists provider_subscription_id text,
  add column if not exists provider_order_id text;

update public.payment_events
set provider_event_id = event_id
where provider_event_id is null;

alter table public.payment_events
  alter column provider_event_id set not null;

create unique index if not exists payment_events_provider_event_unique
  on public.payment_events (provider, provider_event_id);

alter table public.payment_orders enable row level security;

grant select, insert, update, delete on public.payment_orders to service_role;
grant select on public.payment_orders to authenticated;

drop policy if exists payment_orders_select_own on public.payment_orders;
create policy payment_orders_select_own
on public.payment_orders
for select
to authenticated
using (user_id = auth.uid());
