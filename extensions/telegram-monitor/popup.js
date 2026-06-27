const POLL_MS = 1000;
const DEFAULT_SILENT_AFTER_MS = 90000;
const EXPECTED_MATCH_GRACE_MS = 10000;
const SETTINGS_KEY = "groupalert_telegram_monitor_settings_v1";
const LOOKBACK_FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
const LOOKBACK_ONE_HOUR_MS = 60 * 60 * 1000;
const DEFAULT_SETTINGS = {
  show_photos: false,
  pending_lookback_ms: 0,
  locale: "en",
  locale_user_selected: false,
};
const EXPECTED_MONITOR_VERSION = "v63-hydration-recheck";
const GROUP_ALIASES_BY_HASH = {
  "#@avito_baraholka_tbilisi": "Large Group 1 - Avito",
  "#@baraholka_tbi": "Large Group 2 - Baraholka",
  "#-5186127597": "Tiny Test - Chaos Lab",
};
const GROUP_ALIASES_BY_TITLE = {
  "Saved Messages": "Tiny Test - Chaos Lab",
};

const monitorsEl = document.querySelector("#monitors");
const auditEl = document.querySelector("#audit");
const matchesEl = document.querySelector("#matches");
const eventsEl = document.querySelector("#events");
const summaryEl = document.querySelector("#summary");
const actionStatusEl = document.querySelector("#action-status");
const updatedEl = document.querySelector("#updated");
const refreshBtn = document.querySelector("#refresh");
const clearBtn = document.querySelector("#clear");
const exportBtn = document.querySelector("#export");
const retryDeliveryBtn = document.querySelector("#retryDelivery");
const toggleBrowserAlertsBtn = document.querySelector("#toggleBrowserAlerts");
const browserNotificationStatusEl = document.querySelector("#browserNotificationStatus");
const connectTelegramBtn = document.querySelector("#connectTelegram");
const connectStatusEl = document.querySelector("#connectStatus");
const billingStatusEl = document.querySelector("#billingStatus");
const billingHelpEl = document.querySelector("#billingHelp");
const refreshBillingBtn = document.querySelector("#refreshBilling");
const startBillingMonthlyBtn = document.querySelector("#startBillingMonthly");
const startBillingAnnualBtn = document.querySelector("#startBillingAnnual");
const licenseEnforcedEls = Array.from(document.querySelectorAll("[data-license-enforced-only]"));
const activateBtn = document.querySelector("#activate");
const openTelegramKBtn = document.querySelector("#openTelegramK");
const settingsToggleBtn = document.querySelector("#settingsToggle");
const settingsPanelEl = document.querySelector("#settingsPanel");
const settingsCloseBtn = document.querySelector("#settingsClose");
const languageSelectEl = document.querySelector("#languageSelect");
const lookbackEl = document.querySelector("#lookback");

const keywordInputEl = document.querySelector("#keyword-input");
const keywordNegativeEl = document.querySelector("#keyword-negative");
const keywordMatchModeEl = document.querySelector("#keyword-match-mode");
const priceMinEl = document.querySelector("#price-min");
const priceMaxEl = document.querySelector("#price-max");
const keywordApplyBtn = document.querySelector("#keyword-apply");
const keywordClearBtn = document.querySelector("#keyword-clear");
const keywordStatusEl = document.querySelector("#keyword-status");
const helperConnectBtn = document.querySelector("#helperConnect");
const helperDownloadBtn = document.querySelector("#helperDownload");
const helperTokenEl = document.querySelector("#helper-token");
const helperPortEl = document.querySelector("#helper-port");
const helperApplyBtn = document.querySelector("#helperApply");
const helperClearBtn = document.querySelector("#helperClear");
const helperStatusEl = document.querySelector("#helper-status");
const helperConnectHintEl = document.querySelector("#helper-connect-hint");
const helperGroupListEl = document.querySelector("#helper-group-list");
const diagnosticsOutputEl = document.querySelector("#diagnostics-output");
const copyDiagnosticsBtn = document.querySelector("#copyDiagnostics");

const KEYWORD_WORDS_KEY = "groupalert_telegram_monitor_keyword_custom_words";
const KEYWORD_NEGATIVE_WORDS_KEY = "groupalert_telegram_monitor_keyword_negative_words";
const KEYWORD_MATCH_MODE_KEY = "groupalert_telegram_monitor_keyword_match_mode";
const KEYWORD_CONFIG_BY_HASH_KEY = "groupalert_telegram_monitor_keyword_config_by_hash_v1";
const PRICE_MIN_KEY = "groupalert_telegram_monitor_price_min";
const PRICE_MAX_KEY = "groupalert_telegram_monitor_price_max";
const KeywordFilterConfig = globalThis.GroupAlertKeywordFilterConfig;
const HELPER_DOWNLOAD_URL = "https://grpsignal.com/download/";
const TELEGRAM_K_URL = "https://web.telegram.org/k/";
const I18N = globalThis.GroupSignalI18n || null;

const DEBUG_TOOLS = (() => {
  try {
    return new URLSearchParams(location.search).get("debug") === "1" ||
      localStorage.getItem("groupalert_debug") === "1";
  } catch {
    return false;
  }
})();

function setTroubleshootingVisible(visible) {
  for (const el of document.querySelectorAll("[data-debug-only]")) el.hidden = !visible;
}
setTroubleshootingVisible(DEBUG_TOOLS);

function activeLocale() {
  return I18N?.normalize?.(settings.locale) || "en";
}

function t(key, vars) {
  return I18N?.t?.(activeLocale(), key, vars) || key;
}

function translateText(text) {
  return I18N?.literal?.(activeLocale(), text) || text;
}

function renderLanguageSelect(locale = activeLocale()) {
  if (!languageSelectEl || !I18N) return;
  if (!languageSelectEl.options.length) {
    for (const [value, label] of I18N.languages) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      languageSelectEl.append(option);
    }
  }
  languageSelectEl.value = locale;
}

function applyLocale() {
  const locale = activeLocale();
  document.documentElement.lang = locale;
  document.documentElement.dir = I18N?.isRtl?.(locale) ? "rtl" : "ltr";
  I18N?.applyToDom?.(locale);
  renderLanguageSelect(locale);
}

function normalizeSettings(rawSettings = {}) {
  const next = { ...DEFAULT_SETTINGS, ...(rawSettings || {}) };
  next.pending_lookback_ms = normalizeLookbackMs(next.pending_lookback_ms);
  if (next.locale_user_selected === true) {
    next.locale = I18N?.normalize?.(next.locale) || DEFAULT_SETTINGS.locale;
  } else {
    next.locale = DEFAULT_SETTINGS.locale;
    next.locale_user_selected = false;
  }
  return next;
}

function setActionStatus(message, isError) {
  if (!actionStatusEl) return;
  const text = String(message || "").trim();
  const error = isError === undefined
    ? /\b(fail|failed|error|required|not accepted|unavailable|invalid)\b/i.test(text)
    : Boolean(isError);
  actionStatusEl.textContent = translateText(text);
  actionStatusEl.classList.toggle("error", error && Boolean(text));
  actionStatusEl.hidden = !text;
}

let lastState = null;
let settings = { ...DEFAULT_SETTINGS };
let activeTabId = null;
let activeKeywordScope = "";
let activeKeywordScopeLabel = "";
let keywordConfigDirty = false;
let keywordConfigLoadedForScope = null;
let activeTelegramSnapshot = null;
let activeTabUrl = "";
let activationNotice = null;
let autoReattachInFlight = false;
let lastAutoReattachAttempt = { key: null, at: 0 };

function isTelegramWebUrl(url) {
  try {
    const parsed = new URL(String(url || ""));
    return parsed.protocol === "https:" && parsed.hostname === "web.telegram.org";
  } catch {
    return false;
  }
}

function isTelegramKUrl(url) {
  try {
    const parsed = new URL(String(url || ""));
    return parsed.protocol === "https:" &&
      parsed.hostname === "web.telegram.org" &&
      /^\/k(\/|$)/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

function activeTelegramUrl() {
  return activeTabUrl || activeTelegramSnapshot?.tab_url || "";
}

function telegramKUrlFrom(url) {
  try {
    const parsed = new URL(String(url || TELEGRAM_K_URL));
    const hash = parsed.hostname === "web.telegram.org" ? parsed.hash : "";
    return `${TELEGRAM_K_URL}${hash || ""}`;
  } catch {
    return TELEGRAM_K_URL;
  }
}

function telegramKGuidanceMessage() {
  const url = activeTelegramUrl();
  if (isTelegramKUrl(url)) return "";
  if (isTelegramWebUrl(url)) return t("telegram.useK");
  return t("telegram.openK");
}

function request(message) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(message, (response) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(response || { ok: false, error: "empty_response" });
      });
    } catch (error) {
      resolve({ ok: false, error: String(error) });
    }
  });
}

function sendActiveTabMessage(tabId, message) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(tabId, message, (response) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(response || { ok: false, error: "empty_response" });
      });
    } catch (error) {
      resolve({ ok: false, error: String(error) });
    }
  });
}

function injectContentScript(tabId) {
  return new Promise((resolve) => {
    try {
      if (!chrome.scripting?.executeScript) {
        resolve({ ok: false, error: "scripting_unavailable_reload_extension" });
        return;
      }
      chrome.scripting.executeScript({
        target: { tabId },
        files: ["keyword-filter-config.js"],
      }, () => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        chrome.scripting.executeScript(
          {
            target: { tabId },
            files: ["content-script.js"],
          },
          () => {
            if (chrome.runtime.lastError) {
              resolve({ ok: false, error: chrome.runtime.lastError.message });
              return;
            }
            resolve({ ok: true });
          }
        );
      });
    } catch (error) {
      resolve({ ok: false, error: String(error) });
    }
  });
}

function shouldRetryWithInjection(response = {}) {
  const error = response.error || "";
  return /Receiving end does not exist|message port closed|Could not establish connection/i.test(error);
}

function activationErrorMessage(error) {
  if (/telegram_k_required/i.test(error || "")) {
    return t("activation.useKShort");
  }
  if (/scripting_unavailable_reload_extension/i.test(error || "")) {
    return t("activation.reloadExtension");
  }
  if (/Receiving end does not exist|message port closed|Could not establish connection|after_inject/i.test(error || "")) {
    return t("activation.refreshTab");
  }
  return error || t("activation.unknown");
}

async function activeTabRequest(message) {
  const tab = await getActiveTab();
  if (!tab?.id) return { ok: false, error: "no_active_tab" };

  let response = await sendActiveTabMessage(tab.id, message);
  if (response?.ok || !shouldRetryWithInjection(response)) return response;

  activationNotice = t("activation.injecting");
  const injection = await injectContentScript(tab.id);
  if (!injection.ok) {
    return { ok: false, error: activationErrorMessage(injection.error) };
  }

  await new Promise((resolve) => setTimeout(resolve, 150));
  response = await sendActiveTabMessage(tab.id, message);
  return response?.ok
    ? response
    : { ...response, error: activationErrorMessage(`after_inject:${response?.error || "empty_response"}`) };
}

function getActiveTab() {
  return new Promise((resolve) => {
    try {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        resolve(tabs?.[0] || null);
      });
    } catch {
      resolve(null);
    }
  });
}

async function readActiveTelegramSnapshot() {
  const tab = await getActiveTab();
  if (!tab?.id) {
    activeTabId = null;
    activeTabUrl = "";
    activeTelegramSnapshot = null;
    return null;
  }
  activeTabId = tab.id;
  activeTabUrl = tab.url || "";

  let response = await sendActiveTabMessage(tab.id, { type: "groupalert_telegram_monitor_snapshot" });
  if (!response?.ok || !response.snapshot) {
    let hash = "";
    try {
      hash = normalizeKeywordScope(new URL(tab.url || "").hash);
    } catch { }
    activeTelegramSnapshot = hash
      ? {
        monitor_hash: "",
        current_hash: hash,
        group_title: tab.title || hash,
        tab_id: tab.id,
        window_id: tab.windowId ?? null,
        tab_url: tab.url || "",
        content_script_alive: false,
      }
      : null;
    return activeTelegramSnapshot;
  }

  activeTelegramSnapshot = {
    ...response.snapshot,
    tab_id: tab.id,
    window_id: tab.windowId ?? response.snapshot.window_id ?? null,
    tab_url: tab.url || response.snapshot.url || "",
    content_script_alive: true,
  };
  return activeTelegramSnapshot;
}

function loadSettings() {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get(SETTINGS_KEY, (result) => {
        const storedSettings = result?.[SETTINGS_KEY] || {};
        settings = normalizeSettings(storedSettings);
        if (
          storedSettings.locale !== settings.locale ||
          storedSettings.locale_user_selected !== settings.locale_user_selected
        ) {
          chrome.storage.local.set({ [SETTINGS_KEY]: settings });
        }
        lookbackEl.value = String(normalizeLookbackMs(settings.pending_lookback_ms));
        applyLocale();
        resolve(settings);
      });
    } catch {
      settings = { ...DEFAULT_SETTINGS };
      lookbackEl.value = "0";
      applyLocale();
      resolve(settings);
    }
  });
}

function saveSettings(nextSettings) {
  settings = normalizeSettings(nextSettings);
  lookbackEl.value = String(normalizeLookbackMs(settings.pending_lookback_ms));
  applyLocale();
  try {
    chrome.storage.local.set({ [SETTINGS_KEY]: settings });
  } catch { }
  if (lastState) render(lastState);
}

