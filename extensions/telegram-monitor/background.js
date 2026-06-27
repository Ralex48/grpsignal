try {
  importScripts("browser-compat.js", "keyword-filter-config.js");
} catch { }

const STORAGE_KEY = "groupalert_telegram_monitor_watchdog_v1";
const MAX_MATCHES = 3000;
const MAX_RAW_MESSAGES = 3000;
const MAX_EVENTS = 500;
const MAX_DELIVERY_OUTBOX = MAX_MATCHES * 2;
const DELIVERY_STALE_AFTER_MS = 30 * 60 * 1000;
const DEFAULT_SILENT_AFTER_MS = 90000;
const LOOKBACK_FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
const LOOKBACK_ONE_HOUR_MS = 60 * 60 * 1000;
const TRUST_GAP_STATUSES = new Set(["yellow", "red", "silent", "wrong_chat"]);
const BROWSER_NOTIFICATION_CHANNEL = "browser_notification";
const DEFAULT_BROWSER_NOTIFICATIONS_ENABLED = false;
const TELEGRAM_RELAY_CHANNEL = "telegram_relay";
const NOTIFICATION_ICON_PATH = "icons/telegram-signal-128.png";
const SIGNAL_BOT_RELAY_MODE = "hosted";
const HOSTED_RELAY_URL = "https://ycqlbpapfzdynjlcwuye.functions.supabase.co/signal-relay";
const DEV_RELAY_URLS = ["http://127.0.0.1:8787", "http://localhost:8787"];
const DEFAULT_RELAY_URL = HOSTED_RELAY_URL;
const RELAY_FETCH_TIMEOUT_MS = 8000;
const HELPER_DEFAULT_PORT = 17872;
const HELPER_FALLBACK_PORT_END = 17876;
const HELPER_DISCOVERY_TIMEOUT_MS = 1200;
const HELPER_PAIRING_TIMEOUT_MS = 3000;
const HELPER_PUSH_INTERVAL_MS = 10000;
const HELPER_RECENT_MATCH_PREVIEW_LIMIT = 100;
const HELPER_RECENT_MATCH_WARNING_LIMIT = 80;
const HELPER_RECENT_MATCH_PAYLOAD_BUDGET_BYTES = 48 * 1024;
const HELPER_RECENT_MATCH_TEXT_LIMIT = 12000;
const HELPER_RECENT_MATCH_COMPACT_TEXT_LIMIT = 800;
const TELEGRAM_WEB_TAB_URLS = ["https://web.telegram.org/k/*", "https://web.telegram.org/a/*"];
const KeywordFilterConfig = globalThis.GroupAlertKeywordFilterConfig;
// Free public release: monitoring and delivery do not require a license.
// Flip this to "licensed" only if extension-local licensing is reintroduced;
// Helper app access is gated separately by the local Helper.
const LICENSE_RELEASE_MODE = "free";
const FREE_RELEASE_OFFLINE_UNTIL = "2099-12-31T23:59:59.000Z";

let state = {
  monitors: {},
  matches: [],
  raw_messages: [],
  delivery_outbox: [],
  delivery_archive: {},
  delivery_settings: {},
  relay: {},
  billing: {},
  events: [],
  updated_at: null,
};

let stateLoaded = loadState();
let saveTimer = null;

async function loadState() {
  try {
    const result = await chrome.storage.local.get(STORAGE_KEY);
    if (result?.[STORAGE_KEY]) state = result[STORAGE_KEY];
  } catch {
    state = { monitors: {}, matches: [], raw_messages: [], delivery_outbox: [], delivery_archive: {}, events: [], updated_at: null };
  }
  normalizeState();
  await saveStateNow();
}

function normalizeDeliveryArchive(archive = {}) {
  return {
    total: Math.max(0, Number(archive.total) || 0),
    delivered: Math.max(0, Number(archive.delivered) || 0),
    failed: Math.max(0, Number(archive.failed) || 0),
    dropped: Math.max(0, Number(archive.dropped) || 0),
  };
}

function normalizeState() {
  state.monitors = state.monitors || {};
  state.matches = state.matches || [];
  state.raw_messages = state.raw_messages || [];
  state.delivery_outbox = state.delivery_outbox || [];
  state.delivery_archive = normalizeDeliveryArchive(state.delivery_archive);
  const previousDeliverySettings = state.delivery_settings || {};
  const browserNotificationsUserSet =
    previousDeliverySettings.browser_notifications_user_set === true;
  state.delivery_settings = {
    ...previousDeliverySettings,
    browser_notifications_enabled: browserNotificationsUserSet
      ? previousDeliverySettings.browser_notifications_enabled === true
      : DEFAULT_BROWSER_NOTIFICATIONS_ENABLED,
    browser_notifications_user_set: browserNotificationsUserSet,
  };
  const previousRelay = state.relay || {};
  state.relay = {
    enabled: false,
    ...previousRelay,
    base_url: migrateRelayBaseUrl(previousRelay.base_url),
  };
  billingStatusPatch(state.billing || {});
  state.helper = {
    enabled: false,
    token: "",
    port: HELPER_DEFAULT_PORT,
    last_push_at: null,
    last_push_ok: null,
    last_push_error: null,
    history_limit_status: null,
    history_limit_message: "",
    history_match_count: 0,
    history_sent_count: 0,
    pairing_status: null,
    stopped_tabs: {},
    stopped_at_by_hash: {},
    known_tabs: {},
    ...(state.helper || {}),
  };
  if (!state.helper.stopped_tabs || typeof state.helper.stopped_tabs !== "object") {
    state.helper.stopped_tabs = {};
  }
  if (!state.helper.stopped_at_by_hash || typeof state.helper.stopped_at_by_hash !== "object") {
    state.helper.stopped_at_by_hash = {};
  }
  if (!state.helper.known_tabs || typeof state.helper.known_tabs !== "object") {
    state.helper.known_tabs = {};
  }
  state.events = state.events || [];
  state.relay_session = state.relay_session || null;
  state.telegram_connection = state.telegram_connection || { status: "disconnected", connected: false };
  ensureExtensionInstanceId();
  delete state.rotation;
}

function createExtensionInstanceId() {
  try {
    const id = crypto?.randomUUID?.();
    if (id) return `gsi_${id}`;
  } catch { }
  try {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return `gsi_${Array.from(bytes).map((value) => value.toString(16).padStart(2, "0")).join("")}`;
  } catch {
    return `gsi_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }
}

function ensureExtensionInstanceId() {
  const current = String(state.extension_instance_id || "").trim();
  if (/^gsi_[a-z0-9_.:\-]{8,128}$/i.test(current)) return current;
  state.extension_instance_id = createExtensionInstanceId();
  return state.extension_instance_id;
}

async function saveStateNow() {
  state.updated_at = new Date().toISOString();
  try {
    await chrome.storage.local.set({ [STORAGE_KEY]: state });
    return { ok: true };
  } catch (error) {
    state.storage_error_count = (state.storage_error_count || 0) + 1;
    state.last_storage_error = String(error?.message || error || "storage_error");
    return { ok: false, error: state.last_storage_error };
  }
}

function scheduleSave(delayMs = 250) {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    await saveStateNow();
  }, delayMs);
}

function monitorKey(sender, payload) {
  if (sender?.tab?.id != null) return `tab:${sender.tab.id}`;
  return `page:${payload.page_instance_id || "unknown"}`;
}

function normalizeLookbackMs(value) {
  const ms = Number(value) || 0;
  if (ms === LOOKBACK_FIFTEEN_MINUTES_MS) return LOOKBACK_FIFTEEN_MINUTES_MS;
  return ms === LOOKBACK_ONE_HOUR_MS ? LOOKBACK_ONE_HOUR_MS : 0;
}

function enrichSender(sender) {
  return {
    tab_id: sender?.tab?.id ?? null,
    window_id: sender?.tab?.windowId ?? null,
    tab_url: sender?.tab?.url ?? null,
  };
}

function compactError(error) {
  return String(error?.message || error || "unknown_error").slice(0, 500);
}

function helperHttpError(response) {
  const status = Number(response?.status) || 0;
  if (status === 401 || status === 403) return "helper_auth_rejected";
  return status ? `HTTP ${status}` : "helper_unreachable";
}

function normalizeRelayBaseUrl(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

function relayDevModeEnabled() {
  return SIGNAL_BOT_RELAY_MODE === "dev";
}

function hostedRelayUrls() {
  const normalized = normalizeRelayBaseUrl(HOSTED_RELAY_URL);
  return normalized ? [normalized] : [];
}

function signalBotHostedRelayConfigured() {
  return hostedRelayUrls().length > 0;
}

function isDevRelayUrl(value) {
  const normalized = normalizeRelayBaseUrl(value);
  return DEV_RELAY_URLS.some((url) => normalizeRelayBaseUrl(url) === normalized);
}

function migrateRelayBaseUrl(value) {
  const normalized = normalizeRelayBaseUrl(value);
  const fallback = normalizeRelayBaseUrl(DEFAULT_RELAY_URL);
  if (!normalized) return fallback;
  if (!relayDevModeEnabled() && isDevRelayUrl(normalized)) return fallback;
  if (relayDevModeEnabled() && isDevRelayUrl(normalized)) return normalized;
  if (hostedRelayUrls().includes(normalized)) return normalized;
  return fallback;
}

function relayCandidateBaseUrls() {
  const seen = new Set();
  const urls = [];
  const candidates = [
    ...hostedRelayUrls(),
    state.relay?.base_url,
    ...(relayDevModeEnabled() ? DEV_RELAY_URLS : []),
  ];
  for (const value of candidates) {
    const normalized = migrateRelayBaseUrl(value);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    urls.push(normalized);
  }
  return urls;
}

function relayFetch(url, options = {}) {
  const requestOptions = { ...options };
  if (!requestOptions.signal &&
    typeof AbortSignal !== "undefined" &&
    typeof AbortSignal.timeout === "function") {
    requestOptions.signal = AbortSignal.timeout(RELAY_FETCH_TIMEOUT_MS);
  }
  return fetch(url, requestOptions);
}

function signalBotConnectionError(error) {
  const text = compactError(error);
  if (/fetch|network|timeout|abort|failed|resolve|dns|enotfound|err_name/i.test(text)) {
    return "signal_bot_relay_unreachable";
  }
  return text;
}

function asMs(value) {
  if (!value) return null;
  if (typeof value === "number") return value;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

function hashString(value) {
  let hash = 2166136261;
  const text = String(value || "");
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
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

function truncateText(value, maxLength = 240) {
  return truncateTextWithMeta(value, maxLength).text;
}

function truncateTextWithMeta(value, maxLength = 240) {
  const limit = Math.max(0, Number(maxLength) || 0);
  const text = stripLoneSurrogates(value).replace(/\s+/g, " ").trim();
  const chars = Array.from(text);
  if (chars.length <= limit) {
    return {
      text,
      textTruncated: false,
      textOriginalLength: chars.length,
      textLimit: limit,
    };
  }
  return {
    text: limit > 0
      ? `${chars.slice(0, Math.max(0, limit - 1)).join("").trim()}…`
      : "",
    textTruncated: true,
    textOriginalLength: chars.length,
    textLimit: limit,
  };
}

function effectiveStatus(monitor, now = Date.now()) {
  const receivedAt = monitor.received_at_ms || asMs(monitor.received_at);
  const silentAfter = Math.max(monitor.silent_after_ms || DEFAULT_SILENT_AFTER_MS, DEFAULT_SILENT_AFTER_MS);
  if (!receivedAt || now - receivedAt > silentAfter) return "silent";
  if (monitor.status === "wrong_chat") return "wrong_chat";
  if (monitor.status === "red") return "red";
  if (monitor.status === "yellow") return "yellow";
  if (monitor.status === "green") return "green";
  return "yellow";
}

function eventBase(monitor, now = Date.now()) {
  return {
    key: monitor.key,
    page_instance_id: monitor.page_instance_id,
    tab_id: monitor.tab_id ?? null,
    window_id: monitor.window_id ?? null,
    group_title: monitor.group_title,
    monitor_hash: monitor.monitor_hash,
    current_hash: monitor.current_hash,
    status: monitor.status,
    status_reason: monitor.status_reason,
    monitor_version: monitor.monitor_version,
    observed_at: new Date(now).toISOString(),
    observed_at_ms: now,
  };
}

function addEvent(event) {
  state.events = [event, ...(state.events || [])].slice(0, MAX_EVENTS);
}

function closeTrustGap(monitor, nextStatus, now = Date.now()) {
  if (!monitor.open_gap) return null;
  const gap = {
    ...monitor.open_gap,
    end_status: nextStatus,
    ended_at: new Date(now).toISOString(),
    ended_at_ms: now,
    duration_ms: now - monitor.open_gap.started_at_ms,
  };
  monitor.open_gap = null;
  monitor.total_gap_ms = (monitor.total_gap_ms || 0) + gap.duration_ms;
  monitor.longest_gap_ms = Math.max(monitor.longest_gap_ms || 0, gap.duration_ms);
  addEvent({
    ...eventBase(monitor, now),
    type: "gap_end",
    gap,
    status: nextStatus,
    status_reason: monitor.status_reason,
  });
  return gap;
}

function openTrustGap(monitor, status, reason, now = Date.now()) {
  if (monitor.open_gap?.status === status) return monitor.open_gap;
  closeTrustGap(monitor, status, now);
  monitor.open_gap = {
    status,
    reason,
    started_at: new Date(now).toISOString(),
    started_at_ms: now,
  };
  addEvent({
    ...eventBase(monitor, now),
    type: "gap_start",
    status,
    status_reason: reason,
  });
  return monitor.open_gap;
}

function recordStatusTransition(monitor, previousStatus, nextStatus, reason, now = Date.now()) {
  if (!previousStatus) {
    addEvent({
      ...eventBase(monitor, now),
      type: "status",
      from_status: null,
      to_status: nextStatus,
      status: nextStatus,
      status_reason: reason,
    });
  } else if (previousStatus !== nextStatus) {
    addEvent({
      ...eventBase(monitor, now),
      type: "status",
      from_status: previousStatus,
      to_status: nextStatus,
      status: nextStatus,
      status_reason: reason,
    });
  }

  if (TRUST_GAP_STATUSES.has(nextStatus)) {
    openTrustGap(monitor, nextStatus, reason, now);
  } else if (monitor.open_gap) {
    closeTrustGap(monitor, nextStatus, now);
  }
}

function compactMatchForEvent(match) {
  const payload = match.payload
    ? {
      message_id: match.payload.message_id,
      text_mid: match.payload.text_mid,
      public_message_id: match.payload.public_message_id,
      sender_peer_id: match.payload.sender_peer_id,
      bubble_peer_id: match.payload.bubble_peer_id,
      has_media: match.payload.has_media,
      media_preview_status: match.payload.media_preview_status,
      message_link_status: match.payload.message_link_status,
      owner_link: match.payload.owner_link,
      owner_public_link: match.payload.owner_public_link,
      owner_tg_link: match.payload.owner_tg_link,
      owner_tg_resolve_link: match.payload.owner_tg_resolve_link,
      owner_link_status: match.payload.owner_link_status,
    }
    : null;

  return {
    identity: match.identity,
    audit_identity: match.audit_identity,
    is_edit: Boolean(match.is_edit),
    message_revision: match.message_revision,
    matched_keyword: match.matched_keyword,
    keyword: match.keyword,
    delivery_mode: match.delivery_mode,
    delivery_source: match.delivery_source,
    group_title: match.group_title,
    monitor_hash: match.monitor_hash,
    received_at: match.received_at,
    received_at_ms: match.received_at_ms,
    payload,
  };
}

function messageEventIdentity(event) {
  return event?.audit_identity || event?.identity;
}

function sameMessageEvent(left, right) {
  const leftIdentity = messageEventIdentity(left);
  const rightIdentity = messageEventIdentity(right);
  return Boolean(
    left?.key === right?.key &&
    left?.page_instance_id === right?.page_instance_id &&
    leftIdentity &&
    leftIdentity === rightIdentity
  );
}

function deliveryDedupeKey(match = {}) {
  const chatId = match.monitor_hash || match.current_hash || match.group_title || "unknown_chat";
  const messageId = match.payload?.message_id || match.identity || match.payload?.text_mid || "unknown_message";
  return `telegram:${chatId}:${messageId}`;
}

function deliveryAlertId(match = {}, channel = BROWSER_NOTIFICATION_CHANNEL) {
  return `${channel}:${deliveryDedupeKey(match)}`;
}

function findDeliveryEntry(channel, dedupeKey) {
  return (state.delivery_outbox || []).find((entry) => (
    entry.channel === channel &&
    entry.dedupe_key === dedupeKey &&
    entry.status !== "dropped_stale" &&
    entry.status !== "dropped_queue_full"
  ));
}

function compactMatchForDelivery(match = {}) {
  const ownerTgLink = match.payload?.owner_tg_link || (
    match.payload?.sender_peer_id && /^\d+$/.test(String(match.payload.sender_peer_id))
      ? `tg://user?id=${match.payload.sender_peer_id}`
      : null
  );

  return {
    identity: match.identity,
    audit_identity: match.audit_identity,
    delivery_mode: match.delivery_mode,
    matched_keyword: match.matched_keyword || match.keyword || null,
    group_title: match.group_title,
    monitor_hash: match.monitor_hash,
    current_hash: match.current_hash,
    tab_id: match.tab_id ?? null,
    window_id: match.window_id ?? null,
    url: match.url || null,
    text: truncateText(match.clean_text || match.text || match.raw_text || "", 500),
    observed_at: match.observed_at,
    payload: match.payload
      ? {
        message_id: match.payload.message_id,
        text_mid: match.payload.text_mid,
        message_time: match.payload.message_time,
        public_message_id: match.payload.public_message_id,
        public_message_link: match.payload.public_message_link,
        message_link: match.payload.message_link,
        message_link_status: match.payload.message_link_status,
        sender_name: match.payload.sender_name,
        sender_username: match.payload.sender_username,
        sender_peer_id: match.payload.sender_peer_id,
        owner_link: match.payload.owner_link,
        owner_public_link: match.payload.owner_public_link,
        owner_tg_link: ownerTgLink,
        owner_tg_resolve_link: match.payload.owner_tg_resolve_link,
        owner_link_status: match.payload.owner_link_status || match.payload.dm_link_status,
      }
      : null,
  };
}

