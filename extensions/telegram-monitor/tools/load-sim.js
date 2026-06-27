#!/usr/bin/env node

/*
 * GroupSignal load simulator.
 *
 * This does not touch Telegram or Chrome. It models the two bottlenecks that
 * matter for the product decision:
 *
 * 1. Local scanner pressure: each user's browser handles its own monitored
 *    groups, raw audit writes, and match writes.
 * 2. Shared delivery pressure: matched alerts enter a backend/provider queue.
 *
 * The goal is not a perfect benchmark. It is a repeatable first capacity model
 * that can tell us whether "under 30s for hundreds of users" is plausible and
 * where the queue starts to bend.
 */

const DEFAULTS = {
  users: 500,
  groupsPerUser: 3,
  messagesPerGroupPerDay: 1000,
  matchRate: 0.4,
  minutes: 60,
  burst: 1,
  seed: 1729,
  localExtractMs: 8,
  localRawSaveMs: 25,
  localMatchSaveMs: 25,
  deliveryBaseMs: 350,
  deliveryJitterMs: 1150,
  sloMs: 30000,
  cpuSample: 10000,
};

const WORKER_COUNTS = [1, 2, 4, 8, 16, 32, 64];
const KEYWORDS = [
  "lari",
  "gel",
  "price",
  "sell",
  "buy",
  "rent",
  "$",
];

function usage() {
  return [
    "Usage:",
    "  node extensions/telegram-monitor/tools/load-sim.js [options]",
    "",
    "Options:",
    "  --users N                      default 500",
    "  --groups-per-user N            default 3",
    "  --messages-per-group-day N     default 1000",
    "  --match-rate 0..1              default 0.4",
    "  --minutes N                    default 60",
    "  --burst N                      multiply average traffic, default 1",
    "  --workers N                    include a specific delivery worker count",
    "  --delivery-base-ms N           default 350",
    "  --delivery-jitter-ms N         default 1150",
    "  --slo-ms N                     default 30000",
    "  --cpu-sample N                 background-style CPU sample, default 10000",
    "  --seed N                       deterministic seed, default 1729",
    "  --help",
  ].join("\n");
}

function parseArgs(argv) {
  const options = { ...DEFAULTS };
  const requestedWorkers = [];

  for (let index = 2; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      console.log(usage());
      process.exit(0);
    }

    if (!arg.startsWith("--")) {
      throw new Error(`Unexpected argument: ${arg}`);
    }

    const [rawName, inlineValue] = arg.slice(2).split("=");
    const value = inlineValue ?? argv[index + 1];
    if (inlineValue == null) index += 1;
    if (value == null || value.startsWith("--")) {
      throw new Error(`Missing value for --${rawName}`);
    }

    const number = Number(value);
    if (!Number.isFinite(number)) throw new Error(`Invalid number for --${rawName}: ${value}`);

    if (rawName === "users") options.users = number;
    else if (rawName === "groups-per-user") options.groupsPerUser = number;
    else if (rawName === "messages-per-group-day") options.messagesPerGroupPerDay = number;
    else if (rawName === "match-rate") options.matchRate = number;
    else if (rawName === "minutes") options.minutes = number;
    else if (rawName === "burst") options.burst = number;
    else if (rawName === "workers") requestedWorkers.push(number);
    else if (rawName === "delivery-base-ms") options.deliveryBaseMs = number;
    else if (rawName === "delivery-jitter-ms") options.deliveryJitterMs = number;
    else if (rawName === "slo-ms") options.sloMs = number;
    else if (rawName === "cpu-sample") options.cpuSample = number;
    else if (rawName === "seed") options.seed = number;
    else throw new Error(`Unknown option: --${rawName}`);
  }

  if (options.users < 1) throw new Error("--users must be >= 1");
  if (options.groupsPerUser < 1) throw new Error("--groups-per-user must be >= 1");
  if (options.messagesPerGroupPerDay < 0) throw new Error("--messages-per-group-day must be >= 0");
  if (options.matchRate < 0 || options.matchRate > 1) throw new Error("--match-rate must be 0..1");
  if (options.minutes <= 0) throw new Error("--minutes must be > 0");
  if (options.burst <= 0) throw new Error("--burst must be > 0");
  if (options.sloMs <= 0) throw new Error("--slo-ms must be > 0");

  const workerCounts = uniqueNumbers([...WORKER_COUNTS, ...requestedWorkers])
    .filter((count) => count >= 1)
    .sort((a, b) => a - b);

  return { options, workerCounts };
}

