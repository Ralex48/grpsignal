"use strict";

/**
 * Static guard for the relay Postgres migration. It catches accidental schema
 * drift before the legacy state-file relay is wired over to SQL.
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const MIGRATION = path.join(ROOT, "packages", "db", "migrations", "006_relay_product_state.sql");

function read(file) {
  return fs.readFileSync(file, "utf8");
}

function has(sql, pattern, label) {
  assert.match(sql, pattern, label);
}

const sql = read(MIGRATION);

for (const table of [
  "relay_installs",
  "relay_pairing_nonces",
  "relay_telegram_connections",
  "relay_chat_trials",
  "relay_subscriptions",
  "relay_deliveries",
  "relay_webhook_events",
  "relay_analytics_users",
  "relay_usage_daily",
]) {
  has(sql, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\b`, "i"), `${table} table exists`);
}

for (const required of [
  /session_token_hash TEXT NOT NULL/i,
  /nonce_hash TEXT PRIMARY KEY/i,
  /REFERENCES relay_installs\(install_id\) ON DELETE CASCADE/i,
  /status TEXT NOT NULL CHECK \(status IN \('connected', 'disconnected'\)\)/i,
  /trial_started_at TIMESTAMPTZ NOT NULL/i,
  /stripe_subscription_id TEXT/i,
  /CREATE UNIQUE INDEX IF NOT EXISTS idx_relay_deliveries_dedupe_install/i,
  /PRIMARY KEY \(provider, event_id\)/i,
  /report_token TEXT NOT NULL UNIQUE/i,
  /PRIMARY KEY \(user_id, day, platform, group_label, keyword\)/i,
]) {
  has(sql, required, `schema contains ${required}`);
}

for (const file of ["relay/server.js", "relay/billing.js", "relay/analytics.js"]) {
  has(read(path.join(ROOT, file)), /POSTGRES_MIGRATION_TARGET/, `${file} marks legacy state`);
}

console.log("relay-postgres-schema-selftest ok");