function trimDeliveryOutbox(now = Date.now()) {
  state.delivery_outbox = state.delivery_outbox || [];
  state.delivery_archive = normalizeDeliveryArchive(state.delivery_archive);

  for (const entry of state.delivery_outbox) {
    if (
      entry.status === "queued" &&
      entry.created_at_ms &&
      now - entry.created_at_ms > DELIVERY_STALE_AFTER_MS
    ) {
      entry.status = "dropped_stale";
      entry.error = "delivery_stale";
      entry.updated_at = new Date(now).toISOString();
      entry.updated_at_ms = now;
      addEvent({
        type: "delivery_dropped",
        channel: entry.channel,
        status: "dropped_stale",
        status_reason: "delivery_stale",
        dedupe_key: entry.dedupe_key,
        alert_id: entry.alert_id,
        observed_at: entry.updated_at,
        observed_at_ms: now,
      });
    }
  }

  while (state.delivery_outbox.length > MAX_DELIVERY_OUTBOX) {
    const archived = state.delivery_outbox.pop();
    if (!archived) break;

    state.delivery_archive.total += 1;
    const status = String(archived.status || "");
    if (status === "delivered") state.delivery_archive.delivered += 1;
    else if (status === "failed") state.delivery_archive.failed += 1;
    else state.delivery_archive.dropped += 1;

    const isUnsettled = status === "queued" || status === "sending";
    addEvent({
      type: isUnsettled ? "delivery_dropped" : "delivery_archived",
      channel: archived.channel,
      status: isUnsettled ? "dropped_queue_full" : "archived_retention",
      status_reason: isUnsettled ? "delivery_queue_full" : "delivery_retention_pruned",
      archived_status: archived.status || null,
      dedupe_key: archived.dedupe_key,
      alert_id: archived.alert_id,
      observed_at: new Date(now).toISOString(),
      observed_at_ms: now,
    });
  }
}

function addDeliveryEntry(match, channel = BROWSER_NOTIFICATION_CHANNEL) {
  const now = Date.now();
  trimDeliveryOutbox(now);

  const dedupeKey = deliveryDedupeKey(match);
  const existing = findDeliveryEntry(channel, dedupeKey);
  if (existing) return { entry: existing, duplicate: true };

  const entry = {
    id: `${now.toString(36)}-${hashString(`${channel}:${dedupeKey}`)}`,
    channel,
    dedupe_key: dedupeKey,
    alert_id: deliveryAlertId(match, channel),
    status: "queued",
    attempts: 0,
    error: null,
    notification_id: null,
    created_at: new Date(now).toISOString(),
    created_at_ms: now,
    updated_at: new Date(now).toISOString(),
    updated_at_ms: now,
    delivered_at: null,
    delivered_at_ms: null,
    match: compactMatchForDelivery(match),
  };

  state.delivery_outbox.unshift(entry);
  trimDeliveryOutbox(now);
  addEvent({
    type: "delivery_queued",
    channel,
    status: "queued",
    status_reason: channel,
    dedupe_key: dedupeKey,
    alert_id: entry.alert_id,
    group_title: match.group_title,
    monitor_hash: match.monitor_hash,
    tab_id: match.tab_id ?? null,
    observed_at: entry.created_at,
    observed_at_ms: now,
  });
  return { entry, duplicate: false };
}

function relayStatusPatch(patch = {}) {
  const next = {
    enabled: false,
    base_url: DEFAULT_RELAY_URL,
    ...(state.relay || {}),
    ...patch,
  };
  next.base_url = migrateRelayBaseUrl(next.base_url);
  state.relay = next;
  return state.relay;
}

function billingStatusPatch(patch = {}) {
  const next = {
    checked_at: null,
    last_error: null,
    active: false,
    phase: "not_activated",
    entitlement: { active: false, status: "not_activated" },
    ...(state.billing || {}),
    ...patch,
  };
  if (!licenseEnforcementEnabled()) {
    next.configured = false;
    next.last_error = null;
    next.active = true;
    next.phase = "free_release";
    next.release_mode = LICENSE_RELEASE_MODE;
    next.entitlement = {
      ...(next.entitlement || {}),
      ...freeReleaseEntitlement(),
    };
    next.plan = billingPlan();
  } else if (isFreeReleaseBillingState(next)) {
    next.configured = false;
    next.last_error = null;
    next.active = false;
    next.phase = "not_activated";
    next.release_mode = LICENSE_RELEASE_MODE;
    next.entitlement = { active: false, status: "not_activated" };
    next.plan = billingPlan();
  }
  state.billing = next;
  return state.billing;
}

function licenseEnforcementEnabled() {
  return LICENSE_RELEASE_MODE === "licensed";
}

function freeReleaseEntitlement() {
  return {
    active: true,
    status: "free_release",
    state: "free_release",
    accessPath: "free",
    source: "extension_free_release",
    refreshAfter: null,
    offlineUntil: FREE_RELEASE_OFFLINE_UNTIL,
  };
}

function isFreeReleaseBillingState(billing = {}) {
  return billing.release_mode === "free" ||
    billing.phase === "free_release" ||
    billing.plan?.source === "free_release" ||
    billing.entitlement?.source === "extension_free_release" ||
    billing.entitlement?.status === "free_release";
}

function billingPlan() {
  if (!licenseEnforcementEnabled()) {
    return {
      source: "free_release",
      licensing_enforced: false,
      account_url: "https://grpsignal.com/account/",
      pricing_url: "https://grpsignal.com/pricing/",
    };
  }
  return {
    source: "grpsignal_account",
    licensing_enforced: true,
    account_url: "https://grpsignal.com/account/",
    pricing_url: "https://grpsignal.com/pricing/",
  };
}

function ownerTokenHeader() {
  return {};
}

async function setOwnerToken(_token) {
  billingStatusPatch({ last_error: "owner_access_removed_use_license_key" });
  await saveStateNow();
  return { ok: false, error: "owner_access_removed_use_license_key", billing: publicBillingState() };
}

function relayBaseUrl() {
  return migrateRelayBaseUrl(state.relay?.base_url);
}

function relayAuthHeaders(session) {
  return {
    "x-groupalert-install-id": session.install_id,
    "authorization": `Bearer ${session.session_token}`,
  };
}

async function ensureRelaySession(forceNew = false, baseUrl = relayBaseUrl()) {
  const relayUrl = migrateRelayBaseUrl(baseUrl);
  if (!relayUrl) throw new Error("signal_bot_hosted_relay_missing");
  if (!forceNew &&
    state.relay_session?.install_id &&
    state.relay_session?.session_token &&
    state.relay_session?.base_url === relayUrl) {
    return state.relay_session;
  }
  const response = await relayFetch(`${relayUrl}/session`, { method: "POST" });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.ok === false || !payload.session_token) {
    throw new Error(payload.error || `session_http_${response.status}`);
  }
  state.relay_session = { install_id: payload.install_id, session_token: payload.session_token, base_url: relayUrl };
  relayStatusPatch({ base_url: relayUrl, last_error: null });
  await saveStateNow();
  return state.relay_session;
}

// One-click connect: mint a pairing nonce and return the t.me deep link. The
// user just taps Start in Telegram; the nonce rides in the link, never typed.
async function startTelegramPairing() {
  let lastError = "pairing_failed";
  let configError = "";
  const baseUrls = relayCandidateBaseUrls();
  if (!baseUrls.length) {
    relayStatusPatch({ last_error: "signal_bot_hosted_relay_missing", last_error_at: new Date().toISOString() });
    await saveStateNow();
    return { ok: false, error: "signal_bot_hosted_relay_missing" };
  }
  for (const baseUrl of baseUrls) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let response;
      let payload = {};
      try {
        const session = await ensureRelaySession(attempt > 0, baseUrl);
        response = await relayFetch(`${baseUrl}/telegram/pairing`, {
          method: "POST",
          headers: { "content-type": "application/json", ...relayAuthHeaders(session) },
          body: JSON.stringify({}),
        });
        payload = await response.json().catch(() => ({}));
      } catch (error) {
        lastError = `${baseUrl}: ${compactError(error)}`;
        if (state.relay_session?.base_url === baseUrl) state.relay_session = null;
        break;
      }

      if (response.status === 401 && attempt === 0) {
        if (state.relay_session?.base_url === baseUrl) state.relay_session = null;
        await saveStateNow();
        continue;
      }
      if (!response.ok || payload.ok === false || !payload.bot_start_url) {
        lastError = payload.error || (payload.bot_username ? "signal_bot_start_link_missing" : "signal_bot_username_missing");
        if (/telegram_(bot_username|webhook_url)_missing|signal_bot_(username|start_link)_missing/.test(lastError)) {
          if (!configError) configError = lastError;
        }
        break;
      }
      relayStatusPatch({ base_url: baseUrl, last_error: null });
      await saveStateNow();
      return {
        ok: true,
        bot_start_url: payload.bot_start_url,
        bot_username: payload.bot_username || null,
        expires_at: payload.expires_at || null,
      };
    }
  }
  const friendlyError = configError || signalBotConnectionError(lastError);
  relayStatusPatch({ last_error: friendlyError, last_error_at: new Date().toISOString() });
  await saveStateNow();
  return { ok: false, error: friendlyError, detail: lastError };
}

async function refreshTelegramConnection() {
  const session = state.relay_session;
  if (!session?.install_id || !session?.session_token) {
    return { ok: true, telegram: state.telegram_connection };
  }
  const baseUrl = migrateRelayBaseUrl(session.base_url || state.relay?.base_url);
  if (!baseUrl) {
    state.relay_session = null;
    const error = "signal_bot_hosted_relay_missing";
    relayStatusPatch({ last_error: error, last_error_at: new Date().toISOString() });
    await saveStateNow();
    return { ok: false, error, telegram: state.telegram_connection };
  }
  const response = await relayFetch(`${baseUrl}/telegram/connection`, {
    method: "GET",
    headers: { ...relayAuthHeaders(session) },
  }).catch((error) => ({ ok: false, _networkError: compactError(error) }));
  if (response._networkError) {
    const friendlyError = signalBotConnectionError(response._networkError);
    relayStatusPatch({ base_url: baseUrl, last_error: friendlyError, last_error_at: new Date().toISOString() });
    await saveStateNow();
    return { ok: false, error: friendlyError, telegram: state.telegram_connection };
  }
  const payload = await response.json().catch(() => ({}));
  if (response.status === 401) {
    state.relay_session = null;
    state.telegram_connection = { status: "disconnected", connected: false };
    await saveStateNow();
    return { ok: true, telegram: state.telegram_connection };
  }
  if (!response.ok || payload.ok === false) {
    return { ok: false, error: payload.error || `connection_http_${response.status}`, telegram: state.telegram_connection };
  }
  if (payload.telegram_poll?.error && payload.telegram?.connected !== true) {
    return { ok: false, error: payload.telegram_poll.error, telegram: state.telegram_connection };
  }
  state.telegram_connection = payload.telegram || { status: "disconnected", connected: false };
  // Connecting the Signal Bot is the on-switch for Telegram alert delivery.
  const connected = state.telegram_connection.connected === true || state.telegram_connection.status === "connected";
  relayStatusPatch({ base_url: baseUrl, enabled: connected, last_error: null });
  await saveStateNow();
  return { ok: true, telegram: state.telegram_connection };
}

function publicBillingState(now = Date.now()) {
  const billing = billingStatusPatch();
  const entitlement = billing.entitlement || {};
  const offlineUntilMs = Date.parse(entitlement.offlineUntil || entitlement.offline_until || billing.offline_until || "");
  const active = entitlement.active === true && Number.isFinite(offlineUntilMs) && offlineUntilMs > now;
  const phase = active
    ? String(entitlement.state || billing.phase || "active")
    : (billing.configured === false ? "not_activated" : "expired");
  return {
    license_id: entitlement.licenseId || billing.license_id || "",
    device_id: entitlement.deviceId || billing.device_id || "",
    active,
    licensing_enforced: licenseEnforcementEnabled(),
    release_mode: LICENSE_RELEASE_MODE,
    owner: false,
    phase,
    entitlement: {
      ...entitlement,
      active,
      status: active ? String(entitlement.state || "active") : "license_inactive",
    },
    subscription: billing.subscription || null,
    plan: billing.plan || billingPlan(),
    checked_at: billing.checked_at || null,
    refresh_after: entitlement.refreshAfter || billing.refresh_after || null,
    offline_until: entitlement.offlineUntil || billing.offline_until || null,
    checkout_url: billing.checkout_url || "https://grpsignal.com/account/",
    last_error: billing.last_error || null,
  };
}

