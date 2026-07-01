"use strict";

// Per-user activity analytics for weekly reports and the report dashboard.
//
// Privacy boundary: this module never sees or stores message text. It records
// counts only — (platform, group title, matched keyword) per UTC day — the same
// "structured fields" class the privacy policy already covers. Everything is
// dependency-free on purpose, matching the rest of the relay.
//
// POSTGRES_MIGRATION_TARGET: this state-file shape maps to
// relay_analytics_users and relay_usage_daily.
//
// Storage shape (persisted inside the relay state file under "analytics"):
//   {
//     [user_id]: {
//       report_token: "rpt_…",        // read-only dashboard/download token
//       created_at: ISO,
//       last_report_at_ms: number,    // weekly clock; set on first activity
//       days: {
//         "2026-06-10": { t: 12, pairs: { "telegramGroupkw": 3 } }
//       }
//     }
//   }

const crypto = require("crypto");
const { loadReportFont, fontObjects } = require("./report-font");

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const SEP = "\u001f";
const MAX_DAYS_PER_USER = 62;
const MAX_PAIRS_PER_DAY = 150;
const MAX_USERS = 50000;
const MAX_GROUP_CHARS = 80;
const MAX_KEYWORD_CHARS = 60;
const OVERFLOW_NAME = "(other)";

