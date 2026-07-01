import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

function read(path) {
  return readFileSync(resolve(root, path), "utf8");
}

function assertIncludes(name, text, needle) {
  if (!text.includes(needle)) throw new Error(`${name}: missing ${needle}`);
}

function assertNotIncludes(name, text, needle) {
  if (text.includes(needle)) throw new Error(`${name}: unexpectedly includes ${needle}`);
}

function assertMatch(name, text, pattern) {
  if (!pattern.test(text)) throw new Error(`${name}: missing pattern ${pattern}`);
}

function assertNotMatch(name, text, pattern) {
  if (pattern.test(text)) throw new Error(`${name}: unexpectedly matched ${pattern}`);
}

const baseMigration = read("migrations/20260630114959_signal_bot_delivery_tasks.sql");
const workerMigration = read("migrations/20260630125134_signal_bot_worker_contract.sql");
const migration = `${baseMigration}\n${workerMigration}`;
const normalizedWorkerMigration = workerMigration.toLowerCase();

for (const field of [
  "id uuid primary key default gen_random_uuid()",
  "install_id text not null",
  "dedupe_key_hash text not null",
  "target_type text not null",
  "target_id text not null",
  "payload_json jsonb not null",
  "status text not null",
  "locked_by text",
  "locked_until timestamptz",
  "attempt_count integer not null default 0",
  "add column if not exists max_attempts integer not null default 5",
  "next_attempt_at timestamptz not null default now()",
  "last_error text",
  "add column if not exists dead_letter_reason text",
  "telegram_message_id text",
  "created_at timestamptz not null default now()",
  "updated_at timestamptz not null default now()",
  "delivered_at timestamptz",
  "dead_lettered_at timestamptz",
]) {
  assertIncludes("migration", migration, field);
}

assertNotMatch("migration", migration, /\bdedupe_key\s+text\b/);
assertNotIncludes("migration", migration, "raw_dedupe");
assertIncludes("migration", migration, "check (dedupe_key_hash ~ '^[a-f0-9]{64}$')");
assertIncludes("migration", migration, "check (target_id = install_id)");
assertIncludes("worker-migration", workerMigration, "set target_type = 'telegram_bot'");
assertIncludes("worker-migration", workerMigration, "alter column target_type set default 'telegram_bot'");
assertIncludes("worker-migration", workerMigration, "check (target_type in ('telegram_bot'))");
assertIncludes("worker-migration", workerMigration, "check (max_attempts between 1 and 25)");
assertIncludes("migration", migration, "on public.signal_bot_delivery_tasks (install_id, dedupe_key_hash)");
assertIncludes("migration", migration, "on public.signal_bot_delivery_tasks (status, next_attempt_at, created_at)");
assertIncludes("migration", migration, "on public.signal_bot_delivery_tasks (locked_until)");
assertIncludes("migration", migration, "status in ('queued', 'leased', 'delivered', 'retryable', 'dead_lettered', 'cancelled')");

assertIncludes("worker-migration", workerMigration, "create or replace function public.claim_signal_bot_delivery_tasks");
assertIncludes("worker-migration", workerMigration, "worker_id text");
assertIncludes("worker-migration", workerMigration, "batch_size integer default 5");
assertIncludes("worker-migration", workerMigration, "lease_seconds integer default 60");
assertIncludes("worker-migration", normalizedWorkerMigration, "for update skip locked");
assertIncludes("worker-migration", workerMigration, "where target_type = 'telegram_bot'");
assertIncludes("worker-migration", workerMigration, "and status in ('queued', 'retryable')");
assertIncludes("worker-migration", workerMigration, "and (next_attempt_at is null or next_attempt_at <= now())");
assertIncludes("worker-migration", workerMigration, "and (locked_until is null or locked_until <= now())");
assertIncludes("worker-migration", workerMigration, "limit greatest(1, least(coalesce(batch_size, 5), 25))");
assertIncludes("worker-migration", workerMigration, "locked_by = left(coalesce(nullif(worker_id, ''), 'signal-relay-worker'), 120)");
assertIncludes("worker-migration", workerMigration, "make_interval(secs => greatest(30, least(coalesce(lease_seconds, 60), 300)))");
assertNotIncludes("worker-migration", workerMigration, "attempt_count = task.attempt_count + 1");
assertNotIncludes("worker-migration", workerMigration, "set status = 'leased'");
assertNotIncludes("worker-migration", workerMigration, "status = 'leased',");

assertIncludes("migration", migration, "alter table public.signal_bot_delivery_tasks enable row level security");
assertIncludes("migration", migration, "revoke all on public.signal_bot_delivery_tasks from anon, authenticated");
assertIncludes("migration", migration, "grant select, insert, update, delete on public.signal_bot_delivery_tasks to service_role");
assertIncludes("migration", migration, "revoke all on function public.claim_signal_bot_delivery_tasks(text, integer, integer)");
assertIncludes("migration", migration, "from public, anon, authenticated");
assertIncludes("migration", migration, "grant execute on function public.claim_signal_bot_delivery_tasks(text, integer, integer)");
assertIncludes("migration", migration, "to service_role");

for (const secretPattern of [
  /service[_-]?role[_-]?key\s*=/i,
  /telegram[_-]?bot[_-]?token\s*=/i,
  /paypal[_-]?client[_-]?secret\s*=/i,
  /paypal[_-]?webhook[_-]?id\s*=/i,
  /sk_live_[A-Za-z0-9]+/,
  /whsec_[A-Za-z0-9]+/,
]) {
  assertNotMatch("migration", migration, secretPattern);
}

console.log("Signal relay queue migration static checks passed.");
