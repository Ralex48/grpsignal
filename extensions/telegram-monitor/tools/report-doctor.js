#!/usr/bin/env node

/*
 * GroupSignal report doctor.
 *
 * Reads an exported GroupSignal Telegram monitor report and prints a compact verdict:
 * monitor health, audit coverage, delivery status, gaps, relay state, and
 * malformed-Unicode checks. It intentionally has no npm dependencies so it can
 * be run during live tests without setup.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const DEFAULT_REPORT_GLOB_DIR = path.join(os.homedir(), "Downloads");
const REPORT_PREFIX = "groupalert-report-";
const REPORT_SUFFIX = ".json";
const DEFAULT_GAP_WARN_MS = 60_000;

function usage() {
  return [
    "Usage:",
    "  node extensions/telegram-monitor/tools/report-doctor.js [report.json] [options]",
    "",
    "When report.json is omitted, the newest ~/Downloads/groupalert-report-*.json is used.",
    "",
    "Options:",
    "  --since ISO_OR_LOCAL        summarize events at/after this time",
    "  --until ISO_OR_LOCAL        summarize events before/at this time",
    "  --gap-warn-ms N             warn when longest gap exceeds N, default 60000",
    "  --json                      print machine-readable JSON",
    "  --help",
    "",
    "Time examples:",
    "  --since 2026-05-24T11:19:00Z",
    "  --since '2026-05-24 15:19:00+04:00'",
  ].join("\n");
}

function parseArgs(argv) {
  const options = {
    reportPath: null,
    sinceMs: null,
    untilMs: null,
    gapWarnMs: DEFAULT_GAP_WARN_MS,
    json: false,
  };

  for (let index = 2; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      console.log(usage());
      process.exit(0);
    }
    if (arg === "--json") {
      options.json = true;
      continue;
    }

    if (arg.startsWith("--")) {
      const [rawName, inlineValue] = arg.slice(2).split("=");
      const value = inlineValue ?? argv[index + 1];
      if (inlineValue == null) index += 1;
      if (value == null || value.startsWith("--")) {
        throw new Error(`Missing value for --${rawName}`);
      }

      if (rawName === "since") options.sinceMs = parseTimeArg(value, "--since");
      else if (rawName === "until") options.untilMs = parseTimeArg(value, "--until");
      else if (rawName === "gap-warn-ms") {
        const number = Number(value);
        if (!Number.isFinite(number) || number < 0) throw new Error("--gap-warn-ms must be >= 0");
        options.gapWarnMs = number;
      } else {
        throw new Error(`Unknown option: --${rawName}`);
      }
      continue;
    }

    if (options.reportPath) throw new Error(`Unexpected argument: ${arg}`);
    options.reportPath = arg;
  }

  if (options.sinceMs != null && options.untilMs != null && options.sinceMs > options.untilMs) {
    throw new Error("--since must be before --until");
  }

  return options;
}

function parseTimeArg(value, flagName) {
  const text = String(value || "").trim();
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(text)
    ? text.replace(" ", "T")
    : text;
  const ms = Date.parse(normalized);
  if (Number.isNaN(ms)) throw new Error(`Invalid ${flagName} time: ${value}`);
  return ms;
}

function newestReportPath() {
  const files = fs.readdirSync(DEFAULT_REPORT_GLOB_DIR)
    .filter((name) => name.startsWith(REPORT_PREFIX) && name.endsWith(REPORT_SUFFIX))
    .map((name) => {
      const fullPath = path.join(DEFAULT_REPORT_GLOB_DIR, name);
      return { fullPath, mtimeMs: fs.statSync(fullPath).mtimeMs };
    })
    .sort((left, right) => right.mtimeMs - left.mtimeMs);

  if (!files.length) {
    throw new Error(`No ${REPORT_PREFIX}*${REPORT_SUFFIX} files found in ${DEFAULT_REPORT_GLOB_DIR}`);
  }
  return files[0].fullPath;
}

function readReport(reportPath) {
  const raw = fs.readFileSync(reportPath, "utf8");
  let report;
  try {
    report = JSON.parse(raw);
  } catch (error) {
    error.rawLength = raw.length;
    throw error;
  }
  return { raw, report };
}

function hasLoneSurrogate(text) {
  return /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);
}

function findLoneSurrogates(value, pathLabel = "$", examples = []) {
  if (typeof value === "string") {
    if (hasLoneSurrogate(value)) {
      examples.push({
        path: pathLabel,
        tail: value.slice(Math.max(0, value.length - 80)),
      });
    }
    return examples;
  }

  if (Array.isArray(value)) {
    value.forEach((item, index) => findLoneSurrogates(item, `${pathLabel}[${index}]`, examples));
    return examples;
  }

  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      findLoneSurrogates(item, `${pathLabel}.${key}`, examples);
    }
  }
  return examples;
}

function countBy(items, keyFn) {
  const counts = {};
  for (const item of items || []) {
    const key = keyFn(item);
    counts[key] = (counts[key] || 0) + 1;
  }
  return counts;
}

function asNumber(value) {
  const number = Number(value || 0);
  return Number.isFinite(number) ? number : 0;
}

function formatDuration(ms) {
  if (!Number.isFinite(ms)) return "unknown";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

function localTime(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString("en-GB", {
    timeZone: "Asia/Tbilisi",
    hour12: false,
  });
}

function eventTimeMs(event = {}) {
  const ms = Date.parse(event.observed_at || event.started_at || event.ended_at || "");
  return Number.isNaN(ms) ? null : ms;
}

function summarizeWindow(report, options) {
  const hasWindow = options.sinceMs != null || options.untilMs != null;
  if (!hasWindow) return null;

  const since = options.sinceMs ?? -Infinity;
  const until = options.untilMs ?? Infinity;
  const events = (report.events || []).filter((event) => {
    const ms = eventTimeMs(event);
    return ms != null && ms >= since && ms <= until;
  });

  return {
    since: options.sinceMs ? new Date(options.sinceMs).toISOString() : null,
    until: options.untilMs ? new Date(options.untilMs).toISOString() : null,
    events: events.length,
    event_types: countBy(events, (event) => event.type || "unknown"),
    statuses: countBy(events.filter((event) => event.type === "status"), (event) => (
      `${event.from_status || "new"}->${event.to_status || event.status || "unknown"}`
    )),
    gaps_started: events.filter((event) => event.type === "gap_start").length,
    gaps_ended: events.filter((event) => event.type === "gap_end").length,
    matches: events.filter((event) => event.type === "match").length,
    delivery_failed: events.filter((event) => (
      event.type === "delivery_result" && event.status === "failed"
    )).length,
    delivery_delivered: events.filter((event) => (
      event.type === "delivery_result" && event.status === "delivered"
    )).length,
    recent: events.slice(0, 12).map((event) => ({
      local_time: localTime(event.observed_at),
      type: event.type,
      status: event.status,
      reason: event.status_reason,
      group: event.group_title || event.monitor_hash || null,
      channel: event.channel || null,
      alert_id: event.alert_id || null,
      match_keyword: event.match?.matched_keyword || event.match?.keyword || null,
      match_message_id: event.match?.payload?.message_id || event.match?.identity || null,
    })),
  };
}

function analyze(report, raw, reportPath, options) {
  const summary = report.summary || {};
  const audit = report.audit || {};
  const relay = report.relay || {};
  const monitors = report.monitors || [];
  const deliveryOutbox = report.delivery_outbox || [];
  const loneSurrogates = findLoneSurrogates(report);
  const failures = [];
  const warnings = [];

  const statuses = summary.statuses || countBy(monitors, (monitor) => monitor.status || "unknown");
  const expected = asNumber(summary.audit_expected_alerts ?? audit.expected_alerts);
  const actual = asNumber(summary.matches_recorded ?? audit.actual_alerts);
  const pending = asNumber(summary.audit_pending_alerts ?? audit.pending_alerts_count);
  const misses = asNumber(summary.audit_missing_alerts ?? audit.missing_alerts_count);
  const deliveryFailed = asNumber(summary.delivery_failed);
  const deliveryQueued = asNumber(summary.delivery_queued);
  const deliverySending = asNumber(summary.delivery_sending);
  const deliveryDropped = asNumber(summary.delivery_dropped);
  const deliveryArchived = asNumber(summary.delivery_archived);
  const deliveryRetained = asNumber(summary.delivery_outbox_retained ?? deliveryOutbox.length);
  const storageErrors = asNumber(summary.storage_error_count);
  const transportFailures = asNumber(summary.monitor_transport_failures);
  const openGaps = asNumber(summary.open_gaps);
  const longestGapMs = asNumber(summary.longest_gap_ms);
  const classifierMismatches = asNumber(summary.audit_classifier_mismatches);
  const keywordMismatches = asNumber(summary.audit_keyword_mismatches);
  const alertsWithoutRaw = asNumber(summary.audit_alerts_without_raw);

  if (statuses.green !== summary.monitors) failures.push("not_all_monitors_green");
  if (misses > 0) failures.push("audit_misses");
  if (pending > 0) failures.push("audit_pending");
  if (expected !== actual) failures.push("expected_actual_mismatch");
  if (alertsWithoutRaw > 0) failures.push("alerts_without_raw");
  if (classifierMismatches > 0) failures.push("classifier_mismatches");
  if (keywordMismatches > 0) failures.push("keyword_mismatches");
  if (deliveryFailed > 0) failures.push("delivery_failed");
  if (deliveryDropped > 0) failures.push("delivery_dropped");
  if (storageErrors > 0) failures.push("storage_errors");
  if (transportFailures > 0) failures.push("transport_failures");
  if (loneSurrogates.length > 0) failures.push("invalid_unicode");

  if (deliveryQueued > 0 || deliverySending > 0) warnings.push("delivery_not_settled");
  if (openGaps > 0) warnings.push("open_gaps");
  if (longestGapMs > options.gapWarnMs) warnings.push("long_gap");
  if (relay.enabled && relay.last_error) warnings.push("relay_last_error_present");
  if (!raw.endsWith("\n")) warnings.push("report_missing_trailing_newline");

  const deliveryByStatus = countBy(deliveryOutbox, (entry) => `${entry.channel || "unknown"}:${entry.status || "unknown"}`);
  const monitorsCompact = monitors.map((monitor) => ({
    group_title: monitor.group_title,
    monitor_hash: monitor.monitor_hash,
    status: monitor.status,
    trusted_percent: monitor.trusted_percent,
    monitor_version: monitor.monitor_version,
    raw: monitor.raw_message_count,
    expected: monitor.expected_match_count,
    total_gap_ms: monitor.total_gap_ms || 0,
    longest_gap_ms: monitor.longest_gap_ms || 0,
    recovery_count: monitor.recovery_count || 0,
    transport_failure_count: monitor.transport_failure_count || 0,
    tail_status: monitor.tail_status || null,
  }));

  return {
    verdict: failures.length ? "FAIL" : warnings.length ? "WARN" : "PASS",
    report_path: reportPath,
    generated_at: report.generated_at || null,
    generated_local: localTime(report.generated_at),
    report_type: report.report_type || null,
    summary: {
      monitors: summary.monitors ?? monitors.length,
      statuses,
      raw_messages: summary.raw_messages_recorded ?? report.raw_messages?.length ?? 0,
      expected_alerts: expected,
      actual_matches: actual,
      pending_alerts: pending,
      missing_alerts: misses,
      alerts_without_raw: alertsWithoutRaw,
      covered_edit_revisions: summary.audit_covered_edit_revisions ?? audit.covered_edit_revisions_count ?? 0,
      untrusted_keyword_messages: summary.audit_untrusted_keyword_messages ?? audit.untrusted_keyword_messages_count ?? 0,
      classifier_mismatches: classifierMismatches,
      keyword_mismatches: keywordMismatches,
      storage_errors: storageErrors,
      transport_failures: transportFailures,
      longest_gap_ms: longestGapMs,
      longest_gap: formatDuration(longestGapMs),
      open_gaps: openGaps,
      delivery_total: summary.delivery_outbox_total ?? deliveryOutbox.length,
      delivery_retained: deliveryRetained,
      delivery_archived: deliveryArchived,
      delivery_delivered: summary.delivery_delivered ?? 0,
      delivery_failed: deliveryFailed,
      delivery_queued: deliveryQueued,
      delivery_sending: deliverySending,
      delivery_dropped: deliveryDropped,
    },
    relay: {
      enabled: Boolean(relay.enabled),
      base_url: relay.base_url || null,
      last_error: relay.last_error || null,
      last_error_at: relay.last_error_at || null,
      last_delivery_at: relay.last_delivery_at || null,
      last_delivery_local: localTime(relay.last_delivery_at),
    },
    monitors: monitorsCompact,
    delivery_by_status: deliveryByStatus,
    unicode: {
      lone_surrogate_strings: loneSurrogates.length,
      examples: loneSurrogates.slice(0, 5),
    },
    window: summarizeWindow(report, options),
    failures,
    warnings,
  };
}

function printText(result) {
  const lines = [];
  lines.push(`GroupSignal Report Doctor: ${result.verdict}`);
  lines.push(`Report: ${result.report_path}`);
  lines.push(`Generated: ${result.generated_at || "unknown"} (${result.generated_local || "local unknown"})`);
  lines.push("");
  lines.push("Summary:");
  lines.push(`  Monitors: ${result.summary.monitors} ${JSON.stringify(result.summary.statuses)}`);
  lines.push(`  Raw / expected / matches: ${result.summary.raw_messages} / ${result.summary.expected_alerts} / ${result.summary.actual_matches}`);
  lines.push(`  Pending / misses / rawless: ${result.summary.pending_alerts} / ${result.summary.missing_alerts} / ${result.summary.alerts_without_raw}`);
  lines.push(`  Delivery delivered/failed/queued/sending/dropped/archived: ${result.summary.delivery_delivered}/${result.summary.delivery_failed}/${result.summary.delivery_queued}/${result.summary.delivery_sending}/${result.summary.delivery_dropped}/${result.summary.delivery_archived}`);
  if (result.summary.delivery_archived) {
    lines.push(`  Delivery retained/total: ${result.summary.delivery_retained}/${result.summary.delivery_total}`);
  }
  lines.push(`  Transport / storage: ${result.summary.transport_failures} / ${result.summary.storage_errors}`);
  lines.push(`  Longest gap: ${result.summary.longest_gap} | open gaps: ${result.summary.open_gaps}`);
  lines.push(`  Unicode lone-surrogate strings: ${result.unicode.lone_surrogate_strings}`);
  lines.push("");
  lines.push("Relay:");
  lines.push(`  enabled=${result.relay.enabled} base=${result.relay.base_url || "-"} last_error=${result.relay.last_error || "-"}`);
  lines.push(`  last_delivery=${result.relay.last_delivery_at || "-"} (${result.relay.last_delivery_local || "-"})`);
  lines.push("");
  lines.push("Monitors:");
  for (const monitor of result.monitors) {
    lines.push(
      `  ${monitor.group_title || monitor.monitor_hash || "Telegram"} | ${monitor.status} | trusted ${monitor.trusted_percent || "?"} | raw ${monitor.raw || 0} | expected ${monitor.expected || 0} | gap ${formatDuration(monitor.longest_gap_ms || 0)} | recovery ${monitor.recovery_count || 0} | transport ${monitor.transport_failure_count || 0}`
    );
  }

  if (result.window) {
    lines.push("");
    lines.push("Window:");
    lines.push(`  since=${result.window.since || "-"} until=${result.window.until || "-"}`);
    lines.push(`  events=${result.window.events} matches=${result.window.matches} delivered=${result.window.delivery_delivered} failed=${result.window.delivery_failed} gaps=${result.window.gaps_started}/${result.window.gaps_ended}`);
    lines.push(`  event_types=${JSON.stringify(result.window.event_types)}`);
    if (result.window.recent.length) {
      lines.push("  recent:");
      for (const event of result.window.recent) {
        lines.push(`    ${event.local_time} | ${event.type} | ${event.status || "-"} | ${event.group || "-"} | ${event.channel || "-"} | ${event.reason || "-"}`);
      }
    }
  }

  if (result.failures.length || result.warnings.length) {
    lines.push("");
    if (result.failures.length) lines.push(`Failures: ${result.failures.join(", ")}`);
    if (result.warnings.length) lines.push(`Warnings: ${result.warnings.join(", ")}`);
  }

  console.log(lines.join("\n"));
}

function main() {
  const options = parseArgs(process.argv);
  const reportPath = options.reportPath || newestReportPath();
  const { raw, report } = readReport(reportPath);
  const result = analyze(report, raw, reportPath, options);
  if (options.json) console.log(JSON.stringify(result, null, 2));
  else printText(result);
  process.exitCode = result.failures.length ? 1 : 0;
}

try {
  main();
} catch (error) {
  console.error(`report-doctor: ${error.message || error}`);
  process.exit(2);
}
