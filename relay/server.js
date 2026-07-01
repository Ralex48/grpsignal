"use strict";

const http = require("http");
const https = require("https");
const crypto = require("crypto");
const fs = require("fs");
const { createBillingService } = require("./billing");
const { createCoreBridge } = require("./core-bridge");
const { createAnalytics } = require("./analytics");
const { loadStore, saveStore } = require("./store");

const HOST = process.env.GROUPALERT_RELAY_HOST || "127.0.0.1";
const PORT = Number(process.env.GROUPALERT_RELAY_PORT || process.env.PORT || 8787);
const BOT_TOKEN = process.env.GROUPALERT_BOT_TOKEN || "";
const DEV_CHAT_ID = process.env.GROUPALERT_DEV_CHAT_ID || "";
const BOT_USERNAME = String(process.env.GROUPALERT_BOT_USERNAME || "GroupWatcherSignalBot").trim().replace(/^@/, "");
const DISPLAY_TIME_ZONE = process.env.GROUPALERT_DISPLAY_TIME_ZONE || "Asia/Tbilisi";
const MAX_BODY_BYTES = 1024 * 1024;
const PAIRING_TTL_MS = 10 * 60 * 1000;
const TELEGRAM_WEBHOOK_SECRET = process.env.GROUPALERT_TELEGRAM_WEBHOOK_SECRET || "";
const TELEGRAM_WEBHOOK_URL = String(process.env.GROUPALERT_TELEGRAM_WEBHOOK_URL || "").trim();
const REQUIRE_TELEGRAM_WEBHOOK_URL = /^(1|true|yes|on)$/i.test(String(process.env.GROUPALERT_REQUIRE_TELEGRAM_WEBHOOK_URL || "").trim());
const TELEGRAM_GET_UPDATES_FIXTURE = String(process.env.GROUPALERT_TELEGRAM_GET_UPDATES_FIXTURE || "").trim();
const TELEGRAM_GET_UPDATES_FIXTURE_FILE = String(process.env.GROUPALERT_TELEGRAM_GET_UPDATES_FIXTURE_FILE || "").trim();
const MAX_INSTALLS = 50000;
const MAX_DELIVERIES = 500;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 120;

// POSTGRES_MIGRATION_TARGET: the state below is the legacy relay persistence
// path. Keep it live while the Postgres-backed relay repository is introduced,
// then replace it table-by-table with packages/db/migrations/006_relay_product_state.sql.
const persisted = loadStore() || {};
const deliveries = [];
const installs = new Map(Object.entries(persisted.installs || {}));
const telegramConnections = new Map(Object.entries(persisted.connections || {}));
const chatTrials = new Map(Object.entries(persisted.chat_trials || {}));
const pairingNonces = new Map();
const rateBuckets = new Map();
let telegramUpdateOffset = 0;
const coreBridge = createCoreBridge();
const billing = createBillingService({
  subscriptions: persisted.subscriptions || [],
  onChange: () => persistState(),
});
const analytics = createAnalytics({
  persisted: persisted.analytics || {},
  onChange: () => persistState(),
});

function snapshotState() {
  return {
    installs: Object.fromEntries(installs),
    connections: Object.fromEntries(telegramConnections),
    chat_trials: Object.fromEntries(chatTrials),
    subscriptions: billing.snapshotSubscriptions(),
    analytics: analytics.snapshot(),
  };
}

function persistState() {
  saveStore(snapshotState);
}

function sendJson(res, status, payload) {
  // No CORS headers: the only client is the extension background, which reaches
  // the relay via host_permissions (not subject to CORS). Omitting Allow-Origin
  // keeps arbitrary websites from reading relay endpoints from the user's browser.
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
  });
  res.end(`${JSON.stringify(payload, (_key, value) => (
    typeof value === "string" ? stripLoneSurrogates(value) : value
  ), 2)}\n`);
}

function readJson(req) {
  return readRawBody(req).then((raw) => {
    try {
      return raw.trim() ? JSON.parse(raw) : {};
    } catch {
      throw new Error("invalid_json");
    }
  });
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    let bytes = 0;
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > MAX_BODY_BYTES) {
        reject(new Error("body_too_large"));
        req.destroy();
        return;
      }
      raw += chunk;
    });
    req.on("end", () => {
      resolve(raw);
    });
    req.on("error", reject);
  });
}

function trimText(value, maxLength = 700) {
  const text = stripLoneSurrogates(value).replace(/\s+/g, " ").trim();
  const chars = Array.from(text);
  if (chars.length <= maxLength) return text;
  return `${chars.slice(0, Math.max(0, maxLength - 3)).join("").trim()}...`;
}

function stripLoneSurrogates(value) {
  const text = String(value || "");
  let output = "";
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        output += text[index] + text[index + 1];
        index += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    output += text[index];
  }
  return output;
}

