(function groupAlertTelegramMonitorContentScript() {
  // grpsignal Telegram Monitor content script.
  // Product docs: extensions/telegram-monitor/README.md
  //
  // Everything below is derived from DevTools-verified WebK DOM
  // (bubbles-inner / data-mid). Positive match terms come from saved popup
  // or Helper config, not from hidden source defaults.

  const MONITOR_VERSION = "v63-hydration-recheck";
  const existingScript = window.__GROUPALERT_TELEGRAM_MONITOR_CONTENT_SCRIPT__;
  if (existingScript?.deactivate) existingScript.deactivate("script-replaced");
  window.__GROUPALERT_TELEGRAM_MONITOR_CONTENT_SCRIPT__ = { version: MONITOR_VERSION };
  const DEBUG = false;
  // Runtime search-term config set from the popup (chrome.storage.local). The
  // matcher uses only terms the user explicitly saved for the current group.
  const KEYWORD_WORDS_KEY = "groupalert_telegram_monitor_keyword_custom_words";
  const KEYWORD_MATCH_MODE_KEY = "groupalert_telegram_monitor_keyword_match_mode";
  const KEYWORD_NEGATIVE_WORDS_KEY = "groupalert_telegram_monitor_keyword_negative_words";
  const KEYWORD_CONFIG_BY_HASH_KEY = "groupalert_telegram_monitor_keyword_config_by_hash_v1";
  const PRICE_MIN_KEY = "groupalert_telegram_monitor_price_min";
  const PRICE_MAX_KEY = "groupalert_telegram_monitor_price_max";
  const KeywordFilterConfig = globalThis.GroupAlertKeywordFilterConfig;
  let activeCustomTerms = [];
  let activeNegativeTerms = [];
  let activeMatchMode = "any";
  let activePriceRange = { min: null, max: null, active: false };

  function parseTermList(value) {
    if (KeywordFilterConfig) return KeywordFilterConfig.normalizeTermList(value);
    return String(value || "")
      .split(/[,\n;]+/)
      .map((term) => term.trim())
      .filter((term) => term && !/^(undefined|null)$/i.test(term))
      .slice(0, 200);
  }

  function keywordScope(hash = getCurrentHash()) {
    if (KeywordFilterConfig) return KeywordFilterConfig.normalizeKeywordScope(hash);
    const scope = String(hash || "").trim().toLowerCase();
    if (/^#@[a-z0-9_]{3,64}$/.test(scope)) return scope;
    if (/^#-\d{3,32}$/.test(scope)) return scope;
    return "";
  }

  function keywordConfigValue(config = {}, key, fallback = "") {
    if (Object.prototype.hasOwnProperty.call(config, key)) return config[key];
    if (key === KEYWORD_WORDS_KEY) return config.words ?? config.keyword_words ?? fallback;
    if (key === KEYWORD_NEGATIVE_WORDS_KEY) {
      return config.negative_words ?? config.negative_keywords ?? config.negativeKeywords ?? fallback;
    }
    if (key === KEYWORD_MATCH_MODE_KEY) return config.match_mode ?? config.keyword_match_mode ?? config.keywordMatchMode ?? fallback;
    if (key === PRICE_MIN_KEY) return config.price_min ?? config.priceMin ?? fallback;
    if (key === PRICE_MAX_KEY) return config.price_max ?? config.priceMax ?? fallback;
    return fallback;
  }

  function priceBoundValue(value) {
    if (KeywordFilterConfig) return KeywordFilterConfig.normalizeRuntimePriceRange({ min: value }).min;
    if (value === null || value === undefined || value === "") return null;
    const parsed = Number.parseInt(String(value).replace(/[^\d]/g, ""), 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }

  function applyKeywordConfig(items = {}) {
    const byHash = items[KEYWORD_CONFIG_BY_HASH_KEY] && typeof items[KEYWORD_CONFIG_BY_HASH_KEY] === "object"
      ? items[KEYWORD_CONFIG_BY_HASH_KEY]
      : {};
    const scope = keywordScope(monitorHash || getCurrentHash());
    const scoped = scope && byHash[scope] && typeof byHash[scope] === "object" ? byHash[scope] : null;
    const source = scoped || (scope ? {} : items);
    const legacyFallback = scope ? {} : items;
    activeCustomTerms = parseTermList(keywordConfigValue(source, KEYWORD_WORDS_KEY, legacyFallback[KEYWORD_WORDS_KEY]));
    activeNegativeTerms = parseTermList(keywordConfigValue(source, KEYWORD_NEGATIVE_WORDS_KEY, legacyFallback[KEYWORD_NEGATIVE_WORDS_KEY]));
    activeMatchMode = String(keywordConfigValue(source, KEYWORD_MATCH_MODE_KEY, legacyFallback[KEYWORD_MATCH_MODE_KEY])).toLowerCase() === "all" ? "all" : "any";
    if (KeywordFilterConfig) {
      activePriceRange = KeywordFilterConfig.normalizeRuntimePriceRange({
        min: keywordConfigValue(source, PRICE_MIN_KEY, legacyFallback[PRICE_MIN_KEY]),
        max: keywordConfigValue(source, PRICE_MAX_KEY, legacyFallback[PRICE_MAX_KEY]),
      });
    } else {
      const min = priceBoundValue(keywordConfigValue(source, PRICE_MIN_KEY, legacyFallback[PRICE_MIN_KEY]));
      const max = priceBoundValue(keywordConfigValue(source, PRICE_MAX_KEY, legacyFallback[PRICE_MAX_KEY]));
      activePriceRange = { min, max, active: min !== null || max !== null };
    }
  }

  function readKeywordConfig() {
    return new Promise((resolve) => {
      try {
        if (typeof chrome === "undefined" || !chrome.storage?.local) {
          resolve();
          return;
        }
        chrome.storage.local.get(
          [
            KEYWORD_WORDS_KEY,
            KEYWORD_MATCH_MODE_KEY,
            KEYWORD_NEGATIVE_WORDS_KEY,
            KEYWORD_CONFIG_BY_HASH_KEY,
            PRICE_MIN_KEY,
            PRICE_MAX_KEY,
          ],
          (result) => {
            applyKeywordConfig(result || {});
            resolve();
          }
        );
      } catch {
        resolve();
      }
    });
  }

  function watchKeywordConfig() {
    try {
      chrome.storage?.onChanged?.addListener((changes, areaName) => {
        if (areaName !== "local") return;
        if (!(KEYWORD_WORDS_KEY in changes || KEYWORD_MATCH_MODE_KEY in changes ||
          KEYWORD_NEGATIVE_WORDS_KEY in changes ||
          KEYWORD_CONFIG_BY_HASH_KEY in changes ||
          PRICE_MIN_KEY in changes || PRICE_MAX_KEY in changes)) return;
        readKeywordConfig();
      });
    } catch { }
  }

  const BUBBLE_SELECTOR = ".bubble[data-mid]";
  const PRIMARY_CONTAINER_SELECTOR = ".bubbles-inner.is-chat:not(.bubbles-remover)";
  const CANDIDATE_CONTAINER_SELECTOR = ".bubbles-inner:not(.bubbles-remover)";
  const READER_STRATEGY = "telegram_web_dom_v1";
  const SERVICE_CLASS = "service";
  // Per-chat storage key so multiple Telegram windows (each on a different
  // chat) keep independent dedup state instead of clobbering one shared key.
  const MAX_SEEN = 500;
  const PERSIST_INTERVAL_MS = 30_000;
  const POLL_INTERVAL_MS = 250;
  const HEARTBEAT_INTERVAL_MS = 5_000;
  const SILENT_AFTER_MS = 90_000;
  const RECOVERY_VERIFY_DELAY_MS = 1_000;
  const ARMING_GRACE_MS = 1_000;
  const ACTIVATION_CONTAINER_TIMEOUT_MS = 10_000;

  const LOG_PREFIX = "[grpsignal Telegram Monitor]";
  const MATCH_PREFIX = "[grpsignal Telegram Monitor MATCH]";
  const SETTINGS_KEY = "groupalert_telegram_monitor_settings_v1";
  const DEFAULT_SETTINGS = { show_photos: false };
  const PAGE_INSTANCE_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  let activationId = null;
  let activatedAt = null;
  const CLEAN_TEXT_SELECTOR = ".message .translatable-message";
  const TELEGRAM_MID_OFFSET = 4294967296n;
  const MEDIA_IMAGE_SELECTOR = [
    ".attachment img.media-photo",
    "img.media-photo",
    ".attachment img:not(.emoji):not(.emoji-image):not(.avatar-photo):not(.avatar-photo-thumbnail)",
  ].join(", ");
  const MEDIA_PREVIEW_MAX_EDGE = 220;
  const MEDIA_PREVIEW_JPEG_QUALITY = 0.72;
  const MEDIA_PREVIEW_WAIT_MS = 1200;
  const EMPTY_TEXT_RETRY_MS = 250;
  const EMPTY_TEXT_MAX_RETRIES = 12;
  const MESSAGE_ACK_TIMEOUT_MS = 2000;
  const MESSAGE_MAX_RETRIES = 3;
  const MESSAGE_RETRY_BASE_MS = 250;
  const WAKE_BURST_IDLE_MS = 2 * 60 * 1000;
  const WAKE_BURST_MIN_BUBBLES = 3;
  const LIVE_BOTTOM_THRESHOLD_PX = 120;
  const LIVE_TAIL_NUDGE_COOLDOWN_MS = 2000;
  const LIVE_TAIL_KEEPALIVE_INTERVAL_MS = 2000;
  const LIVE_TAIL_NUDGE_TRUST_MS = 8000;
  const MANUAL_SCROLL_PAUSE_MS = 120000;
  const MANUAL_SCROLL_REPORT_COOLDOWN_MS = 5000;
  const FREEZE_WATCHDOG_INTERVAL_MS = 15000;
  const FREEZE_NUDGE_AFTER_MS = 60000;
  const FREEZE_RECOVER_AFTER_MS = 1800000;
  const PENDING_AUDIT_RECOVER_AFTER_MS = 15000;
  const ACTIVATION_BACKFILL_GRACE_MS = 5000;
  const LOOKBACK_FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
  const LOOKBACK_ONE_HOUR_MS = 60 * 60 * 1000;
  const BACKFILL_ALERT_LIMIT = 20;
  const SNAPSHOT_BASELINE_SEEN_LIMIT = 80;
  const SNAPSHOT_LOOKBACK_PROCESS_LIMIT = 120;
  const MUTATION_BUBBLE_LIMIT = 40;
  const BUBBLE_PROCESS_QUEUE_LIMIT = 200;
  const BUBBLE_PROCESS_BATCH_SIZE = 12;
  const BUBBLE_PROCESS_YIELD_MS = 16;
  const READER_SAMPLE_LIMIT = 20;
  const READER_DOM_FINGERPRINT_LIMIT = 5;
  const READER_ZERO_READABLE_DEGRADE_AFTER = 3;
  const SUPPRESSED_MATCH_RECHECK_MS = ARMING_GRACE_MS + 250;
  const SUPPRESSED_MATCH_RECHECK_LIMIT = 4;
  let storageKey = getStorageKey();
  let seen = new Set(loadSeen(storageKey));
  let audited = new Set();
  const auditedStateByMid = new Map();
  const alertedMids = new Set();
  let monitorHash = null;
  let observedContainer = null;
  let observer = null;
  let activated = false;
  let intervalsStarted = false;
  let heartbeatTimer = null;
  let tailKeepaliveTimer = null;
  let freezeWatchdogTimer = null;
  let persistSeenTimer = null;
  let recoveryInProgress = false;
  let redSince = null;
  let recoveryCount = 0;
  let liveAlertsArmed = false;
  let armTimer = null;
  let monitorPaused = false;
  let pausedHash = null;
  let monitorStatus = "starting";
  let monitorStatusReason = "script-start";
  let lastMutationAt = null;
  let lastDomMutationAt = null;
  let lastMatchAt = null;
  let lastAttachAt = null;
  let settings = { ...DEFAULT_SETTINGS };
  let lastReadableMessageAt = null;
  let lastReadableTextLength = 0;
  let zeroReadableStreak = 0;
  let extractionFailureCount = 0;
  let extractorFailureReason = "none";
  const readerSeenMids = new Set();
  const readerReadableMids = new Set();
  const readerMatchedIdentities = new Set();
  const readerSentIdentities = new Set();
  const emptyTextRetries = new Map();
  const pendingAudit = new Map();
  const rerunAfterPending = new Map();
  const bubbleProcessQueue = [];
  let bubbleProcessQueueActive = false;
  let transportFailureCount = 0;
  let lastTransportError = null;
  let lastTailNudgeAt = 0;
  let lastTailNudgeWorked = false;
  let lastFreezeRecoveryAt = 0;
  let manualScrollPauseUntil = 0;
  let lastManualScrollReportAt = 0;
  let scrollIntentCleanup = null;
  let lookbackMs = 0;
  let ignoredOldCount = 0;
  let importedBackfillCount = 0;
  let emittedBackfillAlertCount = 0;
  let droppedDueToCapCount = 0;

  function readSettings() {
    return new Promise((resolve) => {
      try {
        if (typeof chrome === "undefined" || !chrome.storage?.local) {
          resolve({ ...DEFAULT_SETTINGS });
          return;
        }
        chrome.storage.local.get(SETTINGS_KEY, (result) => {
          resolve({ ...DEFAULT_SETTINGS, ...(result?.[SETTINGS_KEY] || {}) });
        });
      } catch {
        resolve({ ...DEFAULT_SETTINGS });
      }
    });
  }

  function watchSettings() {
    try {
      chrome.storage?.onChanged?.addListener((changes, areaName) => {
        if (areaName !== "local" || !changes[SETTINGS_KEY]) return;
        settings = {
          ...DEFAULT_SETTINGS,
          ...(changes[SETTINGS_KEY].newValue || {}),
        };
        console.log(`${LOG_PREFIX} settings updated`, settings);
      });
    } catch { }
  }

  function getCurrentHash() {
    return location.hash || "nohash";
  }

  function getStorageKey(hash = getCurrentHash()) {
    return `groupalert_telegram_monitor_seen_${hash}`;
  }

  function loadSeen(key = storageKey) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }

  function persistSeen() {
    try {
      const arr = Array.from(seen).slice(-MAX_SEEN);
      localStorage.setItem(storageKey, JSON.stringify(arr));
    } catch { }
  }

  function resetAuditState(reason) {
    audited = new Set();
    auditedStateByMid.clear();
    alertedMids.clear();
    emptyTextRetries.clear();
    pendingAudit.clear();
    rerunAfterPending.clear();
  }

  function resetReaderHealthState() {
    lastDomMutationAt = null;
    lastReadableMessageAt = null;
    lastReadableTextLength = 0;
    zeroReadableStreak = 0;
    extractionFailureCount = 0;
    extractorFailureReason = "none";
    readerSeenMids.clear();
    readerReadableMids.clear();
    readerMatchedIdentities.clear();
    readerSentIdentities.clear();
  }

  function normalizeLookbackMs(value) {
    const ms = Number(value) || 0;
    if (ms === LOOKBACK_FIFTEEN_MINUTES_MS) return LOOKBACK_FIFTEEN_MINUTES_MS;
    return ms === LOOKBACK_ONE_HOUR_MS ? LOOKBACK_ONE_HOUR_MS : 0;
  }

  function lookbackLabel(ms = lookbackMs) {
    if (ms === LOOKBACK_ONE_HOUR_MS) return "1h";
    if (ms === LOOKBACK_FIFTEEN_MINUTES_MS) return "15m";
    return "live";
  }

  function resetBackfillCounters() {
    ignoredOldCount = 0;
    importedBackfillCount = 0;
    emittedBackfillAlertCount = 0;
    droppedDueToCapCount = 0;
  }

  function syncStorageKey() {
    const nextKey = getStorageKey(monitorHash || getCurrentHash());
    if (nextKey === storageKey) return;
    persistSeen();
    storageKey = nextKey;
    seen = new Set(loadSeen(storageKey));
    resetAuditState("storage-key-changed");
    resetReaderHealthState();
    readKeywordConfig();
  }

  function getGroupTitle() {
    const selectors = [
      ".chat-info .title",
      ".chat-info .peer-title",
      ".topbar .peer-title",
      ".topbar .title",
      ".sidebar-header .peer-title",
    ];
    for (const selector of selectors) {
      const text = document.querySelector(selector)?.textContent?.trim();
      if (text) return text;
    }
    return document.title || "(unknown)";
  }

  function setMonitorStatus(status, reason) {
    const changed = monitorStatus !== status || monitorStatusReason !== reason;
    monitorStatus = status;
    monitorStatusReason = reason;
    if (changed) reportMonitor("status");
  }

  function getMonitorSnapshot(eventType) {
    const keywordConfig = activeKeywordConfigSnapshot();
    const inspectDom = activated || Boolean(observedContainer);
    const live = inspectDom ? getLiveContainer() : null;
    const connected = inspectDom && observedContainer ? document.contains(observedContainer) : false;
    const sameAsLive = inspectDom && live === observedContainer;
    const scroll = inspectDom ? getScrollSnapshot(live || observedContainer) : getScrollSnapshot(null);
    const recentlyNudged = tailRecentlyNudged();
    const observedBubbles = inspectDom && observedContainer
      ? observedContainer.querySelectorAll(BUBBLE_SELECTOR).length
      : -1;
    const liveBubbles = inspectDom && live ? live.querySelectorAll(BUBBLE_SELECTOR).length : -1;
    const readerHealth = readerHealthSnapshot({
      live,
      connected,
      sameAsLive,
      inspectDom,
    });

    return {
      type: "groupalert_telegram_monitor_monitor",
      event_type: eventType,
      monitor_version: MONITOR_VERSION,
      activation_id: activationId,
      activated_at: activatedAt ? new Date(activatedAt).toISOString() : null,
      reset_runtime: eventType === "activated",
      page_instance_id: PAGE_INSTANCE_ID,
      keyword: keywordConfig.keyword,
      keywords: keywordConfig.keywords,
      negative_keywords: keywordConfig.negative_keywords,
      keyword_scope: keywordScope(monitorHash || getCurrentHash()),
      keyword_match_mode: keywordConfig.keyword_match_mode,
      price_min: keywordConfig.price_min,
      price_max: keywordConfig.price_max,
      show_photos: Boolean(settings.show_photos),
      lookback_ms: lookbackMs,
      lookback_label: lookbackLabel(),
      backfill_alert_limit: BACKFILL_ALERT_LIMIT,
      ignored_old_count: ignoredOldCount,
      imported_backfill_count: importedBackfillCount,
      emitted_backfill_alert_count: emittedBackfillAlertCount,
      dropped_due_to_cap_count: droppedDueToCapCount,
      manual_scroll_paused: manualScrollPauseActive(),
      manual_scroll_pause_ms: manualScrollPauseRemainingMs(),
      monitor_hash: monitorHash,
      current_hash: getCurrentHash(),
      group_title: getGroupTitle(),
      url: location.href,
      storage_key: storageKey,
      status: monitorStatus,
      status_reason: monitorStatusReason,
      live_alerts_armed: liveAlertsArmed,
      monitor_paused: monitorPaused,
      visibility_state: document.visibilityState || "unknown",
      focused: document.hasFocus(),
      connected,
      same_as_live: sameAsLive,
      near_live_bottom: scroll.near_bottom,
      tail_recently_nudged: recentlyNudged,
      tail_status: scroll.near_bottom ? "bottom" : recentlyNudged ? "nudged" : "gap",
      live_bottom_gap_px: scroll.bottom_gap_px,
      scroll_top: scroll.scroll_top,
      scroll_height: scroll.scroll_height,
      scroll_client_height: scroll.client_height,
      observed_bubbles: observedBubbles,
      live_bubbles: liveBubbles,
      seen_count: seen.size,
      pending_audit_count: pendingAudit.size,
      transport_failure_count: transportFailureCount,
      last_transport_error: lastTransportError,
      recovery_in_progress: recoveryInProgress,
      recovery_count: recoveryCount,
      red_since: redSince ? new Date(redSince).toISOString() : null,
      red_ms: redSince ? Date.now() - redSince : 0,
      last_mutation_at: lastMutationAt ? new Date(lastMutationAt).toISOString() : null,
      last_dom_mutation_at: lastDomMutationAt ? new Date(lastDomMutationAt).toISOString() : null,
      last_match_at: lastMatchAt ? new Date(lastMatchAt).toISOString() : null,
      readerHealth,
      silent_after_ms: SILENT_AFTER_MS,
      observed_at: new Date().toISOString(),
    };
  }

  function compactError(error) {
    return String(error?.message || error || "unknown_error").slice(0, 500);
  }

  function sendRuntimeMessageOnce(message) {
    return new Promise((resolve) => {
      try {
        if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
          resolve({ ok: false, error: "runtime_unavailable" });
          return;
        }

        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          resolve({ ok: false, error: "ack_timeout" });
        }, MESSAGE_ACK_TIMEOUT_MS);

        chrome.runtime.sendMessage(message, (response) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const runtimeError = chrome.runtime.lastError?.message;
          if (runtimeError) {
            resolve({ ok: false, error: runtimeError });
            return;
          }
          if (response?.ok === false) {
            resolve({ ok: false, error: response.error || "not_ok_response" });
            return;
          }
          resolve({ ok: true, response });
        });
      } catch (error) {
        resolve({ ok: false, error: compactError(error) });
      }
    });
  }

  async function sendRuntimeMessage(message, options = {}) {
    const retries = options.retries ?? MESSAGE_MAX_RETRIES;
    let result = { ok: false, error: "not_sent" };

    for (let attempt = 0; attempt <= retries; attempt += 1) {
      result = await sendRuntimeMessageOnce(message);
      if (result.ok) return result;
      if (attempt < retries) await sleep(MESSAGE_RETRY_BASE_MS * 2 ** attempt);
    }

    transportFailureCount += 1;
    lastTransportError = result.error || "send_failed";
    console.warn(`${LOG_PREFIX} runtime_message_failed`, {
      type: message?.type,
      error: lastTransportError,
      transport_failure_count: transportFailureCount,
    });
    return result;
  }

  function reportMonitor(eventType) {
    sendRuntimeMessage(getMonitorSnapshot(eventType), { retries: 1 }).catch((error) => {
      console.warn(`${LOG_PREFIX} monitor_report_failed`, compactError(error));
    });
  }

  async function requestAutoReattach() {
    const currentHash = getCurrentHash();
    if (!currentHash) return;

    const response = await sendRuntimeMessage({
      type: "groupalert_telegram_monitor_boot",
      monitor_version: MONITOR_VERSION,
      page_instance_id: PAGE_INSTANCE_ID,
      current_hash: currentHash,
      group_title: getGroupTitle(),
      url: location.href,
      observed_at: new Date().toISOString(),
    }, { retries: 1 });

    if (!response?.ok || !response.auto_attach || activated) return;

    console.log(`${LOG_PREFIX} auto reattach requested`, {
      reason: response.reason,
      current_hash: currentHash,
      lookback_ms: response.lookback_ms,
    });

    try {
      await activateMonitor("auto-reattach", { lookback_ms: response.lookback_ms });
    } catch (error) {
      console.warn(`${LOG_PREFIX} auto reattach failed`, compactError(error));
    }
  }

  function reportMatch(match) {
    const keywordConfig = activeKeywordConfigSnapshot();
    return sendRuntimeMessage({
      type: "groupalert_telegram_monitor_match",
      monitor_version: MONITOR_VERSION,
      page_instance_id: PAGE_INSTANCE_ID,
      keyword: keywordConfig.keyword,
      keywords: keywordConfig.keywords,
      negative_keywords: keywordConfig.negative_keywords,
      keyword_match_mode: keywordConfig.keyword_match_mode,
      price_min: keywordConfig.price_min,
      price_max: keywordConfig.price_max,
      monitor_hash: monitorHash,
      current_hash: getCurrentHash(),
      group_title: getGroupTitle(),
      url: location.href,
      match,
      observed_at: new Date().toISOString(),
    });
  }

  function reportRawMessage(rawMessage) {
    const keywordConfig = activeKeywordConfigSnapshot();
    return sendRuntimeMessage({
      type: "groupalert_telegram_monitor_raw_message",
      monitor_version: MONITOR_VERSION,
      page_instance_id: PAGE_INSTANCE_ID,
      keyword: keywordConfig.keyword,
      keywords: keywordConfig.keywords,
      negative_keywords: keywordConfig.negative_keywords,
      keyword_match_mode: keywordConfig.keyword_match_mode,
      price_min: keywordConfig.price_min,
      price_max: keywordConfig.price_max,
      monitor_hash: monitorHash,
      current_hash: getCurrentHash(),
      group_title: getGroupTitle(),
      url: location.href,
      raw_message: rawMessage,
      observed_at: new Date().toISOString(),
    });
  }

  function lockMonitor(reason) {
    monitorHash = getCurrentHash();
    storageKey = getStorageKey(monitorHash);
    seen = new Set(loadSeen(storageKey));
    resetAuditState(`lock-monitor:${reason}`);
    monitorPaused = false;
    pausedHash = null;
    console.log(`${LOG_PREFIX} monitor locked`, {
      page_instance_id: PAGE_INSTANCE_ID,
      monitor_hash: monitorHash,
      storage: storageKey,
      reason,
    });
    setMonitorStatus("yellow", `monitor-locked:${reason}`);
  }

  function isMonitorHashCurrent() {
    return !monitorHash || getCurrentHash() === monitorHash;
  }

  function clearArmingTimer() {
    if (!armTimer) return;
    clearTimeout(armTimer);
    armTimer = null;
  }

  function pauseWrongChat(reason) {
    const currentHash = getCurrentHash();
    if (monitorPaused && pausedHash === currentHash) return;

    monitorPaused = true;
    pausedHash = currentHash;
    liveAlertsArmed = false;
    clearArmingTimer();
    if (scrollIntentCleanup) scrollIntentCleanup();
    clearManualScrollPause("deactivate");
    observer?.disconnect();
    observer = null;
    observedContainer = null;
    markRed(`wrong-chat ${reason} locked=${monitorHash} current=${currentHash}`);
    setMonitorStatus("wrong_chat", reason);
    console.error(`${LOG_PREFIX} WRONG_CHAT monitor_paused`, {
      page_instance_id: PAGE_INSTANCE_ID,
      locked_hash: monitorHash,
      current_hash: currentHash,
      next_option: "refresh_window_on_intended_group",
    });
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  async function waitForContainer(timeoutMs = 0) {
    const startedAt = Date.now();
    while (true) {
      const el = getLiveContainer();
      if (el) return el;
      if (timeoutMs && Date.now() - startedAt >= timeoutMs) {
        throw new Error(containerNotFoundError());
      }
      await sleep(POLL_INTERVAL_MS);
    }
  }

  function getLiveContainer() {
    const primary = document.querySelector(PRIMARY_CONTAINER_SELECTOR);
    if (primary) return primary;

    const candidates = Array.from(document.querySelectorAll(CANDIDATE_CONTAINER_SELECTOR))
      .filter((container) => container.querySelector(BUBBLE_SELECTOR));

    candidates.sort((a, b) => containerScore(b) - containerScore(a));
    return candidates[0] || null;
  }

  function containerScore(container) {
    const rect = container.getBoundingClientRect?.();
    const visible = rect && rect.width > 0 && rect.height > 0 ? 10000 : 0;
    const chatLike =
      container.classList.contains("is-chat") ||
        container.classList.contains("is-channel")
        ? 1000
        : 0;
    const bubbleCount = container.querySelectorAll(BUBBLE_SELECTOR).length;
    return visible + chatLike + bubbleCount;
  }

  function containerDiagnostics() {
    const containers = Array.from(document.querySelectorAll(".bubbles-inner")).slice(0, 8);
    return {
      hash: getCurrentHash(),
      title: getGroupTitle(),
      bubbles_inner: containers.length,
      bubbles: document.querySelectorAll(BUBBLE_SELECTOR).length,
      candidates: containers.map((container) => {
        const rect = container.getBoundingClientRect?.();
        return {
          class_name: String(container.className || "").slice(0, 120),
          bubbles: container.querySelectorAll(BUBBLE_SELECTOR).length,
          visible: Boolean(rect && rect.width > 0 && rect.height > 0),
        };
      }),
    };
  }

  function containerNotFoundError() {
    const diagnostics = containerDiagnostics();
    const candidates = diagnostics.candidates
      .map((candidate) => `${candidate.bubbles} bubbles ${candidate.visible ? "visible" : "hidden"} ${candidate.class_name}`)
      .join("; ")
      .slice(0, 500);
    return `container_not_found hash=${diagnostics.hash} title=${diagnostics.title} bubbles_inner=${diagnostics.bubbles_inner} bubbles=${diagnostics.bubbles} candidates=${candidates || "none"}`;
  }

  function extractText(bubble) {
    return (bubble.textContent || "").trim();
  }

  function replaceUnpairedSurrogates(text) {
    const value = String(text || "");
    let result = "";
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = value.charCodeAt(index + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          result += value[index] + value[index + 1];
          index += 1;
        } else {
          result += "\ufffd";
        }
        continue;
      }
      if (code >= 0xdc00 && code <= 0xdfff) {
        result += "\ufffd";
        continue;
      }
      result += value[index];
    }
    return result;
  }

  function normalizeMessageText(text) {
    return replaceUnpairedSurrogates(text)
      .replace(/\u00a0/g, " ")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n[ \t]+/g, "\n")
      .replace(/[ \t]{2,}/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function auditTextHash(text) {
    let hash = 2166136261;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }

  function auditIdentityFor(mid, text) {
    return `${mid}:${auditTextHash(text || "")}`;
  }

  function deliveryContextFor(source, allowAlerts, alertPolicy = null) {
    if (!allowAlerts) {
      return {
        delivery_mode: "snapshot",
        delivery_source: source || null,
      };
    }

    return {
      delivery_mode: alertPolicy === "backfill" ? "backfill" : "live",
      delivery_source: source || null,
    };
  }

  function textWithImageAlt(node) {
    if (!node) return "";
    const clone = node.cloneNode(true);
    for (const img of clone.querySelectorAll("img[alt]")) {
      img.replaceWith(document.createTextNode(img.getAttribute("alt") || ""));
    }
    return normalizeMessageText(clone.textContent || "");
  }

  function extractReaderTextParts(bubble) {
    const textNode = bubble?.querySelector?.(CLEAN_TEXT_SELECTOR) || null;
    const cleanText = textWithImageAlt(textNode);
    const rawText = normalizeMessageText(bubble?.textContent || "");
    const textSelector = textNode ? CLEAN_TEXT_SELECTOR : "bubble.textContent";
    return {
      cleanText,
      rawText,
      text: cleanText || rawText || extractText(bubble) || "",
      textSelector,
      hasCleanTextNode: Boolean(textNode),
    };
  }

  function telegramWebVariant() {
    if (!/^https:\/\/web\.telegram\.org\//i.test(location.href)) return "unknown";
    if (/^\/k(\/|$)/i.test(location.pathname)) return "webk";
    if (/^\/a(\/|$)/i.test(location.pathname)) return "weba";
    return "unknown";
  }

  function isTelegramKPath() {
    return /^\/k(\/|$)/i.test(location.pathname);
  }

  function isoTime(ms) {
    return ms ? new Date(ms).toISOString() : null;
  }

  function readerReason(reason) {
    const allowed = new Set([
      "none",
      "no_telegram_web",
      "no_chat_open",
      "no_message_containers",
      "containers_without_readable_text",
      "dom_mutating_but_no_text",
      "tab_hidden_or_inactive",
      "helper_disconnected",
      "unknown",
    ]);
    return allowed.has(reason) ? reason : "unknown";
  }

  function noteReaderContainerSeen(bubble) {
    const mid = bubble?.dataset?.mid;
    if (!mid || readerSeenMids.has(mid)) return;
    readerSeenMids.add(mid);
  }

  function noteReaderReadable(bubble, text) {
    const mid = bubble?.dataset?.mid;
    if (!mid) return;
    readerReadableMids.add(mid);
    lastReadableMessageAt = Date.now();
    lastReadableTextLength = String(text || "").length;
    zeroReadableStreak = 0;
    extractorFailureReason = "none";
  }

  function noteReaderExtractionFailure(reason = "containers_without_readable_text") {
    zeroReadableStreak += 1;
    extractionFailureCount += 1;
    extractorFailureReason = readerReason(reason);
  }

  function noteReaderMatchSeen(auditIdentity, matchedKeyword) {
    if (!matchedKeyword || !auditIdentity) return;
    readerMatchedIdentities.add(auditIdentity);
  }

  function noteReaderMatchSent(auditIdentity) {
    if (!auditIdentity) return;
    readerSentIdentities.add(auditIdentity);
  }

  function readerFingerprintForBubble(bubble, length) {
    return {
      tag: String(bubble?.tagName || "unknown").toLowerCase(),
      classHash: auditTextHash(String(bubble?.className || "")),
      childCount: bubble?.children?.length || 0,
      textLength: length,
      hasCleanTextNode: Boolean(bubble?.querySelector?.(CLEAN_TEXT_SELECTOR)),
      hasMedia: Boolean(bubble?.querySelector?.(".attachment, img.media-photo, video, canvas")),
      midHash: auditTextHash(String(bubble?.dataset?.mid || "")),
    };
  }

  function sampleReaderContainer(container) {
    const bubbles = container ? Array.from(container.querySelectorAll(BUBBLE_SELECTOR)) : [];
    const sample = bubbles.slice(-READER_SAMPLE_LIMIT);
    let readableMessageCount = 0;
    let sampleLastReadableTextLength = 0;
    const selectorCounts = new Map();
    const domFingerprint = [];

    for (const bubble of sample) {
      const parts = extractReaderTextParts(bubble);
      const length = String(parts.text || "").length;
      selectorCounts.set(parts.textSelector, (selectorCounts.get(parts.textSelector) || 0) + 1);
      if (length > 0) {
        readableMessageCount += 1;
        sampleLastReadableTextLength = length;
      }
      if (domFingerprint.length < READER_DOM_FINGERPRINT_LIMIT) {
        domFingerprint.push(readerFingerprintForBubble(bubble, length));
      }
    }

    return {
      messageContainerCount: bubbles.length,
      readableMessageCount,
      sampleLastReadableTextLength,
      selectorSummary: Array.from(selectorCounts.entries()).map(([selector, count]) => ({ selector, count })),
      domFingerprint,
    };
  }

  function readerHealthSnapshot({ live = null, connected = false, sameAsLive = false, inspectDom = false } = {}) {
    const now = Date.now();
    const liveContainer = inspectDom ? live || getLiveContainer() : null;
    const sample = inspectDom ? sampleReaderContainer(liveContainer || observedContainer) : sampleReaderContainer(null);
    const recentDomMutation = Boolean(lastDomMutationAt && now - lastDomMutationAt <= SILENT_AFTER_MS);
    const hiddenOrInactive = document.visibilityState === "hidden" || !document.hasFocus();
    let readerState = "waiting";
    let readerHealthy = true;
    let failureReason = "none";

    if (!/^https:\/\/web\.telegram\.org\//i.test(location.href)) {
      readerState = "broken";
      readerHealthy = false;
      failureReason = "no_telegram_web";
    } else if (!keywordScope(monitorHash || getCurrentHash())) {
      readerState = "waiting";
      failureReason = "no_chat_open";
    } else if (hiddenOrInactive) {
      readerState = "waiting";
      failureReason = "tab_hidden_or_inactive";
    } else if (!liveContainer || sample.messageContainerCount <= 0) {
      readerState = "broken";
      readerHealthy = false;
      failureReason = "no_message_containers";
    } else if (sample.readableMessageCount <= 0) {
      readerState = "degraded";
      readerHealthy = false;
      failureReason = recentDomMutation && zeroReadableStreak >= READER_ZERO_READABLE_DEGRADE_AFTER
        ? "dom_mutating_but_no_text"
        : "containers_without_readable_text";
    } else if (
      lastReadableMessageAt &&
      now - lastReadableMessageAt > SILENT_AFTER_MS &&
      recentDomMutation
    ) {
      readerState = "stale";
      readerHealthy = false;
      failureReason = "none";
    } else if (sample.readableMessageCount > 0 || lastReadableMessageAt) {
      readerState = "reading";
      failureReason = "none";
    }

    const finalFailureReason = readerState === "reading"
      ? "none"
      : readerReason(failureReason !== "none" ? failureReason : extractorFailureReason);

    return {
      sourceKind: "telegram",
      readerStrategy: READER_STRATEGY,
      readerHealthy,
      readerState,
      lastDomMutationAt: isoTime(lastDomMutationAt),
      lastReadableMessageAt: isoTime(lastReadableMessageAt),
      lastReadableTextLength: lastReadableTextLength || sample.sampleLastReadableTextLength || 0,
      messageContainerCount: sample.messageContainerCount,
      readableMessageCount: readerReadableMids.size || sample.readableMessageCount,
      messagesSeenCount: readerSeenMids.size,
      matchesSeenCount: readerMatchedIdentities.size,
      matchesSentCount: readerSentIdentities.size,
      zeroReadableStreak,
      extractionFailureCount,
      extractorFailureReason: finalFailureReason,
      telegramWebVariant: telegramWebVariant(),
      extensionVersion: MONITOR_VERSION,
      connected: Boolean(connected),
      sameAsLive: Boolean(sameAsLive),
      selectorSummary: sample.selectorSummary,
      domFingerprint: sample.domFingerprint,
      observedAt: new Date(now).toISOString(),
    };
  }

  function readerHealthStatusReason(health) {
    if (!health || health.readerHealthy) return "";
    if (!["degraded", "broken", "stale"].includes(health.readerState)) return "";
    return `reader-${health.readerState}:${health.extractorFailureReason || "unknown"}`;
  }

  function safePayloadDiagnostics(payload = {}) {
    return {
      ...rawPayloadForAudit(payload),
      clean_text_length: String(payload.clean_text || "").length,
      raw_text_length: String(payload.raw_text || "").length,
    };
  }

  function unique(values) {
    return Array.from(new Set(values.filter(Boolean)));
  }

  function linkInfo(link) {
    const href = link.getAttribute("href");
    if (!href) return null;
    let url = href;
    try {
      url = new URL(href, location.href).href;
    } catch { }
    return {
      href: url,
      text: normalizeMessageText(link.textContent || ""),
    };
  }

  function publicUsernameFromHash(hash) {
    const match = /^#@([A-Za-z0-9_]{5,})/.exec(hash || "");
    return match?.[1] || null;
  }

  function decodeTelegramMessageId(mid) {
    if (!mid || !/^\d+$/.test(mid)) return null;
    try {
      const value = BigInt(mid);
      if (value <= 0n) return null;
      const decoded = value > TELEGRAM_MID_OFFSET ? value - TELEGRAM_MID_OFFSET : value;
      return decoded > 0n ? decoded.toString() : null;
    } catch {
      return null;
    }
  }

  function buildMessageLinks({ messageId, textMid, groupHash }) {
    const username = publicUsernameFromHash(groupHash);
    const publicMessageId = decodeTelegramMessageId(textMid || messageId);
    if (!username || !publicMessageId) {
      return {
        public_username: username,
        public_message_id: publicMessageId,
        message_link: null,
        public_message_link: null,
        message_link_status: username ? "missing_message_id" : "not_public_username_chat",
      };
    }

    const webBase = `${location.origin}${location.pathname}`;
    return {
      public_username: username,
      public_message_id: publicMessageId,
      message_link: `${webBase}#@${username}/${publicMessageId}`,
      public_message_link: `https://t.me/${username}/${publicMessageId}`,
      message_link_status: "public_username_mid_guess",
    };
  }

  function buildOwnerLinks(senderPeerId, senderUsername = null) {
    if (senderUsername) {
      const webBase = `${location.origin}${location.pathname}`;
      return {
        owner_link: senderPeerId && /^\d+$/.test(senderPeerId) ? `${webBase}#${senderPeerId}` : null,
        owner_public_link: `https://t.me/${senderUsername}`,
        owner_tg_link: senderPeerId && /^\d+$/.test(senderPeerId) ? `tg://user?id=${senderPeerId}` : null,
        owner_tg_resolve_link: `tg://resolve?domain=${senderUsername}`,
        owner_link_status: "sender_username_guess",
      };
    }

    if (!senderPeerId || !/^\d+$/.test(senderPeerId)) {
      return {
        owner_link: null,
        owner_public_link: null,
        owner_tg_link: null,
        owner_tg_resolve_link: null,
        owner_link_status: senderPeerId ? "not_positive_sender_peer" : "missing_sender_peer",
      };
    }

    const webBase = `${location.origin}${location.pathname}`;
    return {
      owner_link: `${webBase}#${senderPeerId}`,
      owner_public_link: null,
      owner_tg_link: `tg://user?id=${senderPeerId}`,
      owner_tg_resolve_link: null,
      owner_link_status: "sender_peer_id_guess",
    };
  }

  function telegramUsernameFromHref(href) {
    if (!href) return null;
    try {
      const url = new URL(href, location.href);
      const hashUsername = /^#@([A-Za-z0-9_]{5,})/.exec(url.hash || "")?.[1];
      if (hashUsername) return hashUsername;
      const pathUsername = /^\/([A-Za-z0-9_]{5,})(?:\/|$)/.exec(url.pathname || "")?.[1];
      if (/^(t\.me|telegram\.me)$/i.test(url.hostname || "") && pathUsername) return pathUsername;
      const domain = url.protocol === "tg:" && url.hostname === "resolve"
        ? url.searchParams.get("domain")
        : null;
      if (domain && /^[A-Za-z0-9_]{5,}$/.test(domain)) return domain;
    } catch { }
    return null;
  }

  function extractSenderUsername({ group, avatar, nameNode }) {
    const linkedNode = nameNode?.closest?.("a[href]") || avatar?.closest?.("a[href]");
    const directHref = linkedNode?.getAttribute?.("href");
    const directUsername = telegramUsernameFromHref(directHref);
    if (directUsername) return directUsername;

    const titleLink = group?.querySelector?.(
      ".peer-title a[href], .sender-title a[href], .name a[href], .fullName a[href], .title a[href]"
    );
    return telegramUsernameFromHref(titleLink?.getAttribute?.("href")) || null;
  }

  function imageDimensions(img) {
    const rect = img.getBoundingClientRect();
    return {
      width: img.naturalWidth || Math.round(rect.width) || 0,
      height: img.naturalHeight || Math.round(rect.height) || 0,
    };
  }

  function isLikelyPhotoImage(img) {
    if (!(img instanceof HTMLImageElement)) return false;
    const className = (img.className || "").toString();
    if (/(emoji|avatar|sticker|lottie)/i.test(className)) return false;
    const { width, height } = imageDimensions(img);
    return width >= 60 && height >= 60;
  }

  function findPhotoImage(bubble) {
    const images = Array.from(bubble.querySelectorAll(MEDIA_IMAGE_SELECTOR))
      .filter(isLikelyPhotoImage);
    images.sort((a, b) => {
      const ad = imageDimensions(a);
      const bd = imageDimensions(b);
      return bd.width * bd.height - ad.width * ad.height;
    });
    return images[0] || null;
  }

  function waitForImageReady(img, timeoutMs = MEDIA_PREVIEW_WAIT_MS) {
    if (img.complete && img.naturalWidth > 0) return Promise.resolve(true);

    return new Promise((resolve) => {
      let done = false;
      const finish = (ready) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        img.removeEventListener("load", onLoad);
        img.removeEventListener("error", onError);
        resolve(ready);
      };
      const onLoad = () => finish(img.naturalWidth > 0);
      const onError = () => finish(false);
      const timer = setTimeout(() => finish(img.naturalWidth > 0), timeoutMs);

      img.addEventListener("load", onLoad, { once: true });
      img.addEventListener("error", onError, { once: true });
      if (img.decode) {
        img.decode()
          .then(() => finish(img.naturalWidth > 0))
          .catch(() => { });
      }
    });
  }

  function imageToThumbnail(img) {
    const { width, height } = imageDimensions(img);
    if (!width || !height) return null;

    const scale = Math.min(1, MEDIA_PREVIEW_MAX_EDGE / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));

    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    return {
      src: canvas.toDataURL("image/jpeg", MEDIA_PREVIEW_JPEG_QUALITY),
      width: canvas.width,
      height: canvas.height,
      original_width: width,
      original_height: height,
      source: "rendered-image",
    };
  }

  async function attachMediaPreview(payload, bubble) {
    if (!settings.show_photos) {
      return {
        ...payload,
        media_preview: null,
        media_preview_status: payload.has_media ? "disabled" : "no_media",
      };
    }

    if (!payload.has_media) {
      return {
        ...payload,
        media_preview: null,
        media_preview_status: "no_media",
      };
    }

    const image = findPhotoImage(bubble);
    if (!image) {
      return {
        ...payload,
        media_preview: null,
        media_preview_status: "no_photo_image",
      };
    }

    const ready = await waitForImageReady(image);
    if (!ready) {
      return {
        ...payload,
        media_preview: null,
        media_preview_status: "image_not_ready",
      };
    }

    try {
      const preview = imageToThumbnail(image);
      return {
        ...payload,
        media_preview: preview,
        media_preview_status: preview ? "captured" : "capture_empty",
      };
    } catch (error) {
      return {
        ...payload,
        media_preview: null,
        media_preview_status: `capture_failed:${error?.name || "error"}`,
      };
    }
  }

  function extractSenderInfo(bubble) {
    const group = bubble.closest(".bubbles-group");
    const avatar = group?.querySelector("[data-peer-id]") || bubble.querySelector("[data-peer-id]");
    const nameNode = group?.querySelector(".peer-title, .sender-title, .name, .fullName, .title");
    const senderName = normalizeMessageText(
      nameNode?.textContent ||
      avatar?.getAttribute("aria-label") ||
      avatar?.getAttribute("title") ||
      ""
    );
    const senderUsername = extractSenderUsername({ group, avatar, nameNode });

    return {
      sender_name: senderName || null,
      sender_username: senderUsername,
      sender_peer_id: avatar?.dataset?.peerId || null,
      bubble_peer_id: bubble.dataset?.peerId || null,
    };
  }

  function extractMessagePayload(bubble) {
    const readerText = extractReaderTextParts(bubble);
    const rawText = readerText.rawText;
    const links = unique(Array.from(bubble.querySelectorAll("a[href]")).map(linkInfo))
      .filter(Boolean);
    const telegramLinks = links.filter((link) => /(^|\/\/)(t\.me|web\.telegram\.org)\//i.test(link.href));
    const timestamp = bubble.dataset?.timestamp || null;
    const timestampMs = timestamp && /^\d+$/.test(timestamp) ? Number(timestamp) * 1000 : null;
    const sender = extractSenderInfo(bubble);
    const messageLinks = buildMessageLinks({
      messageId: bubble.dataset?.mid || null,
      textMid: bubble.dataset?.textMid || null,
      groupHash: monitorHash,
    });
    const ownerLinks = buildOwnerLinks(sender.sender_peer_id, sender.sender_username);

    return {
      clean_text: readerText.cleanText || rawText,
      raw_text: rawText,
      text_selector: readerText.textSelector,
      message_id: bubble.dataset?.mid || null,
      text_mid: bubble.dataset?.textMid || null,
      timestamp,
      message_time: timestampMs ? new Date(timestampMs).toISOString() : null,
      group_title: getGroupTitle(),
      group_hash: monitorHash,
      group_url: location.href,
      link_candidates: links,
      telegram_link_candidates: telegramLinks,
      dom_telegram_link: telegramLinks[0]?.href || null,
      has_media: Boolean(bubble.querySelector(".attachment, img.media-photo, video, canvas")),
      has_forward: /forwarded/i.test(rawText) || Boolean(bubble.querySelector(".forwarded, .forwarded-title")),
      dm_link_status: ownerLinks.owner_link_status,
      ...messageLinks,
      ...ownerLinks,
      ...sender,
    };
  }

  function activeKeywordList() {
    return activeCustomTerms.slice();
  }

  function activeKeywordConfigSnapshot() {
    const keywords = activeKeywordList();
    return {
      keyword: keywords.join(", "),
      keywords: keywords.slice(),
      negative_keywords: activeNegativeTerms.slice(),
      keyword_match_mode: activeMatchMode,
      price_min: activePriceRange.min === null ? "" : String(activePriceRange.min),
      price_max: activePriceRange.max === null ? "" : String(activePriceRange.max),
    };
  }

  function findSuppressedKeyword(text) {
    const lowerText = String(text || "").toLowerCase();
    return activeNegativeTerms.find((term) => {
      const normalized = term.trim().toLowerCase();
      return normalized && lowerText.includes(normalized);
    }) || null;
  }

  function extractPricesFromText(text) {
    if (KeywordFilterConfig?.extractPriceValues) return KeywordFilterConfig.extractPriceValues(text);
    const runs = String(text || "").match(/\d[\d.,\s’]{0,12}\d|\d/g) || [];
    const prices = [];
    for (const run of runs) {
      const value = Number.parseInt(run.replace(/[^\d]/g, ""), 10);
      if (Number.isFinite(value) && value > 0) prices.push(value);
    }
    return prices;
  }

  function priceMatches(text) {
    if (!activePriceRange.active) return true;
    if (KeywordFilterConfig?.priceRangeDecision) {
      return KeywordFilterConfig.priceRangeDecision(text, activePriceRange).matched;
    }
    const prices = extractPricesFromText(text);
    if (!prices.length) return true;
    return prices.some((price) =>
      (activePriceRange.min === null || price >= activePriceRange.min) &&
      (activePriceRange.max === null || price <= activePriceRange.max)
    );
  }

  function findMatchedKeyword(text) {
    const list = activeKeywordList();
    const lowerText = text.toLowerCase();
    // Negative terms are suppress-only: any hit silences the message.
    if (findSuppressedKeyword(text)) return undefined;
    const present = list.filter((keyword) => {
      const normalized = keyword.trim().toLowerCase();
      return normalized && lowerText.includes(normalized);
    });
    if (!present.length) return undefined;
    if (activeMatchMode === "all") {
      const requiredCount = list.map((keyword) => keyword.trim()).filter(Boolean).length;
      if (present.length < requiredCount) return undefined;
    }
    if (!priceMatches(text)) return undefined;
    return activeMatchMode === "all" ? present.join(" + ") : present[0];
  }

  function rawPayloadForAudit(payload) {
    return {
      message_id: payload.message_id,
      text_mid: payload.text_mid,
      timestamp: payload.timestamp,
      message_time: payload.message_time,
      text_selector: payload.text_selector,
      has_media: payload.has_media,
      has_forward: payload.has_forward,
      public_message_id: payload.public_message_id,
      public_message_link: payload.public_message_link,
      message_link_status: payload.message_link_status,
      owner_link: payload.owner_link,
      owner_public_link: payload.owner_public_link,
      owner_tg_link: payload.owner_tg_link,
      owner_tg_resolve_link: payload.owner_tg_resolve_link,
      owner_link_status: payload.owner_link_status || payload.dm_link_status,
      sender_peer_id: payload.sender_peer_id,
      sender_username: payload.sender_username,
      sender_name: payload.sender_name,
      bubble_peer_id: payload.bubble_peer_id,
    };
  }

  function isTrustedForAlerts() {
    return Boolean(
      liveAlertsArmed &&
      monitorStatus === "green" &&
      !redSince &&
      !monitorPaused &&
      isMonitorHashCurrent()
    );
  }

  function isTrustedForBackfill() {
    return Boolean(
      activated &&
      !redSince &&
      !monitorPaused &&
      isMonitorHashCurrent()
    );
  }

  function messageTimeMs(payload = {}) {
    if (!payload.message_time) return null;
    const ms = Date.parse(payload.message_time);
    return Number.isNaN(ms) ? null : ms;
  }

  function classifyAlertPolicy(payload = {}, allowAlerts = true, source = "") {
    if (!allowAlerts) return { policy: "snapshot_baseline", isBackfill: false, ignoreOld: false };

    const ms = messageTimeMs(payload);
    if (!ms && /^lookback:/i.test(source || "")) {
      return { policy: "pre_activation_backfill", isBackfill: false, ignoreOld: true };
    }

    if (
      activatedAt &&
      ms &&
      ms < activatedAt - ACTIVATION_BACKFILL_GRACE_MS
    ) {
      if (lookbackMs > 0 && ms >= activatedAt - lookbackMs) {
        return { policy: "backfill", isBackfill: true, ignoreOld: false };
      }
      return { policy: "pre_activation_backfill", isBackfill: false, ignoreOld: true };
    }

    return { policy: "live", isBackfill: false, ignoreOld: false };
  }

  function isWakeBurstSource(source = "") {
    return /^wake-burst:/i.test(String(source || ""));
  }

  function shouldDeferSuppressedFreshMatch({
    matchedKeyword,
    trustedForAlerts,
    source,
    payload,
    recheckCount,
  }) {
    if (!matchedKeyword || trustedForAlerts) return false;
    if (!isWakeBurstSource(source)) return false;
    if (recheckCount >= SUPPRESSED_MATCH_RECHECK_LIMIT) return false;
    const ms = messageTimeMs(payload);
    if (!activatedAt || !ms) return false;
    return ms >= activatedAt - ACTIVATION_BACKFILL_GRACE_MS;
  }

  function queueSuppressedMatchRecheck(bubble, options, source, recheckCount) {
    setTimeout(() => {
      queueProcessBubble(bubble, {
        ...options,
        allowAlerts: true,
        forceAudit: true,
        greenRecheckCount: recheckCount + 1,
        source: `${source}:green-recheck`,
      });
    }, SUPPRESSED_MATCH_RECHECK_MS);
  }

  async function processBubble(bubble, options = {}) {
    const source = options.source || "mutation";
    const allowAlerts = options.allowAlerts !== false;
    const forceAudit = options.forceAudit === true;
    const retryCount = options.retryCount || 0;
    const greenRecheckCount = options.greenRecheckCount || 0;
    if (!isMonitorHashCurrent()) return;
    const mid = bubble.dataset?.mid;
    if (!mid) return;
    noteReaderContainerSeen(bubble);
    if (pendingAudit.has(mid)) {
      rerunAfterPending.set(mid, {
        bubble,
        options: {
          ...options,
          forceAudit: true,
          source: `${source}:pending-rerun`,
        },
      });
      return;
    }
    pendingAudit.set(mid, Date.now());

    try {
      if (bubble.classList?.contains(SERVICE_CLASS)) return;
      const payload = extractMessagePayload(bubble);
      const text = payload.clean_text || payload.raw_text || extractText(bubble);
      if (!text) {
        if (retryCount < EMPTY_TEXT_MAX_RETRIES && !emptyTextRetries.has(mid)) {
          emptyTextRetries.set(mid, retryCount + 1);
          setTimeout(() => {
            emptyTextRetries.delete(mid);
            queueProcessBubble(bubble, { ...options, retryCount: retryCount + 1 });
          }, EMPTY_TEXT_RETRY_MS);
        } else {
          noteReaderExtractionFailure("containers_without_readable_text");
        }
        return;
      }
      noteReaderReadable(bubble, text);
      emptyTextRetries.delete(mid);
      const wasSeen = seen.has(mid);
      const previousAudit = auditedStateByMid.get(mid) || null;
      const textHash = auditTextHash(text);
      const auditIdentity = auditIdentityFor(mid, text);
      const textChanged = Boolean(previousAudit && previousAudit.text_hash !== textHash);
      const alreadyAudited = audited.has(mid);

      if (wasSeen && !forceAudit && !textChanged) return;
      if (alreadyAudited && !textChanged) {
        if (!wasSeen) seen.add(mid);
        return;
      }

      const matchedKeyword = findMatchedKeyword(text);
      noteReaderMatchSeen(auditIdentity, matchedKeyword);
      const suppressedKeyword = matchedKeyword ? null : findSuppressedKeyword(text);
      const monitorTrusted = isTrustedForAlerts();
      const alertPolicy = classifyAlertPolicy(payload, allowAlerts, source);
      if (alertPolicy.ignoreOld) {
        ignoredOldCount += 1;
        audited.add(mid);
        auditedStateByMid.set(mid, {
          text_hash: textHash,
          matched_keyword: matchedKeyword || null,
          revision: previousAudit ? previousAudit.revision + (textChanged ? 1 : 0) : 1,
        });
        seen.add(mid);
        persistSeen();
        return;
      }

      const backfillCapReached = Boolean(
        alertPolicy.isBackfill &&
        matchedKeyword &&
        emittedBackfillAlertCount >= BACKFILL_ALERT_LIMIT
      );
      const alertTrust = alertPolicy.isBackfill ? isTrustedForBackfill() : monitorTrusted;
      const trustedForAlerts = Boolean(allowAlerts && alertTrust && !backfillCapReached);
      const deferSuppressedFreshMatch = shouldDeferSuppressedFreshMatch({
        matchedKeyword,
        trustedForAlerts,
        source,
        payload,
        recheckCount: greenRecheckCount,
      });
      const keywordAppearedOnEdit = Boolean(textChanged && matchedKeyword && !previousAudit?.matched_keyword);
      const shouldAlertForMatch = Boolean(
        matchedKeyword &&
        trustedForAlerts &&
        !alertedMids.has(mid) &&
        (!wasSeen || !previousAudit || keywordAppearedOnEdit)
      );
      const auditSource = textChanged ? `${source}:edit` : source;
      const deliveryContext = deliveryContextFor(auditSource, allowAlerts, alertPolicy.policy);
      const messageRevision = previousAudit ? previousAudit.revision + (textChanged ? 1 : 0) : 1;
      if (alertPolicy.isBackfill) {
        importedBackfillCount += 1;
        if (matchedKeyword && backfillCapReached) droppedDueToCapCount += 1;
        if (shouldAlertForMatch) emittedBackfillAlertCount += 1;
      }

      const rawMessage = {
        page_instance_id: PAGE_INSTANCE_ID,
        monitor_hash: monitorHash,
        current_hash: getCurrentHash(),
        identity: mid,
        audit_identity: auditIdentity,
        identity_mode: "data-mid",
        audit_source: auditSource,
        alert_policy: alertPolicy.policy,
        ...deliveryContext,
        matched_keyword: matchedKeyword || null,
        suppressed_keyword: suppressedKeyword,
        keywords: activeKeywordList().slice(),
        negative_keywords: activeNegativeTerms.slice(),
        keyword_match_mode: activeMatchMode,
        price_min: activePriceRange.min === null ? "" : String(activePriceRange.min),
        price_max: activePriceRange.max === null ? "" : String(activePriceRange.max),
        expected_alert: shouldAlertForMatch,
        trusted_for_alerts: trustedForAlerts,
        monitor_trusted: alertTrust,
        pre_activation_backfill: alertPolicy.policy === "pre_activation_backfill",
        backfill_alert_cap_reached: backfillCapReached,
        lookback_ms: lookbackMs,
        lookback_label: lookbackLabel(),
        activated_at: activatedAt ? new Date(activatedAt).toISOString() : null,
        live_alerts_armed: liveAlertsArmed,
        monitor_status: monitorStatus,
        monitor_status_reason: monitorStatusReason,
        is_edit: textChanged,
        message_revision: messageRevision,
        text_hash: textHash,
        previous_text_hash: previousAudit?.text_hash || null,
        previous_matched_keyword: previousAudit?.matched_keyword || null,
        text,
        clean_text: payload.clean_text || text,
        raw_text: payload.raw_text || text,
        payload: rawPayloadForAudit(payload),
        observed_at: new Date().toISOString(),
      };

      const rawResult = await reportRawMessage(rawMessage);
      if (!rawResult.ok) {
        const reason = `audit-transport-failed:${compactError(rawResult.error)}`;
        markRed(reason);
        recover(reason);
        return;
      }

      if (deferSuppressedFreshMatch) {
        queueSuppressedMatchRecheck(bubble, options, source, greenRecheckCount);
        console.log(`${LOG_PREFIX} match deferred for green recheck`, {
          identity: mid,
          audit_identity: auditIdentity,
          audit_source: auditSource,
          matched_keyword: matchedKeyword,
          recheck_count: greenRecheckCount + 1,
          live_alerts_armed: liveAlertsArmed,
          monitor_status: monitorStatus,
          message_time: payload.message_time || null,
          observed_at: new Date().toISOString(),
        });
        return;
      }

      audited.add(mid);
      auditedStateByMid.set(mid, {
        text_hash: textHash,
        matched_keyword: matchedKeyword || null,
        revision: messageRevision,
      });
      seen.add(mid);
      persistSeen();

      if (matchedKeyword) {
        if (!shouldAlertForMatch) {
          console.log(`${LOG_PREFIX} match suppressed`, {
            identity: mid,
            audit_identity: auditIdentity,
            identity_mode: "data-mid",
            audit_source: auditSource,
            alert_policy: rawMessage.alert_policy,
            matched_keyword: matchedKeyword,
            previous_matched_keyword: previousAudit?.matched_keyword || null,
            is_edit: textChanged,
            live_alerts_armed: liveAlertsArmed,
            monitor_status: monitorStatus,
            text_hash: textHash,
            text_length: String(text || "").length,
            payload: safePayloadDiagnostics(payload),
            observed_at: new Date().toISOString(),
          });
          return;
        }
        const payloadWithPreview = await attachMediaPreview(payload, bubble);
        const matchResult = await onMatch({
          mid,
          auditIdentity,
          messageRevision,
          isEdit: textChanged,
          deliveryContext,
          text,
          matchedKeyword,
          payload: payloadWithPreview,
        });
        if (!matchResult?.ok) {
          recover(`expected-match-failed:${compactError(matchResult?.error)}`);
        } else {
          alertedMids.add(mid);
        }
      }
    } finally {
      pendingAudit.delete(mid);
      const rerun = rerunAfterPending.get(mid);
      if (rerun) {
        rerunAfterPending.delete(mid);
        setTimeout(() => queueProcessBubble(rerun.bubble, rerun.options), 0);
      }
    }
  }

  function queueProcessBubble(bubble, options) {
    if (bubbleProcessQueue.length >= BUBBLE_PROCESS_QUEUE_LIMIT) {
      const dropped = bubbleProcessQueue.shift();
      noteScannerDrop("queue-cap", dropped?.options);
    }
    bubbleProcessQueue.push({ bubble, options });
    if (!bubbleProcessQueueActive) {
      setTimeout(drainBubbleProcessQueue, 0);
    }
  }

  async function drainBubbleProcessQueue() {
    if (bubbleProcessQueueActive) return;
    bubbleProcessQueueActive = true;
    let processedInBatch = 0;
    try {
      while (bubbleProcessQueue.length) {
        const { bubble, options } = bubbleProcessQueue.shift();
        try {
          await processBubble(bubble, options);
        } catch (error) {
          const reason = `process-bubble-failed:${compactError(error)}`;
          console.warn(`${LOG_PREFIX} process_bubble_failed`, error);
          markRed(reason);
          recover(reason);
        }
        processedInBatch += 1;
        if (processedInBatch >= BUBBLE_PROCESS_BATCH_SIZE && bubbleProcessQueue.length) {
          processedInBatch = 0;
          await sleep(BUBBLE_PROCESS_YIELD_MS);
        }
      }
    } finally {
      bubbleProcessQueueActive = false;
      if (bubbleProcessQueue.length) setTimeout(drainBubbleProcessQueue, 0);
    }
  }

  function noteScannerDrop(reason, options = {}) {
    droppedDueToCapCount += 1;
    if (options?.allowAlerts === false || !isTrustedForAlerts()) return;
    markRed(`scanner-overflow:${reason}`);
  }

  function baselineExistingBubble(bubble) {
    const mid = bubble.dataset?.mid;
    if (!mid) return false;
    noteReaderContainerSeen(bubble);
    const payload = extractMessagePayload(bubble);
    const text = payload.clean_text || payload.raw_text || extractText(bubble) || "";
    if (text) noteReaderReadable(bubble, text);
    const matchedKeyword = text ? findMatchedKeyword(text) : null;
    noteReaderMatchSeen(text ? auditIdentityFor(mid, text) : null, matchedKeyword);
    seen.add(mid);
    audited.add(mid);
    auditedStateByMid.set(mid, {
      text_hash: auditTextHash(text),
      matched_keyword: matchedKeyword || null,
      revision: 1,
    });
    return true;
  }

  function closestBubbleForNode(node) {
    if (node instanceof HTMLElement) {
      return node.matches?.(BUBBLE_SELECTOR) ? node : node.closest?.(BUBBLE_SELECTOR);
    }
    return node?.parentElement?.closest?.(BUBBLE_SELECTOR) || null;
  }

  function collectBubblesFromNode(node, output) {
    const containingBubble = closestBubbleForNode(node);
    if (containingBubble) {
      output.add(containingBubble);
      return;
    }
    const bubbles = node.querySelectorAll?.(BUBBLE_SELECTOR);
    if (bubbles) {
      for (const bubble of bubbles) output.add(bubble);
    }
  }

  function snapshotExisting(container, reason) {
    let added = 0;
    const allBubbles = Array.from(container.querySelectorAll(BUBBLE_SELECTOR));
    const bubbles = lookbackMs > 0
      ? allBubbles.slice(-SNAPSHOT_LOOKBACK_PROCESS_LIMIT).reverse()
      : allBubbles.slice(-SNAPSHOT_BASELINE_SEEN_LIMIT);

    for (const bubble of bubbles) {
      const mid = bubble.dataset?.mid;
      if (mid) {
        if (lookbackMs <= 0) {
          if (baselineExistingBubble(bubble)) added += 1;
          continue;
        }
        queueProcessBubble(bubble, {
          source: `lookback:${reason}`,
          allowAlerts: true,
          forceAudit: true,
        });
        added += 1;
      }
    }
    console.log(
      `${LOG_PREFIX} snapshot complete reason=${reason}, added=${added}, total=${allBubbles.length}, ` +
      `seen=${seen.size}, lookback=${lookbackLabel()}`
    );
    persistSeen();
  }

  function handleMutations(muts) {
    const now = Date.now();
    const previousActivityAt = lastMutationAt || lastAttachAt || now;
    const bubbles = new Set();
    lastDomMutationAt = now;

    for (const m of muts) {
      if (DEBUG && m.addedNodes.length > 0) {
        for (const node of m.addedNodes) {
          if (node instanceof HTMLElement) {
            const cls = (node.className || "").toString().slice(0, 80);
            const mid = node.dataset?.mid || node.querySelector?.("[data-mid]")?.dataset?.mid;
            console.log(`${LOG_PREFIX} [debug] mutation added <${node.tagName.toLowerCase()} class="${cls}"> data-mid=${mid || "(none)"}`);
          }
        }
      }
      for (const node of m.addedNodes) collectBubblesFromNode(node, bubbles);
      if (m.type === "characterData") collectBubblesFromNode(m.target, bubbles);
    }

    if (!bubbles.size) return;

    lastMutationAt = now;
    const idleMs = Math.max(0, now - previousActivityAt);
    const isWakeBurst = Boolean(
      liveAlertsArmed &&
      idleMs >= WAKE_BURST_IDLE_MS &&
      bubbles.size >= WAKE_BURST_MIN_BUBBLES
    );
    const burstSource = `wake-burst:${bubbles.size}:idle-${Math.round(idleMs / 1000)}s`;

    if (isWakeBurst) {
      console.log(`${LOG_PREFIX} wake burst baselined`, {
        bubbles: bubbles.size,
        idle_ms: idleMs,
      });
      beginArmingGrace(burstSource);
    }

    let queued = 0;
    for (const bubble of bubbles) {
      if (queued >= MUTATION_BUBBLE_LIMIT) {
        noteScannerDrop("mutation-cap", isWakeBurst ? { allowAlerts: false } : undefined);
        continue;
      }
      queueProcessBubble(
        bubble,
        isWakeBurst
          ? { source: burstSource, allowAlerts: false, forceAudit: true }
          : undefined
      );
      queued += 1;
    }
  }

  function attachObserver(container, reason) {
    observer?.disconnect();
    observedContainer = container;
    lastAttachAt = Date.now();
    console.log(`${LOG_PREFIX} container attached reason=${reason}`, container);
    nudgeToBottom(container, `attach:${reason}`);
    bindScrollIntent(container);
    snapshotExisting(container, reason);
    beginArmingGrace(reason);

    observer = new MutationObserver(handleMutations);
    observer.observe(container, { childList: true, characterData: true, subtree: true });
    console.log(`${LOG_PREFIX} observer attached reason=${reason}`);
  }

  function beginArmingGrace(reason) {
    liveAlertsArmed = false;
    clearArmingTimer();
    setMonitorStatus("yellow", reason);
    console.log(
      `${LOG_PREFIX} YELLOW unarmed reason=${reason} ` +
      `grace_ms=${ARMING_GRACE_MS} note="startup/recovery DOM hydration is untrusted"`
    );
    armTimer = setTimeout(() => {
      armTimer = null;
      const live = getLiveContainer();
      const connected = observedContainer ? document.contains(observedContainer) : false;
      const sameAsLive = live === observedContainer;

      if (!live || !connected || !sameAsLive) {
        liveAlertsArmed = false;
        const blockReason = !live
          ? "arming-blocked:no-live-container"
          : `arming-blocked:stale-container connected=${connected} sameAsLive=${sameAsLive}`;
        setMonitorStatus("yellow", blockReason);
        console.warn(`${LOG_PREFIX} YELLOW arming_blocked reason=${blockReason}`);
        recover(blockReason);
        return;
      }

      if (live) nudgeToBottomThrottled(live, `arm:${reason}`);
      if (manualScrollPauseActive()) {
        liveAlertsArmed = false;
        setMonitorStatus("yellow", "manual-history-scroll");
        reportMonitor("arm:manual-history-scroll");
        return;
      }
      liveAlertsArmed = true;
      setMonitorStatus("green", reason);
      console.log(`${LOG_PREFIX} GREEN armed live_alerts=true reason=${reason}`);
    }, ARMING_GRACE_MS);
  }

  function findScrollableAncestor(el) {
    for (let cur = el; cur && cur !== document.body; cur = cur.parentElement) {
      const style = window.getComputedStyle(cur);
      const mayScroll = /(auto|scroll|overlay)/.test(style.overflowY);
      if ((mayScroll || cur.scrollHeight > cur.clientHeight + 8) && cur.scrollHeight > cur.clientHeight) {
        return cur;
      }
    }
    return document.scrollingElement || document.documentElement;
  }

  function getScrollSnapshot(container) {
    if (!container) {
      return {
        near_bottom: false,
        bottom_gap_px: Infinity,
        scroll_top: null,
        scroll_height: null,
        client_height: null,
      };
    }

    const scroller = findScrollableAncestor(container);
    if (!scroller) {
      return {
        near_bottom: false,
        bottom_gap_px: Infinity,
        scroll_top: null,
        scroll_height: null,
        client_height: null,
      };
    }

    const scrollTop = scroller.scrollTop || 0;
    const scrollHeight = scroller.scrollHeight || 0;
    const clientHeight = scroller.clientHeight || 0;
    const bottomGap = Math.max(0, scrollHeight - clientHeight - scrollTop);

    return {
      near_bottom: bottomGap <= LIVE_BOTTOM_THRESHOLD_PX,
      bottom_gap_px: bottomGap,
      scroll_top: scrollTop,
      scroll_height: scrollHeight,
      client_height: clientHeight,
    };
  }

  function tailRecentlyNudged() {
    return Boolean(lastTailNudgeWorked && Date.now() - lastTailNudgeAt <= LIVE_TAIL_NUDGE_TRUST_MS);
  }

  function manualScrollPauseRemainingMs(now = Date.now()) {
    return Math.max(0, manualScrollPauseUntil - now);
  }

  function manualScrollPauseActive(now = Date.now()) {
    return manualScrollPauseRemainingMs(now) > 0;
  }

  function clearManualScrollPause(reason) {
    if (!manualScrollPauseUntil) return;
    manualScrollPauseUntil = 0;
    console.log(`${LOG_PREFIX} manual scroll pause cleared reason=${reason}`);
  }

  function noteManualHistoryScroll(reason, event) {
    if (!activated || event?.isTrusted === false) return;

    setTimeout(() => {
      if (!activated) return;
      const live = getLiveContainer();
      const scroll = getScrollSnapshot(live || observedContainer);
      if (scroll.near_bottom) {
        clearManualScrollPause("returned-to-live-tail");
        return;
      }

      const now = Date.now();
      manualScrollPauseUntil = now + MANUAL_SCROLL_PAUSE_MS;
      liveAlertsArmed = false;
      setMonitorStatus("yellow", "manual-history-scroll");

      if (now - lastManualScrollReportAt >= MANUAL_SCROLL_REPORT_COOLDOWN_MS) {
        lastManualScrollReportAt = now;
        reportMonitor(reason);
        console.log(`${LOG_PREFIX} manual history scroll pause reason=${reason} pause_ms=${MANUAL_SCROLL_PAUSE_MS}`);
      }
    }, 0);
  }

  function bindScrollIntent(container) {
    if (scrollIntentCleanup) scrollIntentCleanup();

    const scroller = findScrollableAncestor(container);
    if (!scroller) {
      scrollIntentCleanup = null;
      return;
    }

    const onWheel = (event) => noteManualHistoryScroll("manual-scroll:wheel", event);
    const onTouchMove = (event) => noteManualHistoryScroll("manual-scroll:touch", event);
    const onKeyDown = (event) => {
      const keys = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);
      if (keys.has(event.key)) noteManualHistoryScroll(`manual-scroll:key:${event.key}`, event);
    };

    scroller.addEventListener("wheel", onWheel, { passive: true });
    scroller.addEventListener("touchmove", onTouchMove, { passive: true });
    window.addEventListener("keydown", onKeyDown, true);

    scrollIntentCleanup = () => {
      scroller.removeEventListener("wheel", onWheel);
      scroller.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("keydown", onKeyDown, true);
      scrollIntentCleanup = null;
    };
  }

  function shouldAutoNudge(reason) {
    if (!manualScrollPauseActive()) return true;
    return !/heartbeat|tail-keepalive|freeze-watchdog|arm:/.test(reason || "");
  }

  function nudgeToBottom(container, reason) {
    const scroller = findScrollableAncestor(container);
    if (!scroller) {
      lastTailNudgeWorked = false;
      console.warn(`${LOG_PREFIX} recovery nudge skipped; no scroll container found reason=${reason}`);
      return false;
    }

    const before = scroller.scrollTop;
    scroller.scrollTop = scroller.scrollHeight;
    scroller.dispatchEvent(new Event("scroll", { bubbles: true }));

    console.log(
      `${LOG_PREFIX} recovery nudge reason=${reason} ` +
      `scrollTop=${Math.round(before)}->${Math.round(scroller.scrollTop)} ` +
      `scrollHeight=${Math.round(scroller.scrollHeight)}`
    );
    lastTailNudgeAt = Date.now();
    lastTailNudgeWorked = true;
    return true;
  }

  function nudgeToBottomThrottled(container, reason) {
    const now = Date.now();
    if (!shouldAutoNudge(reason)) return false;
    if (now - lastTailNudgeAt < LIVE_TAIL_NUDGE_COOLDOWN_MS) return false;
    return nudgeToBottom(container, reason);
  }

  function markRed(reason) {
    if (!redSince) redSince = Date.now();
    setMonitorStatus("red", reason);
    console.warn(`${LOG_PREFIX} RED monitor_untrusted reason=${reason}`);
  }

  async function recover(reason) {
    if (recoveryInProgress) return;
    if (!isMonitorHashCurrent()) {
      pauseWrongChat(`recovery:${reason}`);
      return;
    }

    recoveryInProgress = true;
    recoveryCount += 1;
    markRed(reason);

    try {
      syncStorageKey();
      const live = await waitForContainer();
      nudgeToBottom(live, "before-reattach");
      attachObserver(live, `recovery:${reason}`);
      nudgeToBottom(live, "after-reattach");

      await sleep(RECOVERY_VERIFY_DELAY_MS);
      const currentLive = getLiveContainer();
      const recovered = Boolean(
        observedContainer &&
        document.contains(observedContainer) &&
        currentLive === observedContainer
      );

      if (recovered) {
        const redMs = redSince ? Date.now() - redSince : 0;
        redSince = null;
        console.log(
          `${LOG_PREFIX} GREEN recovered recovery_count=${recoveryCount} ` +
          `red_ms=${redMs} note="messages during red gap are untrusted"`
        );
      } else {
        setMonitorStatus("red", "recovery_failed");
        console.error(
          `${LOG_PREFIX} recovery_failed next_option=refresh_window ` +
          `recovery_count=${recoveryCount}`
        );
      }
    } finally {
      recoveryInProgress = false;
    }
  }

  function heartbeat() {
    if (!activated) return;
    if (!isMonitorHashCurrent()) {
      pauseWrongChat("heartbeat");
      return;
    }
    if (monitorPaused) {
      monitorPaused = false;
      pausedHash = null;
      recover("returned-to-locked-chat");
      return;
    }

    const live = getLiveContainer();
    const connected = observedContainer ? document.contains(observedContainer) : false;
    const sameNode = live === observedContainer;

    if (DEBUG) {
      const bubbleCount = observedContainer
        ? observedContainer.querySelectorAll(BUBBLE_SELECTOR).length
        : -1;
      const liveBubbleCount = live ? live.querySelectorAll(BUBBLE_SELECTOR).length : -1;
      console.log(
        `${LOG_PREFIX} [debug] heartbeat connected=${connected} sameAsLive=${sameNode} ` +
        `our_container_bubbles=${bubbleCount} live_container_bubbles=${liveBubbleCount}`
      );
    }

    if (!live) {
      markRed("no-live-container");
      return;
    }
    if (!connected || !sameNode) {
      recover(`stale-container connected=${connected} sameAsLive=${sameNode}`);
      reportMonitor("heartbeat");
      return;
    }

    const readerHealth = readerHealthSnapshot({
      live,
      connected,
      sameAsLive: sameNode,
      inspectDom: true,
    });
    const readerStatusReason = readerHealthStatusReason(readerHealth);
    if (readerStatusReason) {
      markRed(readerStatusReason);
      reportMonitor("heartbeat:reader-health");
      return;
    }

    const scroll = getScrollSnapshot(live);
    if (scroll.near_bottom) clearManualScrollPause("heartbeat-live-tail");
    if (manualScrollPauseActive()) {
      liveAlertsArmed = false;
      setMonitorStatus("yellow", "manual-history-scroll");
      reportMonitor("heartbeat:manual-history-scroll");
      return;
    }

    if (!scroll.near_bottom && !tailRecentlyNudged()) {
      nudgeToBottomThrottled(live, "heartbeat:not-at-live-tail");
      reportMonitor("heartbeat");
      return;
    }

    if (!liveAlertsArmed) {
      if (!armTimer) beginArmingGrace("live-tail-ready");
      reportMonitor("heartbeat");
      return;
    }

    setMonitorStatus("green", "heartbeat");
    reportMonitor("heartbeat");
  }

  function liveTailKeepalive() {
    if (!activated) return;
    if (!isMonitorHashCurrent() || monitorPaused) return;
    const live = getLiveContainer();
    const connected = observedContainer ? document.contains(observedContainer) : false;
    if (!live || !connected || live !== observedContainer) return;

    const scroll = getScrollSnapshot(live);
    if (scroll.near_bottom) {
      clearManualScrollPause("keepalive-live-tail");
      return;
    }
    if (manualScrollPauseActive()) return;

    if (!tailRecentlyNudged()) {
      nudgeToBottomThrottled(live, "tail-keepalive:not-at-live-tail");
      reportMonitor("tail-keepalive");
    }
  }

  function oldestPendingAuditAgeMs(now = Date.now()) {
    let oldest = null;
    for (const startedAt of pendingAudit.values()) {
      if (!oldest || startedAt < oldest) oldest = startedAt;
    }
    return oldest ? now - oldest : 0;
  }

  function freezeWatchdog() {
    if (!activated) return;
    if (!isMonitorHashCurrent() || monitorPaused || recoveryInProgress) return;
    const live = getLiveContainer();
    const connected = observedContainer ? document.contains(observedContainer) : false;
    const sameNode = live === observedContainer;

    if (!live) {
      recover("freeze-watchdog:no-live-container");
      return;
    }
    if (!connected || !sameNode) {
      recover(`freeze-watchdog:stale-container connected=${connected} sameAsLive=${sameNode}`);
      return;
    }

    const now = Date.now();
    const pendingAge = oldestPendingAuditAgeMs(now);
    if (pendingAge > PENDING_AUDIT_RECOVER_AFTER_MS) {
      recover(`freeze-watchdog:pending-audit-stuck age=${Math.round(pendingAge / 1000)}s`);
      return;
    }

    const lastActivityAt = lastMutationAt || lastAttachAt || 0;
    const inactiveMs = lastActivityAt ? now - lastActivityAt : 0;
    if (inactiveMs > FREEZE_RECOVER_AFTER_MS && now - lastFreezeRecoveryAt > FREEZE_RECOVER_AFTER_MS) {
      lastFreezeRecoveryAt = now;
      reportMonitor(`freeze-watchdog:no-dom-activity ${Math.round(inactiveMs / 1000)}s`);
      return;
    }

    if (inactiveMs > FREEZE_NUDGE_AFTER_MS) {
      if (manualScrollPauseActive()) {
        reportMonitor("freeze-watchdog:manual-history-scroll");
        return;
      }
      nudgeToBottomThrottled(live, `freeze-watchdog:nudge no-dom-activity=${Math.round(inactiveMs / 1000)}s`);
      reportMonitor("freeze-watchdog");
    }
  }

  async function onMatch({ mid, auditIdentity, messageRevision, isEdit, deliveryContext, text, matchedKeyword, payload }) {
    lastMatchAt = Date.now();
    const match = {
      page_instance_id: PAGE_INSTANCE_ID,
      monitor_hash: monitorHash,
      current_hash: getCurrentHash(),
      identity: mid,
      audit_identity: auditIdentity || auditIdentityFor(mid, text),
      identity_mode: "data-mid",
      is_edit: Boolean(isEdit),
      message_revision: messageRevision || 1,
      ...(deliveryContext || { delivery_mode: "live" }),
      matched_keyword: matchedKeyword,
      text,
      clean_text: payload?.clean_text || text,
      raw_text: payload?.raw_text || text,
      payload,
      observed_at: new Date().toISOString(),
    };
    console.log(MATCH_PREFIX, {
      page_instance_id: match.page_instance_id,
      monitor_hash: match.monitor_hash,
      current_hash: match.current_hash,
      identity: match.identity,
      audit_identity: match.audit_identity,
      identity_mode: match.identity_mode,
      is_edit: match.is_edit,
      message_revision: match.message_revision,
      delivery_mode: match.delivery_mode,
      delivery_source: match.delivery_source,
      matched_keyword: match.matched_keyword,
      text_hash: auditTextHash(text || ""),
      text_length: String(text || "").length,
      payload: safePayloadDiagnostics(payload),
      observed_at: match.observed_at,
    });
    const result = await reportMatch(match);
    if (result.ok) noteReaderMatchSent(match.audit_identity);
    if (!result.ok) {
      const reason = `match-transport-failed:${compactError(result.error)}`;
      markRed(reason);
      recover(reason);
    }
    reportMonitor("match");
    return result;
  }

  function startIntervalsOnce() {
    if (intervalsStarted) return;
    intervalsStarted = true;
    heartbeatTimer = setInterval(heartbeat, HEARTBEAT_INTERVAL_MS);
    tailKeepaliveTimer = setInterval(liveTailKeepalive, LIVE_TAIL_KEEPALIVE_INTERVAL_MS);
    freezeWatchdogTimer = setInterval(freezeWatchdog, FREEZE_WATCHDOG_INTERVAL_MS);
    persistSeenTimer = setInterval(persistSeen, PERSIST_INTERVAL_MS);
  }

  function stopIntervals() {
    for (const timer of [heartbeatTimer, tailKeepaliveTimer, freezeWatchdogTimer, persistSeenTimer]) {
      if (timer) clearInterval(timer);
    }
    heartbeatTimer = null;
    tailKeepaliveTimer = null;
    freezeWatchdogTimer = null;
    persistSeenTimer = null;
    intervalsStarted = false;
  }

  async function activateMonitor(reason = "manual-activate", options = {}) {
    activationId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    activatedAt = Date.now();
    lookbackMs = normalizeLookbackMs(options.lookback_ms);
    resetBackfillCounters();
    resetReaderHealthState();
    manualScrollPauseUntil = 0;
    lastManualScrollReportAt = 0;
    activated = true;
    monitorPaused = false;
    pausedHash = null;
    redSince = null;
    liveAlertsArmed = false;
    clearArmingTimer();
    observer?.disconnect();
    observer = null;
    observedContainer = null;

    const container = await waitForContainer(ACTIVATION_CONTAINER_TIMEOUT_MS);
    lockMonitor(reason);
    reportMonitor("activated");
    attachObserver(container, reason);
    startIntervalsOnce();
    reportMonitor("heartbeat");
    return getMonitorSnapshot("activated");
  }

  function updateLookback(message = {}) {
    lookbackMs = normalizeLookbackMs(message.lookback_ms);
    reportMonitor("lookback-updated");
    return getMonitorSnapshot("lookback-updated");
  }

  function deactivateMonitor(reason = "manual-deactivate") {
    activated = false;
    monitorPaused = false;
    pausedHash = null;
    liveAlertsArmed = false;
    recoveryInProgress = false;
    redSince = null;
    activatedAt = null;
    monitorStatus = "stopped";
    monitorStatusReason = reason;
    resetReaderHealthState();
    clearArmingTimer();
    observer?.disconnect();
    observer = null;
    observedContainer = null;
    resetAuditState(reason);
    stopIntervals();
    persistSeen();
    console.log(`${LOG_PREFIX} deactivated reason=${reason}`, {
      page_instance_id: PAGE_INSTANCE_ID,
      monitor_hash: monitorHash,
    });
    return {
      page_instance_id: PAGE_INSTANCE_ID,
      activation_id: activationId,
      activated_at: null,
      monitor_hash: monitorHash,
      current_hash: getCurrentHash(),
      group_title: getGroupTitle(),
      monitor_version: MONITOR_VERSION,
      status: monitorStatus,
      status_reason: monitorStatusReason,
    };
  }

  window.__GROUPALERT_TELEGRAM_MONITOR_CONTENT_SCRIPT__.deactivate = deactivateMonitor;

  function watchActivationMessages() {
    try {
      chrome.runtime?.onMessage?.addListener((message, _sender, sendResponse) => {
        if (message?.type === "groupalert_telegram_monitor_deactivate") {
          sendResponse({ ok: true, snapshot: deactivateMonitor("manual-deactivate") });
          return true;
        }

        if (message?.type === "groupalert_telegram_monitor_set_lookback") {
          sendResponse({ ok: true, snapshot: updateLookback(message) });
          return true;
        }

        if (message?.type === "groupalert_telegram_monitor_snapshot") {
          sendResponse({ ok: true, snapshot: getMonitorSnapshot("snapshot") });
          return true;
        }

        if (message?.type !== "groupalert_telegram_monitor_activate") return false;

        if (!isTelegramKPath()) {
          sendResponse({
            ok: false,
            error: "telegram_k_required",
            current_hash: getCurrentHash(),
            group_title: getGroupTitle(),
          });
          return true;
        }

        activateMonitor("manual-activate", message)
          .then((snapshot) => sendResponse({ ok: true, snapshot }))
          .catch((error) => sendResponse({
            ok: false,
            error: compactError(error),
            current_hash: getCurrentHash(),
            group_title: getGroupTitle(),
          }));

        return true;
      });
    } catch (error) {
      console.warn(`${LOG_PREFIX} activation listener unavailable`, compactError(error));
    }
  }

  async function main() {
    settings = await readSettings();
    watchSettings();
    await readKeywordConfig();
    watchKeywordConfig();
    watchActivationMessages();
    console.log(`${LOG_PREFIX} starting ${MONITOR_VERSION}, saved_keywords=%o, page_instance_id=%o, current_hash=%o`, activeKeywordList(), PAGE_INSTANCE_ID, getCurrentHash());
    console.log(`${LOG_PREFIX} settings`, settings);
    console.log(`${LOG_PREFIX} waiting for popup activation`);
    requestAutoReattach().catch((error) => {
      console.warn(`${LOG_PREFIX} auto reattach check failed`, compactError(error));
    });

    window.addEventListener("hashchange", () => {
      if (!activated) return;
      if (isMonitorHashCurrent()) {
        recover("hashchange-returned-to-locked-chat");
      } else {
        pauseWrongChat("hashchange");
      }
    });
  }

  main().catch((err) => console.error(`${LOG_PREFIX} fatal`, err));
}());