async function refreshBillingStatus() {
  if (!licenseEnforcementEnabled()) {
    billingStatusPatch({ checked_at: new Date().toISOString() });
    await saveStateNow();
    return { ok: true, error: null, billing: publicBillingState() };
  }
  const helper = state.helper || {};
  if (!helper.enabled || !helper.token) {
    billingStatusPatch({
      configured: false,
      checked_at: new Date().toISOString(),
      last_error: "helper_license_required",
      entitlement: { active: false, status: "helper_license_required" },
      plan: billingPlan(),
    });
    await saveStateNow();
    return { ok: false, error: "helper_license_required", billing: publicBillingState() };
  }
  try {
    const response = await fetch(helperEndpoint("/local/v1/license/status"), {
      method: "GET",
      headers: { "X-GroupSignal-Token": helper.token },
      signal: AbortSignal.timeout(3000),
    });
    const payload = await response.json().catch(() => ({}));
    const checkedAt = new Date().toISOString();
    if (!response.ok || payload.ok === false) {
      billingStatusPatch({
        configured: false,
        checked_at: checkedAt,
        last_error: payload.error || `license_status_http_${response.status}`,
        entitlement: { active: false, status: payload.error || "license_status_failed" },
        plan: billingPlan(),
      });
      await saveStateNow();
      return { ok: false, error: state.billing.last_error, billing: publicBillingState() };
    }
    billingStatusPatch({
      configured: payload.configured === true,
      license: payload.license || null,
      signed_entitlement: payload.signedEntitlement || null,
      entitlement: payload.entitlement || { active: false, status: "not_activated" },
      phase: payload.entitlement?.state || (payload.configured ? "unknown" : "not_activated"),
      plan: billingPlan(),
      checked_at: checkedAt,
      last_error: payload.configured ? null : "license_not_activated",
    });
    await saveStateNow();
    const billing = publicBillingState();
    return { ok: billing.active, error: billing.active ? null : billing.last_error, billing };
  } catch (error) {
    const cached = publicBillingState();
    billingStatusPatch({
      plan: billingPlan(),
      checked_at: new Date().toISOString(),
      last_error: cached.active ? null : compactError(error),
    });
    await saveStateNow();
    return { ok: cached.active, error: cached.active ? null : state.billing.last_error, billing: publicBillingState() };
  }
}

async function startBillingCheckout(plan = "annual") {
  const checkoutUrl = licenseEnforcementEnabled()
    ? `https://grpsignal.com/pricing/?plan=${encodeURIComponent(plan === "monthly" ? "monthly" : "annual")}`
    : billingPlan().account_url;
  billingStatusPatch({
    plan: billingPlan(),
    checkout_url: checkoutUrl,
    checked_at: new Date().toISOString(),
    last_error: licenseEnforcementEnabled() ? "checkout_moved_to_account" : null,
  });
  try {
    chrome.tabs.create({ url: checkoutUrl });
  } catch { }
  await saveStateNow();
  return {
    ok: Boolean(checkoutUrl),
    checkout_url: checkoutUrl,
    error: null,
    billing: publicBillingState(),
  };
}

function billingAllowsMonitoring() {
  return !licenseEnforcementEnabled() || publicBillingState().active === true;
}

function billingExpiredError() {
  const billing = publicBillingState();
  return billing.active ? null : "license_required";
}

async function markBillingError(error) {
  billingStatusPatch({
    checked_at: new Date().toISOString(),
    last_error: error,
  });
  await saveStateNow();
}

function deliverySettingsPatch(patch = {}) {
  const previousDeliverySettings = state.delivery_settings || {};
  state.delivery_settings = {
    browser_notifications_enabled: DEFAULT_BROWSER_NOTIFICATIONS_ENABLED,
    browser_notifications_user_set: false,
    ...previousDeliverySettings,
    ...patch,
  };
  return state.delivery_settings;
}

function browserNotificationsEnabled() {
  return state.delivery_settings?.browser_notifications_enabled === true;
}

function notificationOptionsForMatch(match = {}) {
  const group = match.group_title || match.monitor_hash || "Telegram";
  const keyword = match.matched_keyword || match.keyword || "keyword";
  const mode = match.delivery_mode === "backfill" ? "BACKFILL" : "LIVE";
  const text = truncateText(match.clean_text || match.text || match.raw_text || "", 180);
  return {
    type: "basic",
    iconUrl: chrome.runtime.getURL(NOTIFICATION_ICON_PATH),
    title: `grpsignal Telegram ${mode}: ${group}`,
    message: `${keyword}: ${text || "(no text preview)"}`,
    priority: 2,
    requireInteraction: match.delivery_mode === "backfill" ? false : true,
  };
}

function createBrowserNotification(notificationId, options) {
  return new Promise((resolve) => {
    try {
      if (!chrome.notifications?.create) {
        resolve({ ok: false, error: "notifications_unavailable" });
        return;
      }
      chrome.notifications.create(notificationId, options, (createdId) => {
        const error = chrome.runtime.lastError?.message;
        resolve(error ? { ok: false, error } : { ok: true, notification_id: createdId || notificationId });
      });
    } catch (error) {
      resolve({ ok: false, error: compactError(error) });
    }
  });
}

async function deliverBrowserNotification(entry, match) {
  const now = Date.now();
  entry.attempts = (entry.attempts || 0) + 1;
  entry.status = "sending";
  entry.updated_at = new Date(now).toISOString();
  entry.updated_at_ms = now;

  const notificationId = `ga_${hashString(entry.alert_id)}`;
  const result = await createBrowserNotification(notificationId, notificationOptionsForMatch(match));
  const completedAt = Date.now();
  entry.notification_id = result.notification_id || notificationId;
  entry.updated_at = new Date(completedAt).toISOString();
  entry.updated_at_ms = completedAt;

  if (result.ok) {
    entry.status = "delivered";
    entry.delivered_at = entry.updated_at;
    entry.delivered_at_ms = completedAt;
    entry.error = null;
  } else {
    entry.status = "failed";
    entry.error = result.error || "notification_failed";
  }

  addEvent({
    type: "delivery_result",
    channel: entry.channel,
    status: entry.status,
    status_reason: entry.error || "notification_created",
    dedupe_key: entry.dedupe_key,
    alert_id: entry.alert_id,
    notification_id: entry.notification_id,
    group_title: match.group_title,
    monitor_hash: match.monitor_hash,
    tab_id: match.tab_id ?? null,
    observed_at: entry.updated_at,
    observed_at_ms: completedAt,
  });
  scheduleSave();
  return entry;
}

function relayAlertPayload(entry) {
  const billing = publicBillingState();
  return {
    license_id: billing.license_id || null,
    billing_install_id: billing.license_id || billing.device_id || null,
    entitlement: billing.entitlement,
    dedupe_key: entry.dedupe_key,
    alert_id: entry.alert_id,
    channel: TELEGRAM_RELAY_CHANNEL,
    created_at: entry.created_at,
    match: entry.match,
  };
}

async function postRelayAlert(entry) {
  const baseUrl = relayBaseUrl();
  if (!baseUrl) {
    return { ok: false, error: "signal_bot_hosted_relay_missing", payload: {} };
  }
  const billingError = billingExpiredError();
  if (billingError) {
    await markBillingError(billingError);
    return { ok: false, error: billingError, payload: { billing: publicBillingState() } };
  }
  const relaySession = state.relay_session?.base_url === baseUrl ? state.relay_session : null;
  const response = await relayFetch(`${baseUrl}/alert`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...ownerTokenHeader(),
      ...(relaySession?.install_id && relaySession?.session_token
        ? relayAuthHeaders(relaySession)
        : {}),
    },
    body: JSON.stringify(relayAlertPayload(entry)),
  });
  const payload = await response.json().catch(() => ({}));
  if (payload.billing) billingStatusPatch({ ...payload.billing, checked_at: new Date().toISOString() });
  if (!response.ok || payload.ok === false) {
    return { ok: false, error: payload.error || `relay_http_${response.status}`, payload };
  }
  return { ok: true, payload };
}

async function deliverTelegramRelay(entry) {
  const now = Date.now();
  entry.attempts = (entry.attempts || 0) + 1;
  entry.status = "sending";
  entry.error = null;
  entry.updated_at = new Date(now).toISOString();
  entry.updated_at_ms = now;

  let result;
  try {
    result = await postRelayAlert(entry);
  } catch (error) {
    result = { ok: false, error: compactError(error) };
  }

  const completedAt = Date.now();
  entry.updated_at = new Date(completedAt).toISOString();
  entry.updated_at_ms = completedAt;

  if (result.ok) {
    entry.status = "delivered";
    entry.delivered_at = entry.updated_at;
    entry.delivered_at_ms = completedAt;
    entry.error = null;
    entry.relay_delivery = result.payload?.delivery || null;
    relayStatusPatch({
      last_error: null,
      last_delivery_at: entry.delivered_at,
    });
  } else {
    entry.status = "failed";
    entry.error = result.error || "relay_delivery_failed";
    relayStatusPatch({
      last_error: entry.error,
      last_error_at: entry.updated_at,
    });
  }

  addEvent({
    type: "delivery_result",
    channel: entry.channel,
    status: entry.status,
    status_reason: entry.error || "relay_delivered",
    dedupe_key: entry.dedupe_key,
    alert_id: entry.alert_id,
    group_title: entry.match?.group_title,
    monitor_hash: entry.match?.monitor_hash,
    tab_id: entry.match?.tab_id ?? null,
    observed_at: entry.updated_at,
    observed_at_ms: completedAt,
  });
  scheduleSave();
  return entry;
}

async function enqueueMatchDeliveries(match) {
  if (helperAccessBlocksMonitoring()) {
    addEvent({
      type: "delivery_result",
      channel: "helper_access",
      status: "failed",
      status_reason: "helper_access_required",
      dedupe_key: deliveryDedupeKey(match),
      alert_id: deliveryAlertId(match, "helper_access"),
      group_title: match.group_title,
      monitor_hash: match.monitor_hash,
      tab_id: match.tab_id ?? null,
      observed_at: new Date().toISOString(),
      observed_at_ms: Date.now(),
    });
    scheduleSave();
    return null;
  }
  const billingError = billingExpiredError();
  if (billingError) {
    await markBillingError(billingError);
    addEvent({
      type: "delivery_result",
      channel: "billing",
      status: "failed",
      status_reason: billingError,
      dedupe_key: deliveryDedupeKey(match, "billing"),
      alert_id: deliveryAlertId(match, "billing"),
      group_title: match.group_title,
      monitor_hash: match.monitor_hash,
      tab_id: match.tab_id ?? null,
      observed_at: new Date().toISOString(),
      observed_at_ms: Date.now(),
    });
    scheduleSave();
    return null;
  }
  let primaryEntry = null;
  if (browserNotificationsEnabled()) {
    const { entry: browserEntry, duplicate: browserDuplicate } = addDeliveryEntry(match, BROWSER_NOTIFICATION_CHANNEL);
    primaryEntry = browserEntry;
    if (!browserDuplicate) await deliverBrowserNotification(browserEntry, match);
  }

  if (state.relay?.enabled) {
    const { entry: relayEntry, duplicate: relayDuplicate } = addDeliveryEntry(match, TELEGRAM_RELAY_CHANNEL);
    if (!primaryEntry) primaryEntry = relayEntry;
    if (!relayDuplicate) await deliverTelegramRelay(relayEntry);
  }

  return primaryEntry;
}

async function retryFailedDeliveries() {
  const failedEntries = (state.delivery_outbox || []).filter((entry) => (
    (entry.channel === BROWSER_NOTIFICATION_CHANNEL || entry.channel === TELEGRAM_RELAY_CHANNEL) &&
    entry.status === "failed"
  ));

  for (const entry of failedEntries) {
    entry.status = "queued";
    entry.error = null;
    if (entry.channel === TELEGRAM_RELAY_CHANNEL) {
      await deliverTelegramRelay(entry);
    } else {
      await deliverBrowserNotification(entry, {
        ...(entry.match || {}),
        keyword: entry.match?.matched_keyword,
        matched_keyword: entry.match?.matched_keyword,
        clean_text: entry.match?.text,
        text: entry.match?.text,
      });
    }
  }

  await saveStateNow();
  return { retried: failedEntries.length };
}

async function clearExtensionDashboardState() {
  const relay = state.relay || {};
  const deliverySettings = state.delivery_settings || {};
  const billing = state.billing || {};
  const helper = state.helper || {};
  const telegramConnection = state.telegram_connection || { status: "disconnected", connected: false };
  const extensionInstanceId = ensureExtensionInstanceId();
  state = {
    monitors: {},
    matches: [],
    raw_messages: [],
    delivery_outbox: [],
    delivery_archive: {},
    delivery_settings: deliverySettings,
    relay,
    billing,
    helper,
    telegram_connection: telegramConnection,
    extension_instance_id: extensionInstanceId,
    events: [],
    updated_at: new Date().toISOString(),
  };
  normalizeState();
  clearHelperHistoryLimitState();
  await saveStateNow();
}

async function setRelayEnabled(enabled) {
  relayStatusPatch({
    enabled: Boolean(enabled),
    updated_at: new Date().toISOString(),
  });
  await saveStateNow();
  return state.relay;
}

async function setBrowserNotificationsEnabled(enabled) {
  deliverySettingsPatch({
    browser_notifications_enabled: Boolean(enabled),
    browser_notifications_user_set: true,
    updated_at: new Date().toISOString(),
  });
  await saveStateNow();
  return state.delivery_settings;
}

function latestOwnerPayload() {
  const match = (state.matches || []).find((item) => {
    const payload = item?.payload || {};
    return payload.sender_peer_id || payload.owner_public_link || payload.owner_link || payload.owner_tg_link || payload.owner_tg_resolve_link;
  });
  return match?.payload || null;
}

async function sendRelayTestAlert() {
  relayStatusPatch({ enabled: true });
  const now = Date.now();
  const ownerPayload = latestOwnerPayload();
  const match = {
    identity: `relay-test:${now}`,
    audit_identity: `relay-test:${now}`,
    delivery_mode: "live",
    matched_keyword: "test",
    group_title: "grpsignal Relay Test",
    monitor_hash: ownerPayload?.public_username ? `#@${ownerPayload.public_username}` : "#relay_test",
    current_hash: ownerPayload?.public_username ? `#@${ownerPayload.public_username}` : "#relay_test",
    tab_id: null,
    window_id: null,
    url: null,
    text: ownerPayload ? "Open profile link test using the latest captured sender." : "Relay test alert from the grpsignal extension.",
    observed_at: new Date(now).toISOString(),
    payload: {
      message_id: `relay-test-${now}`,
      message_time: new Date(now).toISOString(),
      ...(ownerPayload
        ? {
          public_message_id: ownerPayload.public_message_id || null,
          public_message_link: ownerPayload.public_message_link || null,
          message_link: ownerPayload.message_link || null,
          message_link_status: ownerPayload.message_link_status || null,
          sender_name: ownerPayload.sender_name || null,
          sender_username: ownerPayload.sender_username || null,
          sender_peer_id: ownerPayload.sender_peer_id || null,
          owner_link: ownerPayload.owner_link || null,
          owner_public_link: ownerPayload.owner_public_link || null,
          owner_tg_link: ownerPayload.owner_tg_link || null,
          owner_tg_resolve_link: ownerPayload.owner_tg_resolve_link || null,
          owner_link_status: ownerPayload.owner_link_status || ownerPayload.dm_link_status || null,
        }
        : {}),
    },
  };
  const { entry } = addDeliveryEntry(match, TELEGRAM_RELAY_CHANNEL);
  const delivered = await deliverTelegramRelay(entry);
  await saveStateNow();
  return delivered;
}

// --- Workspace Helper (local desktop companion) status push ---------------
// Status reporting to the localhost helper app. Temporary transport failures
// are recorded without clearing pairing; explicit Helper access denial pauses
// monitoring and local alert delivery.

const helperPushLog = {};
const HELPER_KEYWORD_WORDS_KEY = "groupalert_telegram_monitor_keyword_custom_words";
const HELPER_NEGATIVE_WORDS_KEY = "groupalert_telegram_monitor_keyword_negative_words";
const HELPER_KEYWORD_CONFIG_BY_HASH_KEY = "groupalert_telegram_monitor_keyword_config_by_hash_v1";
let helperActiveTerms = null;
let helperNegativeTerms = null;
const HELPER_COMMAND_WAIT_MS = 25000;
const HELPER_COMMAND_RETRY_MS = 2000;
const HELPER_PENDING_START_TTL_MS = 45000;
const HELPER_STOP_SUPPRESS_MS = 60000;
const HELPER_TAB_WAKE_MIN_INTERVAL_MS = 5000;
let helperCommandPollTimer = null;
let helperCommandPollInFlight = false;
let helperTabWakeInFlight = false;
let helperLastTabWakeAt = 0;
let helperAccessPauseInFlight = false;
let helperPairingAttemptSeq = 0;

