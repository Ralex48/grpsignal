"use strict";

const assert = require("assert");
const { createCoreBridge } = require("../core-bridge");

function runId() {
  return `${Date.now().toString(36)}_${process.pid}`;
}

function telegramAlert(params) {
  return {
    dedupe_key: params.dedupeKey,
    alert_id: `telegram_relay:${params.dedupeKey}`,
    channel: "telegram_relay",
    created_at: params.createdAt,
    match: {
      identity: params.messageId,
      monitor_hash: "#@tbilisi_real_estate",
      group_title: "Tbilisi Real Estate",
      text: "Looking to buy apartment today",
      matched_keyword: "buy",
      payload: {
        message_id: params.messageId,
      },
    },
  };
}

async function assertPersistedObservation(observationId) {
  if (!process.env.SIGNAL_DATABASE_URL) return;
  require("ts-node/register/transpile-only");
  const { createPool } = require("../../packages/db/src");
  const pool = createPool();
  try {
    const result = await pool.query(
      "SELECT COUNT(*)::int AS count FROM observations WHERE observation_id = $1",
      [observationId]
    );
    assert.strictEqual(
      Number(result.rows[0]?.count || 0),
      1,
      `Postgres must persist bridge observation ${observationId}`
    );
  } finally {
    await pool.end();
  }
}

async function main() {
  const id = runId();
  const bridge = createCoreBridge();
  try {
    assert.strictEqual(bridge.enabled, true, bridge.snapshot().error || "core bridge must be enabled");
    assert.strictEqual(
      bridge.snapshot().repository_mode,
      process.env.SIGNAL_DATABASE_URL ? "postgres" : "memory"
    );

    const telegramKey = `telegram:selftest:${id}:1001`;
    const telegram = await bridge.ingestLegacyAlert(telegramAlert({
      dedupeKey: telegramKey,
      messageId: `mid.selftest.${id}.1001`,
      createdAt: "2026-06-07T10:00:00.000Z",
    }));
    assert.strictEqual(telegram.platform, "telegram");
    assert.strictEqual(telegram.group_id, "grp_tbilisi_real_estate");
    assert.strictEqual(telegram.rejected.length, 0);
    assert.strictEqual(telegram.envelopes_created, 1);
    assert.strictEqual(telegram.delivery_tasks_inserted, 3);
    await assertPersistedObservation(telegram.observation_id);

    const duplicate = await bridge.ingestLegacyAlert(telegramAlert({
      dedupeKey: telegramKey,
      messageId: `mid.selftest.${id}.1001`,
      createdAt: "2026-06-07T10:02:00.000Z",
    }));
    assert.strictEqual(duplicate.platform, "telegram");
    assert.strictEqual(duplicate.envelopes_created, 0);
    assert.strictEqual(duplicate.delivery_tasks_inserted, 0);
    assert.strictEqual(duplicate.duplicate, true);

    const shiftedIdentityDuplicate = await bridge.ingestLegacyAlert(telegramAlert({
      dedupeKey: telegramKey,
      messageId: `mid.selftest.${id}.1001.shifted`,
      createdAt: "2026-06-07T10:03:00.000Z",
    }));
    assert.strictEqual(shiftedIdentityDuplicate.platform, "telegram");
    assert.strictEqual(shiftedIdentityDuplicate.envelopes_created, 0);
    assert.strictEqual(shiftedIdentityDuplicate.delivery_tasks_inserted, 0);
    assert.strictEqual(shiftedIdentityDuplicate.duplicate, true);

    const parallelKey = `telegram:selftest:${id}:parallel`;
    const [parallelFirst, parallelSecond] = await Promise.all([
      bridge.ingestLegacyAlert(telegramAlert({
        dedupeKey: parallelKey,
        messageId: `mid.selftest.${id}.parallel`,
        createdAt: "2026-06-07T10:04:00.000Z",
      })),
      bridge.ingestLegacyAlert(telegramAlert({
        dedupeKey: parallelKey,
        messageId: `mid.selftest.${id}.parallel.shifted`,
        createdAt: "2026-06-07T10:04:00.000Z",
      })),
    ]);
    assert.strictEqual(
      [parallelFirst, parallelSecond].filter((result) => result.duplicate).length,
      1,
      "parallel duplicate calls must produce exactly one duplicate response"
    );
    assert.strictEqual(parallelFirst.envelopes_created + parallelSecond.envelopes_created, 1);
    assert.strictEqual(parallelFirst.delivery_tasks_inserted + parallelSecond.delivery_tasks_inserted, 3);
    const parallelWinner = [parallelFirst, parallelSecond].find((result) => !result.duplicate);
    await assertPersistedObservation(parallelWinner.observation_id);

    const snapshot = bridge.snapshot();
    assert.strictEqual(snapshot.observations, 2);
    assert.strictEqual(snapshot.alert_envelopes, 2);
    assert.strictEqual(snapshot.delivery_tasks, 6);
    assert.strictEqual(snapshot.legacy_dedupe_keys, 2);
    assert.strictEqual(snapshot.legacy_dedupe_in_flight, 0);
    console.log("relay core bridge selftest PASS");
  } finally {
    await bridge.close?.();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