function uniqueNumbers(values) {
  return Array.from(new Set(values.map((value) => Math.round(value))));
}

function createRng(seed) {
  let state = seed >>> 0;
  return function rand() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function exponentialMs(ratePerSecond, rand) {
  if (ratePerSecond <= 0) return Infinity;
  return (-Math.log(Math.max(1e-12, 1 - rand())) / ratePerSecond) * 1000;
}

function randomInt(maxExclusive, rand) {
  return Math.floor(rand() * maxExclusive);
}

function percentile(sortedValues, pct) {
  if (!sortedValues.length) return 0;
  const index = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((pct / 100) * sortedValues.length) - 1)
  );
  return sortedValues[index];
}

function summarize(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const total = sorted.reduce((sum, value) => sum + value, 0);
  return {
    count: sorted.length,
    avg: sorted.length ? total / sorted.length : 0,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted[sorted.length - 1] || 0,
  };
}

function formatMs(ms) {
  if (!Number.isFinite(ms)) return "inf";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1)}s`;
}

function formatRate(rate) {
  return rate >= 10 ? rate.toFixed(1) : rate.toFixed(2);
}

function pad(value, width) {
  return String(value).padStart(width, " ");
}

function findKeyword(text) {
  const lower = text.toLowerCase();
  return KEYWORDS.find((keyword) => lower.includes(keyword)) || null;
}

function syntheticText(id, matched) {
  if (!matched) return `ordinary neighborhood message ${id}`;
  const keyword = KEYWORDS[id % KEYWORDS.length];
  return `selling useful thing ${id}, ${keyword} 100`;
}

function generateTraffic(options) {
  const rand = createRng(options.seed);
  const groups = Math.round(options.users * options.groupsPerUser);
  const rawRatePerSecond = (
    groups *
    options.messagesPerGroupPerDay *
    options.burst
  ) / 86400;
  const durationMs = options.minutes * 60 * 1000;
  const events = [];
  let atMs = 0;
  let id = 0;

  while (atMs < durationMs) {
    atMs += exponentialMs(rawRatePerSecond, rand);
    if (atMs >= durationMs) break;

    const userId = randomInt(options.users, rand);
    const groupId = userId * options.groupsPerUser + randomInt(options.groupsPerUser, rand);
    const matched = rand() < options.matchRate;
    const text = syntheticText(id, matched);

    events.push({
      id,
      atMs,
      userId,
      groupId,
      text,
      keyword: findKeyword(text),
    });
    id += 1;
  }

  return {
    events,
    groups,
    rawRatePerSecond,
    durationMs,
  };
}

function simulateLocalScanner(events, options) {
  const rand = createRng(options.seed + 101);
  const userAvailableAt = new Array(options.users).fill(0);
  const localLatencies = [];
  const alertArrivals = [];

  for (const event of events) {
    const startAt = Math.max(event.atMs, userAvailableAt[event.userId]);
    const extractMs = options.localExtractMs + rand() * options.localExtractMs;
    const rawSaveMs = options.localRawSaveMs * (0.7 + rand() * 0.9);
    const isMatch = Boolean(event.keyword);
    const matchSaveMs = isMatch ? options.localMatchSaveMs * (0.7 + rand() * 0.9) : 0;
    const doneAt = startAt + extractMs + rawSaveMs + matchSaveMs;

    userAvailableAt[event.userId] = doneAt;
    localLatencies.push(doneAt - event.atMs);

    if (isMatch) {
      alertArrivals.push({
        eventAtMs: event.atMs,
        localDoneAtMs: doneAt,
        userId: event.userId,
        groupId: event.groupId,
      });
    }
  }

  return {
    localLatencies,
    alertArrivals,
  };
}

function simulateDelivery(alertArrivals, options, workerCount) {
  const rand = createRng(options.seed + 1009 + workerCount);
  const workerAvailableAt = new Array(workerCount).fill(0);
  const totalLatencies = [];
  const queueWaits = [];
  const providerLatencies = [];

  for (const alert of alertArrivals) {
    let workerIndex = 0;
    for (let index = 1; index < workerAvailableAt.length; index += 1) {
      if (workerAvailableAt[index] < workerAvailableAt[workerIndex]) workerIndex = index;
    }

    const startAt = Math.max(alert.localDoneAtMs, workerAvailableAt[workerIndex]);
    const waitMs = startAt - alert.localDoneAtMs;
    const providerMs = options.deliveryBaseMs + rand() * options.deliveryJitterMs;
    const deliveredAt = startAt + providerMs;

    workerAvailableAt[workerIndex] = deliveredAt;
    queueWaits.push(waitMs);
    providerLatencies.push(providerMs);
    totalLatencies.push(deliveredAt - alert.eventAtMs);
  }

  return {
    workerCount,
    queueWaits,
    providerLatencies,
    totalLatencies,
  };
}

function recordRawMessage(state, raw) {
  const duplicate = state.rawMessages.find((item) => (
    item.key === raw.key &&
    item.page_instance_id === raw.page_instance_id &&
    (item.audit_identity || item.identity) === (raw.audit_identity || raw.identity)
  ));
  if (duplicate) return duplicate;

  state.rawMessages = [raw, ...state.rawMessages].slice(0, 3000);
  return raw;
}

function recordMatch(state, match) {
  const duplicate = state.matches.find((item) => (
    item.key === match.key &&
    item.page_instance_id === match.page_instance_id &&
    (item.audit_identity || item.identity) === (match.audit_identity || match.identity)
  ));
  if (duplicate) return duplicate;

  state.matches = [match, ...state.matches].slice(0, 3000);
  return match;
}

function runCpuSample(events, options) {
  const sampleSize = Math.min(events.length, Math.max(0, Math.round(options.cpuSample)));
  if (!sampleSize) return null;

  const state = {
    monitors: {},
    matches: [],
    rawMessages: [],
    events: [],
  };
  const started = process.hrtime.bigint();
  let serializedBytes = 0;
  let saves = 0;

  for (let index = 0; index < sampleSize; index += 1) {
    const event = events[index];
    const key = `user:${event.userId}:group:${event.groupId}`;
    const raw = {
      key,
      page_instance_id: `page-${event.userId}`,
      identity: `mid-${event.id}`,
      audit_identity: `mid-${event.id}:rev1`,
      text: event.text,
      expected_alert: Boolean(event.keyword),
      matched_keyword: event.keyword,
      observed_at: new Date(0 + Math.round(event.atMs)).toISOString(),
    };

    recordRawMessage(state, raw);
    serializedBytes += Buffer.byteLength(JSON.stringify(state));
    saves += 1;

    if (event.keyword) {
      recordMatch(state, {
        ...raw,
        matched_keyword: event.keyword,
      });
      serializedBytes += Buffer.byteLength(JSON.stringify(state));
      saves += 1;
    }
  }

  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  return {
    sampleSize,
    saves,
    elapsedMs,
    rawEventsPerSecond: sampleSize / (elapsedMs / 1000),
    savesPerSecond: saves / (elapsedMs / 1000),
    avgSerializedKb: saves ? (serializedBytes / saves) / 1024 : 0,
  };
}

function printSummary(options, traffic, localResult, deliveryResults, cpu) {
  const rawEvents = traffic.events.length;
  const alerts = localResult.alertArrivals.length;
  const localStats = summarize(localResult.localLatencies);
  const alertRate = alerts / (traffic.durationMs / 1000);
  const rawRate = rawEvents / (traffic.durationMs / 1000);

  console.log("GroupSignal load simulation");
  console.log("==========================");
  console.log(`users: ${options.users}`);
  console.log(`groups/user: ${options.groupsPerUser}`);
  console.log(`total groups: ${traffic.groups}`);
  console.log(`group messages/day: ${options.messagesPerGroupPerDay}`);
  console.log(`burst multiplier: ${options.burst}x`);
  console.log(`duration: ${options.minutes}m`);
  console.log(`match rate target: ${(options.matchRate * 100).toFixed(1)}%`);
  console.log(`raw events: ${rawEvents} (${formatRate(rawRate)}/s)`);
  console.log(`alerts: ${alerts} (${formatRate(alertRate)}/s)`);
  console.log("");

  console.log("Local browser scanner latency");
  console.log("-----------------------------");
  console.log(`p50 ${formatMs(localStats.p50)} | p95 ${formatMs(localStats.p95)} | p99 ${formatMs(localStats.p99)} | max ${formatMs(localStats.max)}`);
  console.log("Meaning: Telegram DOM observed -> local raw/match ack completed in that user's browser.");
  console.log("");

  console.log("Shared alert delivery queue");
  console.log("---------------------------");
  console.log([
    pad("workers", 7),
    pad("p50", 8),
    pad("p95", 8),
    pad("p99", 8),
    pad("max", 8),
    pad("queue_p99", 10),
    pad(`<${Math.round(options.sloMs / 1000)}s`, 8),
  ].join("  "));

  for (const result of deliveryResults) {
    const total = summarize(result.totalLatencies);
    const queue = summarize(result.queueWaits);
    const underSlo = result.totalLatencies.length
      ? (result.totalLatencies.filter((ms) => ms <= options.sloMs).length / result.totalLatencies.length) * 100
      : 100;
    console.log([
      pad(result.workerCount, 7),
      pad(formatMs(total.p50), 8),
      pad(formatMs(total.p95), 8),
      pad(formatMs(total.p99), 8),
      pad(formatMs(total.max), 8),
      pad(formatMs(queue.p99), 10),
      pad(`${underSlo.toFixed(2)}%`, 8),
    ].join("  "));
  }

  console.log("");
  if (cpu) {
    console.log("Background-style CPU/storage serialization sample");
    console.log("-----------------------------------------------");
    console.log(`sample raw events: ${cpu.sampleSize}`);
    console.log(`simulated full-state saves: ${cpu.saves}`);
    console.log(`elapsed: ${formatMs(cpu.elapsedMs)}`);
    console.log(`raw events/sec: ${formatRate(cpu.rawEventsPerSecond)}`);
    console.log(`saves/sec: ${formatRate(cpu.savesPerSecond)}`);
    console.log(`avg serialized state: ${cpu.avgSerializedKb.toFixed(1)} KB`);
    console.log("Meaning: CPU-only approximation of the monitor background's current full-state persistence shape.");
    console.log("");
  }

  const bestPassing = deliveryResults.find((result) => {
    const stats = summarize(result.totalLatencies);
    return stats.p99 <= options.sloMs;
  });

  if (bestPassing) {
    console.log(`Verdict: p99 under ${Math.round(options.sloMs / 1000)}s is plausible at this load with ${bestPassing.workerCount}+ delivery workers.`);
  } else {
    console.log(`Verdict: none of the tested worker counts kept p99 under ${Math.round(options.sloMs / 1000)}s.`);
  }

  console.log("Caution: this is a model. A production proof still needs a real backend soak test with provider rate limits.");
}

function main() {
  try {
    const { options, workerCounts } = parseArgs(process.argv);
    const traffic = generateTraffic(options);
    const localResult = simulateLocalScanner(traffic.events, options);
    const deliveryResults = workerCounts.map((workerCount) => (
      simulateDelivery(localResult.alertArrivals, options, workerCount)
    ));
    const cpu = runCpuSample(traffic.events, options);
    printSummary(options, traffic, localResult, deliveryResults, cpu);
  } catch (error) {
    console.error(error.message || String(error));
    console.error("");
    console.error(usage());
    process.exit(1);
  }
}

main();