function parseHelperTermList(value) {
  if (KeywordFilterConfig) return KeywordFilterConfig.normalizeTermList(value);
  return String(value || "")
    .split(/[,\n;]+/)
    .map((term) => term.trim())
    .filter((term) => term && !/^(undefined|null)$/i.test(term))
    .slice(0, 200);
}

function normalizeKeywordScope(value) {
  if (KeywordFilterConfig) return KeywordFilterConfig.normalizeKeywordScope(value);
  const scope = String(value || "").trim().toLowerCase();
  if (/^#@[a-z0-9_]{3,64}$/.test(scope)) return scope;
  if (/^#-\d{3,32}$/.test(scope)) return scope;
  return "";
}

function monitorForKeywordScope(scope) {
  const normalized = normalizeKeywordScope(scope);
  return Object.values(state.monitors || {}).find((monitor) =>
    normalizeKeywordScope(monitor.monitor_hash) === normalized ||
    normalizeKeywordScope(monitor.current_hash) === normalized
  ) || null;
}

function helperConfigTerms(config = {}, key) {
  if (key === "words") return parseHelperTermList(config.words ?? config.keyword_words);
  return parseHelperTermList(config.negative_words ?? config.negative_keywords ?? config.negativeKeywords);
}

async function updateScopedKeywordConfig(target, patch = {}) {
  const scope = normalizeKeywordScope(target);
  if (!scope) return false;
  const result = await chrome.storage.local.get(HELPER_KEYWORD_CONFIG_BY_HASH_KEY);
  const configs = result?.[HELPER_KEYWORD_CONFIG_BY_HASH_KEY] &&
    typeof result[HELPER_KEYWORD_CONFIG_BY_HASH_KEY] === "object"
    ? { ...result[HELPER_KEYWORD_CONFIG_BY_HASH_KEY] }
    : {};
  const previous = configs[scope] && typeof configs[scope] === "object" ? configs[scope] : {};
  const next = {
    ...previous,
    ...patch,
    updated_at: new Date().toISOString(),
  };
  configs[scope] = next;
  await chrome.storage.local.set({ [HELPER_KEYWORD_CONFIG_BY_HASH_KEY]: configs });

  const monitor = monitorForKeywordScope(scope);
  if (monitor) {
    if (Object.prototype.hasOwnProperty.call(patch, "words")) {
      monitor.keyword = patch.words;
      monitor.keywords = parseHelperTermList(patch.words);
    }
    if (Object.prototype.hasOwnProperty.call(patch, "negative_words")) {
      monitor.negative_keywords = parseHelperTermList(patch.negative_words);
    }
    if (Object.prototype.hasOwnProperty.call(patch, "match_mode")) monitor.keyword_match_mode = patch.match_mode;
    if (Object.prototype.hasOwnProperty.call(patch, "price_min")) monitor.price_min = patch.price_min;
    if (Object.prototype.hasOwnProperty.call(patch, "price_max")) monitor.price_max = patch.price_max;
    if (Object.prototype.hasOwnProperty.call(patch, "lookback_ms")) monitor.lookback_ms = normalizeLookbackMs(patch.lookback_ms);
  }
  return true;
}

async function addScopedKeywordTerm(target, value, negative = false) {
  const scope = normalizeKeywordScope(target);
  if (!scope) return false;
  const result = await chrome.storage.local.get(HELPER_KEYWORD_CONFIG_BY_HASH_KEY);
  const configs = result?.[HELPER_KEYWORD_CONFIG_BY_HASH_KEY] &&
    typeof result[HELPER_KEYWORD_CONFIG_BY_HASH_KEY] === "object"
    ? result[HELPER_KEYWORD_CONFIG_BY_HASH_KEY]
    : {};
  const config = configs[scope] && typeof configs[scope] === "object" ? configs[scope] : {};
  const monitor = monitorForKeywordScope(scope);
  const key = negative ? "negative_words" : "words";
  const existing = helperConfigTerms(config, negative ? "negative_words" : "words");
  if (!existing.length && monitor) {
    existing.push(...(negative ? monitor.negative_keywords || [] : monitor.keywords || []));
  }
  if (existing.some((term) => term.toLowerCase() === value.toLowerCase())) return false;
  existing.push(value);
  return updateScopedKeywordConfig(scope, { [key]: existing.join(", ") });
}

async function refreshHelperTerms() {
  try {
    const result = await chrome.storage.local.get([
      HELPER_KEYWORD_WORDS_KEY,
      HELPER_NEGATIVE_WORDS_KEY,
      HELPER_KEYWORD_CONFIG_BY_HASH_KEY,
    ]);
    helperActiveTerms = parseHelperTermList(result?.[HELPER_KEYWORD_WORDS_KEY]);
    helperNegativeTerms = parseHelperTermList(result?.[HELPER_NEGATIVE_WORDS_KEY]);
  } catch {
    helperActiveTerms = [];
    helperNegativeTerms = [];
  }
}

try {
  chrome.storage?.onChanged?.addListener((changes, areaName) => {
    if (areaName !== "local") return;
    if (HELPER_KEYWORD_WORDS_KEY in changes ||
      HELPER_NEGATIVE_WORDS_KEY in changes ||
      HELPER_KEYWORD_CONFIG_BY_HASH_KEY in changes) {
      refreshHelperTerms();
    }
  });
} catch { }
refreshHelperTerms();

// Commands come from the helper's long-poll endpoint. Source-status responses
// still carry commands as a compatibility fallback, but both paths use the same
// id-aware executor and result ACKs.
function monitorScope(monitor = {}) {
  return normalizeKeywordScope(monitor.monitor_hash || monitor.current_hash || "");
}

function monitorScopeFromPayload(payload = {}) {
  return normalizeKeywordScope(payload.monitor_hash || payload.current_hash || "");
}

function monitorEntriesByHash(target) {
  const normalized = normalizeKeywordScope(target);
  if (!normalized) return [];
  return Object.entries(state.monitors || {}).filter(([, monitor]) => monitorScope(monitor) === normalized);
}

function monitorByHash(target) {
  return monitorEntriesByHash(target)
    .map(([, monitor]) => monitor)
    .find((monitor) => monitor.tab_id != null) || null;
}

function retireDuplicateMonitors(scope, keepKey) {
  const normalized = normalizeKeywordScope(scope);
  if (!normalized) return false;
  let changed = false;
  for (const [key, monitor] of monitorEntriesByHash(normalized)) {
    if (key === keepKey) continue;
    if (monitor.tab_id != null) {
      try {
        chrome.tabs.sendMessage(monitor.tab_id, { type: "groupalert_telegram_monitor_deactivate" });
      } catch { }
    }
    removeMonitorRecord(key, {
      status: "stopped",
      statusReason: "duplicate_hash",
    });
    changed = true;
  }
  return changed;
}

function dedupeMonitorsByHash() {
  const keepByScope = new Map();
  const entries = Object.entries(state.monitors || {}).sort(([, left], [, right]) =>
    (Number(right.received_at_ms) || 0) - (Number(left.received_at_ms) || 0)
  );
  let changed = false;
  for (const [key, monitor] of entries) {
    const scope = monitorScope(monitor);
    if (!scope) continue;
    if (!keepByScope.has(scope)) keepByScope.set(scope, key);
  }
  for (const [scope, keepKey] of keepByScope) {
    changed = retireDuplicateMonitors(scope, keepKey) || changed;
  }
  return changed;
}

function isValidHelperPort(port) {
  return Number.isInteger(port) && port >= 1024 && port <= 65535;
}

function helperPortCandidates(preferredPort) {
  const ports = [HELPER_DEFAULT_PORT];
  const preferred = Number(preferredPort);
  if (isValidHelperPort(preferred) && !ports.includes(preferred)) ports.push(preferred);
  for (let port = HELPER_DEFAULT_PORT + 1; port <= HELPER_FALLBACK_PORT_END; port += 1) {
    if (!ports.includes(port)) ports.push(port);
  }
  return ports;
}

function rememberHelperPort(port) {
  if (!isValidHelperPort(Number(port))) return false;
  if (!state.helper || typeof state.helper !== "object") state.helper = {};
  if (Number(state.helper.port) === Number(port)) return false;
  state.helper.port = Number(port);
  scheduleSave();
  return true;
}

function helperEndpoint(path, portOverride) {
  const helper = state.helper || {};
  const port = Number(portOverride) || Number(helper.port) || HELPER_DEFAULT_PORT;
  return `http://127.0.0.1:${port}${path}`;
}

async function discoverHelperPort() {
  const helper = state.helper || {};
  if (!helper.enabled || !helper.token) return null;
  for (const port of helperPortCandidates(helper.port)) {
    try {
      const response = await fetch(helperEndpoint("/local/v1/health", port), {
        method: "GET",
        headers: {
          "X-GroupSignal-Token": helper.token,
        },
        signal: AbortSignal.timeout(HELPER_DISCOVERY_TIMEOUT_MS),
      });
      if (response.ok) {
        rememberHelperPort(port);
        return port;
      }
    } catch { }
  }
  return null;
}

function helperCommandId(command) {
  return String(command?.id || command?.commandId || "").trim();
}

function helperCommandTarget(command) {
  return normalizeKeywordScope(command?.target || "");
}

function getHelperPendingStarts() {
  if (!state.helper || typeof state.helper !== "object") state.helper = {};
  const pending = state.helper.pending_starts &&
    typeof state.helper.pending_starts === "object"
    ? state.helper.pending_starts
    : {};
  state.helper.pending_starts = pending;
  return pending;
}

function getHelperStoppedHashes() {
  if (!state.helper || typeof state.helper !== "object") state.helper = {};
  const stopped = state.helper.stopped_at_by_hash &&
    typeof state.helper.stopped_at_by_hash === "object"
    ? state.helper.stopped_at_by_hash
    : {};
  state.helper.stopped_at_by_hash = stopped;
  return stopped;
}

function pruneHelperStoppedHashes(now = Date.now()) {
  const stopped = getHelperStoppedHashes();
  let changed = false;
  for (const [target, stoppedAt] of Object.entries(stopped)) {
    if (now - Number(stoppedAt || 0) > HELPER_STOP_SUPPRESS_MS) {
      delete stopped[target];
      changed = true;
    }
  }
  if (changed) scheduleSave();
}

function helperStopSuppressed(target, now = Date.now()) {
  const normalized = normalizeKeywordScope(target || "");
  if (!normalized) return false;
  pruneHelperStoppedHashes(now);
  const stoppedAt = Number(getHelperStoppedHashes()[normalized] || 0);
  return Boolean(stoppedAt && now - stoppedAt <= HELPER_STOP_SUPPRESS_MS);
}

function markHelperStopped(target, tabId) {
  const normalized = normalizeKeywordScope(target || "");
  if (!normalized) return false;
  const pending = getHelperPendingStarts();
  delete pending[normalized];
  getHelperStoppedHashes()[normalized] = Date.now();
  if (tabId != null) {
    state.helper.stopped_tabs = {
      ...(state.helper.stopped_tabs || {}),
      [normalized]: tabId,
    };
  }
  scheduleSave();
  return true;
}

function clearHelperStopped(target, clearStoppedTab = true) {
  const normalized = normalizeKeywordScope(target || "");
  if (!normalized) return false;
  let changed = false;
  const stopped = getHelperStoppedHashes();
  if (normalized in stopped) {
    delete stopped[normalized];
    changed = true;
  }
  if (clearStoppedTab && state.helper?.stopped_tabs && normalized in state.helper.stopped_tabs) {
    delete state.helper.stopped_tabs[normalized];
    changed = true;
  }
  if (changed) scheduleSave();
  return changed;
}

async function postHelperCommandResult(command, status, message = "") {
  const helper = state.helper || {};
  const id = helperCommandId(command);
  const target = helperCommandTarget(command);
  if (!helper.enabled || !helper.token || !id) return false;
  const body = JSON.stringify({
    id,
    source: "telegram",
    target,
    extensionInstanceId: ensureExtensionInstanceId(),
    browser: helperBrowserId(),
    browserBrands: helperBrowserBrands(),
    browserUserAgent: helperBrowserUserAgent(),
    status,
    message,
  });
  const send = (port) => fetch(helperEndpoint("/local/v1/command-results", port), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-GroupSignal-Token": helper.token,
    },
    body,
    signal: AbortSignal.timeout(3000),
  });
  try {
    const firstPort = Number(helper.port) || HELPER_DEFAULT_PORT;
    let response = await send(firstPort);
    if (!response.ok) {
      const discoveredPort = await discoverHelperPort();
      if (discoveredPort && discoveredPort !== firstPort) {
        response = await send(discoveredPort);
      }
    }
    return response.ok;
  } catch {
    const discoveredPort = await discoverHelperPort();
    if (!discoveredPort) return false;
    try {
      const response = await send(discoveredPort);
      return response.ok;
    } catch {
      return false;
    }
  }
}

function pruneHelperPendingStarts() {
  const pending = getHelperPendingStarts();
  const now = Date.now();
  let changed = false;
  Object.entries(pending).forEach(([target, entry]) => {
    if (!entry || now - Number(entry.created_at_ms || 0) > HELPER_PENDING_START_TTL_MS) {
      delete pending[target];
      changed = true;
      if (entry?.command) {
        postHelperCommandResult(entry.command, "window_not_found", "Telegram window did not report in.");
      }
    }
  });
  if (changed) scheduleSave();
}

function rememberHelperPendingStart(command, target) {
  const pending = getHelperPendingStarts();
  pending[target] = {
    command,
    target,
    created_at_ms: Date.now(),
  };
  scheduleSave();
}

async function activateHelperTab(tabId, command, target, message = "Monitoring started.") {
  try {
    await chrome.tabs.sendMessage(tabId, {
      type: "groupalert_telegram_monitor_activate",
      lookback_ms: 0,
    });
    await postHelperCommandResult(command, "started", message);
    clearHelperStopped(target);
    scheduleSave();
    return true;
  } catch (error) {
    await postHelperCommandResult(command, "failed", compactError(error));
    return false;
  }
}

async function helperTabIdForTarget(target) {
  const normalized = normalizeKeywordScope(target || "");
  if (!normalized) return null;
  const candidates = [
    monitorByHash(normalized)?.tab_id,
    state.helper?.known_tabs?.[normalized],
    state.helper?.stopped_tabs?.[normalized],
  ];
  for (const tabId of candidates) {
    if (tabId != null && await checkTabExists(tabId)) return tabId;
  }
  if (!chrome.tabs?.query) return null;
  const tabs = await chrome.tabs.query({ url: TELEGRAM_WEB_TAB_URLS }).catch(() => []);
  for (const tab of tabs) {
    const hash = normalizeKeywordScope(telegramHashFromUrl(tab.url));
    if (hash === normalized && tab?.id != null) {
      state.helper.known_tabs = { ...(state.helper.known_tabs || {}), [normalized]: tab.id };
      scheduleSave();
      return tab.id;
    }
  }
  return null;
}

async function focusHelperTarget(target) {
  const normalized = normalizeKeywordScope(target || "");
  const tabId = await helperTabIdForTarget(normalized);
  if (tabId == null) {
    return { status: "window_not_found", message: "Telegram window was not found." };
  }
  try {
    const tab = await chrome.tabs.get(tabId);
    let focused = false;
    let focusError = "";
    if (tab?.windowId != null && chrome.windows?.update) {
      try {
        await chrome.windows.update(tab.windowId, { focused: true });
        focused = true;
      } catch (error) {
        focusError = compactError(error);
      }
    }
    if (chrome.tabs?.update) {
      try {
        await chrome.tabs.update(tabId, { active: true });
        focused = true;
      } catch (error) {
        focusError = focusError || compactError(error);
      }
    }
    if (!focused) return { status: "failed", message: focusError || "Could not focus the window." };
    return { status: "focused", message: "Window focused." };
  } catch (error) {
    if (/No tab with id|Invalid tab/i.test(String(error))) {
      if (state.helper?.known_tabs?.[normalized] === tabId) delete state.helper.known_tabs[normalized];
      if (state.helper?.stopped_tabs?.[normalized] === tabId) delete state.helper.stopped_tabs[normalized];
      scheduleSave();
      return { status: "window_not_found", message: "Telegram window was not found." };
    }
    return { status: "failed", message: compactError(error) };
  }
}