// Report-surface languages ("the mode"). Mirrors the website's locales. The
// user's group names and keywords always render as-is in any language; these
// strings are only the surrounding UI.
const REPORT_LANGS = ["en", "ru", "es", "ar"];
const DATE_LOCALES = { en: "en-US", ru: "ru-RU", es: "es-ES", ar: "ar" };
const REPORT_STRINGS = {
  en: {
    weeklyActivity: "Weekly activity",
    last30: "last 30 days: {n} matches",
    matchesThisWeek: "matches this week",
    activeGroups: "active groups",
    keywordsFired: "keywords fired",
    busiestDay: "busiest day",
    byDay: "Matches by day",
    topGroups: "Top groups",
    topKeywords: "Top keywords",
    sources: "Sources",
    takeIt: "Take it with you",
    downloadCsv: "Download CSV",
    downloadPdf: "Download PDF",
    noMatches: "No matches this week yet.",
    noKeywords: "No keywords fired this week.",
    footer1: "Built from match counts (group, keyword, time) — full message text never leaves your browser.",
    footer2: "This link is private to you. Anyone who has it can see these counts, so share it carefully.",
    pdfTitle: "{brand} weekly report",
    pdfSubtitle: "counts only, never message text",
    pdfStatMatches: "Matches this week",
    pdfStatGroups: "Active groups",
    pdfStatKeywords: "Keywords that fired",
    pdfStatBusiest: "Busiest day",
    pdfFooter1: "Built from match counts (group, keyword, time). Full message text never leaves your browser.",
    pdfFooter2: "Exact group names for every language are in the attached CSV and on your dashboard.",
    botReport: "Your weekly {brand} report: {n} {matches} across {g} {groups}.\nDashboard: {url}",
    botCaption: "Printable weekly summary",
    matchForms: ["match", "matches"],
    groupForms: ["group", "groups"],
  },
  ru: {
    weeklyActivity: "Недельная активность",
    last30: "за 30 дней: {n} совпадений",
    matchesThisWeek: "совпадений за неделю",
    activeGroups: "активных групп",
    keywordsFired: "сработавших слов",
    busiestDay: "самый активный день",
    byDay: "Совпадения по дням",
    topGroups: "Топ групп",
    topKeywords: "Топ слов",
    sources: "Источники",
    takeIt: "Забрать с собой",
    downloadCsv: "Скачать CSV",
    downloadPdf: "Скачать PDF",
    noMatches: "На этой неделе совпадений пока нет.",
    noKeywords: "На этой неделе слова не срабатывали.",
    footer1: "Отчёт построен на счётчиках совпадений (группа, слово, время) — полный текст сообщений никогда не покидает ваш браузер.",
    footer2: "Эта ссылка приватная: любой, у кого она есть, увидит эти счётчики — делитесь осторожно.",
    pdfTitle: "{brand}: отчёт за неделю",
    pdfSubtitle: "только счётчики, никогда текст сообщений",
    pdfStatMatches: "Совпадений за неделю",
    pdfStatGroups: "Активных групп",
    pdfStatKeywords: "Сработавших слов",
    pdfStatBusiest: "Самый активный день",
    pdfFooter1: "Отчёт построен на счётчиках совпадений (группа, слово, время). Полный текст сообщений не покидает ваш браузер.",
    pdfFooter2: "Точные названия групп на любом языке есть в CSV и на вашем дашборде.",
    botReport: "Ваш недельный отчёт {brand}: {n} {matches} в {g} {groups}.\nДашборд: {url}",
    botCaption: "Печатная сводка за неделю",
    matchForms: ["совпадение", "совпадения", "совпадений"],
    groupForms: ["группе", "группах", "группах"],
  },
  es: {
    weeklyActivity: "Actividad semanal",
    last30: "últimos 30 días: {n} coincidencias",
    matchesThisWeek: "coincidencias esta semana",
    activeGroups: "grupos activos",
    keywordsFired: "palabras activadas",
    busiestDay: "día más activo",
    byDay: "Coincidencias por día",
    topGroups: "Grupos principales",
    topKeywords: "Palabras principales",
    sources: "Fuentes",
    takeIt: "Llévatelo",
    downloadCsv: "Descargar CSV",
    downloadPdf: "Descargar PDF",
    noMatches: "Aún no hay coincidencias esta semana.",
    noKeywords: "Ninguna palabra se activó esta semana.",
    footer1: "Construido con recuentos de coincidencias (grupo, palabra, hora) — el texto completo de los mensajes nunca sale de tu navegador.",
    footer2: "Este enlace es privado: cualquiera que lo tenga verá estos recuentos, compártelo con cuidado.",
    pdfTitle: "Informe semanal de {brand}",
    pdfSubtitle: "solo recuentos, nunca el texto de los mensajes",
    pdfStatMatches: "Coincidencias esta semana",
    pdfStatGroups: "Grupos activos",
    pdfStatKeywords: "Palabras activadas",
    pdfStatBusiest: "Día más activo",
    pdfFooter1: "Construido con recuentos de coincidencias (grupo, palabra, hora). El texto completo de los mensajes no sale de tu navegador.",
    pdfFooter2: "Los nombres exactos de los grupos en cualquier idioma están en el CSV y en tu panel.",
    botReport: "Tu informe semanal de {brand}: {n} {matches} en {g} {groups}.\nPanel: {url}",
    botCaption: "Resumen semanal imprimible",
    matchForms: ["coincidencia", "coincidencias"],
    groupForms: ["grupo", "grupos"],
  },
  ar: {
    weeklyActivity: "النشاط الأسبوعي",
    last30: "آخر 30 يومًا: {n} مطابقة",
    matchesThisWeek: "مطابقات هذا الأسبوع",
    activeGroups: "مجموعات نشطة",
    keywordsFired: "كلمات مفعّلة",
    busiestDay: "أكثر الأيام نشاطًا",
    byDay: "المطابقات حسب اليوم",
    topGroups: "أهم المجموعات",
    topKeywords: "أهم الكلمات",
    sources: "المصادر",
    takeIt: "خذه معك",
    downloadCsv: "تنزيل CSV",
    downloadPdf: "تنزيل PDF",
    noMatches: "لا مطابقات هذا الأسبوع بعد.",
    noKeywords: "لم تُفعَّل كلمات هذا الأسبوع.",
    footer1: "مبني على أعداد المطابقات (المجموعة، الكلمة، الوقت) — نص الرسائل الكامل لا يغادر متصفحك أبدًا.",
    footer2: "هذا الرابط خاص بك: أي شخص يملكه يرى هذه الأعداد، فشاركه بحذر.",
    // The PDF writer has no Arabic shaping engine, so Arabic-mode PDFs keep
    // English labels; the dashboard and CSV are the Arabic-correct surfaces.
    pdfTitle: "{brand} weekly report",
    pdfSubtitle: "counts only, never message text",
    pdfStatMatches: "Matches this week",
    pdfStatGroups: "Active groups",
    pdfStatKeywords: "Keywords that fired",
    pdfStatBusiest: "Busiest day",
    pdfFooter1: "Built from match counts (group, keyword, time). Full message text never leaves your browser.",
    pdfFooter2: "Exact group names for every language are in the attached CSV and on your dashboard.",
    botReport: "تقريرك الأسبوعي من {brand}: {n} {matches} في {g} {groups}.\nاللوحة: {url}",
    botCaption: "ملخص أسبوعي قابل للطباعة",
    matchForms: ["مطابقة", "مطابقات"],
    groupForms: ["مجموعة", "مجموعات"],
  },
};

