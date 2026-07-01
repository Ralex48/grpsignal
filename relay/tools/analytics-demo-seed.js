#!/usr/bin/env node

/*
 * Seeds a realistic week of analytics into a relay state file, for demoing the
 * weekly report + dashboard without real monitors running. No npm deps.
 *
 *   node relay/tools/analytics-demo-seed.js [state-file]
 *
 * Then start the relay against that state file and open the printed URL:
 *   GROUPALERT_RELAY_STATE_FILE=/tmp/groupsignal-report-demo/state.json \
 *   GROUPALERT_RELAY_PORT=8788 node relay/server.js
 */

"use strict";

const fs = require("fs");
const path = require("path");
const { createAnalytics } = require("../analytics");

const DAY_MS = 24 * 60 * 60 * 1000;
const USER_ID = "ins_demo_user";
const STATE_FILE = process.argv[2] || "/tmp/groupsignal-report-demo/state.json";

// Deterministic RNG so reruns produce the same demo.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(48);

// One coherent persona across the markets the product targets. Single
// language on purpose: reports render in one language per user ("the mode");
// localized report UI ships later. Cyrillic capability is covered by the
// selftest at the data level.
const SOURCES = [
  { group: "NYC Apartments · Owners Direct", platform: "telegram", keywords: ["williamsburg", "no fee", "2br"], weight: 5 },
  { group: "Dubai Rentals · Direct Owners", platform: "telegram", keywords: ["marina", "2br", "no agency"], weight: 4 },
  { group: "São Paulo · Cars", platform: "telegram", keywords: ["civic", "single owner"], weight: 2 },
  { group: "Jakarta Buy & Sell", platform: "telegram", keywords: ["iphone 13"], weight: 2 },
  { group: "Miami Marketplace Deals", platform: "telegram", keywords: ["macbook"], weight: 1 },
];
// Listings cluster toward the weekend.
const DAY_SHAPE = [9, 13, 10, 15, 12, 19, 14];

const urlFor = () => "https://web.telegram.org/k/#-100demo";

const analytics = createAnalytics();
const now = Date.now();
let seeded = 0;

DAY_SHAPE.forEach((count, index) => {
  const dayStart = now - (DAY_SHAPE.length - 1 - index) * DAY_MS;
  for (let i = 0; i < count; i += 1) {
    let pick = rand() * SOURCES.reduce((sum, s) => sum + s.weight, 0);
    const source = SOURCES.find((s) => (pick -= s.weight) <= 0) || SOURCES[0];
    const keyword = source.keywords[Math.floor(rand() * source.keywords.length)];
    analytics.recordDelivery({
      userId: USER_ID,
      atMs: dayStart + Math.floor(rand() * DAY_MS * 0.6),
      alert: {
        match: {
          group_title: source.group,
          matched_keyword: keyword,
          url: urlFor(source.platform),
        },
      },
    });
    seeded += 1;
  }
});

const token = analytics.ensureReportToken(USER_ID);
fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
fs.writeFileSync(STATE_FILE, JSON.stringify({ analytics: analytics.snapshot() }));

console.log(`Seeded ${seeded} matches for ${USER_ID}`);
console.log(`State file: ${STATE_FILE}`);
console.log(`Report token: ${token}`);
console.log(`Dashboard:  /report?token=${token}`);
console.log(`CSV:        /report/csv?token=${token}`);
console.log(`PDF:        /report/pdf?token=${token}`);
