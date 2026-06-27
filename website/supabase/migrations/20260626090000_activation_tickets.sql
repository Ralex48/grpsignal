alter table public.license_activations
  add column if not exists device_name text;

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

alter table public.activation_tickets enable row level security;

revoke all on public.activation_tickets from anon, authenticated;
grant select, insert, update, delete on public.activation_tickets to service_role;