function normalizeLookbackMs(value) {
  const ms = Number(value) || 0;
  if (ms === LOOKBACK_FIFTEEN_MINUTES_MS) return LOOKBACK_FIFTEEN_MINUTES_MS;
  return ms === LOOKBACK_ONE_HOUR_MS ? LOOKBACK_ONE_HOUR_MS : 0;
}

function lookbackLabel(ms) {
  const normalized = normalizeLookbackMs(ms);
  if (normalized === LOOKBACK_ONE_HOUR_MS) return "1h";
  if (normalized === LOOKBACK_FIFTEEN_MINUTES_MS) return "15m";
  return "live";
}

function selectedLookbackMs() {
  return normalizeLookbackMs(lookbackEl.value);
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
  const text = stripLoneSurrogates(value).replace(/\s+/g, " ").trim();
  const chars = Array.from(text);
  if (chars.length <= maxLength) return text;
  return `${chars.slice(0, Math.max(0, maxLength - 1)).join("").trim()}…`;
}

function reportJsonReplacer(_key, value) {
  return typeof value === "string" ? stripLoneSurrogates(value) : value;
}

function downloadTextFile(filename, text, mimeType) {
  const blob = new Blob([text], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function filenameTimestamp(date = new Date()) {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z").replace(/[:]/g, "-");
}

function compactPayload(payload = {}) {
  const {
    media_preview,
    raw_text,
    link_candidates,
    telegram_link_candidates,
    ...rest
  } = payload;
  return {
    ...rest,
    raw_text,
    media_preview: media_preview
      ? {
        ...media_preview,
        src: media_preview.src ? "[omitted-from-report]" : null,
      }
      : null,
    link_candidates: link_candidates?.slice?.(0, 10) || [],
    telegram_link_candidates: telegram_link_candidates?.slice?.(0, 10) || [],
  };
}

function compactMatch(match = {}) {
  return {
    ...match,
    payload: compactPayload(match.payload || {}),
  };
}

function compactDelivery(entry = {}) {
  return {
    id: entry.id,
    channel: entry.channel,
    dedupe_key: entry.dedupe_key,
    alert_id: entry.alert_id,
    status: entry.status,
    attempts: entry.attempts || 0,
    error: entry.error || null,
    notification_id: entry.notification_id || null,
    relay_delivery: entry.relay_delivery || null,
    created_at: entry.created_at,
    updated_at: entry.updated_at,
    delivered_at: entry.delivered_at || null,
    match: entry.match
      ? {
        ...entry.match,
        text: truncateText(entry.match.text || "", 500),
        payload: compactPayload(entry.match.payload || {}),
      }
      : null,
  };
}

function compactRawMessage(raw = {}) {
  return {
    ...raw,
    payload: compactPayload(raw.payload || {}),
  };
}

function deliveryCounts(deliveryOutbox = [], deliveryArchive = {}) {
  const counts = {
    retained: deliveryOutbox.length,
    archived: Math.max(0, Number(deliveryArchive.total) || 0),
    total: deliveryOutbox.length + Math.max(0, Number(deliveryArchive.total) || 0),
    queued: 0,
    sending: 0,
    delivered: Math.max(0, Number(deliveryArchive.delivered) || 0),
    failed: Math.max(0, Number(deliveryArchive.failed) || 0),
    dropped: Math.max(0, Number(deliveryArchive.dropped) || 0),
  };
  for (const entry of deliveryOutbox) {
    if (entry.status === "queued") counts.queued += 1;
    else if (entry.status === "sending") counts.sending += 1;
    else if (entry.status === "delivered") counts.delivered += 1;
    else if (entry.status === "failed") counts.failed += 1;
    else if (String(entry.status || "").startsWith("dropped")) counts.dropped += 1;
  }
  return counts;
}

function textForAudit(message = {}) {
  return message.clean_text || message.text || message.raw_text || message.payload?.raw_text || "";
}

function auditTermList(value) {
  if (KeywordFilterConfig) return KeywordFilterConfig.normalizeTermList(value);
  return (Array.isArray(value) ? value : String(value || "").split(/[,\n;]+/))
    .map((term) => String(term || "").trim())
    .filter((term) => term && !/^(undefined|null)$/i.test(term))
    .slice(0, 200);
}

function auditPricesFromText(text) {
  if (KeywordFilterConfig?.extractPriceValues) return KeywordFilterConfig.extractPriceValues(text);
  const runs = String(text || "").match(/\d[\d.,\s’]{0,12}\d|\d/g) || [];
  return runs
    .map((run) => Number.parseInt(run.replace(/[^\d]/g, ""), 10))
    .filter((value) => Number.isFinite(value) && value > 0);
}

function auditPriceMatches(text, message = {}) {
  const min = normalizePriceBound(message.price_min ?? message.priceMin);
  const max = normalizePriceBound(message.price_max ?? message.priceMax);
  if (!min && !max) return true;
  if (KeywordFilterConfig?.priceRangeDecision) {
    return KeywordFilterConfig.priceRangeDecision(text, { min, max }).matched;
  }
  const prices = auditPricesFromText(text);
  if (!prices.length) return true;
  const minValue = min ? Number(min) : null;
  const maxValue = max ? Number(max) : null;
  return prices.some((price) =>
    (minValue === null || price >= minValue) &&
    (maxValue === null || price <= maxValue)
  );
}

function findAuditKeyword(text, keywords = [], message = {}) {
  const lowerText = (text || "").toLowerCase();
  const excluded = auditTermList(message.negative_keywords || message.negativeKeywords);
  const suppressed = excluded.find((term) => {
    const normalized = term.toLowerCase();
    return normalized && lowerText.includes(normalized);
  });
  if (suppressed) return null;
  const terms = auditTermList(keywords);
  const present = terms.filter((keyword) => {
    const normalized = String(keyword || "").trim().toLowerCase();
    return normalized && lowerText.includes(normalized);
  });
  if (!present.length) return null;
  if (normalizeMatchMode(message.keyword_match_mode || message.keywordMatchMode) === "all" &&
    present.length < terms.length) {
    return null;
  }
  if (!auditPriceMatches(text, message)) return null;
  return normalizeMatchMode(message.keyword_match_mode || message.keywordMatchMode) === "all"
    ? present.join(" + ")
    : present[0];
}

function withIndependentAudit(message = {}) {
  const independentKeyword = findAuditKeyword(textForAudit(message), message.keywords || [], message);
  const independentExpected = Boolean(independentKeyword && message.trusted_for_alerts);
  return {
    ...message,
    independent_matched_keyword: independentKeyword,
    independent_expected_alert: independentExpected,
    classifier_mismatch: Boolean(independentExpected) !== Boolean(message.expected_alert),
    keyword_mismatch: Boolean(independentKeyword) !== Boolean(message.matched_keyword),
  };
}

function displayNameFor(source = {}) {
  const hash = source.monitor_hash || source.current_hash || "";
  const title = source.group_title || "";
  return GROUP_ALIASES_BY_HASH[hash] || GROUP_ALIASES_BY_TITLE[title] || title || hash || "Telegram";
}

function auditKey(item = {}) {
  const identity = item.audit_identity || item.identity || item.payload?.message_id;
  const scope = item.key || item.tab_id || item.monitor_hash || item.current_hash || "unknown";
  return identity ? `${scope}:${identity}` : null;
}

function auditBaseKey(item = {}) {
  const identity = item.identity || item.payload?.message_id;
  const scope = item.key || item.tab_id || item.monitor_hash || item.current_hash || "unknown";
  return identity ? `${scope}:${identity}` : null;
}

function compactAuditItem(item = {}) {
  return {
    key: item.key,
    display_name: displayNameFor(item),
    group_title: item.group_title,
    monitor_hash: item.monitor_hash,
    tab_id: item.tab_id,
    identity: item.identity || item.payload?.message_id || null,
    audit_identity: item.audit_identity || null,
    is_edit: Boolean(item.is_edit),
    message_revision: item.message_revision || null,
    audit_source: item.audit_source,
    alert_policy: item.alert_policy,
    matched_keyword: item.matched_keyword || item.keyword || null,
    suppressed_keyword: item.suppressed_keyword || null,
    independent_matched_keyword: item.independent_matched_keyword || null,
    expected_alert: Boolean(item.expected_alert),
    independent_expected_alert: Boolean(item.independent_expected_alert),
    covered_by_prior_message_match: Boolean(item.covered_by_prior_message_match),
    edit_policy: item.edit_policy || null,
    classifier_mismatch: Boolean(item.classifier_mismatch),
    keyword_mismatch: Boolean(item.keyword_mismatch),
    trusted_for_alerts: Boolean(item.trusted_for_alerts),
    observed_at: item.observed_at,
    received_at: item.received_at,
    text: truncateText(item.clean_text || item.text || item.raw_text || "", 500),
    payload: item.payload
      ? {
        message_id: item.payload.message_id,
        text_mid: item.payload.text_mid,
        public_message_id: item.payload.public_message_id,
        sender_username: item.payload.sender_username,
        sender_peer_id: item.payload.sender_peer_id,
        owner_link: item.payload.owner_link,
        owner_public_link: item.payload.owner_public_link,
        owner_tg_link: item.payload.owner_tg_link,
        owner_tg_resolve_link: item.payload.owner_tg_resolve_link,
        has_media: item.payload.has_media,
        message_link_status: item.payload.message_link_status,
        owner_link_status: item.payload.owner_link_status,
      }
      : null,
  };
}

function duplicateItems(items = []) {
  const counts = new Map();
  for (const item of items) {
    const key = auditKey(item);
    if (!key) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return Array.from(counts.entries())
    .filter(([, count]) => count > 1)
    .map(([key, count]) => ({ key, count }));
}

function itemTimeMs(item = {}) {
  return item.received_at_ms || parseTime(item.received_at) || parseTime(item.observed_at);
}

function applyEditCoverage(raw = [], matchesInAuditWindow = []) {
  const matchBaseKeys = new Set(matchesInAuditWindow.map(auditBaseKey).filter(Boolean));
  return raw.map((message) => {
    const coveredByPriorMessageMatch = Boolean(
      message.is_edit &&
      message.independent_expected_alert &&
      !message.expected_alert &&
      matchBaseKeys.has(auditBaseKey(message))
    );

    if (!coveredByPriorMessageMatch) return message;

    return {
      ...message,
      independent_expected_alert: false,
      classifier_mismatch: false,
      covered_by_prior_message_match: true,
      edit_policy: "same_message_already_alerted",
    };
  });
}

function buildAudit(rawMessages = [], matches = [], nowMs = Date.now()) {
  const rawBeforeCoverage = rawMessages.map(compactRawMessage).map(withIndependentAudit);
  const compactMatches = matches.map(compactMatch);
  const rawTimes = rawBeforeCoverage.map(itemTimeMs).filter(Boolean);
  const auditStartMs = rawTimes.length ? Math.min(...rawTimes) : null;
  const matchesInAuditWindow = auditStartMs == null
    ? []
    : compactMatches.filter((match) => {
      const ms = itemTimeMs(match);
      return ms && ms >= auditStartMs - 5000;
    });
  const raw = applyEditCoverage(rawBeforeCoverage, matchesInAuditWindow);
  const rawKeys = new Set(raw.map(auditKey).filter(Boolean));
  const matchKeys = new Set(matchesInAuditWindow.map(auditKey).filter(Boolean));
  const expected = raw.filter((message) => message.independent_expected_alert);
  const contentExpected = raw.filter((message) => message.expected_alert);
  const coveredEditRevisions = raw.filter((message) => message.covered_by_prior_message_match);
  const untrustedKeywordMessages = raw.filter((message) => (
    message.independent_matched_keyword &&
    !message.independent_expected_alert &&
    !message.covered_by_prior_message_match
  ));
  const classifierMismatches = raw.filter((message) => message.classifier_mismatch);
  const keywordMismatches = raw.filter((message) => message.keyword_mismatch);
  const unmatchedExpected = expected.filter((message) => {
    const key = auditKey(message);
    return key && !matchKeys.has(key);
  });
  const pendingAlerts = unmatchedExpected.filter((message) => {
    const ms = itemTimeMs(message);
    return ms && nowMs - ms < EXPECTED_MATCH_GRACE_MS;
  });
  const missingAlerts = unmatchedExpected.filter((message) => {
    const ms = itemTimeMs(message);
    return !ms || nowMs - ms >= EXPECTED_MATCH_GRACE_MS;
  });
  const alertsWithoutRaw = matchesInAuditWindow.filter((match) => {
    const key = auditKey(match);
    return key && !rawKeys.has(key);
  });
  const byMonitor = {};

  for (const message of raw) {
    const key = message.key || message.monitor_hash || message.tab_id || "unknown";
    if (!byMonitor[key]) {
      byMonitor[key] = {
        key,
        display_name: displayNameFor(message),
        group_title: message.group_title,
        monitor_hash: message.monitor_hash,
        tab_id: message.tab_id,
        raw_messages: 0,
        expected_alerts: 0,
        content_expected_alerts: 0,
        classifier_mismatches: 0,
        covered_edit_revisions: 0,
        untrusted_keyword_messages: 0,
        actual_alerts: 0,
        missing_alerts: 0,
      };
    }
    byMonitor[key].raw_messages += 1;
    if (message.independent_expected_alert) byMonitor[key].expected_alerts += 1;
    if (message.expected_alert) byMonitor[key].content_expected_alerts += 1;
    if (message.classifier_mismatch) byMonitor[key].classifier_mismatches += 1;
    if (message.covered_by_prior_message_match) byMonitor[key].covered_edit_revisions += 1;
    if (message.independent_matched_keyword && !message.independent_expected_alert && !message.covered_by_prior_message_match) {
      byMonitor[key].untrusted_keyword_messages += 1;
    }
  }

  for (const match of matchesInAuditWindow) {
    const key = match.key || match.monitor_hash || match.tab_id || "unknown";
    if (!byMonitor[key]) {
      byMonitor[key] = {
        key,
        display_name: displayNameFor(match),
        group_title: match.group_title,
        monitor_hash: match.monitor_hash,
        tab_id: match.tab_id,
        raw_messages: 0,
        expected_alerts: 0,
        content_expected_alerts: 0,
        classifier_mismatches: 0,
        covered_edit_revisions: 0,
        untrusted_keyword_messages: 0,
        actual_alerts: 0,
        missing_alerts: 0,
      };
    }
    byMonitor[key].actual_alerts += 1;
  }

  for (const message of missingAlerts) {
    const key = message.key || message.monitor_hash || message.tab_id || "unknown";
    if (byMonitor[key]) byMonitor[key].missing_alerts += 1;
  }

  return {
    raw_messages_recorded: raw.length,
    expected_alerts: expected.length,
    content_expected_alerts: contentExpected.length,
    actual_alerts: matchesInAuditWindow.length,
    audit_window_started_at: auditStartMs ? new Date(auditStartMs).toISOString() : null,
    pending_alerts_count: pendingAlerts.length,
    missing_alerts_count: missingAlerts.length,
    alerts_without_raw_count: alertsWithoutRaw.length,
    covered_edit_revisions_count: coveredEditRevisions.length,
    untrusted_keyword_messages_count: untrustedKeywordMessages.length,
    classifier_mismatch_count: classifierMismatches.length,
    keyword_mismatch_count: keywordMismatches.length,
    duplicate_raw_ids: duplicateItems(raw),
    duplicate_match_ids: duplicateItems(matchesInAuditWindow),
    by_monitor: Object.values(byMonitor),
    pending_alerts: pendingAlerts.slice(0, 100).map(compactAuditItem),
    missing_alerts: missingAlerts.slice(0, 100).map(compactAuditItem),
    alerts_without_raw: alertsWithoutRaw.slice(0, 100).map(compactAuditItem),
    covered_edit_revisions: coveredEditRevisions.slice(0, 100).map(compactAuditItem),
    untrusted_keyword_messages: untrustedKeywordMessages.slice(0, 100).map(compactAuditItem),
    classifier_mismatches: classifierMismatches.slice(0, 100).map(compactAuditItem),
    keyword_mismatches: keywordMismatches.slice(0, 100).map(compactAuditItem),
  };
}

function monitorReport(monitor, nowMs) {
  return {
    key: monitor.key,
    group_title: monitor.group_title,
    monitor_hash: monitor.monitor_hash,
    current_hash: monitor.current_hash,
    tab_id: monitor.tab_id,
    window_id: monitor.window_id,
    monitor_version: monitor.monitor_version,
    activation_id: monitor.activation_id || null,
    activated_at: monitor.activated_at || monitor.first_seen_at || null,
    lookback_ms: normalizeLookbackMs(monitor.lookback_ms),
    lookback_label: monitor.lookback_label || lookbackLabel(monitor.lookback_ms),
    backfill_alert_limit: monitor.backfill_alert_limit || 20,
    ignored_old_count: monitor.ignored_old_count || 0,
    imported_backfill_count: monitor.imported_backfill_count || 0,
    emitted_backfill_alert_count: monitor.emitted_backfill_alert_count || 0,
    dropped_due_to_cap_count: monitor.dropped_due_to_cap_count || 0,
    manual_scroll_paused: Boolean(monitor.manual_scroll_paused),
    manual_scroll_pause_ms: monitor.manual_scroll_pause_ms || 0,
    status: effectiveStatus(monitor, nowMs),
    status_reason: monitor.status_reason,
    running_ms: runtimeMs(monitor, nowMs),
    trusted_percent: uptimePercent(monitor, nowMs),
    heartbeat_age_ms: monitor.received_at_ms ? nowMs - monitor.received_at_ms : null,
    dom_activity_age_ms: parseTime(monitor.last_mutation_at) ? nowMs - parseTime(monitor.last_mutation_at) : null,
    last_match_age_ms: parseTime(monitor.last_match_at) ? nowMs - parseTime(monitor.last_match_at) : null,
    raw_message_count: monitor.raw_message_count || 0,
    expected_match_count: monitor.expected_match_count || 0,
    observed_bubbles: monitor.observed_bubbles,
    live_bubbles: monitor.live_bubbles,
    near_live_bottom: Boolean(monitor.near_live_bottom),
    tail_recently_nudged: Boolean(monitor.tail_recently_nudged),
    tail_status: monitor.tail_status || null,
    live_bottom_gap_px: monitor.live_bottom_gap_px,
    scroll_top: monitor.scroll_top,
    scroll_height: monitor.scroll_height,
    scroll_client_height: monitor.scroll_client_height,
    pending_audit_count: monitor.pending_audit_count || 0,
    transport_failure_count: monitor.transport_failure_count || 0,
    last_transport_error: monitor.last_transport_error || null,
    recovery_count: monitor.recovery_count || 0,
    total_gap_ms: monitor.total_gap_ms || 0,
    longest_gap_ms: monitor.longest_gap_ms || 0,
    open_gap_ms: currentOpenGapMs(monitor, nowMs),
    open_gap: monitor.open_gap || null,
    visibility_state: monitor.visibility_state,
    focused: Boolean(monitor.focused),
    show_photos: Boolean(monitor.show_photos),
    keywords: monitor.keywords || [],
    first_seen_at: monitor.first_seen_at,
    received_at: monitor.received_at,
    last_mutation_at: monitor.last_mutation_at,
    last_match_at: monitor.last_match_at,
    last_match: monitor.last_match ? compactMatch(monitor.last_match) : null,
    last_raw_message_at: monitor.last_raw_message_at,
    last_raw_message: monitor.last_raw_message ? compactRawMessage(monitor.last_raw_message) : null,
    reader_health: monitor.readerHealth || monitor.reader_health || null,
  };
}

function buildReport(state) {
  const nowMs = state?.now_ms || Date.now();
  const monitors = (state?.monitors || []).map((monitor) => monitorReport(monitor, nowMs));
  const counts = { green: 0, yellow: 0, red: 0, silent: 0, wrong_chat: 0 };
  for (const monitor of state?.monitors || []) counts[effectiveStatus(monitor, nowMs)] += 1;
  const matches = (state?.matches || []).map(compactMatch);
  const rawMessages = (state?.raw_messages || []).map(compactRawMessage);
  const deliveryOutbox = (state?.delivery_outbox || []).map(compactDelivery);
  const delivery = deliveryCounts(deliveryOutbox, state?.delivery_archive || {});
  const audit = buildAudit(rawMessages, matches, nowMs);

  return {
    report_type: "groupalert_telegram_monitor_report",
    report_version: 1,
    generated_at: new Date(nowMs).toISOString(),
    settings,
    delivery_settings: {
      browser_notifications_enabled: state?.delivery_settings?.browser_notifications_enabled === true,
      updated_at: state?.delivery_settings?.updated_at || null,
    },
    relay: {
      enabled: Boolean(state?.relay?.enabled),
      base_url: state?.relay?.base_url || null,
      last_error: state?.relay?.last_error || null,
      last_error_at: state?.relay?.last_error_at || null,
      last_delivery_at: state?.relay?.last_delivery_at || null,
    },
    summary: {
      monitors: monitors.length,
      statuses: counts,
      matches_recorded: matches.length,
      raw_messages_recorded: rawMessages.length,
      audit_expected_alerts: audit.expected_alerts,
      audit_content_expected_alerts: audit.content_expected_alerts,
      audit_pending_alerts: audit.pending_alerts_count,
      audit_missing_alerts: audit.missing_alerts_count,
      audit_expected_match_grace_ms: EXPECTED_MATCH_GRACE_MS,
      audit_alerts_without_raw: audit.alerts_without_raw_count,
      audit_covered_edit_revisions: audit.covered_edit_revisions_count,
      audit_untrusted_keyword_messages: audit.untrusted_keyword_messages_count,
      audit_classifier_mismatches: audit.classifier_mismatch_count,
      audit_keyword_mismatches: audit.keyword_mismatch_count,
      events_recorded: state?.events?.length || 0,
      storage_error_count: state?.storage_error_count || 0,
      monitor_transport_failures: monitors.reduce((sum, monitor) => sum + (monitor.transport_failure_count || 0), 0),
      longest_gap_ms: Math.max(0, ...monitors.map((monitor) => monitor.longest_gap_ms || 0)),
      open_gaps: monitors.filter((monitor) => monitor.open_gap_ms > 0).length,
      ignored_old_count: monitors.reduce((sum, monitor) => sum + (monitor.ignored_old_count || 0), 0),
      imported_backfill_count: monitors.reduce((sum, monitor) => sum + (monitor.imported_backfill_count || 0), 0),
      emitted_backfill_alert_count: monitors.reduce((sum, monitor) => sum + (monitor.emitted_backfill_alert_count || 0), 0),
      dropped_due_to_cap_count: monitors.reduce((sum, monitor) => sum + (monitor.dropped_due_to_cap_count || 0), 0),
      delivery_outbox_total: delivery.total,
      delivery_outbox_retained: delivery.retained,
      delivery_archived: delivery.archived,
      delivery_queued: delivery.queued,
      delivery_sending: delivery.sending,
      delivery_delivered: delivery.delivered,
      delivery_failed: delivery.failed,
      delivery_dropped: delivery.dropped,
      monitor_names: monitors.map(displayNameFor),
    },
    monitors,
    audit,
    raw_messages: rawMessages,
    matches,
    delivery_outbox: deliveryOutbox,
    delivery_archive: state?.delivery_archive || null,
    events: state?.events || [],
  };
}

function formatAge(ms) {
  if (ms == null || Number.isNaN(ms)) return t("time.never");
  if (ms < 1000) return t("time.now");
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return t("time.ago", { value: `${seconds}s` });
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes < 60) return t("time.ago", { value: `${minutes}m ${rest}s` });
  const hours = Math.floor(minutes / 60);
  return t("time.ago", { value: `${hours}h ${minutes % 60}m` });
}

function formatDuration(ms) {
  if (!ms || ms < 1000) return "0s";
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${seconds % 60}s`;
}

function formatCompactDuration(ms) {
  if (ms == null || Number.isNaN(ms)) return null;
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s`;
}

function currentOpenGapMs(monitor, nowMs) {
  if (!monitor.open_gap?.started_at_ms) return monitor.red_ms || 0;
  return Math.max(0, nowMs - monitor.open_gap.started_at_ms);
}

function runtimeMs(monitor, nowMs) {
  const firstSeen = parseTime(monitor.first_seen_at);
  return firstSeen ? Math.max(0, nowMs - firstSeen) : 0;
}

function uptimePercent(monitor, nowMs) {
  const runtime = runtimeMs(monitor, nowMs);
  if (!runtime) return "0%";
  const totalGap = (monitor.total_gap_ms || 0) + currentOpenGapMs(monitor, nowMs);
  const trusted = Math.max(0, runtime - totalGap);
  return `${Math.round((trusted / runtime) * 1000) / 10}%`;
}

function parseTime(value) {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

function node(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text != null) el.textContent = translateText(text);
  return el;
}

function actionLink(label, href, title) {
  if (!href) return null;
  const link = node("a", "action-link", label);
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  if (title) link.title = title;
  return link;
}

function renderActionLinks(payload) {
  const actions = [
    actionLink("t.me", payload.public_message_link, payload.message_link_status),
    actionLink(t("matches.owner"), payload.owner_public_link || payload.owner_link, payload.owner_link_status || payload.dm_link_status),
  ].filter(Boolean);

  if (!actions.length) return null;
  const row = node("div", "actions");
  for (const action of actions) row.append(action);
  return row;
}

function renderMediaPreview(payload) {
  if (!settings.show_photos) return null;

  const preview = payload.media_preview;
  if (preview?.src) {
    const wrap = node("div", "media-preview");
    const img = document.createElement("img");
    img.src = preview.src;
    img.width = preview.width || 0;
    img.height = preview.height || 0;
    img.alt = t("media.photoAlt");
    img.loading = "lazy";
    wrap.append(img);
    return wrap;
  }

  if (
    payload.has_media &&
    payload.media_preview_status &&
    payload.media_preview_status !== "no_media" &&
    payload.media_preview_status !== "disabled"
  ) {
    return node("div", "media-preview-status", t("media.photoPreview", { status: payload.media_preview_status }));
  }

  return null;
}

function metric(label, value) {
  const box = node("div", "metric");
  box.append(node("div", "label", label));
  box.append(node("div", "value", value));
  return box;
}

function effectiveStatus(monitor, nowMs) {
  const receivedAt = monitor.received_at_ms || parseTime(monitor.received_at);
  const silentAfter = Math.max(monitor.silent_after_ms || DEFAULT_SILENT_AFTER_MS, DEFAULT_SILENT_AFTER_MS);
  if (!receivedAt || nowMs - receivedAt > silentAfter) return "silent";
  if (monitor.status === "wrong_chat") return "wrong_chat";
  if (monitor.status === "red") return "red";
  if (monitor.status === "yellow") return "yellow";
  if (monitor.status === "green") return "green";
  return "yellow";
}

function statusLabel(status) {
  if (status === "green") return t("status.active");
  if (status === "yellow") return t("status.idle");
  if (status === "red") return t("status.problem");
  if (status === "silent") return t("status.offline");
  if (status === "wrong_chat") return t("status.wrongGroup");
  return status;
}

function renderMonitor(monitor, nowMs) {
  const status = effectiveStatus(monitor, nowMs);
  const receivedAt = monitor.received_at_ms || parseTime(monitor.received_at);
  const lastMutation = parseTime(monitor.last_mutation_at);
  const lastMatch = parseTime(monitor.last_match_at);
  const lastRaw = parseTime(monitor.last_raw_message_at);
  const readerHealth = monitor.readerHealth || monitor.reader_health || null;
  const row = node("article", `monitor ${status}`);

  const head = node("div", "monitor-head");
  const titleBlock = node("div");
  titleBlock.append(node("div", "title", displayNameFor(monitor)));
  const termsCount = monitor.keywords?.length || (monitor.keyword ? 1 : 0);
  const historyLabel = monitor.lookback_label || lookbackLabel(monitor.lookback_ms);
  titleBlock.append(
    node(
      "div",
      "subtitle",
      DEBUG_TOOLS
        ? `${monitor.monitor_hash || "nohash"} | tab ${monitor.tab_id ?? "?"} | ${monitor.monitor_version || "unknown"}`
        : (termsCount === 1 ? t("terms.one", { count: termsCount }) : t("terms.many", { count: termsCount }))
    )
  );
  head.append(titleBlock);
  const headActions = node("div", "monitor-actions");
  headActions.append(node("div", `status ${status}`, statusLabel(status)));
  if (Number.isInteger(monitor.tab_id)) {
    const stopBtn = node("button", "btn-subtle monitor-stop", t("button.stopMonitoring"));
    stopBtn.type = "button";
    stopBtn.addEventListener("click", () => stopMonitor(monitor.tab_id, displayNameFor(monitor)));
    headActions.append(stopBtn);
  }
  head.append(headActions);
  row.append(head);

  const grid = node("div", "grid");
  grid.append(metric(t("metric.activeFor"), formatDuration(runtimeMs(monitor, nowMs))));
  grid.append(metric(t("metric.lastMatch"), formatAge(lastMatch ? nowMs - lastMatch : null)));
  grid.append(metric(t("metric.matches"), String(monitor.match_count || 0)));
  grid.append(metric(t("metric.lastActivity"), formatAge(lastMutation ? nowMs - lastMutation : null)));
  grid.append(metric(t("metric.searchTerms"), String(termsCount)));
  if (DEBUG_TOOLS) {
    grid.append(metric("Trusted", uptimePercent(monitor, nowMs)));
    grid.append(metric("Heartbeat", formatAge(receivedAt ? nowMs - receivedAt : null)));
    grid.append(metric("Last RAW", formatAge(lastRaw ? nowMs - lastRaw : null)));
    grid.append(metric("Raw Feed", String(monitor.raw_message_count || 0)));
    grid.append(metric("Expected", String(monitor.expected_match_count || 0)));
    grid.append(metric("Bubbles", `${monitor.observed_bubbles ?? "?"}/${monitor.live_bubbles ?? "?"}`));
    grid.append(metric("Tail", monitor.tail_status || (monitor.near_live_bottom ? "bottom" : `${Math.round(monitor.live_bottom_gap_px || 0)}px gap`)));
    grid.append(metric("Recovery", String(monitor.recovery_count || 0)));
    grid.append(metric("Transport", String(monitor.transport_failure_count || 0)));
    grid.append(metric("Open Gap", formatDuration(currentOpenGapMs(monitor, nowMs))));
    grid.append(metric("Total Gap", formatDuration(monitor.total_gap_ms || 0)));
    grid.append(metric("Longest Gap", formatDuration(monitor.longest_gap_ms || 0)));
    grid.append(metric("History", historyLabel));
    grid.append(metric("Old Ignored", String(monitor.ignored_old_count || 0)));
    grid.append(metric("Backfill", `${monitor.emitted_backfill_alert_count || 0}/${monitor.imported_backfill_count || 0}`));
    grid.append(metric("Cap Drops", String(monitor.dropped_due_to_cap_count || 0)));
    grid.append(metric("Scroll Pause", monitor.manual_scroll_paused ? formatDuration(monitor.manual_scroll_pause_ms || 0) : "-"));
    grid.append(metric("Reader", readerHealth ? `${readerHealth.readerState || "unknown"}${readerHealth.readerHealthy === false ? " !" : ""}` : "-"));
    grid.append(metric("Reader Reason", readerHealth?.extractorFailureReason || "-"));
    grid.append(metric("Readable", readerHealth ? `${readerHealth.readableMessageCount ?? 0}/${readerHealth.messageContainerCount ?? 0}` : "-"));
    grid.append(metric("Reason", monitor.last_transport_error || monitor.status_reason || "-"));
  }
  row.append(grid);

  if (DEBUG_TOOLS && monitor.last_match?.text) {
    row.append(node("div", "meta", `Last match id: ${monitor.last_match.identity || "?"}`));
  }

  return row;
}

function renderMatches(matches) {
  matchesEl.textContent = "";
  if (clearBtn) clearBtn.disabled = !matches?.length;
  if (!matches?.length) {
    matchesEl.append(node("div", "empty", t("matches.empty")));
    return;
  }

  for (const match of matches.slice(0, 8)) {
    const item = node("div", "match");
    const titlePrefix = match.delivery_mode === "backfill" ? "BACKFILL | " : "";
    item.append(node("div", "match-title", `${titlePrefix}${displayNameFor(match)} | ${formatAge(Date.now() - (match.received_at_ms || parseTime(match.received_at) || Date.now()))}`));
    const payload = match.payload || {};
    const mediaPreview = renderMediaPreview(payload);
    if (mediaPreview) item.append(mediaPreview);
    item.append(node("div", "match-text", match.clean_text || match.text || t("matches.noText")));
    const bits = [
      `keyword ${match.matched_keyword || match.keyword || "?"}`,
      match.delivery_mode ? `mode ${match.delivery_mode}` : null,
      `id ${match.identity || payload.message_id || "?"}`,
      payload.text_mid ? `text ${payload.text_mid}` : null,
      payload.sender_peer_id ? `sender ${payload.sender_peer_id}` : null,
      payload.bubble_peer_id ? `peer ${payload.bubble_peer_id}` : null,
      payload.message_time ? `time ${new Date(payload.message_time).toLocaleTimeString()}` : null,
      payload.has_media ? "media" : null,
      settings.show_photos && payload.media_preview_status === "captured" ? "photo" : null,
      `tab ${match.tab_id ?? "?"}`,
    ].filter(Boolean);
    item.append(node("div", "meta", bits.join(" | ")));
    const actions = renderActionLinks(payload);
    if (actions) item.append(actions);
    const navBits = [
      payload.message_link_status ? `message ${payload.message_link_status}` : null,
      payload.public_message_id ? `public id ${payload.public_message_id}` : null,
      payload.owner_link_status || payload.dm_link_status ? `owner ${payload.owner_link_status || payload.dm_link_status}` : null,
    ].filter(Boolean);
    if (navBits.length) item.append(node("div", "meta", navBits.join(" | ")));
    if (payload.link_candidates?.length) {
      const links = payload.link_candidates.slice(0, 3).map((link) => link.text || link.href).join(" | ");
      item.append(node("div", "meta", `links ${links}`));
    }
    if (payload.telegram_link_candidates?.length) {
      const telegramLinks = payload.telegram_link_candidates.slice(0, 2).map((link) => link.href);
      item.append(node("div", "meta", `dom telegram ${telegramLinks.join(" | ")}`));
    }
    matchesEl.append(item);
  }
}

function eventTitle(event) {
  const group = displayNameFor(event);
  const age = formatAge(Date.now() - (event.observed_at_ms || parseTime(event.observed_at) || Date.now()));
  if (event.type === "gap_start") return `${group} | gap started: ${event.status} | ${age}`;
  if (event.type === "gap_end") return `${group} | gap ended: ${formatDuration(event.gap?.duration_ms || 0)} | ${age}`;
  if (event.type === "match") return `${group} | ${event.match?.delivery_mode === "backfill" ? "BACKFILL" : "match"} | ${age}`;
  if (event.type === "tab_closed") return `${group} | tab closed | ${age}`;
  if (event.type === "status") return `${group} | ${event.from_status || "new"} -> ${event.to_status || event.status} | ${age}`;
  return `${group} | ${event.type || "event"} | ${age}`;
}

function eventDetail(event) {
  if (event.type === "gap_start") return event.status_reason || event.reason || "trust gap opened";
  if (event.type === "gap_end") {
    const start = event.gap?.started_at ? new Date(event.gap.started_at).toLocaleTimeString() : "?";
    const end = event.gap?.ended_at ? new Date(event.gap.ended_at).toLocaleTimeString() : "?";
    return `${event.gap?.status || "gap"} ${start} -> ${end}`;
  }
  if (event.type === "match") {
    return [
      event.match?.matched_keyword || event.match?.keyword || "keyword",
      event.match?.delivery_mode ? `mode ${event.match.delivery_mode}` : null,
      `id ${event.match?.identity || "?"}`,
    ].filter(Boolean).join(" | ");
  }
  if (event.type === "tab_closed") return `tab ${event.tab_id ?? "?"} removed from active monitors`;
  return event.status_reason || "";
}

function renderEvents(events) {
  eventsEl.textContent = "";
  if (!events?.length) {
    eventsEl.append(node("div", "empty", "No status history yet."));
    return;
  }

  for (const event of events.slice(0, 16)) {
    const item = node("div", `event ${event.type || ""} ${event.status || ""}`);
    item.append(node("div", "event-title", eventTitle(event)));
    const detail = eventDetail(event);
    if (detail) item.append(node("div", "meta", detail));
    eventsEl.append(item);
  }
}

function auditItemTitle(item, label) {
  const ageMs = Date.now() - (itemTimeMs(item) || Date.now());
  return `${displayNameFor(item)} | ${label} | ${formatAge(ageMs)}`;
}

function auditItemDetail(item) {
  const bits = [
    item.matched_keyword ? `keyword ${item.matched_keyword}` : null,
    item.identity ? `id ${item.identity}` : null,
    item.is_edit ? `edit rev ${item.message_revision || "?"}` : null,
    item.covered_by_prior_message_match ? "covered by prior match" : null,
    item.audit_source ? `source ${item.audit_source}` : null,
    item.alert_policy ? `policy ${item.alert_policy}` : null,
  ].filter(Boolean);
  const text = item.text ? ` | ${item.text}` : "";
  return `${bits.join(" | ")}${text}`;
}

function renderAudit(audit) {
  auditEl.textContent = "";

  const hasProblems =
    audit.pending_alerts_count ||
    audit.missing_alerts_count ||
    audit.alerts_without_raw_count ||
    audit.classifier_mismatch_count ||
    audit.keyword_mismatch_count ||
    audit.duplicate_raw_ids?.length ||
    audit.duplicate_match_ids?.length;

  if (!hasProblems) {
    auditEl.append(node("div", "empty", "No audit anomalies."));
    return;
  }

  const counts = node(
    "div",
    "audit-summary",
    `pending ${audit.pending_alerts_count || 0} | misses ${audit.missing_alerts_count || 0} | alerts without raw ${audit.alerts_without_raw_count || 0} | classifier mismatches ${audit.classifier_mismatch_count || 0} | covered edits ${audit.covered_edit_revisions_count || 0}`
  );
  auditEl.append(counts);

  for (const item of (audit.pending_alerts || []).slice(0, 3)) {
    const row = node("div", "audit-item pending");
    row.append(node("div", "event-title", auditItemTitle(item, "pending match")));
    row.append(node("div", "meta", auditItemDetail(item)));
    auditEl.append(row);
  }

  for (const item of (audit.missing_alerts || []).slice(0, 5)) {
    const row = node("div", "audit-item missing");
    row.append(node("div", "event-title", auditItemTitle(item, "confirmed miss")));
    row.append(node("div", "meta", auditItemDetail(item)));
    auditEl.append(row);
  }

  for (const item of (audit.alerts_without_raw || []).slice(0, 3)) {
    const row = node("div", "audit-item rawless");
    row.append(node("div", "event-title", auditItemTitle(item, "alert without raw")));
    row.append(node("div", "meta", auditItemDetail(item)));
    auditEl.append(row);
  }

  for (const item of (audit.classifier_mismatches || []).slice(0, 3)) {
    const row = node("div", "audit-item mismatch");
    row.append(node("div", "event-title", auditItemTitle(item, "classifier mismatch")));
    row.append(node("div", "meta", auditItemDetail(item)));
    auditEl.append(row);
  }
}

function renderRelay(state) {
  const browserEnabled = state?.delivery_settings?.browser_notifications_enabled === true;
  if (browserNotificationStatusEl) {
    browserNotificationStatusEl.textContent = browserEnabled
      ? t("settings.notifications.on")
      : t("settings.notifications.off");
  }
  if (toggleBrowserAlertsBtn) {
    toggleBrowserAlertsBtn.textContent = browserEnabled ? t("button.turnOff") : t("button.turnOn");
    toggleBrowserAlertsBtn.dataset.active = String(browserEnabled);
  }
}

function billingLicenseEnforced(billing = {}) {
  return billing.licensing_enforced === true ||
    billing.plan?.licensing_enforced === true ||
    billing.plan?.source === "grpsignal_account" ||
    billing.release_mode === "licensed";
}

function billingActive(billing = {}) {
  return billing.active === true || billing.entitlement?.active === true;
}

function helperMonitoringBlock(helper = {}) {
  const paired = Boolean(helper.enabled && helper.token);
  if (!paired) {
    return {
      blocked: true,
      action: "helper_setup",
      message: t("block.helperSetup"),
      button: t("button.getConnectHelper"),
    };
  }
  const accessRequired = helper.helper_access_required === true || helper.app_license_required === true;
  const access = helper.helper_access || {};
  const cachedPilotExpired = access.state === "free_sandbox" && helperAccessTimestampExpired(access.pilotEndsAt);
  const cachedOfflineExpired = helperAccessTimestampExpired(access.offlineUntil);
  if (!accessRequired && helper.last_push_ok === false) {
    return {
      blocked: true,
      message: t("block.confirmAccess"),
      button: t("button.openHelper"),
    };
  }
  if (!accessRequired && !cachedPilotExpired && !cachedOfflineExpired) return { blocked: false, message: "", button: "" };
  const reason = String(access.reason || "");
  const message = String(access.message || "");
  if (reason === "pilot_expired" || access.state === "upgrade_required" || cachedPilotExpired) {
    return {
      blocked: true,
      message: t("block.pilotEnded"),
      button: t("button.pilotEnded"),
    };
  }
  return {
    blocked: true,
    message: message || t("block.activateAccess"),
    button: t("button.accessRequired"),
  };
}

function helperAccessTimestampExpired(value) {
  if (!value) return false;
  const timestamp = Date.parse(String(value));
  return Number.isFinite(timestamp) && timestamp <= Date.now();
}

function helperAccessActive(access = {}) {
  return access.active === true || access.monitoringAllowed === true;
}

function helperAccessHeadline(helper = {}) {
  const paired = Boolean(helper.enabled && helper.token);
  const access = helper.helper_access || {};
  if (!paired) return t("settings.access.helperNotConnected");
  if (helperAccessActive(access)) {
    const state = String(access.state || "");
    if (state === "free_sandbox" || state === "free_sandbox_expiring") return t("billing.freeSandbox");
    if (state === "active_paid") return t("billing.paid");
    if (state === "past_due_grace") return t("billing.grace");
    return t("billing.active");
  }
  if (access.reason === "pilot_expired" || access.state === "upgrade_required") return t("block.pilotEnded");
  return t("settings.access.helperNotActivated");
}

function billingHeadline(billing = {}) {
  const phase = String(billing.phase || "");
  if (phase === "free_release" || billing.plan?.source === "free_release") return t("settings.access.free");
  if (phase === "free_sandbox") return t("billing.freeSandbox");
  if (phase === "trial_limited") return t("billing.trial");
  if (phase === "active_paid") return t("billing.paid");
  if (phase === "past_due_grace") return t("billing.grace");
  if (phase === "not_activated") return t("settings.access.free");
  if (billingActive(billing)) return billingLicenseEnforced(billing) ? t("billing.active") : t("settings.access.free");
  return billingLicenseEnforced(billing) ? t("billing.required") : t("settings.access.free");
}

function renderBilling(state = {}) {
  if (!billingStatusEl) return;
  const billing = state.billing || {};
  const helper = state.helper || {};
  const entitlement = billing.entitlement || {};
  const status = entitlement.status || "not_checked";
  const owner = billing.owner === true || status === "owner";
  const active = billingActive(billing);
  const enforced = billingLicenseEnforced(billing);
  const showHelperAccess = Boolean(helper.enabled || helper.token || helper.helper_access);
  billingStatusEl.textContent = (showHelperAccess ? helperAccessHeadline(helper) : billingHeadline(billing)) +
    (enforced && billing.last_error ? ` (error ${billing.last_error})` : "");
  if (billingHelpEl) {
    billingHelpEl.textContent = showHelperAccess
      ? t("settings.access.helperManaged")
      : enforced
      ? t("billing.managed")
      : t("settings.access.help");
  }
  for (const el of licenseEnforcedEls) el.hidden = !enforced;
  setTroubleshootingVisible(DEBUG_TOOLS || owner);
  if (startBillingMonthlyBtn) {
    startBillingMonthlyBtn.textContent = active && !owner ? t("button.pricing") : t("button.openPricing");
  }
  if (startBillingAnnualBtn) {
    startBillingAnnualBtn.textContent = active && !owner ? t("button.annual") : t("button.openAnnual");
  }
  if (activateBtn) {
    const helperBlock = helperMonitoringBlock(state.helper || lastState?.helper || {});
    if (helperBlock.blocked && activateBtn.dataset.active !== "true") return;
    if (!enforced || active) {
      activateBtn.disabled = false;
    } else {
      activateBtn.disabled = true;
      activateBtn.textContent = t("button.accessRequired");
    }
  }
}

function safeDiagnosticString(value, maxLength = 160) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  const lower = text.toLowerCase();
  if (lower.includes("bearer ") ||
    lower.includes("token") ||
    lower.includes("license") ||
    lower.includes("key=") ||
    lower.includes("secret") ||
    lower.includes("http://") ||
    lower.includes("https://")) {
    return "redacted";
  }
  return text.slice(0, maxLength);
}

function helperConnectionState(helper = {}) {
  if (helper.pairing_status === "probing") return "finding_helper";
  if (helper.pairing_status === "waiting") return "waiting_for_allow";
  if (helper.pairing_status === "denied") return "pairing_denied";
  if (helper.pairing_status === "timeout") return "pairing_timeout";
  if (String(helper.pairing_status || "").startsWith("error:")) return "helper_unreachable";
  if (!helper.enabled || !helper.token) return "not_paired";
  if (helper.last_push_ok === false) return "paired_sync_attention";
  if (helper.last_push_ok === true) return "connected";
  return "paired_waiting_for_status";
}

function supportDiagnosticsText(state = {}) {
  const manifest = chrome.runtime?.getManifest?.() || {};
  const helper = state.helper || {};
  const monitors = state.monitors || [];
  const activeMonitor = activeTabId == null
    ? null
    : monitors.find((monitor) => monitor.tab_id === activeTabId);
  const supportedTab = isTelegramKUrl(activeTelegramUrl());
  const helperError = helper.last_push_error ||
    helper.last_command_poll_error ||
    (String(helper.pairing_status || "").startsWith("error:") ? helper.pairing_status.slice(6) : "");
  const contentScriptAlive = Boolean(activeTelegramSnapshot?.content_script_alive);
  const lines = [
    `extensionName=${safeDiagnosticString(manifest.name || "grpsignal Telegram Monitor")}`,
    `extensionVersion=${safeDiagnosticString(manifest.version || "unknown")}`,
    `manifestVersion=${manifest.manifest_version || 3}`,
    `expectedMonitorVersion=${EXPECTED_MONITOR_VERSION}`,
    `browser=${safeDiagnosticString(navigator.userAgentData?.brands?.map((brand) => brand.brand).join(", ") || "unknown")}`,
    `helperState=${helperConnectionState(helper)}`,
    `helperPaired=${Boolean(helper.enabled && helper.token)}`,
    `helperPort=${Number(helper.port) || 17872}`,
    `helperLastSyncAt=${safeDiagnosticString(helper.last_push_at || "never")}`,
    `helperLastError=${safeDiagnosticString(helperError || "none")}`,
    `currentTabSupported=${supportedTab}`,
    `contentScriptAlive=${contentScriptAlive}`,
    `activeMonitor=${Boolean(activeMonitor)}`,
    `activeMonitorStatus=${activeMonitor ? safeDiagnosticString(effectiveStatus(activeMonitor, Date.now())) : "none"}`,
    `monitorCount=${monitors.length}`,
    `signalBotStatus=${safeDiagnosticString(state.telegram_connection?.status || "unknown")}`,
    `relayMode=${safeDiagnosticString(state.relay?.relay_mode || "hosted")}`,
    `updatedAt=${safeDiagnosticString(state.updated_at || "unknown")}`,
  ];
  return lines.join("\n");
}

function renderDiagnostics(state = {}) {
  if (!diagnosticsOutputEl) return;
  diagnosticsOutputEl.value = supportDiagnosticsText(state);
}

function render(state) {
  lastState = state;
  renderHelperPairing(state.helper || {});
  const nowMs = state.now_ms || Date.now();
  const monitors = [...(state.monitors || [])].sort((a, b) => {
    const aw = a.window_id ?? 0;
    const bw = b.window_id ?? 0;
    if (aw !== bw) return aw - bw;
    return (a.tab_id ?? 0) - (b.tab_id ?? 0);
  });
  renderHelperGroupDisconnects(monitors, nowMs, state.helper || {});

  monitorsEl.textContent = "";
  if (!monitors.length) {
    monitorsEl.append(node("div", "empty", t("main.noGroup")));
  } else {
    for (const monitor of monitors) monitorsEl.append(renderMonitor(monitor, nowMs));
  }

  const counts = { green: 0, yellow: 0, red: 0, silent: 0, wrong_chat: 0 };
  for (const monitor of monitors) counts[effectiveStatus(monitor, nowMs)] += 1;
  const audit = buildAudit(state.raw_messages || [], state.matches || [], nowMs);
  const delivery = deliveryCounts(state.delivery_outbox || [], state.delivery_archive || {});
  const oldVersions = monitors.filter((monitor) =>
    monitor.monitor_version && monitor.monitor_version !== EXPECTED_MONITOR_VERSION
  );
  const transportFailures = monitors.reduce((sum, monitor) => sum + (monitor.transport_failure_count || 0), 0);
  const storageErrors = state.storage_error_count || 0;
  const issues = counts.red + counts.silent + counts.wrong_chat;
  if (DEBUG_TOOLS) {
    summaryEl.textContent =
      `${monitors.length} monitors | ${counts.green} green | ${counts.yellow} yellow | ` +
      `${counts.red} red | ${counts.silent} silent | ${counts.wrong_chat} wrong | ` +
      `raw ${audit.raw_messages_recorded} | expected ${audit.expected_alerts} | pending ${audit.pending_alerts_count} | misses ${audit.missing_alerts_count}` +
      ` | delivered ${delivery.delivered}/${delivery.total}` +
      (delivery.archived ? ` | archived ${delivery.archived}` : "") +
      (audit.classifier_mismatch_count ? ` | MISMATCH ${audit.classifier_mismatch_count}` : "") +
      (delivery.failed ? ` | DELIVERY FAIL ${delivery.failed}` : "") +
      (audit.covered_edit_revisions_count ? ` | edits covered ${audit.covered_edit_revisions_count}` : "") +
      (transportFailures ? ` | TRANSPORT ${transportFailures}` : "") +
      (storageErrors ? ` | STORAGE ${storageErrors}` : "") +
      (oldVersions.length ? ` | OLD SCRIPT ${oldVersions.length}: reload Telegram tabs` : "");
  } else {
    const monitorSummary = monitors.length === 1
      ? t("summary.monitors.one", { count: monitors.length, active: counts.green })
      : t("summary.monitors.many", { count: monitors.length, active: counts.green });
    summaryEl.textContent = monitors.length
      ? `${monitorSummary}${issues ? t("summary.needAttention", { count: issues }) : ""}`
      : t("summary.noMonitors");
  }
  const telegramKMessage = telegramKGuidanceMessage();
  if (telegramKMessage) {
    setActionStatus(activationNotice || telegramKMessage, false);
  } else if (!DEBUG_TOOLS && oldVersions.length) {
    setActionStatus(activationNotice || t("main.reloadTabs"), true);
  } else {
    setActionStatus(activationNotice);
  }
  updatedEl.textContent = t("main.updated", { time: new Date(nowMs).toLocaleTimeString() });
  updateActivateButton(monitors);
  renderAudit(audit);
  renderMatches(state.matches || []);
  renderEvents(state.events || []);
  renderRelay(state);
  renderTelegramConnection(state.telegram_connection);
  renderBilling(state);
  renderDiagnostics(state);
  if (retryDeliveryBtn) retryDeliveryBtn.disabled = delivery.failed === 0;
}

function updateActivateButton(monitors = []) {
  const activeMonitor = activeTabId == null
    ? null
    : monitors.find((monitor) => monitor.tab_id === activeTabId);
  const activeStatus = activeMonitor ? effectiveStatus(activeMonitor, Date.now()) : null;
  const shouldReattach = activeStatus === "silent";
  const helperBlock = helperMonitoringBlock(lastState?.helper || {});
  const needsTelegramK = !activeMonitor && !isTelegramKUrl(activeTelegramUrl());
  const helperSetupAction = helperBlock.blocked && helperBlock.action === "helper_setup";
  if (openTelegramKBtn) {
    openTelegramKBtn.hidden = !needsTelegramK;
  }
  activateBtn.dataset.active = activeMonitor ? "true" : "false";
  activateBtn.dataset.action = shouldReattach
    ? "reattach"
    : activeMonitor
      ? "deactivate"
      : helperSetupAction
        ? "helper_setup"
        : "activate";
  activateBtn.disabled = !activeMonitor && (needsTelegramK || (helperBlock.blocked && !helperSetupAction));
  activateBtn.textContent = shouldReattach
    ? t("button.reconnectGroup")
    : activeMonitor
      ? t("button.stopMonitoring")
      : needsTelegramK
        ? t("button.startMonitoring")
        : helperBlock.blocked
        ? helperBlock.button
      : t("button.startMonitoring");
  lookbackEl.value = String(activeMonitor
    ? normalizeLookbackMs(activeMonitor.lookback_ms)
    : normalizeLookbackMs(settings.pending_lookback_ms));
}

async function maybeAutoReattachSilentCurrentTab(state) {
  if (autoReattachInFlight || activeTabId == null) return null;
  const monitor = state?.monitors?.find?.((item) => item.tab_id === activeTabId);
  if (!monitor || effectiveStatus(monitor, Date.now()) !== "silent") return null;

  const attemptKey = `${monitor.tab_id}:${monitor.activation_id || ""}:${monitor.received_at || ""}`;
  const now = Date.now();
  if (lastAutoReattachAttempt.key === attemptKey && now - lastAutoReattachAttempt.at < 15000) {
    return null;
  }

  lastAutoReattachAttempt = { key: attemptKey, at: now };
  autoReattachInFlight = true;
  const response = await activeTabRequest({
    type: "groupalert_telegram_monitor_activate",
    lookback_ms: normalizeLookbackMs(monitor.lookback_ms),
  });
  autoReattachInFlight = false;

  if (!response?.ok) {
    activationNotice = t("activation.autoFailed", { error: activationErrorMessage(response?.error) });
    return null;
  }

  activationNotice = null;
  const latest = await request({ type: "groupalert_telegram_monitor_get_state" });
  return latest?.ok ? latest.state : null;
}

async function refreshActiveKeywordScope() {
  const details = await readActiveKeywordScopeDetails();
  const nextScope = details.scope;
  const nextLabel = details.label;
  const scopeChanged = nextScope !== activeKeywordScope;
  activeKeywordScope = nextScope;
  activeKeywordScopeLabel = nextLabel;
  if (scopeChanged) keywordConfigDirty = false;
  // Polling updates monitor status, but the editor is a form: do not reload
  // saved values over what the user is typing unless the active group changed.
  if (scopeChanged || keywordConfigLoadedForScope !== activeKeywordScope) {
    await restoreKeywordConfig({ force: true });
  } else {
    renderKeywordStatus();
  }
}

async function refresh() {
  const tab = await getActiveTab();
  activeTabId = tab?.id ?? null;
  await refreshActiveKeywordScope();
  const response = await request({ type: "groupalert_telegram_monitor_get_state" });
  if (!response?.ok) {
    monitorsEl.textContent = "";
    monitorsEl.append(node("div", "empty", response?.error || t("state.couldNotRead")));
    summaryEl.textContent = t("state.dashboardUnavailable");
    return null;
  }
  const repairedState = await maybeAutoReattachSilentCurrentTab(response.state);
  const state = repairedState || response.state;
  render(state);
  return state;
}

async function clearState() {
  if (!confirm(t("confirm.clearDashboard"))) return;
  const response = await request({ type: "groupalert_telegram_monitor_clear_state" });
  if (response?.ok) render(response.state);
}

async function retryFailedDelivery() {
  if (!retryDeliveryBtn) return;
  retryDeliveryBtn.disabled = true;
  const previousText = retryDeliveryBtn.textContent;
  retryDeliveryBtn.textContent = t("delivery.retrying");
  const response = await request({ type: "groupalert_telegram_monitor_retry_failed_delivery" });
  if (response?.ok) {
    activationNotice = null;
    render(response.state);
  } else {
    activationNotice = t("delivery.retryFailed", { error: response?.error || t("activation.unknown") });
    setActionStatus(activationNotice);
  }
  retryDeliveryBtn.textContent = previousText;
  if (lastState) {
    retryDeliveryBtn.disabled = deliveryCounts(lastState.delivery_outbox || []).failed === 0;
  }
}

async function toggleBrowserAlerts() {
  if (!toggleBrowserAlertsBtn) return;
  const currentlyEnabled = lastState?.delivery_settings?.browser_notifications_enabled === true;
  toggleBrowserAlertsBtn.disabled = true;
  const response = await request({
    type: "groupalert_telegram_monitor_set_browser_notifications_enabled",
    enabled: !currentlyEnabled,
  });
  if (response?.ok) {
    activationNotice = null;
    render(response.state);
  } else {
    activationNotice = t("delivery.toggleFailed", { error: response?.error || t("activation.unknown") });
    setActionStatus(activationNotice);
  }
  toggleBrowserAlertsBtn.disabled = false;
}

async function refreshBilling() {
  if (!refreshBillingBtn) return;
  refreshBillingBtn.disabled = true;
  const response = await request({ type: "groupalert_telegram_monitor_billing_status" });
  if (response?.state) render(response.state);
  const billing = response?.state?.billing || response?.billing || lastState?.billing || {};
  if (
    billingLicenseEnforced(billing) &&
    !response?.ok &&
    response?.error &&
    !/fetch|network|failed to fetch/i.test(String(response.error))
  ) {
    activationNotice = t("access.checkFailed", { error: response.error });
    setActionStatus(activationNotice);
  }
  refreshBillingBtn.disabled = false;
}

async function startBillingCheckout(plan = "annual") {
  const button = plan === "monthly" ? startBillingMonthlyBtn : startBillingAnnualBtn;
  if (!button) return;
  button.disabled = true;
  const previousText = button.textContent;
  button.textContent = t("account.opening");
  const response = await request({ type: "groupalert_telegram_monitor_billing_checkout", plan });
  if (response?.state) render(response.state);
  const billing = response?.state?.billing || response?.billing || lastState?.billing || {};
  activationNotice = response?.ok
    ? (billingLicenseEnforced(billing)
      ? t("account.openedLicensed")
      : t("account.openedFree"))
    : t("account.openFailed", { error: response?.error || t("activation.unknown") });
  setActionStatus(activationNotice);
  button.textContent = previousText;
  button.disabled = false;
}

async function stopMonitor(tabId, label = "this group") {
  if (!Number.isInteger(tabId)) return;
  // Tell that tab's content script to stop, then drop the monitor row.
  await sendActiveTabMessage(tabId, { type: "groupalert_telegram_monitor_deactivate" });
  const cleanup = await request({
    type: "groupalert_telegram_monitor_deactivate_monitor",
    tab_id: tabId,
  });
  setActionStatus(cleanup?.ok
    ? t("activation.stopped", { label })
    : t("activation.stopFailed", { error: activationErrorMessage(cleanup?.error) }), !cleanup?.ok);
  await refresh();
}

async function activateCurrentChat() {
  const billing = lastState?.billing || {};
  const action = activateBtn.dataset.action || (activateBtn.dataset.active === "true" ? "deactivate" : "activate");
  const shouldDeactivate = action === "deactivate";
  const shouldReattach = action === "reattach";
  if (action === "helper_setup") {
    openSettings({ focusHelper: true });
    activationNotice = t("access.getHelper");
    setActionStatus(activationNotice, false);
    return;
  }
  if (!shouldDeactivate && !isTelegramKUrl(activeTelegramUrl())) {
    activationNotice = telegramKGuidanceMessage();
    setActionStatus(activationNotice, false);
    return;
  }
  if (!shouldDeactivate) {
    const accessCheck = await request({ type: "groupalert_telegram_monitor_helper_access_check" });
    if (accessCheck?.state) render(accessCheck.state);
    const helperBlock = helperMonitoringBlock(accessCheck?.state?.helper || lastState?.helper || {});
    if (helperBlock.blocked) {
      activationNotice = helperBlock.message;
      setActionStatus(activationNotice, true);
      return;
    }
  }
  if (billingLicenseEnforced(billing) && !billingActive(billing)) {
    activationNotice = t("access.openAccount");
    setActionStatus(activationNotice);
    renderBilling(lastState);
    return;
  }
  activateBtn.disabled = true;
  const previousText = activateBtn.textContent;
  activateBtn.textContent = shouldDeactivate ? t("activation.deactivating") : shouldReattach ? t("activation.reattaching") : t("activation.activating");

  const response = await activeTabRequest({
    type: shouldDeactivate ? "groupalert_telegram_monitor_deactivate" : "groupalert_telegram_monitor_activate",
    lookback_ms: selectedLookbackMs(),
  });
  if (shouldDeactivate) {
    const cleanup = await request({
      type: "groupalert_telegram_monitor_deactivate_monitor",
      tab_id: activeTabId,
    });
    activationNotice = response?.ok
      ? null
      : t("activation.removedStale", { error: activationErrorMessage(response?.error) });
    if (!cleanup?.ok) {
      activationNotice = t("activation.cleanupFailed", { error: activationErrorMessage(cleanup?.error) });
    }
    await refresh();
    activateBtn.textContent = previousText;
    activateBtn.disabled = false;
    return;
  }

  if (!response?.ok) {
    activationNotice = t("activation.failed", { error: activationErrorMessage(response?.error) });
    setActionStatus(activationNotice);
  } else {
    activationNotice = null;
    await refresh();
  }

  activateBtn.textContent = previousText;
  activateBtn.disabled = false;
}

async function exportReport() {
  const state = await refresh() || lastState;
  if (!state) return;
  const report = buildReport(state);
  const text = `${JSON.stringify(report, reportJsonReplacer, 2)}\n`;
  downloadTextFile(
    `groupalert-report-${filenameTimestamp(new Date(state.now_ms || Date.now()))}.json`,
    text,
    "application/json"
  );
}

function normalizeMatchMode(value) {
  return KeywordFilterConfig
    ? KeywordFilterConfig.normalizeKeywordMatchMode(value)
    : (String(value || "").toLowerCase() === "all" ? "all" : "any");
}

function normalizePriceBound(value) {
  if (KeywordFilterConfig) return KeywordFilterConfig.normalizePriceBound(value);
  const numberValue = Number.parseFloat(String(value ?? "").replace(/[^\d.]/g, ""));
  return Number.isFinite(numberValue) && numberValue >= 0 ? String(Math.round(numberValue)) : "";
}

function normalizeKeywordScope(value) {
  if (KeywordFilterConfig) return KeywordFilterConfig.normalizeKeywordScope(value);
  const scope = String(value || "").trim().toLowerCase();
  if (/^#@[a-z0-9_]{3,64}$/.test(scope)) return scope;
  if (/^#-\d{3,32}$/.test(scope)) return scope;
  return "";
}

function keywordScopeDetails(snapshot = {}) {
  const monitorScope = normalizeKeywordScope(snapshot.monitor_hash);
  const currentScope = normalizeKeywordScope(snapshot.current_hash);
  const scope = monitorScope || currentScope;
  const label = monitorScope && currentScope && monitorScope !== currentScope
    ? monitorScope
    : snapshot.group_title || snapshot.monitor_hash || snapshot.current_hash || "";
  return { scope, label };
}

async function readActiveKeywordScopeDetails() {
  const snapshot = await readActiveTelegramSnapshot() || {};
  return keywordScopeDetails(snapshot);
}

async function ensureKeywordScopeForSave() {
  if (activeKeywordScope) return activeKeywordScope;
  const details = await readActiveKeywordScopeDetails();
  activeKeywordScope = details.scope;
  activeKeywordScopeLabel = details.label;
  return activeKeywordScope;
}

function keywordConfigValue(config = {}, key, fallback = "") {
  if (Object.prototype.hasOwnProperty.call(config, key) && config[key] != null) return config[key];
  if (key === KEYWORD_WORDS_KEY) return config.words ?? config.keyword_words ?? fallback;
  if (key === KEYWORD_NEGATIVE_WORDS_KEY) {
    return config.negative_words ?? config.negative_keywords ?? config.negativeKeywords ?? fallback;
  }
  if (key === KEYWORD_MATCH_MODE_KEY) return config.match_mode ?? config.keyword_match_mode ?? config.keywordMatchMode ?? fallback;
  if (key === PRICE_MIN_KEY) return config.price_min ?? config.priceMin ?? fallback;
  if (key === PRICE_MAX_KEY) return config.price_max ?? config.priceMax ?? fallback;
  return fallback;
}

function keywordConfigDisplayValue(config = {}, key) {
  const value = keywordConfigValue(config, key, "");
  const text = String(value ?? "").trim();
  return /^(undefined|null)$/i.test(text) ? "" : text;
}

function keywordConfigFromInputs() {
  return {
    words: (keywordInputEl?.value || "").trim(),
    negative_words: (keywordNegativeEl?.value || "").trim(),
    match_mode: normalizeMatchMode(keywordMatchModeEl?.value),
    price_min: normalizePriceBound(priceMinEl?.value),
    price_max: normalizePriceBound(priceMaxEl?.value),
  };
}

function applyKeywordConfigToInputs(config = {}) {
  if (keywordInputEl) keywordInputEl.value = keywordConfigDisplayValue(config, KEYWORD_WORDS_KEY);
  if (keywordNegativeEl) keywordNegativeEl.value = keywordConfigDisplayValue(config, KEYWORD_NEGATIVE_WORDS_KEY);
  if (keywordMatchModeEl) keywordMatchModeEl.value = normalizeMatchMode(keywordConfigDisplayValue(config, KEYWORD_MATCH_MODE_KEY));
  if (priceMinEl) priceMinEl.value = keywordConfigDisplayValue(config, PRICE_MIN_KEY);
  if (priceMaxEl) priceMaxEl.value = keywordConfigDisplayValue(config, PRICE_MAX_KEY);
}

function renderKeywordStatus() {
  if (!keywordStatusEl) return;
  if (!activeKeywordScope) {
    keywordStatusEl.textContent = t("telegram.groupToSave");
    return;
  }
  const words = (keywordInputEl?.value || "").trim();
  const excluded = (keywordNegativeEl?.value || "").trim();
  const scopeText = activeKeywordScopeLabel
    ? t("keyword.scopeNamed", { label: activeKeywordScopeLabel })
    : t("keyword.scopeGroup");
  if (!words) {
    const min = normalizePriceBound(priceMinEl?.value);
    const max = normalizePriceBound(priceMaxEl?.value);
    keywordStatusEl.textContent = (excluded || min || max)
      ? t("keyword.noTermsWithFilters", { scope: scopeText })
      : t("keyword.addOne", { scope: scopeText });
    return;
  }
  const mode = normalizeMatchMode(keywordMatchModeEl?.value) === "all"
    ? t("search.allTerms").toLowerCase()
    : t("search.anyTerm").toLowerCase();
  const min = normalizePriceBound(priceMinEl?.value);
  const max = normalizePriceBound(priceMaxEl?.value);
  const priceText = (min || max) ? t("keyword.price", { min: min || "0", max: max || "∞" }) : "";
  const excludedText = excluded ? t("keyword.ignoring", { excluded }) : "";
  keywordStatusEl.textContent = t("keyword.watching", { mode, scope: scopeText, price: priceText, excluded: excludedText });
}

function markKeywordConfigDirty() {
  keywordConfigDirty = true;
  renderKeywordStatus();
}

async function restoreKeywordConfig(options = {}) {
  try {
    const items = await new Promise((resolve) => {
      chrome.storage.local.get(
        [
          KEYWORD_WORDS_KEY,
          KEYWORD_MATCH_MODE_KEY,
          KEYWORD_NEGATIVE_WORDS_KEY,
          KEYWORD_CONFIG_BY_HASH_KEY,
          PRICE_MIN_KEY,
          PRICE_MAX_KEY,
        ],
        (result) => resolve(result || {})
      );
    });
    const byHash = items[KEYWORD_CONFIG_BY_HASH_KEY] && typeof items[KEYWORD_CONFIG_BY_HASH_KEY] === "object"
      ? items[KEYWORD_CONFIG_BY_HASH_KEY]
      : {};
    const scoped = activeKeywordScope && byHash[activeKeywordScope] && typeof byHash[activeKeywordScope] === "object"
      ? byHash[activeKeywordScope]
      : null;
    const config = activeKeywordScope
      ? (scoped || {})
      : {
        [KEYWORD_WORDS_KEY]: items[KEYWORD_WORDS_KEY],
        [KEYWORD_NEGATIVE_WORDS_KEY]: items[KEYWORD_NEGATIVE_WORDS_KEY],
        [KEYWORD_MATCH_MODE_KEY]: items[KEYWORD_MATCH_MODE_KEY],
        [PRICE_MIN_KEY]: items[PRICE_MIN_KEY],
        [PRICE_MAX_KEY]: items[PRICE_MAX_KEY],
      };
    if (keywordConfigDirty && options.force !== true) {
      renderKeywordStatus();
      return;
    }
    applyKeywordConfigToInputs(config);
    keywordConfigLoadedForScope = activeKeywordScope;
    renderKeywordStatus();
  } catch { }
}

async function applyKeywordConfig() {
  if (keywordApplyBtn) keywordApplyBtn.disabled = true;
  try {
    const scope = await ensureKeywordScopeForSave();
    if (!scope) {
      setActionStatus(t("telegram.groupBeforeSaving"), true);
      return;
    }
    const config = keywordConfigFromInputs();
    const patch = await new Promise((resolve) => {
      chrome.storage.local.get([KEYWORD_CONFIG_BY_HASH_KEY], (items) => {
        const byHash = items?.[KEYWORD_CONFIG_BY_HASH_KEY] && typeof items[KEYWORD_CONFIG_BY_HASH_KEY] === "object"
          ? { ...items[KEYWORD_CONFIG_BY_HASH_KEY] }
          : {};
        byHash[scope] = { ...config, updated_at: new Date().toISOString() };
        resolve({ [KEYWORD_CONFIG_BY_HASH_KEY]: byHash });
      });
    });
    await new Promise((resolve) => chrome.storage.local.set(patch, resolve));
    if (priceMinEl) priceMinEl.value = config.price_min;
    if (priceMaxEl) priceMaxEl.value = config.price_max;
    keywordConfigDirty = false;
    keywordConfigLoadedForScope = scope;
    setActionStatus(t("keyword.saved"));
    renderKeywordStatus();
  } finally {
    if (keywordApplyBtn) keywordApplyBtn.disabled = false;
  }
}

async function clearKeywordConfig() {
  const scope = await ensureKeywordScopeForSave();
  if (!scope) {
    setActionStatus(t("telegram.groupBeforeClearing"), true);
    renderKeywordStatus();
    return;
  }
  if (keywordInputEl) keywordInputEl.value = "";
  if (keywordNegativeEl) keywordNegativeEl.value = "";
  if (keywordMatchModeEl) keywordMatchModeEl.value = "any";
  if (priceMinEl) priceMinEl.value = "";
  if (priceMaxEl) priceMaxEl.value = "";
  await new Promise((resolve) => {
    chrome.storage.local.get([KEYWORD_CONFIG_BY_HASH_KEY], (items) => {
      const byHash = items?.[KEYWORD_CONFIG_BY_HASH_KEY] && typeof items[KEYWORD_CONFIG_BY_HASH_KEY] === "object"
        ? { ...items[KEYWORD_CONFIG_BY_HASH_KEY] }
        : {};
      byHash[scope] = {
        words: "",
        negative_words: "",
        match_mode: "any",
        price_min: "",
        price_max: "",
        updated_at: new Date().toISOString(),
      };
      chrome.storage.local.set({ [KEYWORD_CONFIG_BY_HASH_KEY]: byHash }, resolve);
    });
  });
  keywordConfigDirty = false;
  keywordConfigLoadedForScope = scope;
  setActionStatus(t("keyword.cleared"));
  renderKeywordStatus();
}

function renderHelperPairing(helper = {}) {
  const connected = Boolean(helper.enabled && helper.token);
  const probing = helper.pairing_status === "probing";
  const waiting = helper.pairing_status === "waiting";
  const helperAccessRequired = helper.helper_access_required === true || helper.app_license_required === true;
  const helperAuthRejected = helper.last_push_error === "helper_auth_rejected" ||
    helper.last_command_poll_error === "helper_auth_rejected";
  const helperPort = Number(helper.port) || 17872;
  if (helperConnectHintEl) {
    helperConnectHintEl.textContent = probing
      ? t("helper.finding")
      : waiting
        ? t("helper.allow")
      : connected
        ? t("helper.connected", { port: helperPort })
        : t("helper.connectAuto");
  }
  if (helperConnectBtn) {
    helperConnectBtn.textContent = probing
      ? t("button.finding")
      : waiting
        ? t("button.waiting")
        : connected
        ? t("button.syncHelper")
        : t("button.connectHelper");
    helperConnectBtn.dataset.connected = String(connected);
    helperConnectBtn.classList.toggle("primary", true);
    helperConnectBtn.classList.toggle("btn-subtle", false);
    helperConnectBtn.disabled = probing || waiting;
  }
  if (helperStatusEl) {
    helperStatusEl.title = "";
    if (probing) {
      helperStatusEl.textContent = t("helper.status.finding");
      helperStatusEl.dataset.state = "waiting";
    } else if (waiting) {
      helperStatusEl.textContent = t("helper.status.waiting");
      helperStatusEl.dataset.state = "waiting";
    } else if (helper.pairing_status === "denied") {
      helperStatusEl.textContent = t("helper.status.denied");
      helperStatusEl.dataset.state = "error";
    } else if (helper.pairing_status === "timeout") {
      helperStatusEl.textContent = t("helper.status.expired");
      helperStatusEl.dataset.state = "error";
    } else if (String(helper.pairing_status || "").startsWith("error:")) {
      helperStatusEl.textContent = t("helper.status.unreachable");
      helperStatusEl.title = helper.pairing_status.slice(6).trim();
      helperStatusEl.dataset.state = "error";
    } else if (!helper.enabled) {
      helperStatusEl.textContent = t("helper.status.notConnected");
      helperStatusEl.dataset.state = "idle";
    } else if (helperAuthRejected) {
      helperStatusEl.textContent = t("helper.status.rejected");
      helperStatusEl.title = t("helper.status.rejectedTitle");
      helperStatusEl.dataset.state = "error";
    } else if (helper.last_push_ok === false) {
      helperStatusEl.textContent = t("helper.status.attention");
      helperStatusEl.title = helper.last_push_error || t("helper.status.runningTitle");
      helperStatusEl.dataset.state = "error";
    } else if (helperAccessRequired) {
      const helperBlock = helperMonitoringBlock(helper);
      helperStatusEl.textContent = helperBlock.message;
      helperStatusEl.title = t("helper.status.reportsRemain");
      helperStatusEl.dataset.state = "warning";
    } else if (helper.helper_access?.state === "free_sandbox_expiring") {
      helperStatusEl.textContent = t("helper.status.pilotEnds");
      helperStatusEl.title = helper.helper_access?.pilotEndsAt || "";
      helperStatusEl.dataset.state = "warning";
    } else if (helper.history_limit_status === "hit") {
      helperStatusEl.textContent = helper.history_limit_message || t("helper.status.historyHit");
      helperStatusEl.title = `${helper.history_match_count || 0} matches saved; ${helper.history_sent_count || 0} shown in Helper preview.`;
      helperStatusEl.dataset.state = "warning";
    } else if (helper.history_limit_status === "near") {
      helperStatusEl.textContent = helper.history_limit_message || t("helper.status.historyNear");
      helperStatusEl.title = t("helper.status.historyTitle");
      helperStatusEl.dataset.state = "warning";
    } else if (helper.last_push_ok === true) {
      helperStatusEl.textContent = t("helper.status.connected", { port: helperPort });
      helperStatusEl.dataset.state = "connected";
    } else {
      helperStatusEl.textContent = t("helper.status.waitingStatus", { port: helperPort });
      helperStatusEl.dataset.state = "connected";
    }
  }
  if (helperTokenEl && document.activeElement !== helperTokenEl && !helperTokenEl.value && helper.token) {
    helperTokenEl.value = helper.token;
  }
  if (helperPortEl && document.activeElement !== helperPortEl && !helperPortEl.value && helper.port) {
    helperPortEl.value = String(helper.port);
  }
}

function renderHelperGroupDisconnects(monitors = [], nowMs = Date.now(), helper = {}) {
  if (!helperGroupListEl) return;
  helperGroupListEl.textContent = "";
  const helperConnected = Boolean(helper.enabled && helper.token);
  const currentScope = normalizeKeywordScope(
    activeTelegramSnapshot?.monitor_hash || activeTelegramSnapshot?.current_hash || "",
  );
  const currentMonitor = currentScope
    ? monitors.find((monitor) =>
      normalizeKeywordScope(monitor.monitor_hash || monitor.current_hash || "") === currentScope
    )
    : null;
  const currentAlreadyMonitored = currentScope && monitors.some((monitor) =>
    normalizeKeywordScope(monitor.monitor_hash || monitor.current_hash || "") === currentScope
  );
  if (!helperConnected) {
    if (currentScope) {
      const item = node("div", "helper-group-item helper-group-item-pending");
      const text = node("div");
      text.append(node("div", "helper-group-name", activeTelegramSnapshot?.group_title || currentScope));
      text.append(node(
        "div",
        "helper-group-meta",
        currentMonitor
          ? t("helper.group.localOnly", { scope: currentScope })
          : t("helper.group.openSync", { scope: currentScope }),
      ));
      item.append(text);
      helperGroupListEl.append(item);
    } else {
      helperGroupListEl.append(node("div", "billing-help", t("helper.group.connectSync")));
    }
    return;
  }
  if (!monitors.length) {
    if (currentScope) {
      const item = node("div", "helper-group-item helper-group-item-pending");
      const text = node("div");
      text.append(node("div", "helper-group-name", activeTelegramSnapshot?.group_title || currentScope));
      text.append(node("div", "helper-group-meta", t("helper.group.startSync", { scope: currentScope })));
      item.append(text);
      helperGroupListEl.append(item);
    } else {
      helperGroupListEl.append(node("div", "billing-help", t("helper.group.noActive")));
    }
    return;
  }
  for (const monitor of monitors) {
    const item = node("div", "helper-group-item");
    const text = node("div");
    text.append(node("div", "helper-group-name", displayNameFor(monitor)));
    text.append(node("div", "helper-group-meta", t("helper.group.scope", {
      status: statusLabel(effectiveStatus(monitor, nowMs)),
      scope: monitor.monitor_hash || t("fallback.telegram"),
    })));
    item.append(text);

    const button = node("button", "danger", t("button.disconnect"));
    button.type = "button";
    button.disabled = !Number.isInteger(monitor.tab_id);
    button.addEventListener("click", () => stopMonitor(monitor.tab_id, displayNameFor(monitor)));
    item.append(button);
    helperGroupListEl.append(item);
  }
  if (currentScope && !currentAlreadyMonitored) {
    const item = node("div", "helper-group-item helper-group-item-pending");
    const text = node("div");
    text.append(node("div", "helper-group-name", activeTelegramSnapshot?.group_title || currentScope));
    text.append(node("div", "helper-group-meta", t("helper.group.currentNotMonitoring", { scope: currentScope })));
    item.append(text);
    helperGroupListEl.append(item);
  }
}

async function applyHelperPairing() {
  if (!helperTokenEl) return;
  if (helperApplyBtn) helperApplyBtn.disabled = true;
  try {
    const response = await request({
      type: "groupalert_telegram_monitor_set_helper_pairing",
      helper_token: helperTokenEl.value.trim(),
      helper_port: helperPortEl?.value ? Number(helperPortEl.value) : undefined,
    });
    renderHelperPairing(response?.helper);
    setActionStatus(null);
  } finally {
    if (helperApplyBtn) helperApplyBtn.disabled = false;
  }
}

async function clearHelperPairing() {
  if (helperTokenEl) helperTokenEl.value = "";
  if (helperPortEl) helperPortEl.value = "";
  const response = await request({
    type: "groupalert_telegram_monitor_set_helper_pairing",
    helper_token: "",
  });
  renderHelperPairing(response?.helper);
  setActionStatus(null);
}

let helperConnectPoll = null;

async function startHelperConnect() {
  if (helperConnectBtn) helperConnectBtn.disabled = true;
  let helperForButton = null;
  try {
    const response = await request({
      type: "groupalert_telegram_monitor_helper_pair_start",
      helper_port: helperPortEl?.value ? Number(helperPortEl.value) : undefined,
    });
    helperForButton = response?.helper;
    renderHelperPairing(response?.helper);
    // Track the handshake while the panel stays open.
    if (helperConnectPoll) clearInterval(helperConnectPoll);
    helperConnectPoll = setInterval(async () => {
      const update = await request({ type: "groupalert_telegram_monitor_get_state" });
      const helper = update?.state?.helper;
      renderHelperPairing(helper || {});
      if (helper?.pairing_status !== "waiting") {
        clearInterval(helperConnectPoll);
        helperConnectPoll = null;
        if (update?.state) render(update.state);
      }
    }, 2000);
    setTimeout(() => {
      if (helperConnectPoll) {
        clearInterval(helperConnectPoll);
        helperConnectPoll = null;
        request({ type: "groupalert_telegram_monitor_get_state" })
          .then((update) => renderHelperPairing(update?.state?.helper || helperForButton || {}))
          .catch(() => renderHelperPairing(helperForButton || {}));
      }
    }, 125000);
  } finally {
    renderHelperPairing(helperForButton || lastState?.helper || {});
  }
}

async function connectOrReconnectHelper() {
  const helper = lastState?.helper || {};
  if (helper.enabled && helper.token) {
    if (helperConnectBtn) helperConnectBtn.disabled = true;
    try {
      const response = await request({ type: "groupalert_telegram_monitor_helper_resync" });
      if (response?.state) render(response.state);
      renderHelperPairing(response?.helper || response?.state?.helper || helper);
      setActionStatus(response?.ok ? t("helper.status.syncRequested") : t("helper.status.syncFailed"), !response?.ok);
    } finally {
      if (helperConnectBtn) helperConnectBtn.disabled = false;
    }
    return;
  }
  await startHelperConnect();
}

function openHelperDownloadPage() {
  try {
    chrome.tabs.create({ url: HELPER_DOWNLOAD_URL }, () => {
      const error = chrome.runtime.lastError?.message;
      setActionStatus(
        error
          ? t("helper.openFailed", { error })
          : t("helper.openingDownload"),
        Boolean(error)
      );
    });
  } catch (error) {
    setActionStatus(t("helper.openFailed", { error: error instanceof Error ? error.message : String(error) }), true);
  }
}

async function copyDiagnostics() {
  if (!diagnosticsOutputEl) return;
  renderDiagnostics(lastState || {});
  const text = diagnosticsOutputEl.value || "";
  try {
    await navigator.clipboard.writeText(text);
    setActionStatus(t("diagnostics.copied"));
  } catch {
    diagnosticsOutputEl.focus();
    diagnosticsOutputEl.select();
    const copied = document.execCommand?.("copy");
    setActionStatus(copied ? t("diagnostics.copied") : t("diagnostics.copyFailed"), !copied);
  }
}

function renderTelegramConnection(connection = {}) {
  if (!connectStatusEl || !connectTelegramBtn) return;
  const connected = connection?.connected === true || connection?.status === "connected";
  const relayError = String(lastState?.relay?.last_error || "");
  const hostedRelayMissing = lastState?.relay?.hosted_configured === false || relayError === "signal_bot_hosted_relay_missing";
  const configMissing = hostedRelayMissing || signalBotConfigMissing(relayError);
  const helperUnavailable = relayError === "signal_bot_relay_unreachable";
  connectStatusEl.classList.toggle("connected", connected);
  connectTelegramBtn.disabled = configMissing;
  connectTelegramBtn.title = "";
  if (connected) {
    const handle = connection.telegram_username
      ? `@${connection.telegram_username}`
      : (connection.telegram_chat_id_tail ? `…${connection.telegram_chat_id_tail}` : "");
    connectStatusEl.textContent = handle ? t("bot.connectedAs", { handle }) : t("bot.connected");
    connectTelegramBtn.textContent = t("button.reconnectSignalBot");
    connectTelegramBtn.classList.remove("primary");
    connectTelegramBtn.classList.add("btn-subtle");
  } else if (configMissing) {
    connectStatusEl.textContent = signalBotErrorMessage({
      error: hostedRelayMissing ? "signal_bot_hosted_relay_missing" : relayError,
    });
    connectTelegramBtn.textContent = t("button.connectSignalBot");
    connectTelegramBtn.title = t("bot.relayMissing");
    connectTelegramBtn.classList.add("primary");
    connectTelegramBtn.classList.remove("btn-subtle");
  } else if (helperUnavailable) {
    connectStatusEl.textContent = t("bot.serviceUnavailable");
    connectTelegramBtn.textContent = t("button.retrySignalBot");
    connectTelegramBtn.classList.add("primary");
    connectTelegramBtn.classList.remove("btn-subtle");
  } else {
    connectStatusEl.textContent = t("bot.status.notConnected");
    connectTelegramBtn.textContent = t("button.connectSignalBot");
    connectTelegramBtn.classList.add("primary");
    connectTelegramBtn.classList.remove("btn-subtle");
  }
}

function signalBotConfigMissing(error = "") {
  return /telegram_(bot_username|webhook_url)_missing|signal_bot_(hosted_relay|username|start_link)_missing/i.test(String(error || ""));
}

function signalBotErrorMessage(response = {}) {
  const error = String(response.error || "unknown error");
  if (error === "signal_bot_relay_unreachable") {
    return t("bot.serviceUnavailableLong");
  }
  if (error === "signal_bot_hosted_relay_missing") {
    return t("bot.relayMissing");
  }
  if (error === "telegram_bot_username_missing" || error === "signal_bot_username_missing" || error === "signal_bot_start_link_missing") {
    return t("bot.startMissing");
  }
  if (error === "telegram_webhook_url_missing") {
    return t("bot.configMissing");
  }
  return error;
}

function openBotStartUrl(url) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.create({ url }, () => {
        const error = chrome.runtime.lastError?.message;
        resolve(error ? { ok: false, error } : { ok: true });
      });
    } catch (error) {
      resolve({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  });
}

async function copyBotStartUrl(url) {
  try {
    await navigator.clipboard?.writeText(url);
    return true;
  } catch {
    return false;
  }
}

let connectPollTimer = null;

async function pollTelegramConnection(deadline) {
  const response = await request({ type: "groupalert_telegram_monitor_telegram_connection" });
  if (response?.telegram) renderTelegramConnection(response.telegram);
  if (response?.telegram?.connected === true) {
    setActionStatus(t("bot.connectedStatus"));
    return;
  }
  if (response?.error) {
    setActionStatus(t("bot.connectionCheckFailed", { error: signalBotErrorMessage(response) }), true);
    return;
  }
  if (Date.now() < deadline) {
    connectPollTimer = setTimeout(() => pollTelegramConnection(deadline), 2500);
  } else {
    setActionStatus(t("bot.stillNotConnected"), true);
  }
}

async function connectTelegram() {
  if (!connectTelegramBtn) return;
  if (connectPollTimer) { clearTimeout(connectPollTimer); connectPollTimer = null; }
  const previousText = connectTelegramBtn.textContent;
  connectTelegramBtn.disabled = true;
  connectTelegramBtn.textContent = t("bot.openingShort");
  setActionStatus(t("bot.opening"));
  try {
    const response = await request({ type: "groupalert_telegram_monitor_telegram_pairing_start" });
    if (response?.state) render(response.state);
    if (!response?.ok || !response.bot_start_url) {
      setActionStatus(t("bot.connectFailed", { error: signalBotErrorMessage(response) }), true);
      return;
    }
    const opened = await openBotStartUrl(response.bot_start_url);
    if (!opened.ok) {
      const copied = await copyBotStartUrl(response.bot_start_url);
      setActionStatus(
        copied
          ? t("bot.openCopied")
          : t("bot.openManual", { url: response.bot_start_url }),
        true,
      );
      return;
    }
    setActionStatus(t("bot.opened"));
    pollTelegramConnection(Date.now() + 90000);
  } finally {
    connectTelegramBtn.disabled = false;
    connectTelegramBtn.textContent = previousText;
    renderTelegramConnection(lastState?.telegram_connection || {});
  }
}

refreshBtn.addEventListener("click", refresh);
clearBtn.addEventListener("click", clearState);
connectTelegramBtn?.addEventListener("click", connectTelegram);
function openSettings(options = {}) {
  if (!settingsPanelEl) return;
  settingsPanelEl.hidden = false;
  refreshBilling();
  if (options.focusHelper) {
    setTimeout(() => {
      helperDownloadBtn?.scrollIntoView({ block: "center" });
      helperDownloadBtn?.focus();
    }, 0);
  }
}

function closeSettings() {
  if (settingsPanelEl) settingsPanelEl.hidden = true;
}

settingsToggleBtn?.addEventListener("click", openSettings);
settingsCloseBtn?.addEventListener("click", closeSettings);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && settingsPanelEl && !settingsPanelEl.hidden) closeSettings();
});
keywordApplyBtn?.addEventListener("click", applyKeywordConfig);
keywordClearBtn?.addEventListener("click", clearKeywordConfig);
for (const el of [keywordInputEl, keywordNegativeEl, keywordMatchModeEl, priceMinEl, priceMaxEl]) {
  el?.addEventListener("input", markKeywordConfigDirty);
  el?.addEventListener("change", markKeywordConfigDirty);
}
keywordInputEl?.addEventListener("keydown", (event) => {
  if (event.key === "Enter") applyKeywordConfig();
});
keywordNegativeEl?.addEventListener("keydown", (event) => {
  if (event.key === "Enter") applyKeywordConfig();
});
for (const el of [keywordMatchModeEl, priceMinEl, priceMaxEl]) {
  el?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") applyKeywordConfig();
  });
}
helperConnectBtn?.addEventListener("click", connectOrReconnectHelper);
helperDownloadBtn?.addEventListener("click", openHelperDownloadPage);
openTelegramKBtn?.addEventListener("click", async () => {
  const targetUrl = telegramKUrlFrom(activeTelegramUrl());
  const tab = await getActiveTab();
  try {
    if (tab?.id && isTelegramWebUrl(tab.url || "")) {
      chrome.tabs.update(tab.id, { url: targetUrl });
    } else {
      chrome.tabs.create({ url: targetUrl });
    }
    window.close();
  } catch (error) {
    setActionStatus(t("telegram.openKFailed", { error: activationErrorMessage(String(error)) }), true);
  }
});
helperApplyBtn?.addEventListener("click", applyHelperPairing);
helperClearBtn?.addEventListener("click", clearHelperPairing);
copyDiagnosticsBtn?.addEventListener("click", copyDiagnostics);
helperTokenEl?.addEventListener("keydown", (event) => {
  if (event.key === "Enter") applyHelperPairing();
});
exportBtn.addEventListener("click", exportReport);
if (retryDeliveryBtn) retryDeliveryBtn.addEventListener("click", retryFailedDelivery);
if (toggleBrowserAlertsBtn) toggleBrowserAlertsBtn.addEventListener("click", toggleBrowserAlerts);
if (refreshBillingBtn) refreshBillingBtn.addEventListener("click", refreshBilling);
if (startBillingMonthlyBtn) startBillingMonthlyBtn.addEventListener("click", () => startBillingCheckout("monthly"));
if (startBillingAnnualBtn) startBillingAnnualBtn.addEventListener("click", () => startBillingCheckout("annual"));
activateBtn.addEventListener("click", activateCurrentChat);
languageSelectEl?.addEventListener("change", () => {
  saveSettings({ ...settings, locale: languageSelectEl.value, locale_user_selected: true });
});

lookbackEl.addEventListener("change", async () => {
  const lookbackMs = selectedLookbackMs();
  settings = { ...settings, pending_lookback_ms: lookbackMs };
  try {
    chrome.storage.local.set({ [SETTINGS_KEY]: settings });
  } catch { }

  const activeMonitor = activeTabId == null
    ? null
    : lastState?.monitors?.find?.((monitor) => monitor.tab_id === activeTabId);
  if (!activeMonitor) return;

  const response = await activeTabRequest({
    type: "groupalert_telegram_monitor_set_lookback",
    lookback_ms: lookbackMs,
  });
  if (!response?.ok) {
    activationNotice = t("history.updateFailed", { error: activationErrorMessage(response?.error) });
    setActionStatus(activationNotice);
    return;
  }
  activationNotice = null;
  await refresh();
});

loadSettings().then(refresh);
request({ type: "groupalert_telegram_monitor_telegram_connection" })
  .then((response) => { if (response?.telegram) renderTelegramConnection(response.telegram); })
  .catch(() => { });
setInterval(refresh, POLL_MS);
