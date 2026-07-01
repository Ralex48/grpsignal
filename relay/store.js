"use strict";

// Optional file-backed persistence for relay state. Enabled only when
// GROUPALERT_RELAY_STATE_FILE is set, so dev/tests stay purely in-memory.
// Production sets the path so sessions, Telegram connections, the chat trial
// ledger, and subscriptions survive a relay restart.

const fs = require("fs");

const STATE_FILE = String(process.env.GROUPALERT_RELAY_STATE_FILE || "").trim();
const SAVE_DEBOUNCE_MS = 250;

let saveTimer = null;
let pendingSnapshot = null;

function loadStore() {
  if (!STATE_FILE) return null;
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
  } catch (_error) {
    return null;
  }
}

function writeSnapshot() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  const snapshotFn = pendingSnapshot;
  pendingSnapshot = null;
  if (!snapshotFn || !STATE_FILE) return;
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(snapshotFn()));
  } catch (_error) {
    // Losing a write is safer than crashing the relay; the next change retries.
  }
}

function saveStore(snapshotFn) {
  if (!STATE_FILE) return;
  pendingSnapshot = snapshotFn;
  if (!saveTimer) saveTimer = setTimeout(writeSnapshot, SAVE_DEBOUNCE_MS);
}

if (STATE_FILE) {
  // Flush any pending write before the process goes away so a restart doesn't
  // lose the last change (debounced writes would otherwise be dropped on kill).
  const shutdown = () => {
    writeSnapshot();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  process.on("exit", writeSnapshot);
}

module.exports = {
  storeEnabled: Boolean(STATE_FILE),
  loadStore,
  saveStore,
};