function normalizeHelperPriceBound(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  const number = Number(text);
  if (!Number.isFinite(number) || number < 0) return null;
  return String(Math.floor(number));
}

function normalizeHelperFilterProfile(value) {
  let payload;
  try {
    payload = typeof value === "string" ? JSON.parse(value) : value;
  } catch {
    return { ok: false, error: "Filter profile is not valid JSON." };
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, error: "Filter profile must be an object." };
  }
  const words = parseHelperTermList(payload.keywords ?? payload.words).slice(0, 200);
  const negativeWords = parseHelperTermList(
    payload.negativeKeywords ?? payload.negative_keywords ?? payload.excludedWords,
  ).slice(0, 200);
  const matchMode = String(payload.matchMode ?? payload.match_mode ?? "any").toLowerCase();
  if (matchMode !== "any" && matchMode !== "all") {
    return { ok: false, error: "Match mode must be any or all." };
  }
  const priceMin = normalizeHelperPriceBound(payload.priceMin ?? payload.price_min);
  const priceMax = normalizeHelperPriceBound(payload.priceMax ?? payload.price_max);
  if (priceMin === null || priceMax === null) {
    return { ok: false, error: "Price filters must be whole numbers." };
  }
  if (priceMin && priceMax && Number(priceMin) > Number(priceMax)) {
    return { ok: false, error: "Min price cannot be greater than max price." };
  }
  const lookbackMs = normalizeLookbackMs(payload.lookbackMs ?? payload.lookback_ms);
  return {
    ok: true,
    profile: {
      words: words.join(", "),
      negative_words: negativeWords.join(", "),
      match_mode: matchMode,
      price_min: priceMin,
      price_max: priceMax,
      lookback_ms: lookbackMs,
    },
  };
}

async function applyLookbackToTarget(target, lookbackMs) {
  const tabId = await helperTabIdForTarget(target);
  if (tabId == null) return;
  await chrome.tabs.sendMessage(tabId, {
    type: "groupalert_telegram_monitor_set_lookback",
    lookback_ms: normalizeLookbackMs(lookbackMs),
  }).catch(() => { });
}

async function runHelperInstanceCommand(command, type, value) {
  if (command?.instanceId && command.instanceId !== ensureExtensionInstanceId()) {
    await postHelperCommandResult(command, "failed", "Wrong extension instance.");
    return true;
  }
  if (type === "signal_bot_connect") {
    const result = await startTelegramPairing();
    if (result.ok && result.bot_start_url) {
      await chrome.tabs.create({ url: result.bot_start_url }).catch(() => { });
      await postHelperCommandResult(command, "opened", "Telegram Signal Bot opened.");
      return true;
    }
    await postHelperCommandResult(command, "failed", result.error || "Signal Bot connection failed.");
    return true;
  }
  if (type === "signal_bot_refresh") {
    const result = await refreshTelegramConnection();
    await postHelperCommandResult(command, result.ok ? "refreshed" : "failed", result.error || "Signal Bot status refreshed.");
    return true;
  }
  if (type === "set_browser_notifications") {
    await setBrowserNotificationsEnabled(value === "true");
    await postHelperCommandResult(command, "updated", "Browser notification setting updated.");
    return true;
  }
  if (type === "billing_refresh") {
    const result = await refreshBillingStatus();
    await postHelperCommandResult(command, result.ok ? "refreshed" : "failed", result.error || "Billing refreshed.");
    return true;
  }
  if (type === "billing_checkout") {
    const result = await startBillingCheckout(value === "monthly" ? "monthly" : "annual");
    if (result.checkout_url) await chrome.tabs.create({ url: result.checkout_url }).catch(() => { });
    await postHelperCommandResult(command, result.checkout_url ? "opened" : "failed", result.error || "Checkout opened.");
    return true;
  }
  if (type === "set_owner_token") {
    const result = await setOwnerToken(value);
    await postHelperCommandResult(command, result.ok ? "updated" : "failed", result.error || "Use a license key in Workspace Helper.");
    return true;
  }
  if (type === "retry_failed_delivery") {
    const result = await retryFailedDeliveries();
    await postHelperCommandResult(command, "retried", `Retried ${result.retried || 0} failed deliveries.`);
    return true;
  }
  if (type === "clear_extension_dashboard") {
    await clearExtensionDashboardState();
    await postHelperCommandResult(command, "cleared", "Extension dashboard cleared.");
    return true;
  }
  if (type === "set_relay_enabled") {
    await setRelayEnabled(value === "true");
    await postHelperCommandResult(command, "updated", "Relay delivery setting updated.");
    return true;
  }
  return false;
}

async function applyHelperCommands(commands) {
  if (!Array.isArray(commands) || !commands.length) return;
  pruneHelperPendingStarts();
  let changed = false;
  for (const command of commands) {
    const type = command?.type;
    const value = String(command?.value || "").trim();
    const target = helperCommandTarget(command);
    try {
      if (!target) {
        const handled = await runHelperInstanceCommand(command, type, value);
        if (handled) changed = true;
        if (!handled) await postHelperCommandResult(command, "failed", "Unknown helper command.");
        continue;
      }
      if (type === "add_keyword" || type === "add_negative") {
        if (!value || value.length > 80) {
          await postHelperCommandResult(command, "failed", "Term is invalid.");
          continue;
        }
        if (target) {
          await addScopedKeywordTerm(target, value, type === "add_negative");
          changed = true;
          await postHelperCommandResult(command, "accepted", "Term updated.");
          continue;
        }
        const key = type === "add_negative" ? HELPER_NEGATIVE_WORDS_KEY : HELPER_KEYWORD_WORDS_KEY;
        const result = await chrome.storage.local.get(key);
        const terms = parseHelperTermList(result?.[key]);
        if (terms.some((term) => term.toLowerCase() === value.toLowerCase())) {
          await postHelperCommandResult(command, "accepted", "Term already exists.");
          continue;
        }
        terms.push(value);
        await chrome.storage.local.set({ [key]: terms.join(", ") });
        changed = true;
        await postHelperCommandResult(command, "accepted", "Term updated.");
      } else if (type === "set_keywords") {
        // Full replace — the helper card's Search Terms editor (Save/Clear).
        if (value.length > 500) {
          await postHelperCommandResult(command, "failed", "Terms list is too long.");
          continue;
        }
        if (target) {
          await updateScopedKeywordConfig(target, { words: value });
          changed = true;
          await postHelperCommandResult(command, "accepted", "Search terms updated.");
          continue;
        }
        await chrome.storage.local.set({ [HELPER_KEYWORD_WORDS_KEY]: value });
        changed = true;
        await postHelperCommandResult(command, "accepted", "Search terms updated.");
      } else if (type === "set_negative_keywords") {
        if (value.length > 500) {
          await postHelperCommandResult(command, "failed", "Excluded words list is too long.");
          continue;
        }
        if (target) {
          await updateScopedKeywordConfig(target, { negative_words: value });
          changed = true;
          await postHelperCommandResult(command, "accepted", "Excluded words updated.");
          continue;
        }
        await chrome.storage.local.set({ [HELPER_NEGATIVE_WORDS_KEY]: value });
        changed = true;
        await postHelperCommandResult(command, "accepted", "Excluded words updated.");
      } else if (type === "set_filter_profile" && target) {
        const normalized = normalizeHelperFilterProfile(command?.value || "{}");
        if (!normalized.ok) {
          await postHelperCommandResult(command, "failed", normalized.error);
          continue;
        }
        await updateScopedKeywordConfig(target, normalized.profile);
        await applyLookbackToTarget(target, normalized.profile.lookback_ms);
        changed = true;
        await postHelperCommandResult(command, "saved", "Filters saved.");
      } else if (type === "clear_feed" && target) {
        const result = clearHelperFeedForTarget(target);
        if (!result.ok) {
          await postHelperCommandResult(command, "failed", "Target group is invalid.");
          continue;
        }
        changed = true;
        for (const monitor of result.monitors || []) {
          maybePushHelperStatus(monitor, true);
        }
        await postHelperCommandResult(command, "cleared", "Feed cleared.");
      } else if (type === "focus_window") {
        if (!target) {
          await postHelperCommandResult(command, "failed", "Target group is invalid.");
          continue;
        }
        const result = await focusHelperTarget(target);
        await postHelperCommandResult(command, result.status, result.message);
      } else if (type === "stop_monitoring" && target) {
        const monitors = monitorEntriesByHash(target);
        if (!monitors.length) {
          await postHelperCommandResult(command, "already_stopped", "Monitoring is already stopped.");
          continue;
        }
        await postHelperCommandResult(command, "accepted", "Stopping monitoring.");
        // Remember the tab so the helper's Start can revive it later.
        const firstTabId = monitors.map(([, monitor]) => monitor.tab_id).find((tabId) => tabId != null);
        markHelperStopped(target, firstTabId);
        const stopped = { ...monitors[0][1], effective_status: "stopped" };
        try {
          await Promise.all(monitors.map(([, monitor]) =>
            monitor.tab_id == null
              ? Promise.resolve()
              : chrome.tabs.sendMessage(monitor.tab_id, {
                type: "groupalert_telegram_monitor_deactivate",
              }).catch(() => { })
          ));
        } catch { }
        for (const [monitorKey] of monitors) removeMonitorRecord(monitorKey);
        maybePushHelperStatus(stopped, true);
        changed = true;
        await postHelperCommandResult(command, "stopped", "Monitoring stopped.");
      } else if (type === "start_monitoring" && target) {
        if (!billingAllowsMonitoring()) {
          await postHelperCommandResult(command, "failed", "License is inactive.");
          continue;
        }
        clearHelperStopped(target, false);
        const tabId =
          monitorByHash(target)?.tab_id ??
          state.helper?.stopped_tabs?.[target] ??
          state.helper?.known_tabs?.[target];
        if (tabId != null) {
          const started = await activateHelperTab(tabId, command, target);
          changed = changed || started;
          continue;
        }
        rememberHelperPendingStart(command, target);
        await postHelperCommandResult(command, "accepted", "Waiting for Telegram window.");
      }
    } catch (error) {
      await postHelperCommandResult(command, "failed", compactError(error));
    }
  }
  if (changed) {
    await refreshHelperTerms();
    await saveStateNow();
    Object.values(state.monitors || {}).forEach((monitor) => maybePushHelperStatus(monitor, true));
  }
}

function helperGroupUrl(monitor) {
  const base = (monitor.tab_url || "https://web.telegram.org/k/").split("#")[0];
  const hash = monitor.monitor_hash && monitor.monitor_hash !== "nohash" ? monitor.monitor_hash : "";
  return `${base}${hash}`;
}

function helperKeywords(monitor) {
  const terms = Array.isArray(monitor.keywords) ? monitor.keywords : helperActiveTerms;
  return Array.isArray(terms) ? terms.slice(0, 50) : [];
}

function helperNegativeKeywords(monitor) {
  const terms = Array.isArray(monitor.negative_keywords) ? monitor.negative_keywords : helperNegativeTerms;
  return Array.isArray(terms) ? terms.slice(0, 50) : [];
}

function helperJsonByteLength(value) {
  const text = JSON.stringify(value);
  if (typeof TextEncoder === "function") return new TextEncoder().encode(text).length;
  return text.length;
}

function helperRecentMatchesPayloadBytes(items) {
  return helperJsonByteLength(items);
}

function helperRecentMatchItem(match, maxTextLength) {
  const payload = match.payload || {};
  const text = truncateTextWithMeta(
    match.clean_text || match.text || match.raw_text || "",
    maxTextLength,
  );
  return {
    at: match.observed_at || match.received_at || null,
    keyword: match.matched_keyword || match.keyword || null,
    text: text.text,
    textTruncated: text.textTruncated,
    textOriginalLength: text.textOriginalLength,
    textLimit: text.textLimit,
    link: match.public_message_link || match.message_link ||
      payload.public_message_link || payload.message_link || null,
    ownerLink: match.owner_public_link || match.owner_link ||
      payload.owner_public_link || payload.owner_link || null,
    // popup-parity meta bits
    id: match.identity || payload.message_id || null,
    sender: payload.sender_peer_id || null,
    time: payload.message_time || null,
    media: Boolean(payload.has_media),
    mode: match.delivery_mode || null,
  };
}

function helperRecentMatchesForMatches(allMatches) {
  const selectedMatches = allMatches.slice(0, HELPER_RECENT_MATCH_PREVIEW_LIMIT);
  const items = selectedMatches.map((match) =>
    helperRecentMatchItem(match, HELPER_RECENT_MATCH_TEXT_LIMIT));
  let payloadBytes = helperRecentMatchesPayloadBytes(items);

  if (payloadBytes > HELPER_RECENT_MATCH_PAYLOAD_BUDGET_BYTES) {
    const compactOrder = items
      .map((item, index) => ({
        index,
        bytes: helperJsonByteLength(item),
        textOriginalLength: Number(item.textOriginalLength) || 0,
      }))
      .filter((entry) =>
        entry.textOriginalLength > HELPER_RECENT_MATCH_COMPACT_TEXT_LIMIT &&
        items[entry.index].textLimit > HELPER_RECENT_MATCH_COMPACT_TEXT_LIMIT)
      .sort((a, b) => b.textOriginalLength - a.textOriginalLength || b.bytes - a.bytes);
    for (const { index } of compactOrder) {
      items[index] = helperRecentMatchItem(
        selectedMatches[index],
        HELPER_RECENT_MATCH_COMPACT_TEXT_LIMIT,
      );
      payloadBytes = helperRecentMatchesPayloadBytes(items);
      if (payloadBytes <= HELPER_RECENT_MATCH_PAYLOAD_BUDGET_BYTES) break;
    }
  }

  if (payloadBytes > HELPER_RECENT_MATCH_PAYLOAD_BUDGET_BYTES) {
    const metadataOrder = items
      .map((item, index) => ({
        index,
        bytes: helperJsonByteLength(item),
        textLimit: Number(item.textLimit) || 0,
      }))
      .filter((entry) => entry.textLimit > 0)
      .sort((a, b) => b.bytes - a.bytes);
    for (const { index } of metadataOrder) {
      items[index] = helperRecentMatchItem(selectedMatches[index], 0);
      payloadBytes = helperRecentMatchesPayloadBytes(items);
      if (payloadBytes <= HELPER_RECENT_MATCH_PAYLOAD_BUDGET_BYTES) break;
    }
  }

  let budgetOmitted = 0;
  while (items.length > 0 && payloadBytes > HELPER_RECENT_MATCH_PAYLOAD_BUDGET_BYTES) {
    items.pop();
    budgetOmitted += 1;
    payloadBytes = helperRecentMatchesPayloadBytes(items);
  }
  const previewOmitted = Math.max(0, allMatches.length - selectedMatches.length);
  const omitted = previewOmitted + budgetOmitted;
  return {
    items,
    total: allMatches.length,
    sent: items.length,
    omitted,
    budgetOmitted,
    textBudgetOverflow: budgetOmitted > 0,
    needsDurableEventEndpoint: budgetOmitted > 0,
    payloadBytes,
    status: omitted > 0
      ? "hit"
      : allMatches.length >= HELPER_RECENT_MATCH_WARNING_LIMIT
        ? "near"
        : null,
  };
}

function helperRecentMatches(monitor) {
  const allMatches = (state.matches || [])
    .filter((match) => match.monitor_hash && match.monitor_hash === monitor.monitor_hash);
  return helperRecentMatchesForMatches(allMatches);
}