function token(bytes = 24) {
  return crypto.randomBytes(bytes)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function sha256(value) {
  return crypto.createHash("sha256").update(String(value || "")).digest("hex");
}

function safeEqual(left, right) {
  const leftBuffer = Buffer.from(String(left || ""), "hex");
  const rightBuffer = Buffer.from(String(right || ""), "hex");
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function safeEqualStr(left, right) {
  const a = Buffer.from(String(left || ""));
  const b = Buffer.from(String(right || ""));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function clientIp(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return forwarded || req.socket?.remoteAddress || "unknown";
}

function rateLimited(req, bucket, max = RATE_LIMIT_MAX, windowMs = RATE_LIMIT_WINDOW_MS) {
  const now = Date.now();
  if (rateBuckets.size > 10000) {
    for (const [key, entry] of rateBuckets.entries()) {
      if (entry.resetAt <= now) rateBuckets.delete(key);
    }
  }
  const key = `${bucket}:${clientIp(req)}`;
  const entry = rateBuckets.get(key);
  if (!entry || entry.resetAt <= now) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  entry.count += 1;
  return entry.count > max;
}

function pruneInstalls() {
  if (installs.size < MAX_INSTALLS) return;
  const entries = [...installs.entries()]
    .sort((a, b) => Date.parse(a[1].last_seen_at || 0) - Date.parse(b[1].last_seen_at || 0));
  const removeCount = installs.size - MAX_INSTALLS + 1;
  for (let index = 0; index < removeCount; index += 1) installs.delete(entries[index][0]);
}

function nowIso() {
  return new Date().toISOString();
}

function formatLocalTime(value) {
  const date = value ? new Date(value) : new Date();
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
  try {
    return new Intl.DateTimeFormat("en-GB", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: DISPLAY_TIME_ZONE,
    }).format(safeDate);
  } catch {
    return safeDate.toLocaleString();
  }
}

function alertMessage(alert = {}, options = {}) {
  const match = alert.match || {};
  const payload = match.payload || {};
  const messageLink = payload.public_message_link || payload.message_link;
  const owner = Object.prototype.hasOwnProperty.call(options, "owner")
    ? options.owner
    : ownerTextLinkCandidate(payload);
  const lines = [
    "GroupSignal",
    match.group_title || match.monitor_hash || "Telegram",
    `Keyword: ${match.matched_keyword || "keyword"}`,
  ];
  lines.push("", trimText(match.text || "(no text preview)"), "");
  if (messageLink) lines.push(`Open message: ${messageLink}`);
  if (owner?.url) lines.push(`Open profile: ${owner.url}`);
  lines.push(`Detected: ${formatLocalTime(match.observed_at || alert.created_at)}`);
  const text = lines.join("\n");
  const entities = [];
  if (owner?.url && /^tg:\/\//i.test(owner.url)) {
    const offset = text.indexOf(owner.url);
    if (offset >= 0) {
      entities.push({
        type: "text_link",
        offset,
        length: owner.url.length,
        url: owner.url,
      });
    }
  }
  return { text, entities, owner };
}

function safeHttpUrl(value) {
  const url = String(value || "").trim();
  if (/^https?:\/\//i.test(url)) return url;
  return null;
}

function safeTelegramTextUrl(value) {
  const url = String(value || "").trim();
  if (/^tg:\/\/user\?id=\d+$/i.test(url)) return url;
  if (/^tg:\/\/resolve\?domain=[A-Za-z0-9_]{5,}$/i.test(url)) return url;
  return null;
}

function ownerPeerId(payload = {}) {
  const value = String(payload.sender_peer_id || "").trim();
  return /^\d+$/.test(value) ? value : null;
}

function ownerUserLink(payload = {}) {
  const peerId = ownerPeerId(payload);
  return peerId ? `tg://user?id=${peerId}` : null;
}

function ownerTextLinkCandidates(payload = {}) {
  return [
    { mode: "tg_user_id", url: ownerUserLink(payload) },
    { mode: "public_tme", url: safeHttpUrl(payload.owner_public_link) },
    { mode: "tg_resolve", url: safeTelegramTextUrl(payload.owner_tg_resolve_link) },
    { mode: "tg_user", url: safeTelegramTextUrl(payload.owner_tg_link) },
    { mode: "web_telegram", url: safeHttpUrl(payload.owner_link) },
  ].filter((candidate, index, candidates) => (
    candidate.url &&
    candidates.findIndex((item) => item.url === candidate.url) === index
  ));
}

function ownerTextLinkCandidate(payload = {}) {
  return ownerTextLinkCandidates(payload)[0] || null;
}

function alertLinkSummary(alert = {}) {
  const payload = alert.match?.payload || {};
  const owner = ownerTextLinkCandidate(payload);
  const messageLink = payload.public_message_link || payload.message_link || null;
  return {
    message_link_included: Boolean(messageLink),
    message_link_status: payload.message_link_status || (messageLink ? "resolved" : "missing"),
    message_link: messageLink,
    owner_link_included: Boolean(owner?.url),
    owner_link_mode: owner?.mode || null,
    action_buttons: 0,
    owner_button_mode: null,
  };
}

function createInstallSession() {
  const installId = `ins_${token(18)}`;
  const sessionToken = `gst_${token(32)}`;
  const now = nowIso();
  const install = {
    install_id: installId,
    user_id: installId,
    session_token_hash: sha256(sessionToken),
    created_at: now,
    last_seen_at: now,
  };
  pruneInstalls();
  installs.set(installId, install);
  persistState();
  return { install, sessionToken };
}

function sessionTokenFromRequest(req, body = {}) {
  const header = String(req.headers.authorization || "").trim();
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match?.[1] || body.session_token || null;
}

function installIdFromRequest(req, body = {}, url = null) {
  return (
    req.headers["x-groupalert-install-id"] ||
    body.install_id ||
    url?.searchParams?.get("install_id") ||
    null
  );
}

function ownerTokenFromRequest(req, body = {}) {
  return String(req.headers["x-groupalert-owner-token"] || body.owner_token || "").trim();
}

function authenticateInstall(req, body = {}, url = null) {
  const installId = String(installIdFromRequest(req, body, url) || "").trim();
  const sessionToken = String(sessionTokenFromRequest(req, body) || "").trim();
  if (!installId || !sessionToken) {
    return { ok: false, error: "missing_install_auth" };
  }

  const install = installs.get(installId);
  if (!install || !safeEqual(install.session_token_hash, sha256(sessionToken))) {
    return { ok: false, error: "invalid_install_auth" };
  }

  install.last_seen_at = nowIso();
  return { ok: true, install };
}

function optionalInstallAuth(req, body = {}) {
  if (!sessionTokenFromRequest(req, body)) {
    return { ok: true, install: null };
  }
  return authenticateInstall(req, body);
}

function pruneExpiredPairingNonces(now = Date.now()) {
  for (const [nonceHash, pairing] of pairingNonces.entries()) {
    if (pairing.used_at || pairing.expires_at_ms <= now) pairingNonces.delete(nonceHash);
  }
}

function createPairing(install) {
  pruneExpiredPairingNonces();
  const nonce = token(24);
  const now = Date.now();
  const pairing = {
    nonce_hash: sha256(nonce),
    install_id: install.install_id,
    user_id: install.user_id,
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + PAIRING_TTL_MS).toISOString(),
    expires_at_ms: now + PAIRING_TTL_MS,
    used_at: null,
  };
  pairingNonces.set(pairing.nonce_hash, pairing);
  return { nonce, pairing };
}

function connectionForInstall(install) {
  return telegramConnections.get(install.user_id) || null;
}

// Trial is keyed to the connected Telegram chat (a stable identity that survives
// extension reinstalls), not the local install id. First connect starts the
// clock; reconnecting the same chat returns the original start.
function ensureChatTrial(chatId, now = Date.now()) {
  const id = String(chatId || "");
  if (!id) return null;
  let trial = chatTrials.get(id);
  if (!trial) {
    trial = { trial_started_at_ms: now, created_at: nowIso() };
    chatTrials.set(id, trial);
    persistState();
  }
  return trial;
}

function chatTrialState(chatId, now = Date.now()) {
  const trial = chatTrials.get(String(chatId || ""));
  if (!trial) return null;
  const windowMs = billing.config.trial_period_days * 24 * 60 * 60 * 1000;
  const endsAtMs = Number(trial.trial_started_at_ms || 0) + windowMs;
  const active = now < endsAtMs;
  return {
    trial_started_at: new Date(Number(trial.trial_started_at_ms || now)).toISOString(),
    trial_active: active,
    trial_days_remaining: active ? Math.max(1, Math.ceil((endsAtMs - now) / (24 * 60 * 60 * 1000))) : 0,
  };
}

function connectionPayload(connection) {
  if (!connection) return { status: "disconnected", connected: false };
  return {
    status: connection.status,
    connected: connection.status === "connected",
    connected_at: connection.connected_at,
    disconnected_at: connection.disconnected_at || null,
    telegram_user_id: connection.telegram_user_id || null,
    telegram_username: connection.telegram_username || null,
    telegram_chat_id_tail: String(connection.telegram_chat_id || "").slice(-4) || null,
  };
}

function pairingStartUrl(nonce) {
  return BOT_USERNAME ? `https://t.me/${BOT_USERNAME}?start=${nonce}` : null;
}

function isLocalHostHeader(hostHeader) {
  const host = String(hostHeader || "").toLowerCase().replace(/^\[/, "").replace(/\].*$/, "");
  return /^127\.0\.0\.1(?::\d+)?$/.test(host) ||
    /^localhost(?::\d+)?$/.test(host) ||
    host === "::1";
}

function telegramPairingConfigError(req) {
  if (!BOT_USERNAME) return "telegram_bot_username_missing";
  if (REQUIRE_TELEGRAM_WEBHOOK_URL && BOT_TOKEN && !TELEGRAM_WEBHOOK_URL && isLocalHostHeader(req.headers.host)) {
    return "telegram_webhook_url_missing";
  }
  return "";
}

function telegramStartNonce(update = {}) {
  const text = String(update.message?.text || update.edited_message?.text || "").trim();
  const match = /^\/start(?:@\w+)?\s+([A-Za-z0-9_-]{20,})$/i.exec(text);
  return match?.[1] || null;
}

function connectTelegramFromUpdate(update = {}) {
  pruneExpiredPairingNonces();
  const nonce = telegramStartNonce(update);
  if (!nonce) return { ok: false, error: "missing_start_nonce" };

  const pairing = pairingNonces.get(sha256(nonce));
  if (!pairing) return { ok: false, error: "invalid_or_expired_nonce" };
  if (pairing.used_at) return { ok: false, error: "nonce_already_used" };
  if (pairing.expires_at_ms <= Date.now()) {
    pairingNonces.delete(pairing.nonce_hash);
    return { ok: false, error: "nonce_expired" };
  }

  const message = update.message || update.edited_message || {};
  const chatId = message.chat?.id;
  if (chatId == null) return { ok: false, error: "missing_telegram_chat_id" };

  const now = nowIso();
  pairing.used_at = now;
  telegramConnections.set(pairing.user_id, {
    user_id: pairing.user_id,
    install_id: pairing.install_id,
    telegram_chat_id: String(chatId),
    telegram_user_id: message.from?.id != null ? String(message.from.id) : null,
    telegram_username: message.from?.username ? String(message.from.username) : null,
    status: "connected",
    connected_at: now,
    disconnected_at: null,
  });
  pairingNonces.delete(pairing.nonce_hash);
  ensureChatTrial(String(chatId));
  // The Telegram client's language becomes the user's report language ("the
  // mode"); a ?lang= override on the report URLs can still change it per view.
  analytics.setUserLang(pairing.user_id, message.from?.language_code);
  persistState();
  return {
    ok: true,
    connection: telegramConnections.get(pairing.user_id),
  };
}

function telegramEntityError(error) {
  return /entity|entities|url|link|can't parse/i.test(error?.message || "");
}

async function sendTelegram(message, replyMarkup = null, chatId = DEV_CHAT_ID) {
  if (!BOT_TOKEN) throw new Error("GROUPALERT_BOT_TOKEN_missing");
  if (!chatId) throw new Error("telegram_chat_id_missing");

  const normalized = typeof message === "string" ? { text: message, entities: [] } : message;
  const payload = {
    chat_id: chatId,
    text: normalized.text,
    disable_web_page_preview: true,
  };
  if (normalized.entities?.length) payload.entities = normalized.entities;
  if (replyMarkup) payload.reply_markup = replyMarkup;

  const data = await postTelegramJson("sendMessage", payload);
  return data.result;
}

async function sendTelegramAlert(alert, chatId = DEV_CHAT_ID) {
  const payload = alert.match?.payload || {};
  const ownerCandidates = ownerTextLinkCandidates(payload);
  const candidates = ownerCandidates.length ? ownerCandidates : [null];
  let entityError = null;

  for (const owner of candidates) {
    const message = alertMessage(alert, { owner });
    try {
      const result = await sendTelegram(message, null, chatId);
      return {
        result,
        action_buttons: 0,
        button_fallback: entityError ? `owner_entity_fallback:${entityError.message || "entity_rejected"}` : null,
        owner_button_mode: null,
        owner_link_mode: owner?.mode || null,
      };
    } catch (error) {
      if (!message.entities?.length || !telegramEntityError(error)) throw error;
      entityError = error;
    }
  }

  const result = await sendTelegram(alertMessage(alert, { owner: null }), null, chatId);
  return {
    result,
    action_buttons: 0,
    button_fallback: entityError ? `owner_entity_removed:${entityError.message || "entity_rejected"}` : null,
    owner_button_mode: null,
    owner_link_mode: null,
  };
}

// Telegram file uploads need multipart/form-data; sendMessage stays JSON.
function postTelegramMultipart(method, fields, file) {
  return new Promise((resolve, reject) => {
    const boundary = `gsr${crypto.randomBytes(12).toString("hex")}`;
    const parts = [];
    for (const [name, value] of Object.entries(fields)) {
      parts.push(Buffer.from(
        `--${boundary}\r\ncontent-disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
        "utf8"
      ));
    }
    parts.push(Buffer.from(
      `--${boundary}\r\ncontent-disposition: form-data; name="${file.field}"; filename="${file.filename}"\r\n` +
      `content-type: ${file.contentType}\r\n\r\n`,
      "utf8"
    ));
    parts.push(file.buffer, Buffer.from(`\r\n--${boundary}--\r\n`, "utf8"));
    const body = Buffer.concat(parts);

    const request = https.request(
      {
        hostname: "api.telegram.org",
        path: `/bot${BOT_TOKEN}/${method}`,
        method: "POST",
        headers: {
          "content-type": `multipart/form-data; boundary=${boundary}`,
          "content-length": body.length,
        },
      },
      (response) => {
        let raw = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => { raw += chunk; });
        response.on("end", () => {
          let data = {};
          try {
            data = raw ? JSON.parse(raw) : {};
          } catch { }
          if (response.statusCode < 200 || response.statusCode >= 300 || data.ok === false) {
            reject(new Error(data.description || `telegram_http_${response.statusCode}`));
            return;
          }
          resolve(data);
        });
      }
    );
    request.on("error", reject);
    request.write(body);
    request.end();
  });
}

async function sendTelegramDocument(chatId, { filename, contentType, buffer, caption = "" }) {
  if (!BOT_TOKEN) throw new Error("GROUPALERT_BOT_TOKEN_missing");
  const fields = { chat_id: String(chatId) };
  if (caption) fields.caption = caption;
  return postTelegramMultipart("sendDocument", fields, {
    field: "document",
    filename,
    contentType,
    buffer,
  });
}

const PUBLIC_BASE_URL = String(process.env.GROUPALERT_PUBLIC_BASE_URL || `http://${HOST}:${PORT}`).replace(/\/+$/, "");
const WEEKLY_REPORTS_ENABLED = process.env.GROUPALERT_WEEKLY_REPORTS !== "0";
const WEEKLY_REPORT_TICK_MS = 60 * 60 * 1000;

function reportUrls(userId) {
  const reportTokenValue = analytics.ensureReportToken(userId);
  return {
    dashboard: `${PUBLIC_BASE_URL}/report?token=${reportTokenValue}`,
    csv: `${PUBLIC_BASE_URL}/report/csv?token=${reportTokenValue}`,
    pdf: `${PUBLIC_BASE_URL}/report/pdf?token=${reportTokenValue}`,
  };
}

async function sendWeeklyReportFor(userId, { nowMs = Date.now() } = {}) {
  const connection = telegramConnections.get(userId);
  if (!connection || connection.status !== "connected" || !connection.telegram_chat_id) {
    return { ok: false, error: "telegram_not_connected" };
  }
  const urls = reportUrls(userId);
  const message = analytics.weeklyMessage(userId, { dashboardUrl: urls.dashboard, nowMs });
  const stamp = new Date(nowMs).toISOString().slice(0, 10);

  await sendTelegram(message.text, null, connection.telegram_chat_id);
  await sendTelegramDocument(connection.telegram_chat_id, {
    filename: `groupsignal-week-${stamp}.csv`,
    contentType: "text/csv",
    buffer: Buffer.from(analytics.buildCsv(userId, { days: 7, nowMs }), "utf8"),
  });
  await sendTelegramDocument(connection.telegram_chat_id, {
    filename: `groupsignal-week-${stamp}.pdf`,
    contentType: "application/pdf",
    buffer: analytics.buildPdf(userId, { days: 7, nowMs }),
    caption: message.caption,
  });
  analytics.markReported(userId, nowMs);
  return { ok: true, total: message.total };
}

async function weeklyReportTick() {
  if (!BOT_TOKEN || !WEEKLY_REPORTS_ENABLED) return;
  for (const userId of analytics.dueWeeklyUsers(Date.now())) {
    try {
      await sendWeeklyReportFor(userId);
    } catch (error) {
      console.error(`weekly report failed for ${userId}: ${error.message || error}`);
    }
  }
}

function postTelegramJson(method, payload) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const request = https.request(
      {
        hostname: "api.telegram.org",
        path: `/bot${BOT_TOKEN}/${method}`,
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
        },
      },
      (response) => {
        let raw = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          raw += chunk;
        });
        response.on("end", () => {
          let data = {};
          try {
            data = raw ? JSON.parse(raw) : {};
          } catch { }
          if (response.statusCode < 200 || response.statusCode >= 300 || data.ok === false) {
            const error = new Error(data.description || `telegram_http_${response.statusCode}`);
            error.status = response.statusCode;
            reject(error);
            return;
          }
          resolve(data);
        });
      }
    );
    request.on("error", reject);
    request.write(body);
    request.end();
  });
}

async function fetchTelegramUpdates() {
  if (TELEGRAM_GET_UPDATES_FIXTURE) return JSON.parse(TELEGRAM_GET_UPDATES_FIXTURE);
  if (TELEGRAM_GET_UPDATES_FIXTURE_FILE) {
    return JSON.parse(fs.readFileSync(TELEGRAM_GET_UPDATES_FIXTURE_FILE, "utf8"));
  }
  const payload = {
    timeout: 0,
    allowed_updates: ["message"],
  };
  if (telegramUpdateOffset > 0) payload.offset = telegramUpdateOffset;
  return postTelegramJson("getUpdates", payload);
}

async function pollTelegramUpdatesForPairing() {
  if (!BOT_TOKEN || TELEGRAM_WEBHOOK_URL || pairingNonces.size === 0) {
    return { ok: true, polled: false };
  }
  try {
    const data = await fetchTelegramUpdates();
    const updates = Array.isArray(data.result) ? data.result : [];
    let connected = null;
    for (const update of updates) {
      if (Number.isInteger(update.update_id)) {
        telegramUpdateOffset = Math.max(telegramUpdateOffset, update.update_id + 1);
      }
      const result = connectTelegramFromUpdate(update);
      if (result.ok) {
        connected = result.connection;
        sendTelegram("GroupSignal connected.", null, result.connection.telegram_chat_id).catch(() => { });
      }
    }
    return { ok: true, polled: true, updates: updates.length, connected: Boolean(connected) };
  } catch (error) {
    return { ok: false, polled: true, error: error.message || "telegram_get_updates_failed" };
  }
}

async function route(req, res) {
  if (req.method === "OPTIONS") {
    sendJson(res, 204, {});
    return;
  }

  const url = new URL(req.url, `http://${req.headers.host || `${HOST}:${PORT}`}`);

  if (req.method === "GET" && url.pathname === "/health") {
    pruneExpiredPairingNonces();
    sendJson(res, 200, {
      ok: true,
      service: "groupalert-relay",
      mode: "dev_chat_alert_plus_pairing_spike",
      bot_configured: Boolean(BOT_TOKEN),
      dev_chat_configured: Boolean(DEV_CHAT_ID),
      bot_username_configured: Boolean(BOT_USERNAME),
      telegram_webhook_configured: Boolean(TELEGRAM_WEBHOOK_URL),
      telegram_webhook_required: REQUIRE_TELEGRAM_WEBHOOK_URL,
      display_time_zone: DISPLAY_TIME_ZONE,
      deliveries: deliveries.length,
      installs: installs.size,
      analytics_users: analytics.userCount(),
      telegram_connections: telegramConnections.size,
      pending_pairing_nonces: pairingNonces.size,
      billing: billing.health(),
      core_bridge: coreBridge.snapshot(),
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/billing/config") {
    sendJson(res, 200, {
      ok: true,
      ...billing.configPayload(),
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/billing/status") {
    const installId = String(url.searchParams.get("install_id") || "").trim();
    if (!installId) {
      sendJson(res, 400, { ok: false, error: "missing_install_id" });
      return;
    }
    const status = billing.statusForInstallId(installId, { ownerToken: ownerTokenFromRequest(req) });
    const connection = telegramConnections.get(installId) || null;
    const chatTrial = connection?.telegram_chat_id ? chatTrialState(connection.telegram_chat_id) : null;
    sendJson(res, 200, { ...status, chat_trial: chatTrial });
    return;
  }

  if (req.method === "POST" && url.pathname === "/billing/checkout") {
    try {
      const body = await readJson(req);
      const installId = String(body.install_id || "").trim();
      if (!installId) {
        sendJson(res, 400, { ok: false, error: "missing_install_id" });
        return;
      }
      const install = { install_id: installId, user_id: installId };
      const checkout = await billing.createCheckoutSession(install, body.plan);
      sendJson(res, 200, checkout);
    } catch (error) {
      sendJson(res, error.status || (error.message === "invalid_json" ? 400 : 502), {
        ok: false,
        error: error.message || "billing_checkout_error",
        billing: billing.configPayload(),
      });
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/billing/webhook") {
    try {
      const rawBody = await readRawBody(req);
      sendJson(res, 200, billing.handleWebhook(rawBody, req.headers));
    } catch (error) {
      sendJson(res, error.status || 500, {
        ok: false,
        error: error.message || "billing_webhook_error",
      });
    }
    return;
  }

  if (req.method === "GET" && url.pathname === "/deliveries") {
    const auth = authenticateInstall(req, {}, url);
    if (!auth.ok) {
      sendJson(res, 401, { ok: false, error: auth.error });
      return;
    }
    const scoped = deliveries
      .filter((item) => (item.install_id || null) === auth.install.install_id)
      .slice(0, 50);
    sendJson(res, 200, { ok: true, deliveries: scoped });
    return;
  }

  if (req.method === "POST" && url.pathname === "/session") {
    if (rateLimited(req, "session", 60)) {
      sendJson(res, 429, { ok: false, error: "rate_limited" });
      return;
    }
    const { install, sessionToken } = createInstallSession();
    sendJson(res, 200, {
      ok: true,
      install_id: install.install_id,
      user_id: install.user_id,
      session_token: sessionToken,
      created_at: install.created_at,
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/telegram/pairing") {
    try {
      const body = await readJson(req);
      const auth = authenticateInstall(req, body);
      if (!auth.ok) {
        sendJson(res, 401, { ok: false, error: auth.error });
        return;
      }
      const configError = telegramPairingConfigError(req);
      if (configError) {
        sendJson(res, 503, { ok: false, error: configError });
        return;
      }

      const { nonce, pairing } = createPairing(auth.install);
      sendJson(res, 200, {
        ok: true,
        install_id: auth.install.install_id,
        user_id: auth.install.user_id,
        nonce,
        bot_username: BOT_USERNAME || null,
        bot_start_url: pairingStartUrl(nonce),
        start_command: `/start ${nonce}`,
        expires_at: pairing.expires_at,
      });
    } catch (error) {
      sendJson(res, error.message === "invalid_json" ? 400 : 500, {
        ok: false,
        error: error.message || "pairing_error",
      });
    }
    return;
  }

  if (req.method === "GET" && url.pathname === "/telegram/connection") {
    const auth = authenticateInstall(req, {}, url);
    if (!auth.ok) {
      sendJson(res, 401, { ok: false, error: auth.error });
      return;
    }
    let connection = connectionForInstall(auth.install);
    const poll = connection ? { ok: true, polled: false } : await pollTelegramUpdatesForPairing();
    connection = connectionForInstall(auth.install);
    sendJson(res, 200, {
      ok: true,
      install_id: auth.install.install_id,
      user_id: auth.install.user_id,
      telegram: connectionPayload(connection),
      telegram_poll: poll.ok ? undefined : { ok: false, error: poll.error },
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/telegram/webhook") {
    if (rateLimited(req, "webhook", 300)) {
      sendJson(res, 429, { ok: false, error: "rate_limited" });
      return;
    }
    // Verify the update is really from Telegram via the secret set at setWebhook
    // time. If no secret is configured the webhook stays open (dev); production
    // must set GROUPALERT_TELEGRAM_WEBHOOK_SECRET.
    if (TELEGRAM_WEBHOOK_SECRET &&
      !safeEqualStr(req.headers["x-telegram-bot-api-secret-token"] || "", TELEGRAM_WEBHOOK_SECRET)) {
      sendJson(res, 401, { ok: false, error: "invalid_webhook_secret" });
      return;
    }
    try {
      const update = await readJson(req);
      const connected = connectTelegramFromUpdate(update);
      if (!connected.ok) {
        sendJson(res, 200, { ok: true, handled: false, error: connected.error });
        return;
      }

      if (BOT_TOKEN) {
        sendTelegram("GroupSignal connected.", null, connected.connection.telegram_chat_id).catch(() => { });
      }

      sendJson(res, 200, {
        ok: true,
        handled: true,
        telegram: connectionPayload(connected.connection),
      });
    } catch (error) {
      sendJson(res, error.message === "invalid_json" ? 400 : 500, {
        ok: false,
        error: error.message || "telegram_webhook_error",
      });
    }
    return;
  }

  if (req.method === "GET" && (
    url.pathname === "/report" ||
    url.pathname === "/report/csv" ||
    url.pathname === "/report/pdf"
  )) {
    const reportUserId = analytics.userForToken(url.searchParams.get("token"));
    if (!reportUserId) {
      sendJson(res, 404, { ok: false, error: "report_not_found" });
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10);
    const langOverride = String(url.searchParams.get("lang") || "").toLowerCase().slice(0, 2);
    const langSuffix = /^[a-z]{2}$/.test(langOverride) ? `&lang=${langOverride}` : "";
    if (url.pathname === "/report/csv") {
      res.writeHead(200, {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="groupsignal-week-${stamp}.csv"`,
        "cache-control": "no-store",
      });
      res.end(analytics.buildCsv(reportUserId, { days: 7 }));
      return;
    }
    if (url.pathname === "/report/pdf") {
      res.writeHead(200, {
        "content-type": "application/pdf",
        "content-disposition": `attachment; filename="groupsignal-week-${stamp}.pdf"`,
        "cache-control": "no-store",
      });
      res.end(analytics.buildPdf(reportUserId, { days: 7, lang: langOverride }));
      return;
    }
    const urls = reportUrls(reportUserId);
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
    });
    res.end(analytics.renderDashboard(reportUserId, {
      csvUrl: urls.csv,
      pdfUrl: `${urls.pdf}${langSuffix}`,
      lang: langOverride,
    }));
    return;
  }

  // Lets the extension (or a manual curl during testing) trigger the weekly
  // report immediately instead of waiting for the timer.
  if (req.method === "POST" && url.pathname === "/report/send-now") {
    try {
      const body = await readJson(req);
      const auth = authenticateInstall(req, body, url);
      if (!auth.ok) {
        sendJson(res, 401, { ok: false, error: auth.error });
        return;
      }
      const result = await sendWeeklyReportFor(auth.install.user_id);
      sendJson(res, result.ok ? 200 : 409, result);
    } catch (error) {
      sendJson(res, error.message === "invalid_json" ? 400 : 502, {
        ok: false,
        error: error.message || "report_send_error",
      });
    }
    return;
  }

  if (req.method !== "POST" || url.pathname !== "/alert") {
    sendJson(res, 404, { ok: false, error: "not_found" });
    return;
  }

  try {
    const alert = await readJson(req);
    if (!alert.dedupe_key || !alert.alert_id || !alert.match) {
      sendJson(res, 400, { ok: false, error: "invalid_alert_payload" });
      return;
    }

    const auth = optionalInstallAuth(req, alert);
    if (!auth.ok) {
      sendJson(res, 401, { ok: false, error: auth.error });
      return;
    }
    const anonymousInstallId = String(
      auth.install?.install_id ||
      installIdFromRequest(req, alert, url) ||
      alert.billing_install_id ||
      ""
    ).trim();
    const ownerToken = ownerTokenFromRequest(req, alert);
    const ownerBypass = billing.isOwner(ownerToken);
    // Delivery requires a connected Telegram chat (no DEV_CHAT_ID backdoor).
    const connection = auth.install ? connectionForInstall(auth.install) : null;
    if (!connection || connection.status !== "connected" || !connection.telegram_chat_id) {
      sendJson(res, 409, { ok: false, error: "telegram_not_connected" });
      return;
    }
    const telegramChatId = connection.telegram_chat_id;

    // Entitlement when billing is enforced: owner bypass, a paid subscription,
    // or an active chat-keyed trial (the trial that survives reinstall).
    if (billing.config.required && !ownerBypass) {
      const chatTrial = chatTrialState(telegramChatId);
      const entitlement = billing.requireEntitlement({
        install_id: anonymousInstallId || telegramChatId,
        user_id: anonymousInstallId || telegramChatId,
      }, { ownerToken });
      if (!entitlement.ok && !(chatTrial && chatTrial.trial_active)) {
        sendJson(res, 402, {
          ok: false,
          error: entitlement.error,
          billing: { ...entitlement.billing, chat_trial: chatTrial },
        });
        return;
      }
    }

    const deliveryInstallId = auth.install?.install_id || anonymousInstallId || null;
    const duplicate = deliveries.find((item) => (
      item.dedupe_key === alert.dedupe_key &&
      (item.install_id || null) === deliveryInstallId
    ));
    if (duplicate) {
      sendJson(res, 200, {
        ok: true,
        duplicate: true,
        delivery: duplicate,
        core: { enabled: coreBridge.enabled === true, skipped: "relay_duplicate" },
      });
      return;
    }

    const telegram = await sendTelegramAlert(alert, telegramChatId);
    let core = null;
    try {
      core = await coreBridge.ingestLegacyAlert(alert);
    } catch (error) {
      core = { enabled: coreBridge.enabled === true, error: error.message || "core_bridge_error" };
    }
    const linkSummary = alertLinkSummary(alert);
    const delivery = {
      dedupe_key: alert.dedupe_key,
      alert_id: alert.alert_id,
      status: "delivered",
      install_id: deliveryInstallId,
      user_id: auth.install?.user_id || null,
      telegram_message_id: telegram.result?.message_id || null,
      ...linkSummary,
      action_buttons: telegram.action_buttons,
      button_fallback: telegram.button_fallback,
      owner_button_mode: telegram.owner_button_mode,
      owner_link_mode: telegram.owner_link_mode || linkSummary.owner_link_mode,
      delivered_at: new Date().toISOString(),
    };
    deliveries.unshift(delivery);
    if (deliveries.length > MAX_DELIVERIES) deliveries.length = MAX_DELIVERIES;
    analytics.recordDelivery({ userId: auth.install.user_id, alert });
    sendJson(res, 200, { ok: true, delivery, core });
  } catch (error) {
    sendJson(res, error.message === "invalid_json" ? 400 : 502, {
      ok: false,
      error: error.message || "relay_error",
    });
  }
}

// Optionally register the Telegram webhook on startup so the operator never has
// to run a setWebhook curl by hand. Uses the relay's own bot token; sends the
// secret too when configured.
async function registerWebhookOnStartup() {
  if (!TELEGRAM_WEBHOOK_URL || !BOT_TOKEN) return;
  try {
    const payload = { url: TELEGRAM_WEBHOOK_URL, allowed_updates: ["message"] };
    if (TELEGRAM_WEBHOOK_SECRET) payload.secret_token = TELEGRAM_WEBHOOK_SECRET;
    await postTelegramJson("setWebhook", payload);
    console.log(`Telegram webhook registered -> ${TELEGRAM_WEBHOOK_URL}`);
  } catch (error) {
    console.error(`Telegram setWebhook failed: ${error.message || error}`);
  }
}

http.createServer(route).listen(PORT, HOST, () => {
  console.log(`GroupSignal relay listening on http://${HOST}:${PORT}`);
  registerWebhookOnStartup();
  if (BOT_TOKEN && WEEKLY_REPORTS_ENABLED) {
    setInterval(weeklyReportTick, WEEKLY_REPORT_TICK_MS).unref();
    setTimeout(weeklyReportTick, 30 * 1000).unref();
  }
});