function resolveLang(value) {
  const code = String(value || "").toLowerCase().slice(0, 2);
  return REPORT_LANGS.includes(code) ? code : "en";
}

function pluralForm(n, forms) {
  if (forms.length === 3) {
    // Russian-style: 1 совпадение / 2 совпадения / 5 совпадений.
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return forms[0];
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
    return forms[2];
  }
  return n === 1 ? forms[0] : forms[1];
}

function fill(template, vars) {
  return String(template).replace(/\{(\w+)\}/g, (_m, key) => String(vars[key] ?? ""));
}

function dayKey(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function reportToken() {
  return `rpt_${crypto.randomBytes(24).toString("base64url")}`;
}

function detectPlatform(alert = {}) {
  const url = String(alert.match?.url || alert.url || "");
  if (/web\.telegram\.org|(^|\W)t\.me\/|^tg:/i.test(url)) return "telegram";
  const source = String(alert.source || alert.platform || "").toLowerCase();
  if (source.includes("telegram")) return "telegram";
  // The Telegram monitor is the production core; absent any signal, that is
  // the overwhelmingly likely source.
  return "telegram";
}

function cleanLabel(value, maxChars, fallback) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (!text) return fallback;
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return `${chars.slice(0, maxChars - 1).join("")}…`;
}