function updateHelperHistoryLimitState(summary = {}) {
  state.helper = state.helper || {};
  const status = summary.status || null;
  state.helper.history_limit_status = status;
  state.helper.history_limit_message = status === "hit"
    ? "Match history limit hit. Clear history."
    : status === "near"
      ? "Match history near limit."
      : "";
  state.helper.history_match_count = Number(summary.total || 0);
  state.helper.history_sent_count = Number(summary.sent || 0);
  state.helper.history_omitted_count = Number(summary.omitted || 0);
  state.helper.history_payload_bytes = Number(summary.payloadBytes || 0);
}

function clearHelperHistoryLimitState() {
  updateHelperHistoryLimitState({ status: null, total: 0, sent: 0, omitted: 0, payloadBytes: 0 });
}

function helperItemScope(item = {}) {
  return normalizeKeywordScope(item.monitor_hash || item.current_hash || "");
}

function clearHelperFeedForTarget(target) {
  const normalized = normalizeKeywordScope(target);
  if (!normalized) return { ok: false, error: "invalid_target" };

  const beforeMatches = (state.matches || []).length;
  state.matches = (state.matches || []).filter((match) => helperItemScope(match) !== normalized);
  const removedMatches = beforeMatches - state.matches.length;
  const monitors = monitorEntriesByHash(normalized);
  for (const [, monitor] of monitors) {
    monitor.match_count = 0;
    monitor.last_match = null;
    monitor.last_match_at = null;
  }
  clearHelperHistoryLimitState();

  if (removedMatches || monitors.length) {
    const now = Date.now();
    addEvent({
      type: "feed_cleared",
      monitor_hash: normalized,
      removed_matches: removedMatches,
      observed_at: new Date(now).toISOString(),
      observed_at_ms: now,
    });
    scheduleSave();
  }

  return {
    ok: true,
    removedMatches,
    monitors: monitors.map(([, monitor]) => monitor),
  };
}

function helperBrowserId() {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent || "" : "";
  const brands = helperBrowserBrands().join(" ");
  if (/Microsoft Edge|Edge/i.test(brands)) return "edge";
  if (/Firefox/i.test(brands)) return "firefox";
  if (/\bEdg\//.test(ua)) return "edge";
  if (/\bFirefox\//.test(ua)) return "firefox";
  return "chrome";
}

function helperBrowserBrands() {
  const brands = typeof navigator !== "undefined" ? navigator.userAgentData?.brands : null;
  if (!Array.isArray(brands)) return [];
  return brands
    .map((entry) => String(entry?.brand || "").trim())
    .filter(Boolean)
    .slice(0, 8);
}

function helperBrowserUserAgent() {
  return typeof navigator !== "undefined" ? String(navigator.userAgent || "") : "";
}

function helperBrowserLabel() {
  const browser = helperBrowserId();
  if (browser === "edge") return "Edge";
  if (browser === "firefox") return "Firefox";
  return "Chrome";
}

function helperExtensionStatusPayload() {
  return {
    extensionInstanceId: ensureExtensionInstanceId(),
    browser: helperBrowserId(),
    browserLabel: helperBrowserLabel(),
    browserBrands: helperBrowserBrands(),
    browserUserAgent: helperBrowserUserAgent(),
    billing: publicBillingState(),
    deliverySettings: state.delivery_settings || {},
    relay: state.relay || {},
    telegramConnection: state.telegram_connection || { status: "disconnected", connected: false },
    signalBot: {
      connected: Boolean(state.telegram_connection?.connected),
      label: state.telegram_connection?.telegram_username
        ? `@${state.telegram_connection.telegram_username}`
        : state.telegram_connection?.telegram_chat_id_tail
          ? `…${state.telegram_connection.telegram_chat_id_tail}`
          : null,
    },
  };
}

const READER_HEALTH_STRING_KEYS = new Set([
  "sourceKind",
  "readerStrategy",
  "readerState",
  "lastDomMutationAt",
  "lastReadableMessageAt",
  "extractorFailureReason",
  "telegramWebVariant",
  "extensionVersion",
  "observedAt",
]);
const READER_HEALTH_NUMBER_KEYS = new Set([
  "lastReadableTextLength",
  "messageContainerCount",
  "readableMessageCount",
  "messagesSeenCount",
  "matchesSeenCount",
  "matchesSentCount",
  "zeroReadableStreak",
  "extractionFailureCount",
]);
const READER_HEALTH_BOOLEAN_KEYS = new Set(["readerHealthy", "connected", "sameAsLive"]);

function helperReaderHealthString(value) {
  const text = String(value || "").trim();
  const lower = text.toLowerCase();
  if (lower.includes("http://") || lower.includes("https://") || lower.includes("bearer ")) return "redacted";
  return text.slice(0, 180);
}

function helperReaderHealthArray(key, value) {
  if (!Array.isArray(value)) return undefined;
  if (key === "selectorSummary") {
    return value.slice(0, 10).map((item) => ({
      selector: helperReaderHealthString(item?.selector || "unknown"),
      count: Number.isFinite(Number(item?.count)) ? Math.max(0, Number(item.count)) : 0,
    }));
  }
  if (key === "domFingerprint") {
    return value.slice(0, 5).map((item) => ({
      tag: helperReaderHealthString(item?.tag || "unknown"),
      classHash: helperReaderHealthString(item?.classHash || ""),
      childCount: Number.isFinite(Number(item?.childCount)) ? Math.max(0, Number(item.childCount)) : 0,
      textLength: Number.isFinite(Number(item?.textLength)) ? Math.max(0, Number(item.textLength)) : 0,
      hasCleanTextNode: Boolean(item?.hasCleanTextNode),
      hasMedia: Boolean(item?.hasMedia),
      midHash: helperReaderHealthString(item?.midHash || ""),
    }));
  }
  return undefined;
}

function helperReaderHealth(monitor) {
  const input = monitor?.readerHealth || monitor?.reader_health;
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const output = {};
  for (const [key, value] of Object.entries(input)) {
    if (READER_HEALTH_STRING_KEYS.has(key)) {
      output[key] = helperReaderHealthString(value);
    } else if (READER_HEALTH_NUMBER_KEYS.has(key)) {
      output[key] = Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0;
    } else if (READER_HEALTH_BOOLEAN_KEYS.has(key)) {
      output[key] = Boolean(value);
    } else {
      const arrayValue = helperReaderHealthArray(key, value);
      if (arrayValue) output[key] = arrayValue;
    }
  }
  return Object.keys(output).length ? output : null;
}

function maybePushHelperStatus(monitor, force = false, options = {}) {
  const helper = state.helper || {};
  if (!helper.enabled || !helper.token || !monitor) return;
  const now = Date.now();
  const status = monitor.effective_status || "unknown";
  const log = helperPushLog[monitor.key] || {};
  if (!force && log.status === status && now - (log.at || 0) < HELPER_PUSH_INTERVAL_MS) return;
  helperPushLog[monitor.key] = { status, at: now };

  const matches = monitor.match_count || 0;
  const recentMatches = helperRecentMatches(monitor);
  const readerHealth = helperReaderHealth(monitor);
  const monitoringStartedAtMs = asMs(monitor.first_seen_at);
  updateHelperHistoryLimitState(recentMatches);
  const message = status === "green"
    ? `Monitoring active — ${matches} match${matches === 1 ? "" : "es"} this session.`
    : `Extension reports: ${status}${monitor.status_reason ? ` (${monitor.status_reason})` : ""}.`;

  helperPost({
    source: "telegram",
    forceAdd: options.forceAdd === true,
    helperReconnect: options.helperReconnect === true,
    groupUrl: helperGroupUrl(monitor),
    groupName: monitor.group_title || monitor.monitor_hash || "Telegram",
    tabId: monitor.tab_id ?? null,
    windowId: monitor.window_id ?? null,
    status: status === "green" ? "active" : status,
    lastObservedAt: monitor.received_at || new Date(now).toISOString(),
    message,
    keywords: helperKeywords(monitor),
    negativeKeywords: helperNegativeKeywords(monitor),
    matchMode: monitor.keyword_match_mode || "any",
    priceMin: monitor.price_min || "",
    priceMax: monitor.price_max || "",
    lookbackMs: normalizeLookbackMs(monitor.lookback_ms),
    signalBot: {
      connected: Boolean(state.telegram_connection?.connected),
      label: state.telegram_connection?.telegram_username
        ? `@${state.telegram_connection.telegram_username}`
        : state.telegram_connection?.telegram_chat_id_tail
          ? `…${state.telegram_connection.telegram_chat_id_tail}`
          : null,
    },
    metrics: {
      matchCount: monitor.match_count || 0,
      helperRecentMatchCount: recentMatches.total,
      helperRecentMatchesSent: recentMatches.sent,
      helperRecentMatchesOmitted: recentMatches.omitted,
      rawMessageCount: monitor.raw_message_count || 0,
      lastMatchAt: monitor.last_match_at || null,
      monitoringStartedAtMs,
      heartbeatCount: monitor.heartbeat_count || 0,
    },
    readerHealth,
    recentMatches: recentMatches.items,
  });
}

// Single transport for every helper report: monitor status, hello pings, and
// command-failure notices. Always processes commands riding the response.
function applyHelperAccessResponse(data, atIso = new Date().toISOString()) {
  const helperAccess = data?.helperAccess || null;
  const accessRequired = data?.licenseRequired === true || data?.appLicenseRequired === true;
  state.helper.helper_access = helperAccess;
  state.helper.helper_access_required = accessRequired;
  state.helper.app_license_required = accessRequired;
  state.helper.last_access_required_at = accessRequired
    ? atIso
    : state.helper.last_access_required_at || null;
  state.helper.last_license_required_at = state.helper.last_access_required_at;
  state.helper.monitoring_paused_for_access_at = accessRequired
    ? atIso
    : null;
  if (accessRequired) {
    void pauseMonitoringForHelperAccess(helperAccess);
  }
}

function helperAccessBlocksMonitoring() {
  const access = state.helper?.helper_access || {};
  return state.helper?.helper_access_required === true ||
    state.helper?.app_license_required === true ||
    helperAccessTimestampExpired(access.pilotEndsAt) ||
    helperAccessTimestampExpired(access.offlineUntil);
}

function helperAccessTimestampExpired(value) {
  if (!value) return false;
  const timestamp = Date.parse(String(value));
  return Number.isFinite(timestamp) && timestamp <= Date.now();
}

function helperAccessBlockMessage(access = state.helper?.helper_access) {
  const reason = String(access?.reason || "");
  if (reason === "pilot_expired" ||
    access?.state === "upgrade_required" ||
    (access?.state === "free_sandbox" && helperAccessTimestampExpired(access?.pilotEndsAt))) {
    return "Pilot access ended. Open grpsignal account to upgrade.";
  }
  return String(access?.message || "grpsignal access is required for monitoring.");
}

async function pauseMonitoringForHelperAccess(access = state.helper?.helper_access) {
  if (helperAccessPauseInFlight) return;
  const entries = Object.entries(state.monitors || {});
  if (!entries.length) return;
  helperAccessPauseInFlight = true;
  const message = helperAccessBlockMessage(access);
  try {
    await Promise.all(entries.map(([, monitor]) =>
      monitor.tab_id == null
        ? Promise.resolve()
        : chrome.tabs.sendMessage(monitor.tab_id, {
          type: "groupalert_telegram_monitor_deactivate",
          reason: "helper_access_required",
        }).catch(() => { })
    ));
    for (const [key, monitor] of entries) {
      addEvent({
        ...eventBase(monitor),
        type: "monitor_paused",
        status: "stopped",
        status_reason: "helper_access_required",
        message,
      });
      removeMonitorRecord(key, {
        status: "stopped",
        statusReason: "helper_access_required",
      });
    }
    state.helper.monitoring_paused_for_access_at = new Date().toISOString();
    scheduleSave();
  } finally {
    helperAccessPauseInFlight = false;
  }
}

async function helperPost(payload) {
  const helper = state.helper || {};
  if (!helper.enabled || !helper.token) return Promise.resolve({ ok: false, error: "helper_not_connected" });
  const now = Date.now();
  const bodyPayload = {
    ...helperExtensionStatusPayload(),
    ...payload,
  };
  const send = (port) => fetch(helperEndpoint("/local/v1/source-status", port), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-GroupSignal-Token": helper.token,
    },
    body: JSON.stringify(bodyPayload),
    signal: AbortSignal.timeout(3000),
  });
  let response = null;
  let lastError = null;
  const firstPort = Number(helper.port) || HELPER_DEFAULT_PORT;
  try {
    response = await send(firstPort);
    if (!response.ok) {
      const discoveredPort = await discoverHelperPort();
      if (discoveredPort && discoveredPort !== firstPort) {
        response = await send(discoveredPort);
      }
    }
  } catch (error) {
    lastError = error;
    const discoveredPort = await discoverHelperPort();
    if (discoveredPort) {
      try {
        response = await send(discoveredPort);
        lastError = null;
      } catch (retryError) {
        lastError = retryError;
      }
    }
  }
  if (!response) {
    state.helper.last_push_at = new Date(now).toISOString();
    state.helper.last_push_ok = false;
    state.helper.last_push_error = compactError(lastError);
    scheduleSave();
    return { ok: false, error: compactError(lastError) };
  }
  state.helper.last_push_at = new Date(now).toISOString();
  state.helper.last_push_ok = response.ok;
  state.helper.last_push_error = response.ok ? null : helperHttpError(response);
  scheduleSave();
  let data = null;
  if (response.ok) {
    data = await response.json().catch(() => null);
    applyHelperAccessResponse(data, new Date(now).toISOString());
    await applyHelperCommands(data?.commands);
    scheduleSave();
  }
  return {
    ok: response.ok,
    status: response.status,
    commands: data?.commands || [],
    helperAccess: data?.helperAccess || null,
    licenseRequired: data?.licenseRequired === true || data?.appLicenseRequired === true,
  };
}

function stopHelperCommandPoll() {
  if (helperCommandPollTimer) {
    clearTimeout(helperCommandPollTimer);
    helperCommandPollTimer = null;
  }
  helperCommandPollInFlight = false;
}

function scheduleHelperCommandPoll(delayMs = 0) {
  if (helperCommandPollTimer) clearTimeout(helperCommandPollTimer);
  if (!state.helper?.enabled || !state.helper?.token) {
    helperCommandPollTimer = null;
    return;
  }
  helperCommandPollTimer = setTimeout(() => {
    helperCommandPollTimer = null;
    void pollHelperCommands();
  }, delayMs);
}

async function pollHelperCommands() {
  if (helperCommandPollInFlight) return;
  const helper = state.helper || {};
  if (!helper.enabled || !helper.token) return;
  helperCommandPollInFlight = true;
  let retryMs = 0;
  try {
    pruneHelperPendingStarts();
    const commandPath = `/local/v1/commands?source=telegram&instanceId=${encodeURIComponent(ensureExtensionInstanceId())}&browser=${encodeURIComponent(helperBrowserId())}&waitMs=${HELPER_COMMAND_WAIT_MS}`;
    const send = (port) => fetch(helperEndpoint(commandPath, port), {
      method: "GET",
      headers: {
        "X-GroupSignal-Token": helper.token,
      },
      signal: AbortSignal.timeout(HELPER_COMMAND_WAIT_MS + 5000),
    });
    const firstPort = Number(helper.port) || HELPER_DEFAULT_PORT;
    let response = await send(firstPort);
    if (!response.ok) {
      const discoveredPort = await discoverHelperPort();
      if (discoveredPort && discoveredPort !== firstPort) {
        response = await send(discoveredPort);
      }
    }
    state.helper.last_command_poll_at = new Date().toISOString();
    state.helper.last_command_poll_ok = response.ok;
    state.helper.last_command_poll_error = response.ok ? null : helperHttpError(response);
    scheduleSave();
    if (!response.ok) {
      retryMs = HELPER_COMMAND_RETRY_MS;
    } else {
      const data = await response.json().catch(() => null);
      applyHelperAccessResponse(data);
      await applyHelperCommands(data?.commands);
      scheduleSave();
    }
  } catch (error) {
    state.helper.last_command_poll_at = new Date().toISOString();
    state.helper.last_command_poll_ok = false;
    state.helper.last_command_poll_error = compactError(error);
    scheduleSave();
    retryMs = (await discoverHelperPort()) ? 0 : HELPER_COMMAND_RETRY_MS;
  } finally {
    helperCommandPollInFlight = false;
    scheduleHelperCommandPoll(retryMs);
  }
}

