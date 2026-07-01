#!/usr/bin/env node

/*
 * Black-box smoke tests for report-doctor.js.
 *
 * These tests create tiny synthetic reports in a temp directory and execute the
 * CLI exactly as a tester would. No live extension state, relay, or downloaded
 * reports are touched.
 */

const assert = require("assert").strict;
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const DOCTOR = path.join(__dirname, "report-doctor.js");

function baseReport(overrides = {}) {
  return {
    generated_at: "2026-05-24T12:05:30.517Z",
    report_type: "groupalert_telegram_monitor_report",
    summary: {
      monitors: 1,
      statuses: { green: 1, yellow: 0, red: 0, silent: 0, wrong_chat: 0 },
      raw_messages_recorded: 2,
      audit_expected_alerts: 1,
      matches_recorded: 1,
      audit_pending_alerts: 0,
      audit_missing_alerts: 0,
      audit_alerts_without_raw: 0,
      audit_classifier_mismatches: 0,
      audit_keyword_mismatches: 0,
      storage_error_count: 0,
      monitor_transport_failures: 0,
      longest_gap_ms: 1000,
      open_gaps: 0,
      delivery_outbox_total: 2,
      delivery_delivered: 2,
      delivery_failed: 0,
      delivery_queued: 0,
      delivery_sending: 0,
      delivery_dropped: 0,
    },
    relay: {
      enabled: true,
      base_url: "http://127.0.0.1:8787",
      last_error: null,
      last_delivery_at: "2026-05-24T12:03:46.756Z",
    },
    monitors: [{
      group_title: "Tiny Test",
      monitor_hash: "#tiny",
      status: "green",
      trusted_percent: "100%",
      monitor_version: "v56-wake-burst-guard",
      raw_message_count: 2,
      expected_match_count: 1,
      longest_gap_ms: 1000,
      recovery_count: 0,
      transport_failure_count: 0,
    }],
    raw_messages: [],
    delivery_outbox: [
      { channel: "browser_notification", status: "delivered" },
      { channel: "telegram_relay", status: "delivered" },
    ],
    events: [
      {
        type: "delivery_result",
        status: "delivered",
        observed_at: "2026-05-24T12:00:03.000Z",
        group_title: "Tiny Test",
        channel: "telegram_relay",
        status_reason: "relay_delivered",
      },
      {
        type: "match",
        status: "green",
        observed_at: "2026-05-24T12:00:02.000Z",
        group_title: "Tiny Test",
        match: { matched_keyword: "price", identity: "telegram:#tiny:1" },
      },
      {
        type: "status",
        observed_at: "2026-05-24T11:59:59.000Z",
        group_title: "Tiny Test",
        from_status: "yellow",
        to_status: "green",
      },
    ],
    ...overrides,
  };
}

function writeReport(dir, name, report) {
  const filePath = path.join(dir, name);
  fs.writeFileSync(filePath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  return filePath;
}

function runDoctor(args) {
  const result = spawnSync(process.execPath, [DOCTOR, ...args], {
    encoding: "utf8",
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

function parseJsonRun(args) {
  const result = runDoctor([...args, "--json"]);
  let json = null;
  try {
    json = JSON.parse(result.stdout);
  } catch (error) {
    error.message = `${error.message}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`;
    throw error;
  }
  return { ...result, json };
}

function assertHasFailure(result, failure) {
  assert.ok(
    result.json.failures.includes(failure),
    `expected failure ${failure}, got ${JSON.stringify(result.json.failures)}`
  );
}

function main() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "groupalert-report-doctor-test-"));

  try {
    const cleanPath = writeReport(tempDir, "clean.json", baseReport());
    const clean = parseJsonRun([cleanPath]);
    assert.equal(clean.status, 0);
    assert.equal(clean.json.verdict, "PASS");
    assert.deepEqual(clean.json.failures, []);
    assert.deepEqual(clean.json.warnings, []);

    const archivedPath = writeReport(tempDir, "archived.json", baseReport({
      summary: {
        ...baseReport().summary,
        delivery_outbox_total: 3,
        delivery_outbox_retained: 2,
        delivery_archived: 1,
        delivery_delivered: 3,
      },
      delivery_archive: { total: 1, delivered: 1, failed: 0, dropped: 0 },
    }));
    const archived = parseJsonRun([archivedPath]);
    assert.equal(archived.status, 0);
    assert.equal(archived.json.verdict, "PASS");
    assert.equal(archived.json.summary.delivery_total, 3);
    assert.equal(archived.json.summary.delivery_retained, 2);
    assert.equal(archived.json.summary.delivery_archived, 1);

    const windowed = parseJsonRun([
      cleanPath,
      "--since",
      "2026-05-24T12:00:00Z",
      "--until",
      "2026-05-24T12:00:10Z",
    ]);
    assert.equal(windowed.status, 0);
    assert.equal(windowed.json.verdict, "PASS");
    assert.equal(windowed.json.window.events, 2);
    assert.equal(windowed.json.window.matches, 1);
    assert.equal(windowed.json.window.delivery_delivered, 1);
    assert.equal(windowed.json.window.delivery_failed, 0);

    const badPath = writeReport(tempDir, "bad.json", baseReport({
      summary: {
        ...baseReport().summary,
        delivery_delivered: 1,
        delivery_failed: 1,
      },
      delivery_outbox: [
        { channel: "browser_notification", status: "delivered" },
        { channel: "telegram_relay", status: "failed", error: "Bad Request" },
      ],
      raw_messages: [{ text: "bad preview \uD83D" }],
      relay: {
        ...baseReport().relay,
        last_error: "Bad Request: strings must be encoded in UTF-8",
      },
    }));
    const bad = parseJsonRun([badPath]);
    assert.equal(bad.status, 1);
    assert.equal(bad.json.verdict, "FAIL");
    assertHasFailure(bad, "delivery_failed");
    assertHasFailure(bad, "invalid_unicode");
    assert.ok(bad.json.warnings.includes("relay_last_error_present"));

    const malformedPath = path.join(tempDir, "malformed.json");
    fs.writeFileSync(malformedPath, "{\"summary\":", "utf8");
    const malformed = runDoctor([malformedPath]);
    assert.equal(malformed.status, 2);
    assert.match(malformed.stderr, /report-doctor:/);

    const invalidWindow = runDoctor([
      cleanPath,
      "--since",
      "2026-05-24T12:00:10Z",
      "--until",
      "2026-05-24T12:00:00Z",
    ]);
    assert.equal(invalidWindow.status, 2);
    assert.match(invalidWindow.stderr, /--since must be before --until/);

    console.log("report-doctor selftest: PASS");
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main();