function createAnalytics({ persisted = {}, onChange = () => {} } = {}) {
  const users = new Map(Object.entries(persisted || {}));
  const tokenIndex = new Map();
  for (const [userId, entry] of users.entries()) {
    if (entry?.report_token) tokenIndex.set(entry.report_token, userId);
  }

  function snapshot() {
    return Object.fromEntries(users);
  }

  function ensureUser(userId, nowMs) {
    let entry = users.get(userId);
    if (!entry) {
      pruneUsers();
      entry = {
        report_token: reportToken(),
        created_at: new Date(nowMs).toISOString(),
        last_report_at_ms: nowMs,
        days: {},
      };
      users.set(userId, entry);
      tokenIndex.set(entry.report_token, userId);
    }
    if (!entry.report_token) {
      entry.report_token = reportToken();
      tokenIndex.set(entry.report_token, userId);
    }
    return entry;
  }

  function pruneUsers() {
    if (users.size < MAX_USERS) return;
    let oldestId = null;
    let oldestSeen = Infinity;
    for (const [userId, entry] of users.entries()) {
      const dayKeys = Object.keys(entry.days || {});
      const latest = dayKeys.length ? Date.parse(`${dayKeys.sort().pop()}T00:00:00Z`) : 0;
      if (latest < oldestSeen) {
        oldestSeen = latest;
        oldestId = userId;
      }
    }
    if (oldestId) {
      const entry = users.get(oldestId);
      if (entry?.report_token) tokenIndex.delete(entry.report_token);
      users.delete(oldestId);
    }
  }

  function pruneDays(entry) {
    const keys = Object.keys(entry.days);
    if (keys.length <= MAX_DAYS_PER_USER) return;
    keys.sort();
    while (keys.length > MAX_DAYS_PER_USER) {
      delete entry.days[keys.shift()];
    }
  }

  function recordDelivery({ userId, alert = {}, atMs = Date.now() } = {}) {
    const id = String(userId || "").trim();
    if (!id) return { recorded: false, error: "missing_user_id" };

    const platform = detectPlatform(alert);
    const group = cleanLabel(
      alert.match?.group_title ?? alert.group_title,
      MAX_GROUP_CHARS,
      "(unknown group)"
    );
    const keyword = cleanLabel(
      alert.match?.matched_keyword ?? alert.matched_keyword,
      MAX_KEYWORD_CHARS,
      "(no keyword)"
    ).toLowerCase();

    const entry = ensureUser(id, atMs);
    const day = dayKey(atMs);
    const bucket = entry.days[day] || (entry.days[day] = { t: 0, pairs: {} });
    bucket.t += 1;

    let pair = `${platform}${SEP}${group}${SEP}${keyword}`;
    if (!(pair in bucket.pairs) && Object.keys(bucket.pairs).length >= MAX_PAIRS_PER_DAY) {
      pair = `${platform}${SEP}${OVERFLOW_NAME}${SEP}${OVERFLOW_NAME}`;
    }
    bucket.pairs[pair] = (bucket.pairs[pair] || 0) + 1;

    pruneDays(entry);
    onChange();
    return { recorded: true, day, platform, group, keyword };
  }

  function userForToken(token) {
    const value = String(token || "").trim();
    if (!value) return null;
    return tokenIndex.get(value) || null;
  }

  function ensureReportToken(userId, nowMs = Date.now()) {
    return ensureUser(String(userId), nowMs).report_token;
  }

  // The user's report language ("the mode"). Set from the Telegram client's
  // language_code at pairing; a ?lang= override on the report URLs wins.
  function setUserLang(userId, lang, nowMs = Date.now()) {
    const entry = ensureUser(String(userId), nowMs);
    const resolved = resolveLang(lang);
    if (entry.lang === resolved) return resolved;
    entry.lang = resolved;
    onChange();
    return resolved;
  }

  function langFor(userId, override) {
    const code = String(override || "").toLowerCase().slice(0, 2);
    if (REPORT_LANGS.includes(code)) return code;
    return resolveLang(users.get(String(userId))?.lang);
  }

  function windowDays(days, nowMs) {
    const keys = [];
    for (let i = days - 1; i >= 0; i -= 1) keys.push(dayKey(nowMs - i * DAY_MS));
    return keys;
  }

  function summarize(userId, { days = 7, nowMs = Date.now() } = {}) {
    const entry = users.get(String(userId)) || { days: {} };
    const keys = windowDays(days, nowMs);
    const byDay = [];
    const platforms = {};
    const groups = new Map();
    const keywords = new Map();
    const rows = [];
    let total = 0;

    for (const day of keys) {
      const bucket = entry.days[day];
      const count = bucket?.t || 0;
      byDay.push({ day, count });
      total += count;
      if (!bucket) continue;
      for (const [pair, n] of Object.entries(bucket.pairs)) {
        const [platform, group, keyword] = pair.split(SEP);
        platforms[platform] = (platforms[platform] || 0) + n;
        groups.set(group, (groups.get(group) || 0) + n);
        keywords.set(keyword, (keywords.get(keyword) || 0) + n);
        rows.push({ day, platform, group, keyword, count: n });
      }
    }

    const sortDesc = (map) => [...map.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    const busiest = byDay.reduce((best, item) => (item.count > best.count ? item : best), { day: null, count: 0 });

    return {
      from: keys[0],
      to: keys[keys.length - 1],
      total,
      byDay,
      rows,
      platforms,
      topGroups: sortDesc(groups),
      topKeywords: sortDesc(keywords),
      groupCount: groups.size,
      keywordCount: keywords.size,
      busiestDay: busiest.day,
      busiestCount: busiest.count,
    };
  }

  // ---------------------------------------------------------------- CSV ----

  function csvField(value) {
    const text = String(value ?? "");
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  function buildCsv(userId, { days = 7, nowMs = Date.now() } = {}) {
    const summary = summarize(userId, { days, nowMs });
    const lines = ["date,platform,group,keyword,matches"];
    const rows = [...summary.rows].sort((a, b) => (
      a.day.localeCompare(b.day) || b.count - a.count || a.group.localeCompare(b.group)
    ));
    for (const row of rows) {
      lines.push([row.day, row.platform, csvField(row.group), csvField(row.keyword), row.count].join(","));
    }
    // BOM so Excel opens UTF-8 group titles correctly in every locale.
    return `﻿${lines.join("\r\n")}\r\n`;
  }

  // ---------------------------------------------------------------- PDF ----
  // Minimal hand-rolled PDF 1.4 (text + rules + bars). When a Cyrillic-capable
  // system font is available (see report-font.js) it is embedded and names
  // render natively in any script the font covers. Without one, Helvetica +
  // WinAnsi is used and Cyrillic transliterates to Latin; the CSV and
  // dashboard always keep exact names.

  const CYRILLIC = {
    а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z",
    и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r",
    с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh",
    щ: "shch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
    і: "i", ї: "yi", є: "ye", ґ: "g",
  };
  const PUNCT = { "–": "\x96", "—": "\x97", "‘": "\x91", "’": "\x92", "“": "\x93", "”": "\x94", "•": "\x95", "…": "\x85" };

  function pdfEncode(value) {
    let out = "";
    for (const ch of String(value || "")) {
      const lower = ch.toLowerCase();
      if (ch.charCodeAt(0) <= 0xff) {
        out += ch;
      } else if (PUNCT[ch]) {
        out += PUNCT[ch];
      } else if (CYRILLIC[lower] !== undefined) {
        const mapped = CYRILLIC[lower];
        out += ch === lower ? mapped : (mapped.charAt(0).toUpperCase() + mapped.slice(1));
      } else {
        out += "?";
      }
    }
    return out.replace(/\?{2,}/g, "?").replace(/([\\()])/g, "\\$1");
  }

  function buildPdf(userId, { days = 7, brand = "GroupSignal", nowMs = Date.now(), unicodeFont, lang } = {}) {
    const s = summarize(userId, { days, nowMs });
    const reportLang = langFor(userId, lang);
    // No Arabic shaping engine in the PDF writer, so Arabic-mode PDFs keep the
    // English label set (the dict's `ar` PDF strings are English) and dates.
    const dateLocale = reportLang === "ar" ? "en-US" : DATE_LOCALES[reportLang];
    const L = REPORT_STRINGS[reportLang];
    const font = unicodeFont === false ? null : loadReportFont();
    const usedGids = font ? new Set() : null;
    const ops = [];
    let y = 792;

    // With an embedded font, text is Identity-H hex (any script the font
    // covers); bold is simulated with a fill+stroke render mode so one font
    // file serves both weights. Without one, Helvetica F1/F2 + WinAnsi.
    const fontSel = (bold) => (font ? "/FU" : (bold ? "/F2" : "/F1"));
    const showText = (str) => (font ? `<${font.encode(str, usedGids)}> Tj` : `(${pdfEncode(str)}) Tj`);
    const boldPre = (bold, color) => (font && bold ? `${color} RG 0.4 w 2 Tr ` : "");
    const boldPost = (bold) => (font && bold ? " 0 Tr" : "");
    const measure = (str, size, bold) => (font
      ? font.widthOf(str, size) * (bold ? 1.03 : 1)
      : String(str).length * size * (bold ? 0.56 : 0.5));

    const text = (str, { x = 50, size = 11, bold = false, color = "0.10 0.12 0.11" } = {}) => {
      ops.push(`BT ${fontSel(bold)} ${size} Tf ${color} rg ${boldPre(bold, color)}1 0 0 1 ${x} ${y.toFixed(1)} Tm ${showText(str)}${boldPost(bold)} ET`);
    };
    const rightText = (str, { size = 11, bold = false, color = "0.10 0.12 0.11", rightX = 545 } = {}) => {
      const width = measure(str, size, bold);
      ops.push(`BT ${fontSel(bold)} ${size} Tf ${color} rg ${boldPre(bold, color)}1 0 0 1 ${(rightX - width).toFixed(1)} ${y.toFixed(1)} Tm ${showText(str)}${boldPost(bold)} ET`);
    };
    // Brand green carries the headline data; warm neutrals (tan, moccasin)
    // carry secondary series so the page doesn't read as a wall of green.
    const GREEN = "0.25 0.76 0.47";
    const GREEN_TEXT = "0.10 0.50 0.30";
    const TAN = "0.82 0.71 0.55";
    const CREAM = "1 0.89 0.71";
    const rule = () => ops.push(`0.85 0.88 0.86 RG 0.8 w 50 ${(y + 4).toFixed(1)} m 545 ${(y + 4).toFixed(1)} l S`);
    const bar = (x, widthPx, rgb = GREEN) => ops.push(`${rgb} rg ${x} ${(y - 1).toFixed(1)} ${Math.max(1.5, widthPx).toFixed(1)} 7 re f`);
    const rect = (x, yPos, w, h, rgb) => ops.push(`${rgb} rg ${x.toFixed(1)} ${yPos.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re f`);
    const down = (step) => { y -= step; };

    const fmtDay = (key) => new Date(`${key}T00:00:00Z`).toLocaleDateString(dateLocale, { month: "short", day: "numeric", timeZone: "UTC" });
    const fmtWeekday = (key) => new Date(`${key}T00:00:00Z`).toLocaleDateString(dateLocale, { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

    text(fill(L.pdfTitle, { brand }), { size: 21, bold: true });
    down(20);
    text(`${fmtDay(s.from)} – ${fmtDay(s.to)} · ${L.pdfSubtitle}`, { size: 10.5, color: "0.42 0.46 0.44" });
    down(16);
    rect(50, y + 4, 58, 3, GREEN);
    rect(112, y + 4, 24, 3, TAN);
    down(24);

    const stats = [
      [L.pdfStatMatches, String(s.total), GREEN_TEXT],
      [L.pdfStatGroups, String(s.groupCount), "0.10 0.12 0.11"],
      [L.pdfStatKeywords, String(s.keywordCount), "0.10 0.12 0.11"],
      [L.pdfStatBusiest, s.busiestDay ? `${fmtWeekday(s.busiestDay)} (${s.busiestCount})` : "—", "0.10 0.12 0.11"],
    ];
    for (const [label, value, valueColor] of stats) {
      text(label, { size: 11.5, color: "0.30 0.34 0.32" });
      rightText(value, { size: 12.5, bold: true, color: valueColor });
      down(19);
    }
    down(8);

    text(L.byDay, { size: 13, bold: true });
    down(18);
    const maxDay = Math.max(1, ...s.byDay.map((d) => d.count));
    for (const item of s.byDay) {
      text(fmtWeekday(item.day), { size: 10.5, color: "0.30 0.34 0.32" });
      bar(150, (item.count / maxDay) * 330, item.day === s.busiestDay ? TAN : GREEN);
      rightText(String(item.count), { size: 10.5, bold: true });
      down(16);
    }
    down(10);

    text(L.topGroups, { size: 13, bold: true });
    down(18);
    const groups = s.topGroups.slice(0, 7);
    const maxGroup = Math.max(1, ...groups.map((g) => g.count));
    if (!groups.length) {
      text(L.noMatches, { size: 10.5, color: "0.42 0.46 0.44" });
      down(16);
    }
    for (const group of groups) {
      text(group.name.length > 46 ? `${group.name.slice(0, 45)}…` : group.name, { size: 10.5 });
      bar(330, (group.count / maxGroup) * 165, TAN);
      rightText(String(group.count), { size: 10.5, bold: true });
      down(16);
    }
    down(10);

    text(L.topKeywords, { size: 13, bold: true });
    down(19);
    const chips = s.topKeywords.slice(0, 10);
    if (!chips.length) {
      text(L.noKeywords, { size: 10.5, color: "0.42 0.46 0.44" });
      down(22);
    } else {
      let chipX = 50;
      for (const keyword of chips) {
        const label = `${keyword.name}  ${keyword.count}`;
        const chipW = measure(label, 9.5, false) + 16;
        if (chipX + chipW > 545) {
          chipX = 50;
          down(22);
        }
        rect(chipX, y - 4.5, chipW, 16, CREAM);
        text(label, { x: chipX + 8, size: 9.5 });
        chipX += chipW + 8;
      }
      down(26);
    }

    text(L.sources, { size: 13, bold: true });
    down(17);
    const sources = Object.entries(s.platforms).sort((a, b) => b[1] - a[1]);
    if (!sources.length) {
      text("—", { size: 10.5 });
    } else {
      let srcX = 50;
      for (const [name, count] of sources) {
        const label = `${name.charAt(0).toUpperCase()}${name.slice(1)}: ${count}`;
        rect(srcX, y - 0.5, 7, 7, GREEN);
        text(label, { x: srcX + 13, size: 10.5 });
        srcX += 13 + measure(label, 10.5, false) + 18;
      }
    }
    down(26);

    rule();
    down(14);
    text(L.pdfFooter1, { size: 9, color: "0.42 0.46 0.44" });
    down(12);
    text(L.pdfFooter2, { size: 9, color: "0.42 0.46 0.44" });

    const stream = ops.join("\n");
    const fontResource = font ? "/FU 5 0 R" : "/F1 5 0 R /F2 6 0 R";
    const objects = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << ${fontResource} >> >> /Contents 4 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
      ...(font
        ? fontObjects(font, usedGids, 5)
        : [
          "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
          "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
        ]),
    ];

    let pdf = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
    const offsets = [];
    objects.forEach((body, index) => {
      offsets.push(pdf.length);
      pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xrefStart = pdf.length;
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const offset of offsets) {
      pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
    }
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
    return Buffer.from(pdf, "latin1");
  }

  // ---------------------------------------------------------- dashboard ----

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function renderDashboard(userId, { brand = "GroupSignal", csvUrl = "#", pdfUrl = "#", nowMs = Date.now(), lang } = {}) {
    const reportLang = langFor(userId, lang);
    const L = REPORT_STRINGS[reportLang];
    const dir = reportLang === "ar" ? "rtl" : "ltr";
    const dateLocale = DATE_LOCALES[reportLang];
    const week = summarize(userId, { days: 7, nowMs });
    const month = summarize(userId, { days: 30, nowMs });
    const fmtDay = (key) => new Date(`${key}T00:00:00Z`).toLocaleDateString(dateLocale, { month: "short", day: "numeric", timeZone: "UTC" });
    const weekday = (key) => new Date(`${key}T00:00:00Z`).toLocaleDateString(dateLocale, { weekday: "short", timeZone: "UTC" });
    const maxDay = Math.max(1, ...week.byDay.map((d) => d.count));
    const maxGroup = Math.max(1, ...(week.topGroups[0] ? [week.topGroups[0].count] : [1]));
    const platforms = Object.entries(week.platforms).sort((a, b) => b[1] - a[1]);

    const bars = week.byDay.map((d) => `
        <div class="col">
          <div class="col-val">${d.count || ""}</div>
          <div class="col-bar${d.day === week.busiestDay ? " hot" : ""}" style="height:${Math.max(3, Math.round((d.count / maxDay) * 110))}px"></div>
          <div class="col-lab">${weekday(d.day)}</div>
        </div>`).join("");

    const groupRows = week.topGroups.slice(0, 8).map((g) => `
        <li><span class="g-name" title="${escapeHtml(g.name)}">${escapeHtml(g.name)}</span>
        <span class="g-bar"><i style="width:${Math.max(3, Math.round((g.count / maxGroup) * 100))}%"></i></span>
        <b>${g.count}</b></li>`).join("") || `<li class="empty">${escapeHtml(L.noMatches)}</li>`;

    const keywordChips = week.topKeywords.slice(0, 12).map((k) => (
      `<span class="chip">${escapeHtml(k.name)} <b>${k.count}</b></span>`
    )).join("") || `<span class="empty">${escapeHtml(L.noKeywords)}</span>`;

    const platformRow = platforms.map(([name, count]) => (
      `<span class="chip src ${escapeHtml(name)}">${escapeHtml(name)} <b>${count}</b></span>`
    )).join("") || '<span class="empty">—</span>';

    return `<!doctype html>
<html lang="${reportLang}" dir="${dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(brand)} · ${escapeHtml(L.weeklyActivity)}</title>
<style>
  :root{color-scheme:dark}
  *{box-sizing:border-box;margin:0}
  body{background:#0b0f0c;color:#e8f0e9;font:15px/1.55 -apple-system,"Segoe UI",Roboto,Arial,sans-serif;padding:34px 18px 60px}
  .wrap{max-width:860px;margin:0 auto}
  header{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:6px}
  .dot{width:14px;height:14px;border-radius:50%;background:#3fd17c;box-shadow:0 0 14px #3fd17c88}
  h1{font-size:1.35rem;font-weight:700}
  h1 small{color:#8fa396;font-weight:500}
  .period{color:#8fa396;font-size:.92rem;margin-bottom:26px}
  .tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:28px}
  .tile{background:#111813;border:1px solid #1f2a22;border-radius:14px;padding:16px 18px}
  .tile b{display:block;font-size:1.7rem;line-height:1.2}
  .tile:nth-child(1) b{color:#3fd17c}
  .tile:nth-child(2) b{color:#d2b48c}
  .tile:nth-child(3) b{color:#ffe4b5}
  .tile:nth-child(4) b{color:#f0e68c}
  .tile span{color:#8fa396;font-size:.85rem}
  section{background:#111813;border:1px solid #1f2a22;border-radius:14px;padding:20px 22px;margin-bottom:14px}
  h2{font-size:.8rem;letter-spacing:.12em;text-transform:uppercase;color:#8fa396;margin-bottom:16px}
  .chart{display:flex;align-items:flex-end;gap:10px;height:160px}
  .col{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:6px}
  .col-bar{width:100%;max-width:54px;background:linear-gradient(180deg,#3fd17c,#1f7a4d);border-radius:6px 6px 2px 2px}
  .col-bar.hot{background:linear-gradient(180deg,#d2b48c,#a08457)}
  .col-val{font-size:.8rem;color:#cfe0d4}
  .col-lab{font-size:.75rem;color:#8fa396}
  ul{list-style:none}
  li{display:flex;align-items:center;gap:12px;padding:7px 0}
  .g-name{flex:0 1 46%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .g-bar{flex:1;height:8px;background:#1a231c;border-radius:99px;overflow:hidden}
  .g-bar i{display:block;height:100%;background:linear-gradient(90deg,#d2b48c,#b89968);border-radius:99px}
  li b{min-width:34px;text-align:end}
  .chip{display:inline-flex;gap:7px;align-items:center;background:#1a1712;border:1px solid #332b1d;border-radius:99px;padding:6px 13px;margin:0;margin-inline-end:8px;margin-block-end:8px;font-size:.9rem}
  .chip b{color:#ffe4b5}
  .chip.src{text-transform:capitalize;background:#16201a;border-color:#243528}
  .chip.src.telegram b{color:#3fd17c}
  .empty{color:#8fa396}
  .downloads{display:flex;gap:12px;flex-wrap:wrap;margin-top:4px}
  .btn{display:inline-block;background:#3fd17c;color:#06130a;font-weight:600;text-decoration:none;border-radius:99px;padding:11px 22px}
  .btn.ghost{background:transparent;color:#ffe4b5;border:1px solid #473d2b}
  footer{color:#647a6c;font-size:.82rem;margin-top:26px;line-height:1.7}
</style></head><body><div class="wrap">
  <header><span class="dot"></span><h1>${escapeHtml(brand)} <small>· ${escapeHtml(L.weeklyActivity)}</small></h1></header>
  <p class="period">${fmtDay(week.from)} – ${fmtDay(week.to)} · ${escapeHtml(fill(L.last30, { n: month.total }))}</p>

  <div class="tiles">
    <div class="tile"><b>${week.total}</b><span>${escapeHtml(L.matchesThisWeek)}</span></div>
    <div class="tile"><b>${week.groupCount}</b><span>${escapeHtml(L.activeGroups)}</span></div>
    <div class="tile"><b>${week.keywordCount}</b><span>${escapeHtml(L.keywordsFired)}</span></div>
    <div class="tile"><b>${week.busiestDay ? weekday(week.busiestDay) : "—"}</b><span>${escapeHtml(L.busiestDay)}${week.busiestDay ? ` (${week.busiestCount})` : ""}</span></div>
  </div>

  <section><h2>${escapeHtml(L.byDay)}</h2><div class="chart">${bars}</div></section>
  <section><h2>${escapeHtml(L.topGroups)}</h2><ul>${groupRows}</ul></section>
  <section><h2>${escapeHtml(L.topKeywords)}</h2>${keywordChips}</section>
  <section><h2>${escapeHtml(L.sources)}</h2>${platformRow}</section>
  <section><h2>${escapeHtml(L.takeIt)}</h2>
    <div class="downloads"><a class="btn" href="${escapeHtml(csvUrl)}">${escapeHtml(L.downloadCsv)}</a>
    <a class="btn ghost" href="${escapeHtml(pdfUrl)}">${escapeHtml(L.downloadPdf)}</a></div>
  </section>

  <footer>${escapeHtml(L.footer1)}<br>
  ${escapeHtml(L.footer2)}</footer>
</div></body></html>`;
  }

  // ------------------------------------------------------------- weekly ----

  function weeklyMessage(userId, { dashboardUrl = "", nowMs = Date.now(), brand = "GroupSignal" } = {}) {
    const reportLang = langFor(userId);
    const L = REPORT_STRINGS[reportLang];
    const s = summarize(userId, { days: 7, nowMs });
    return {
      lang: reportLang,
      text: fill(L.botReport, {
        brand,
        n: s.total,
        matches: pluralForm(s.total, L.matchForms),
        g: s.groupCount,
        groups: pluralForm(s.groupCount, L.groupForms),
        url: dashboardUrl,
      }),
      caption: L.botCaption,
      total: s.total,
      groupCount: s.groupCount,
    };
  }

  function dueWeeklyUsers(nowMs = Date.now()) {
    const due = [];
    for (const [userId, entry] of users.entries()) {
      const last = Number(entry.last_report_at_ms || 0);
      if (!last || nowMs - last < WEEK_MS) continue;
      const { total } = summarize(userId, { days: 7, nowMs });
      if (total > 0) due.push(userId);
    }
    return due;
  }

  function markReported(userId, nowMs = Date.now()) {
    const entry = users.get(String(userId));
    if (!entry) return;
    entry.last_report_at_ms = nowMs;
    onChange();
  }

  return {
    snapshot,
    recordDelivery,
    userForToken,
    ensureReportToken,
    setUserLang,
    summarize,
    buildCsv,
    buildPdf,
    renderDashboard,
    weeklyMessage,
    dueWeeklyUsers,
    markReported,
    userCount: () => users.size,
  };
}

module.exports = { createAnalytics };