// With zero monitors running there are no status pushes, so a paired
// extension checks in every 30s purely to pick up queued helper commands.
const HELPER_HELLO_ALARM = "groupalert_helper_hello";

function helperHello() {
  helperPost({
    source: "telegram",
    groupUrl: "",
    status: "hello",
    lastObservedAt: new Date().toISOString(),
  });
}

function ensureHelperAlarm() {
  try {
    if (state.helper?.enabled && state.helper?.token) {
      chrome.alarms?.create(HELPER_HELLO_ALARM, { periodInMinutes: 0.5 });
      scheduleHelperCommandPoll(0);
    } else {
      chrome.alarms?.clear(HELPER_HELLO_ALARM);
      stopHelperCommandPoll();
    }
  } catch { }
}

try {
  chrome.alarms?.onAlarm?.addListener((alarm) => {
    if (alarm?.name === HELPER_HELLO_ALARM) {
      stateLoaded.then(() => {
        helperHello();
        scheduleHelperCommandPoll(0);
      });
    }
  });
} catch { }
stateLoaded.then(() => {
  if (dedupeMonitorsByHash()) scheduleSave();
  ensureHelperAlarm();
  helperHello();
  scheduleHelperCommandPoll(0);
  if (state.helper?.enabled && state.helper?.token) {
    wakeExistingTelegramTabs("startup").catch(() => { });
  }
});

function reportHelperWindowNotFound(targetHash) {
  helperPost({
    source: "telegram",
    groupUrl: `https://web.telegram.org/k/${targetHash}`,
    groupName: targetHash,
    status: "window_not_found",
    lastObservedAt: new Date().toISOString(),
    message: "Window not found — open or refresh the group's window, then press Start again.",
  });
}

function telegramHashFromUrl(url) {
  try {
    return normalizeKeywordScope(new URL(String(url || "")).hash);
  } catch {
    return "";
  }
}

function senderForTab(tab) {
  return {
    tab: {
      id: tab.id,
      windowId: tab.windowId,
      url: tab.url,
    },
  };
}

async function requestTelegramSnapshot(tab, helperPushOptions = {}) {
  if (tab?.id == null) return false;
  try {
    const response = await chrome.tabs.sendMessage(tab.id, {
      type: "groupalert_telegram_monitor_snapshot",
    });
    if (!response?.ok || !response.snapshot) return false;
    const scope = monitorScopeFromPayload(response.snapshot);
    if (response.snapshot.status === "stopped" ||
      (scope && helperStopSuppressed(scope) && response.snapshot.event_type !== "activated")) {
      return true;
    }
    if (!normalizeKeywordScope(response.snapshot.monitor_hash) && !response.snapshot.activated_at) {
      return true;
    }
    const monitor = upsertMonitor(response.snapshot, senderForTab(tab));
    if (monitor) maybePushHelperStatus(monitor, true, helperPushOptions);
    return true;
  } catch {
    return false;
  }
}

async function injectTelegramMonitor(tab) {
  if (tab?.id == null || !chrome.scripting?.executeScript) return false;
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["keyword-filter-config.js"],
    });
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["content-script.js"],
    });
    return true;
  } catch (error) {
    addEvent({
      type: "helper_tab_wake_failed",
      tab_id: tab.id,
      tab_url: tab.url || null,
      error: compactError(error),
      observed_at: new Date().toISOString(),
    });
    return false;
  }
}

async function wakeExistingTelegramTabs(reason = "helper", helperPushOptions = {}) {
  const now = Date.now();
  if (helperTabWakeInFlight) return [];
  if (now - helperLastTabWakeAt < HELPER_TAB_WAKE_MIN_INTERVAL_MS) return [];
  helperTabWakeInFlight = true;
  helperLastTabWakeAt = now;
  try {
    if (!chrome.tabs?.query) return [];
    const tabs = await chrome.tabs.query({ url: TELEGRAM_WEB_TAB_URLS }).catch(() => []);
    const woken = [];
    let changed = false;
    const pendingStarts = getHelperPendingStarts();
    for (const tab of tabs) {
      if (tab?.id == null) continue;
      const hash = telegramHashFromUrl(tab.url);
      if (hash) {
        state.helper.known_tabs = { ...(state.helper.known_tabs || {}), [hash]: tab.id };
        changed = true;
      }
      const live = await requestTelegramSnapshot(tab, helperPushOptions);
      if (!live) {
        const shouldInject = Boolean(hash && pendingStarts[hash]);
        const injected = shouldInject ? await injectTelegramMonitor(tab) : false;
        woken.push({ tab_id: tab.id, hash, action: shouldInject ? (injected ? "injected" : "failed") : "no_content_script" });
      } else {
        woken.push({ tab_id: tab.id, hash, action: "snapshot" });
      }
    }
    if (woken.length) {
      addEvent({
        type: "helper_tab_wake",
        reason,
        count: woken.length,
        tabs: woken.slice(0, 20),
        observed_at: new Date().toISOString(),
      });
      changed = true;
    }
    if (changed) scheduleSave();
    return woken;
  } finally {
    helperTabWakeInFlight = false;
  }
}

// Every Telegram page announces itself on load; remember which tab holds
// which group so helper Start commands know where to aim.
async function rememberHelperTab(message, sender) {
  const tabId = sender?.tab?.id;
  const hash = normalizeKeywordScope(message?.current_hash);
  if (tabId == null || !hash || hash === "nohash") return;
  state.helper.known_tabs = { ...(state.helper.known_tabs || {}), [hash]: tabId };
  const pending = getHelperPendingStarts();
  const entry = pending[hash];
  if (entry?.command) {
    delete pending[hash];
    scheduleSave();
    await activateHelperTab(tabId, entry.command, hash, "Monitoring started after the window opened.");
    return;
  }
  scheduleSave();
}

// Zero-copy pairing: knock on the helper, wait for the user to click Allow
// in the app, receive the token once. No clipboard involved.
async function pairWithHelper(port) {
  const attemptSeq = ++helperPairingAttemptSeq;
  const isCurrentAttempt = () => helperPairingAttemptSeq === attemptSeq;
  const ports = helperPortCandidates(Number(port) || Number(state.helper?.port));
  state.helper.pairing_status = "probing";
  scheduleSave();
  let lastError = null;
  for (const targetPort of ports) {
    try {
      const start = await fetch(`http://127.0.0.1:${targetPort}/local/v1/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "grpsignal browser monitor" }),
        signal: AbortSignal.timeout(HELPER_PAIRING_TIMEOUT_MS),
      });
      if (!isCurrentAttempt()) return state.helper;
      if (!start.ok) throw new Error(`HTTP ${start.status}`);
      const { pairingId } = await start.json();
      if (!isCurrentAttempt()) return state.helper;
      if (!pairingId) throw new Error("no_pairing_id");
      state.helper.pairing_status = "waiting";
      state.helper.port = targetPort;
      scheduleSave();
      const deadline = Date.now() + 120000;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        if (!isCurrentAttempt()) return state.helper;
        let poll;
        try {
          poll = await fetch(`http://127.0.0.1:${targetPort}/local/v1/pair/${pairingId}`, {
            signal: AbortSignal.timeout(HELPER_PAIRING_TIMEOUT_MS),
          });
        } catch {
          if (!isCurrentAttempt()) return state.helper;
          continue;
        }
        if (!isCurrentAttempt()) return state.helper;
        if (poll.status === 404) {
          state.helper.pairing_status = "denied";
          await saveStateNow();
          return state.helper;
        }
        if (!poll.ok) continue;
        const data = await poll.json().catch(() => null);
        if (!isCurrentAttempt()) return state.helper;
        if (data?.status === "approved" && data.token) {
          await setHelperPairing({ helper_token: data.token, helper_port: targetPort });
          if (!isCurrentAttempt()) return state.helper;
          state.helper.pairing_status = "paired";
          await saveStateNow();
          return state.helper;
        }
      }
      if (!isCurrentAttempt()) return state.helper;
      state.helper.pairing_status = "timeout";
      await saveStateNow();
      return state.helper;
    } catch (error) {
      if (!isCurrentAttempt()) return state.helper;
      lastError = error;
      state.helper.pairing_status = "probing";
      scheduleSave();
    }
  }
  if (!isCurrentAttempt()) return state.helper;
  state.helper.pairing_status = `error: ${compactError(lastError || "helper_not_reachable")}`;
  await saveStateNow();
  return state.helper;
}

async function setHelperPairing(message) {
  const token = String(message.helper_token || "").trim();
  const port = Number(message.helper_port) || HELPER_DEFAULT_PORT;
  state.helper = {
    ...state.helper,
    enabled: Boolean(token),
    token,
    port,
    last_push_ok: null,
    last_push_error: null,
  };
  Object.keys(helperPushLog).forEach((key) => delete helperPushLog[key]);
  ensureHelperAlarm();
  if (state.helper.enabled) {
    Object.values(state.monitors || {}).forEach((monitor) =>
      maybePushHelperStatus(monitor, true, { forceAdd: true, helperReconnect: true })
    );
    helperHello();
    scheduleHelperCommandPoll(0);
    await wakeExistingTelegramTabs("helper_pairing", { forceAdd: true, helperReconnect: true });
  }
  await saveStateNow();
  return state.helper;
}

async function resyncHelperMonitors() {
  if (!state.helper?.enabled || !state.helper?.token) return state.helper;
  Object.keys(helperPushLog).forEach((key) => delete helperPushLog[key]);
  Object.values(state.monitors || {}).forEach((monitor) =>
    maybePushHelperStatus(monitor, true, { forceAdd: true, helperReconnect: true })
  );
  helperHello();
  scheduleHelperCommandPoll(0);
  await wakeExistingTelegramTabs("helper_resync", { forceAdd: true, helperReconnect: true });
  await saveStateNow();
  return state.helper;
}

function upsertMonitor(payload, sender) {
  const key = monitorKey(sender, payload);
  const scope = monitorScopeFromPayload(payload);
  if (scope && helperStopSuppressed(scope) && payload.event_type !== "activated") {
    addEvent({
      type: "stopped_hash_report_ignored",
      tab_id: sender?.tab?.id ?? null,
      monitor_hash: scope,
      status: payload.status || null,
      status_reason: payload.status_reason || null,
      observed_at: new Date().toISOString(),
    });
    scheduleSave();
    return null;
  }
  if (scope && payload.event_type === "activated") {
    clearHelperStopped(scope);
  }
  const duplicate = scope
    ? monitorEntriesByHash(scope).find(([existingKey]) => existingKey !== key)
    : null;
  const previous = state.monitors[key] || duplicate?.[1] || {};
  const now = Date.now();
  const resetRuntime = Boolean(
    payload.reset_runtime ||
    (payload.activation_id && payload.activation_id !== previous.activation_id)
  );
  const previousStatus = previous.key && !resetRuntime
    ? previous.effective_status || effectiveStatus(previous, now)
    : null;
  const activatedAt = payload.activated_at || new Date(now).toISOString();

  state.monitors[key] = {
    ...previous,
    ...payload,
    ...enrichSender(sender),
    key,
    first_seen_at: resetRuntime ? activatedAt : previous.first_seen_at || activatedAt,
    received_at: new Date(now).toISOString(),
    received_at_ms: now,
    heartbeat_count: resetRuntime ? 1 : (previous.heartbeat_count || 0) + 1,
    match_count: resetRuntime ? 0 : previous.match_count || 0,
    last_match: resetRuntime ? null : previous.last_match || null,
    last_match_at: resetRuntime ? null : payload.last_match_at || previous.last_match_at || previous.last_match?.observed_at || null,
    raw_message_count: resetRuntime ? 0 : previous.raw_message_count || 0,
    expected_match_count: resetRuntime ? 0 : previous.expected_match_count || 0,
    last_raw_message: resetRuntime ? null : previous.last_raw_message || null,
    last_raw_message_at: resetRuntime ? null : previous.last_raw_message_at || null,
    total_gap_ms: resetRuntime ? 0 : previous.total_gap_ms || 0,
    longest_gap_ms: resetRuntime ? 0 : previous.longest_gap_ms || 0,
    open_gap: resetRuntime ? null : previous.open_gap || null,
  };

  const monitor = state.monitors[key];
  retireDuplicateMonitors(scope, key);
  const nextStatus = effectiveStatus(monitor, now);
  monitor.effective_status = nextStatus;
  recordStatusTransition(monitor, previousStatus, nextStatus, payload.status_reason, now);
  maybePushHelperStatus(monitor);

  scheduleSave();
  return monitor;
}

function autoAttachDecision(payload, sender) {
  const tabId = sender?.tab?.id;
  const key = tabId != null ? `tab:${tabId}` : null;
  const monitor = key ? state.monitors?.[key] : null;
  const now = Date.now();

  if (!monitor) {
    return { ok: true, auto_attach: false, reason: "no_existing_monitor" };
  }

  const currentHash = normalizeKeywordScope(payload.current_hash || "") || null;
  if (currentHash && helperStopSuppressed(currentHash)) {
    return {
      ok: true,
      auto_attach: false,
      reason: "recently_stopped",
      current_hash: currentHash,
    };
  }
  const sameHash = Boolean(
    currentHash &&
    monitorScope(monitor) === currentHash
  );

  if (!sameHash) {
    return {
      ok: true,
      auto_attach: false,
      reason: "monitor_hash_mismatch",
      monitor_hash: monitor.monitor_hash || null,
      current_hash: currentHash,
    };
  }

  addEvent({
    ...eventBase(monitor, now),
    type: "auto_reattach_requested",
    status: effectiveStatus(monitor, now),
    status_reason: "content-script-boot",
    current_hash: currentHash,
  });
  scheduleSave();

  return {
    ok: true,
    auto_attach: true,
    reason: "same_tab_same_chat",
    lookback_ms: normalizeLookbackMs(monitor.lookback_ms),
    show_photos: Boolean(monitor.show_photos),
  };
}

function compactRawMessageForMonitor(raw) {
  return {
    identity: raw.identity,
    audit_identity: raw.audit_identity,
    is_edit: Boolean(raw.is_edit),
    message_revision: raw.message_revision,
    audit_source: raw.audit_source,
    alert_policy: raw.alert_policy,
    matched_keyword: raw.matched_keyword,
    expected_alert: Boolean(raw.expected_alert),
    trusted_for_alerts: Boolean(raw.trusted_for_alerts),
    observed_at: raw.observed_at,
    text: truncateText(raw.clean_text || raw.text || "", 240),
    payload: raw.payload
      ? {
        message_id: raw.payload.message_id,
        text_mid: raw.payload.text_mid,
        public_message_id: raw.payload.public_message_id,
        sender_peer_id: raw.payload.sender_peer_id,
        owner_link: raw.payload.owner_link,
        owner_public_link: raw.payload.owner_public_link,
        owner_tg_link: raw.payload.owner_tg_link,
        owner_tg_resolve_link: raw.payload.owner_tg_resolve_link,
        has_media: raw.payload.has_media,
        message_link_status: raw.payload.message_link_status,
        owner_link_status: raw.payload.owner_link_status,
      }
      : null,
  };
}

