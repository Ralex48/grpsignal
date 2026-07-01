#!/usr/bin/env node

/*
 * Selftest for relay/analytics.js. No npm dependencies; run with:
 *   node relay/tools/analytics-selftest.js
 */

"use strict";

const { createAnalytics } = require("../analytics");

const DAY_MS = 24 * 60 * 60 * 1000;
const T0 = Date.parse("2026-06-01T12:00:00Z");

let failures = 0;
function check(name, condition, detail = "") {
  if (condition) {
    console.log(`PASS ${name}`);
  } else {
    failures += 1;
    console.error(`FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function tgAlert(group, keyword) {
  return {
    match: {
      group_title: group,
      matched_keyword: keyword,
      url: "https://web.telegram.org/k/#-100123",
    },
  };
}

// ---- recording + aggregation -------------------------------------------

const a = createAnalytics();
a.recordDelivery({ userId: "u1", alert: tgAlert("Brooklyn Flats", "no fee"), atMs: T0 });
a.recordDelivery({ userId: "u1", alert: tgAlert("Brooklyn Flats", "no fee"), atMs: T0 + 60_000 });
a.recordDelivery({ userId: "u1", alert: tgAlert("SP Cars", "civic"), atMs: T0 + DAY_MS });
a.recordDelivery({ userId: "u1", alert: tgAlert("Квартиры Дубай", "аренда"), atMs: T0 + DAY_MS });

const sum = a.summarize("u1", { days: 7, nowMs: T0 + DAY_MS });
check("total counts all deliveries", sum.total === 4, `total=${sum.total}`);
check("pair aggregation merges duplicates",
  sum.rows.find((r) => r.group === "Brooklyn Flats" && r.keyword === "no fee")?.count === 2);
check("platform detected from telegram url", sum.platforms.telegram === 4);
check("busiest day picked", sum.busiestDay === "2026-06-01" && sum.busiestCount === 2);
check("top group sorted first",
  sum.topGroups[0].name === "Brooklyn Flats" && sum.topGroups[0].count === 2);
check("keyword lowercased", sum.topKeywords.some((k) => k.name === "аренда"));

const sumOld = a.summarize("u1", { days: 7, nowMs: T0 + 40 * DAY_MS });
check("window excludes old days", sumOld.total === 0);

// ---- CSV ----------------------------------------------------------------

const a2 = createAnalytics();
a2.recordDelivery({ userId: "u2", alert: tgAlert('Deals "hot", cheap', "iphone 13"), atMs: T0 });
const csv = a2.buildCsv("u2", { days: 7, nowMs: T0 });
check("csv has BOM", csv.charCodeAt(0) === 0xfeff);
check("csv header present", csv.includes("date,platform,group,keyword,matches"));
check("csv escapes quotes and commas", csv.includes('"Deals ""hot"", cheap"'));
check("csv row complete", csv.includes('2026-06-01,telegram,"Deals ""hot"", cheap",iphone 13,1'));

// ---- PDF ----------------------------------------------------------------

function checkXref(label, pdfText, minEntries) {
  let xrefOk = true;
  const xrefStart = Number(/startxref\n(\d+)\n%%EOF/.exec(pdfText)?.[1]);
  const entries = pdfText.slice(xrefStart).match(/^\d{10} 00000 n $/gm) || [];
  entries.forEach((line, index) => {
    const offset = Number(line.slice(0, 10));
    if (!new RegExp(`^${index + 1} 0 obj`).test(pdfText.slice(offset, offset + 12))) xrefOk = false;
  });
  check(label, entries.length >= minEntries && xrefOk, `entries=${entries.length}`);
}

const pdfFallback = a.buildPdf("u1", { days: 7, nowMs: T0 + DAY_MS, unicodeFont: false });
const fallbackText = pdfFallback.toString("latin1");
check("pdf magic header", fallbackText.startsWith("%PDF-1.4"));
check("pdf trailer present", fallbackText.trimEnd().endsWith("%%EOF"));
check("fallback pdf transliterates cyrillic", fallbackText.includes("Kvartiry Dubay"));
checkXref("fallback pdf xref offsets point at objects", fallbackText, 6);

const { loadReportFont } = require("../report-font");
const reportFont = loadReportFont();
if (!reportFont) {
  console.log("SKIP embedded-font pdf tests (no Cyrillic-capable system font found)");
} else {
  check("font loader finds cyrillic glyphs",
    reportFont.gidFor("я".codePointAt(0)) > 0 && reportFont.gidFor("A".codePointAt(0)) > 0);
  check("font width metrics positive", reportFont.widthOf("Дубай", 11) > 10);
  const pdfUni = a.buildPdf("u1", { days: 7, nowMs: T0 + DAY_MS });
  const uniText = pdfUni.toString("latin1");
  check("embedded pdf carries the font program", uniText.includes("/FontFile2"));
  check("embedded pdf uses Identity-H", uniText.includes("/Identity-H"));
  check("embedded pdf does not transliterate", !uniText.includes("Kvartiry Dubay"));
  checkXref("embedded pdf xref offsets point at objects", uniText, 8);
}

// ---- caps ---------------------------------------------------------------

const a3 = createAnalytics();
for (let i = 0; i < 200; i += 1) {
  a3.recordDelivery({ userId: "u3", alert: tgAlert(`Group ${i}`, `kw${i}`), atMs: T0 });
}
const capped = a3.summarize("u3", { days: 1, nowMs: T0 });
check("per-day pair cap holds", capped.rows.length <= 151, `rows=${capped.rows.length}`);
check("overflow bucket collects the rest",
  capped.rows.find((r) => r.group === "(other)")?.count === 50);
check("cap does not lose totals", capped.total === 200);

const a4 = createAnalytics();
for (let i = 0; i < 80; i += 1) {
  a4.recordDelivery({ userId: "u4", alert: tgAlert("G", "k"), atMs: T0 + i * DAY_MS });
}
const snap4 = a4.snapshot();
check("day history pruned to cap", Object.keys(snap4.u4.days).length === 62);

// ---- tokens + persistence round-trip ------------------------------------

const token = a.ensureReportToken("u1");
check("report token format", /^rpt_[A-Za-z0-9_-]{20,}$/.test(token));
check("token resolves to user", a.userForToken(token) === "u1");
check("unknown token rejected", a.userForToken("rpt_nope") === null);

const restored = createAnalytics({ persisted: a.snapshot() });
check("persistence round-trip keeps data",
  restored.summarize("u1", { days: 7, nowMs: T0 + DAY_MS }).total === 4);
check("persistence round-trip keeps token", restored.userForToken(token) === "u1");

// ---- weekly due logic ----------------------------------------------------

const a5 = createAnalytics();
a5.recordDelivery({ userId: "u5", alert: tgAlert("G", "k"), atMs: T0 });
check("not due before a week", a5.dueWeeklyUsers(T0 + 6 * DAY_MS).length === 0);
a5.recordDelivery({ userId: "u5", alert: tgAlert("G", "k"), atMs: T0 + 6 * DAY_MS });
check("due after a week with activity",
  a5.dueWeeklyUsers(T0 + 7 * DAY_MS + 1).includes("u5"));
a5.markReported("u5", T0 + 7 * DAY_MS + 1);
check("markReported resets the clock", a5.dueWeeklyUsers(T0 + 8 * DAY_MS).length === 0);
check("no activity means not due", a5.dueWeeklyUsers(T0 + 30 * DAY_MS).length === 0);

// ---- localization ---------------------------------------------------------

const a7 = createAnalytics();
a7.recordDelivery({ userId: "u7", alert: tgAlert("Dubai Rentals", "marina"), atMs: T0 });
a7.setUserLang("u7", "ru");
const htmlRu = a7.renderDashboard("u7", { nowMs: T0 });
check("dashboard localized to stored lang",
  htmlRu.includes("Совпадения по дням") && htmlRu.includes('lang="ru"'));
check("lang override wins",
  a7.renderDashboard("u7", { nowMs: T0, lang: "es" }).includes("Coincidencias por día"));
const htmlAr = a7.renderDashboard("u7", { nowMs: T0, lang: "ar" });
check("arabic dashboard is rtl", htmlAr.includes('dir="rtl"') && htmlAr.includes("المطابقات حسب اليوم"));
check("invalid lang falls back to stored",
  a7.renderDashboard("u7", { nowMs: T0, lang: "zz" }).includes('lang="ru"'));
check("pdf labels localized (fallback translit)",
  a7.buildPdf("u7", { nowMs: T0, unicodeFont: false }).toString("latin1").includes("Sovpadeniy za nedelyu"));
check("arabic pdf falls back to english labels",
  a7.buildPdf("u7", { nowMs: T0, lang: "ar", unicodeFont: false }).toString("latin1").includes("Matches this week"));
check("lang survives restart",
  createAnalytics({ persisted: a7.snapshot() }).renderDashboard("u7", { nowMs: T0 }).includes('lang="ru"'));
const msgRu = a7.weeklyMessage("u7", { dashboardUrl: "https://x/report?token=t", nowMs: T0 });
check("weekly message localized with plurals",
  msgRu.text.includes("1 совпадение") && msgRu.text.includes("1 группе") && msgRu.text.includes("https://x/report?token=t"));
check("telegram language_code variants resolve", a7.setUserLang("u7", "es-ES") === "es");

// ---- dashboard ------------------------------------------------------------

const a6 = createAnalytics();
a6.recordDelivery({ userId: "u6", alert: tgAlert("<script>alert(1)</script>", "xss"), atMs: T0 });
const html = a6.renderDashboard("u6", { nowMs: T0 });
check("dashboard escapes group names",
  html.includes("&lt;script&gt;") && !html.includes("<script>alert(1)</script>"));
check("dashboard shows totals", html.includes("matches this week"));

console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL PASS");
process.exit(failures ? 1 : 0);
