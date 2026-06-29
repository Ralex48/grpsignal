create extension if not exists pgcrypto;

create table if not exists public.signal_bot_installs (
  install_id text primary key,
  device_id uuid not null default gen_random_uuid(),
  session_token_hash text not null,
  ip_hash text,
  user_agent_hash text,
  relay_client text not null default 'telegram_extension',
  metadata jsonb not null default '{}'::jsonb,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  constraint signal_bot_installs_install_id_check
    check (install_id ~ '^ins_[A-Za-z0-9_-]{16,}$')
);

create index if not exists signal_bot_installs_ip_created_idx
  on public.signal_bot_installs (ip_hash, created_at desc);

create table if not exists public.signal_bot_pairing_codes (
  code_hash text primary key,
  install_id text not null references public.signal_bot_installs(install_id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  telegram_chat_id_tail text,
  constraint signal_bot_pairing_codes_expiry_check
    check (expires_at > created_at)
);

create index if not exists signal_bot_pairing_codes_install_idx
  on public.signal_bot_pairing_codes (install_id, created_at desc);

create index if not exists signal_bot_pairing_codes_expires_idx
  on public.signal_bot_pairing_codes (expires_at)
  where used_at is null;

create table if not exists public.signal_bot_connections (
  install_id text primary key references public.signal_bot_installs(install_id) on delete cascade,
  telegram_chat_id text not null,
  telegram_chat_id_hash text not null,
  telegram_user_id text,
  telegram_username text,
  status text not null default 'connected',
  connected_at timestamptz not null default now(),
  disconnected_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint signal_bot_connections_status_check
    check (status in ('connected', 'disconnected'))
);

create index if not exists signal_bot_connections_chat_hash_idx
  on public.signal_bot_connections (telegram_chat_id_hash);

create table if not exists public.signal_bot_delivery_log (
  id uuid primary key default gen_random_uuid(),
  install_id text not null references public.signal_bot_installs(install_id) on delete cascade,
  dedupe_key_hash text not null,
  status text not null,
  telegram_message_id text,
  error_code text,
  created_at timestamptz not null default now(),
  delivered_at timestamptz,
  constraint signal_bot_delivery_log_status_check
    check (status in ('sending', 'delivered', 'failed', 'duplicate', 'rate_limited'))
);

create unique index if not exists signal_bot_delivery_log_install_dedupe_idx
  on public.signal_bot_delivery_log (install_id, dedupe_key_hash);

create index if not exists signal_bot_delivery_log_install_created_idx
  on public.signal_bot_delivery_log (install_id, created_at desc);

alter table public.signal_bot_installs enable row level security;
alter table public.signal_bot_pairing_codes enable row level security;
alter table public.signal_bot_connections enable row level security;
alter table public.signal_bot_delivery_log enable row level security;

revoke all on public.signal_bot_installs,
   public.signal_bot_pairing_codes,
   public.signal_bot_connections,
   public.signal_bot_delivery_log
from anon, authenticated;

grant select, insert, update, delete
on public.signal_bot_installs,
   public.signal_bot_pairing_codes,
   public.signal_bot_connections,
   public.signal_bot_delivery_log
to service_role;