function recordRawMessage(payload, sender) {
  const key = monitorKey(sender, payload);
  const now = Date.now();
  const monitor = state.monitors[key] || {
    ...enrichSender(sender),
    key,
    first_seen_at: new Date(now).toISOString(),
    heartbeat_count: 0,
    match_count: 0,
    raw_message_count: 0,
    expected_match_count: 0,
  };

  const raw = {
    ...payload.raw_message,
    key,
    tab_id: sender?.tab?.id ?? null,
    window_id: sender?.tab?.windowId ?? null,
    group_title: payload.group_title,
    monitor_hash: payload.monitor_hash,
    current_hash: payload.current_hash,
    keyword: payload.keyword,
    keywords: payload.keywords || [],
    negative_keywords: payload.negative_keywords || [],
    keyword_match_mode: payload.keyword_match_mode || "any",
    price_min: payload.price_min || "",
    price_max: payload.price_max || "",
    url: payload.url,
    received_at: new Date(now).toISOString(),
    received_at_ms: now,
  };

  const duplicate = (state.raw_messages || []).find((item) => sameMessageEvent(item, raw));
  if (duplicate) return duplicate;

  state.monitors[key] = {
    ...monitor,
    ...enrichSender(sender),
    key,
    group_title: monitor.group_title || payload.group_title,
    monitor_hash: monitor.monitor_hash || payload.monitor_hash,
    current_hash: payload.current_hash || monitor.current_hash,
    monitor_version: payload.monitor_version || monitor.monitor_version,
    keyword: payload.keyword || monitor.keyword,
    keywords: payload.keywords || monitor.keywords || [],
    negative_keywords: payload.negative_keywords || monitor.negative_keywords || [],
    keyword_match_mode: payload.keyword_match_mode || monitor.keyword_match_mode || "any",
    price_min: payload.price_min ?? monitor.price_min ?? "",
    price_max: payload.price_max ?? monitor.price_max ?? "",
    raw_message_count: (monitor.raw_message_count || 0) + 1,
    expected_match_count: (monitor.expected_match_count || 0) + (raw.expected_alert ? 1 : 0),
    last_raw_message: compactRawMessageForMonitor(raw),
    last_raw_message_at: raw.observed_at || raw.received_at,
    received_at: monitor.received_at || new Date(now).toISOString(),
    received_at_ms: monitor.received_at_ms || now,
  };

  state.raw_messages = [raw, ...(state.raw_messages || [])].slice(0, MAX_RAW_MESSAGES);
  scheduleSave();
  return raw;
}

async function recordMatch(payload, sender) {
  const key = monitorKey(sender, payload);
  const now = Date.now();
  const monitor = state.monitors[key] || {
    ...enrichSender(sender),
    key,
    first_seen_at: new Date(now).toISOString(),
    heartbeat_count: 0,
    match_count: 0,
  };

  const match = {
    ...payload.match,
    key,
    tab_id: sender?.tab?.id ?? null,
    window_id: sender?.tab?.windowId ?? null,
    group_title: payload.group_title,
    monitor_hash: payload.monitor_hash,
    current_hash: payload.current_hash,
    keyword: payload.keyword,
    keywords: payload.keywords || [],
    negative_keywords: payload.negative_keywords || [],
    keyword_match_mode: payload.keyword_match_mode || "any",
    price_min: payload.price_min || "",
    price_max: payload.price_max || "",
    url: payload.url,
    received_at: new Date(now).toISOString(),
    received_at_ms: now,
  };

  const duplicate = (state.matches || []).find((item) => sameMessageEvent(item, match));
  if (duplicate) return duplicate;

  state.monitors[key] = {
    ...monitor,
    last_match: match,
    last_match_at: match.observed_at,
    keyword: payload.keyword || monitor.keyword,
    keywords: payload.keywords || monitor.keywords || [],
    negative_keywords: payload.negative_keywords || monitor.negative_keywords || [],
    keyword_match_mode: payload.keyword_match_mode || monitor.keyword_match_mode || "any",
    price_min: payload.price_min ?? monitor.price_min ?? "",
    price_max: payload.price_max ?? monitor.price_max ?? "",
    match_count: (monitor.match_count || 0) + 1,
    received_at: monitor.received_at || new Date(now).toISOString(),
    received_at_ms: monitor.received_at_ms || now,
  };
  state.matches = [match, ...(state.matches || [])].slice(0, MAX_MATCHES);
  addEvent({
    ...eventBase(state.monitors[key], now),
    type: "match",
    match: compactMatchForEvent(match),
    status: state.monitors[key].effective_status || effectiveStatus(state.monitors[key], now),
  });
  await enqueueMatchDeliveries(match);
  // New match: update the helper feed immediately, bypassing the throttle.
  maybePushHelperStatus(state.monitors[key], true);

  scheduleSave();
  return match;
}

function getState() {
  refreshSilentStatuses();
  if (dedupeMonitorsByHash()) scheduleSave();
  return {
    ...state,
    extension_instance_id: ensureExtensionInstanceId(),
    delivery_settings: {
      browser_notifications_enabled: browserNotificationsEnabled(),
      updated_at: state.delivery_settings?.updated_at || null,
    },
    relay: {
      enabled: Boolean(state.relay?.enabled),
      base_url: state.relay?.base_url || DEFAULT_RELAY_URL,
      relay_mode: SIGNAL_BOT_RELAY_MODE,
      hosted_configured: signalBotHostedRelayConfigured(),
      install_id: state.relay?.install_id || null,
      last_error: state.relay?.last_error || null,
      last_error_at: state.relay?.last_error_at || null,
      last_delivery_at: state.relay?.last_delivery_at || null,
      updated_at: state.relay?.updated_at || null,
    },
    billing: publicBillingState(),
    telegram_connection: state.telegram_connection || { status: "disconnected", connected: false },
    monitors: Object.values(state.monitors || {}),
    now_ms: Date.now(),
  };
}

function refreshSilentStatuses(now = Date.now()) {
  let changed = false;
  for (const monitor of Object.values(state.monitors || {})) {
    const previousStatus = monitor.effective_status || effectiveStatus(monitor, now);
    const nextStatus = effectiveStatus(monitor, now);
    if (previousStatus !== nextStatus) {
      monitor.effective_status = nextStatus;
      recordStatusTransition(monitor, previousStatus, nextStatus, "watchdog", now);
      changed = true;
    }
  }
  if (changed) scheduleSave();
}

function pushHelperStoppedMonitor(monitor, message = "Monitoring stopped from the extension.") {
  if (!monitor) return;
  helperPost({
    source: "telegram",
    groupUrl: helperGroupUrl(monitor),
    groupName: monitor.group_title || monitor.monitor_hash || "Telegram",
    status: "stopped",
    lastObservedAt: new Date().toISOString(),
    message,
  });
}

function removeMonitorRecord(key, options = {}) {
  const monitor = state.monitors?.[key];
  if (!monitor) return false;

  if (options.notifyHelper === true) {
    pushHelperStoppedMonitor(monitor, options.helperMessage);
  }
  addEvent({
    ...eventBase(monitor),
    type: "tab_closed",
    status: options.status || "closed",
    status_reason: options.statusReason || "tab_closed",
  });
  delete state.monitors[key];
  scheduleSave();
  return true;
}

function removeTabMonitor(tabId, options = {}) {
  return removeMonitorRecord(`tab:${tabId}`, options);
}

async function deactivateMonitorRecordsForTab(tabId, options = {}) {
  if (tabId == null) return false;
  const key = `tab:${tabId}`;
  const monitor = state.monitors?.[key];
  const scope = monitorScope(monitor);
  const entries = scope ? monitorEntriesByHash(scope) : monitor ? [[key, monitor]] : [];
  if (scope) markHelperStopped(scope, tabId);
  if (!entries.length) return false;

  await Promise.all(entries.map(([, entry]) =>
    entry.tab_id == null
      ? Promise.resolve()
      : chrome.tabs.sendMessage(entry.tab_id, {
        type: "groupalert_telegram_monitor_deactivate",
      }).catch(() => { })
  ));

  let removed = false;
  let notified = false;
  for (const [monitorKey] of entries) {
    const notifyHelper = options.notifyHelper === true && !notified;
    const didRemove = removeMonitorRecord(monitorKey, {
      ...options,
      notifyHelper,
    });
    removed = didRemove || removed;
    notified = notified || notifyHelper;
  }
  return removed;
}

function checkTabExists(tabId) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.get(tabId, () => {
        const error = chrome.runtime.lastError?.message || "";
        resolve(!/No tab with id/i.test(error));
      });
    } catch {
      resolve(true);
    }
  });
}

async function pruneClosedTabMonitors() {
  const entries = Object.entries(state.monitors || {}).filter(([key]) => key.startsWith("tab:"));
  let changed = false;

  for (const [key] of entries) {
    const tabId = Number(key.slice(4));
    if (!Number.isFinite(tabId)) continue;
    const exists = await checkTabExists(tabId);
    if (!exists) changed = removeTabMonitor(tabId) || changed;
  }

  return changed;
}

if (chrome.tabs?.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    stateLoaded
      .then(() => {
        // Tell the helper immediately — its card flips to "window closed"
        // instead of decaying ambiguously for 90 seconds.
        const monitor = state.monitors?.[`tab:${tabId}`];
        if (monitor) {
          helperPost({
            source: "telegram",
            groupUrl: helperGroupUrl(monitor),
            groupName: monitor.group_title || monitor.monitor_hash || "Telegram",
            status: "window_closed",
            lastObservedAt: new Date().toISOString(),
            message: "Window closed — monitoring stopped. Use Open to relaunch it.",
          });
        }
        removeTabMonitor(tabId);
        // Stale tab references must not catch future Start commands.
        let helperRefsChanged = false;
        for (const [hash, id] of Object.entries(state.helper?.known_tabs || {})) {
          if (id === tabId) {
            delete state.helper.known_tabs[hash];
            helperRefsChanged = true;
          }
        }
        for (const [hash, id] of Object.entries(state.helper?.stopped_tabs || {})) {
          if (id === tabId) {
            delete state.helper.stopped_tabs[hash];
            helperRefsChanged = true;
          }
        }
        if (helperRefsChanged) scheduleSave();
      })
      .catch(() => { });
  });
}

if (chrome.notifications?.onClicked) {
  chrome.notifications.onClicked.addListener((notificationId) => {
    stateLoaded
      .then(async () => {
        const entry = (state.delivery_outbox || []).find((item) => item.notification_id === notificationId);
        if (!entry?.match?.tab_id) return;

        try {
          if (entry.match.window_id != null && chrome.windows?.update) {
            chrome.windows.update(entry.match.window_id, { focused: true });
          }
          chrome.tabs.update(entry.match.tab_id, { active: true });
        } catch { }

        try {
          chrome.notifications.clear(notificationId);
        } catch { }
      })
      .catch(() => { });
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  stateLoaded
    .then(async () => {
      if (message?.type === "groupalert_telegram_monitor_monitor") {
        sendResponse({ ok: true, monitor: upsertMonitor(message, sender) });
        return;
      }

      if (message?.type === "groupalert_telegram_monitor_boot") {
        const decision = autoAttachDecision(message, sender);
        sendResponse(decision);
        void rememberHelperTab(message, sender);
        return;
      }

      if (message?.type === "groupalert_telegram_monitor_match") {
        if (helperAccessBlocksMonitoring()) {
          await pauseMonitoringForHelperAccess();
          sendResponse({ ok: false, error: "helper_access_required" });
          return;
        }
        const match = await recordMatch(message, sender);
        const saveResult = await saveStateNow();
        sendResponse(saveResult.ok
          ? { ok: true, match }
          : { ok: false, error: `storage_save_failed:${saveResult.error}`, match });
        return;
      }

      if (message?.type === "groupalert_telegram_monitor_raw_message") {
        if (helperAccessBlocksMonitoring()) {
          await pauseMonitoringForHelperAccess();
          sendResponse({ ok: false, error: "helper_access_required" });
          return;
        }
        const rawMessage = recordRawMessage(message, sender);
        const saveResult = await saveStateNow();
        sendResponse(saveResult.ok
          ? { ok: true, raw_message: rawMessage }
          : { ok: false, error: `storage_save_failed:${saveResult.error}`, raw_message: rawMessage });
        return;
      }

      if (message?.type === "groupalert_telegram_monitor_get_state") {
        await pruneClosedTabMonitors();
        if (state.helper?.enabled && state.helper?.token) {
          void wakeExistingTelegramTabs("popup_state");
        }
        sendResponse({ ok: true, state: getState() });
        return;
      }

      if (message?.type === "groupalert_telegram_monitor_retry_failed_delivery") {
        const result = await retryFailedDeliveries();
        sendResponse({ ok: true, result, state: getState() });
        return;
      }

      if (message?.type === "groupalert_telegram_monitor_set_relay_enabled") {
        const relay = await setRelayEnabled(message.enabled);
        sendResponse({ ok: true, relay, state: getState() });
        return;
      }

      if (message?.type === "groupalert_telegram_monitor_set_browser_notifications_enabled") {
        const deliverySettings = await setBrowserNotificationsEnabled(message.enabled);
        sendResponse({ ok: true, delivery_settings: deliverySettings, state: getState() });
        return;
      }

      if (message?.type === "groupalert_telegram_monitor_relay_test") {
        const delivery = await sendRelayTestAlert();
        sendResponse({ ok: delivery.status === "delivered", delivery, state: getState() });
        return;
      }

      if (message?.type === "groupalert_telegram_monitor_billing_status") {
        const result = await refreshBillingStatus();
        sendResponse({ ...result, state: getState() });
        return;
      }

      if (message?.type === "groupalert_telegram_monitor_helper_access_check") {
        const result = await helperPost({
          source: "telegram",
          groupUrl: "",
          status: "access_check",
          lastObservedAt: new Date().toISOString(),
        });
        sendResponse({ ...result, state: getState() });
        return;
      }

      if (message?.type === "groupalert_telegram_monitor_billing_checkout") {
        const result = await startBillingCheckout(message.plan);
        sendResponse({ ...result, state: getState() });
        return;
      }

      if (message?.type === "groupalert_telegram_monitor_set_helper_pairing") {
        const helper = await setHelperPairing(message);
        sendResponse({ ok: true, helper, state });
        return;
      }

      if (message?.type === "groupalert_telegram_monitor_helper_pair_start") {
        // Kick off the handshake; the popup tracks pairing_status via state.
        pairWithHelper(message.helper_port);
        sendResponse({ ok: true, helper: { ...state.helper, pairing_status: "waiting" } });
        return;
      }

      if (message?.type === "groupalert_telegram_monitor_helper_resync") {
        const helper = await resyncHelperMonitors();
        sendResponse({ ok: Boolean(helper?.enabled && helper?.token), helper, state: getState() });
        return;
      }

      if (message?.type === "groupalert_telegram_monitor_billing_set_owner_token") {
        const result = await setOwnerToken(message.owner_token);
        sendResponse({ ...result, state: getState() });
        return;
      }

      if (message?.type === "groupalert_telegram_monitor_telegram_pairing_start") {
        const result = await startTelegramPairing();
        sendResponse({ ...result, state: getState() });
        return;
      }

      if (message?.type === "groupalert_telegram_monitor_telegram_connection") {
        const result = await refreshTelegramConnection();
        sendResponse({ ...result, state: getState() });
        return;
      }

      if (message?.type === "groupalert_telegram_monitor_deactivate_monitor") {
        const tabId = sender?.tab?.id ?? message.tab_id;
        const removed = tabId != null
          ? await deactivateMonitorRecordsForTab(tabId, {
            notifyHelper: true,
            status: "stopped",
            statusReason: "manual_stop",
            helperMessage: "Monitoring stopped from the extension.",
          })
          : false;
        await saveStateNow();
        sendResponse({ ok: true, removed, state: getState() });
        return;
      }

      if (message?.type === "groupalert_telegram_monitor_clear_state") {
        await clearExtensionDashboardState();
        sendResponse({ ok: true, state: getState() });
        return;
      }

      sendResponse({ ok: false, error: "unknown_message_type" });
    })
    .catch((error) => {
      sendResponse({ ok: false, error: String(error) });
    });

  return true;
});
