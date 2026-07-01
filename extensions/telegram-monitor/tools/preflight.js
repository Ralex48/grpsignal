#!/usr/bin/env node

/*
 * grpsignal offline preflight.
 *
 * Runs the cheap checks that are useful before a nightly verdict or before
 * reloading a new local build. Default checks do not start a server or touch
 * the live relay. Use --with-relay to add the isolated pairing smoke test on a
 * temporary localhost port.
 */

const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const zlib = require("zlib");

const REPO_ROOT = path.join(__dirname, "..", "..", "..");
const TELEGRAM_EXTENSION_DIR = path.join(REPO_ROOT, "extensions", "telegram-monitor");

const SYNTAX_FILES = [
  "extensions/telegram-monitor/browser-compat.js",
  "extensions/telegram-monitor/background.js",
  "extensions/telegram-monitor/content-script.js",
  "extensions/telegram-monitor/keyword-filter-config.js",
  "extensions/telegram-monitor/popup.js",
  "extensions/telegram-monitor/tools/load-sim.js",
  "extensions/telegram-monitor/tools/report-doctor.js",
  "extensions/telegram-monitor/tools/report-doctor-selftest.js",
  "extensions/telegram-monitor/tools/preflight.js",
  "relay/server.js",
  "relay/tools/pairing-smoke-test.js",
  "tools/extension-packager.js",
  "tools/package-chrome-web-store.js",
  "tools/package-edge-add-ons.js",
  "tools/package-firefox-add-ons.js",
];

function usage() {
  return [
    "Usage:",
    "  node extensions/telegram-monitor/tools/preflight.js [options]",
    "",
    "Options:",
    "  --with-relay     also run relay/tools/pairing-smoke-test.js",
    "  --skip-report    skip checking the newest exported report",
    "  --help",
    "",
    "Default checks:",
    "  syntax checks for Telegram monitor/relay JS",
    "  report-doctor self-test",
    "  newest exported report via report-doctor",
  ].join("\n");
}

function parseArgs(argv) {
  const options = {
    withRelay: false,
    skipReport: false,
  };

  for (let index = 2; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      console.log(usage());
      process.exit(0);
    }
    if (arg === "--with-relay") {
      options.withRelay = true;
      continue;
    }
    if (arg === "--skip-report") {
      options.skipReport = true;
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }

  return options;
}

function indent(text) {
  return String(text || "")
    .trimEnd()
    .split("\n")
    .filter((line) => line.length)
    .map((line) => `    ${line}`)
    .join("\n");
}

function commandText(args) {
  return args.join(" ");
}

function runCheck(label, args, options = {}) {
  process.stdout.write(`- ${label}... `);
  const result = spawnSync(process.execPath, args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });

  if (result.status === 0) {
    console.log("PASS");
    if (options.showStdoutOnPass && result.stdout.trim()) {
      console.log(indent(result.stdout));
    }
    return { ok: true, label, args, result };
  }

  console.log("FAIL");
  console.log(`    command: ${commandText(["node", ...args])}`);
  if (result.stdout.trim()) {
    console.log("    stdout:");
    console.log(indent(result.stdout));
  }
  if (result.stderr.trim()) {
    console.log("    stderr:");
    console.log(indent(result.stderr));
  }
  return { ok: false, label, args, result };
}

function runStaticCheck(label, check) {
  process.stdout.write(`- ${label}... `);
  try {
    check();
    console.log("PASS");
    return { ok: true, label, args: [], result: null };
  } catch (error) {
    console.log("FAIL");
    console.log(`    ${error.message || error}`);
    return { ok: false, label, args: [], result: null };
  }
}

function parseRgbaPng(buffer) {
  if (!buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    throw new Error("icon is not a PNG file.");
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    offset += 4;
    const type = buffer.subarray(offset, offset + 4).toString("ascii");
    offset += 4;
    const data = buffer.subarray(offset, offset + length);
    offset += length + 4;
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
  }
  if (width !== 128 || height !== 128 || bitDepth !== 8 || colorType !== 6) {
    throw new Error(`icon must be a 128x128 RGBA PNG, got ${width}x${height} ${bitDepth}/${colorType}.`);
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const rgba = Buffer.alloc(height * stride);
  let rawOffset = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[rawOffset];
    rawOffset += 1;
    const row = raw.subarray(rawOffset, rawOffset + stride);
    rawOffset += stride;
    const previous = y ? rgba.subarray((y - 1) * stride, y * stride) : null;
    const target = rgba.subarray(y * stride, (y + 1) * stride);
    for (let index = 0; index < stride; index += 1) {
      const left = index >= 4 ? target[index - 4] : 0;
      const up = previous ? previous[index] : 0;
      const upLeft = previous && index >= 4 ? previous[index - 4] : 0;
      if (filter === 0) target[index] = row[index];
      else if (filter === 1) target[index] = (row[index] + left) & 255;
      else if (filter === 2) target[index] = (row[index] + up) & 255;
      else if (filter === 3) target[index] = (row[index] + Math.floor((left + up) / 2)) & 255;
      else if (filter === 4) {
        const estimate = left + up - upLeft;
        const leftDistance = Math.abs(estimate - left);
        const upDistance = Math.abs(estimate - up);
        const upLeftDistance = Math.abs(estimate - upLeft);
        const predictor = leftDistance <= upDistance && leftDistance <= upLeftDistance
          ? left
          : upDistance <= upLeftDistance ? up : upLeft;
        target[index] = (row[index] + predictor) & 255;
      } else {
        throw new Error(`unsupported PNG filter ${filter}.`);
      }
    }
  }
  return { width, height, rgba };
}

function signalGreenPixelBoundingBox(buffer) {
  const { width, height, rgba } = parseRgbaPng(buffer);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;
  let count = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4;
      const red = rgba[index];
      const green = rgba[index + 1];
      const blue = rgba[index + 2];
      const alpha = rgba[index + 3];
      if (alpha > 0 && green > 150 && red > 35 && red < 110 && blue > 70 && blue < 170) {
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
        count += 1;
      }
    }
  }
  if (!count) throw new Error("icon has no grpsignal green mark pixels.");
  return {
    centerX: (minX + maxX) / 2,
    centerY: (minY + maxY) / 2,
  };
}

function assertCenteredSignalIcon(buffer, label) {
  const box = signalGreenPixelBoundingBox(buffer);
  const offsetX = Math.abs(box.centerX - 63.5);
  const offsetY = Math.abs(box.centerY - 63.5);
  if (offsetX > 1 || offsetY > 1) {
    throw new Error(`${label} grpsignal mark is off-center: offset ${offsetX.toFixed(1)}, ${offsetY.toFixed(1)}.`);
  }
}

function assertManifestIconSet(manifest, extensionDir, prefix) {
  for (const size of ["16", "32", "48", "128"]) {
    const expectedPath = `icons/${prefix}-signal-${size}.png`;
    if (manifest.icons?.[size] !== expectedPath) {
      throw new Error(`${manifest.name} manifest icon ${size} must be ${expectedPath}.`);
    }
    if (manifest.action?.default_icon?.[size] !== expectedPath) {
      throw new Error(`${manifest.name} action icon ${size} must be ${expectedPath}.`);
    }
    if (!fs.existsSync(path.join(extensionDir, expectedPath))) {
      throw new Error(`${manifest.name} icon ${expectedPath} is missing.`);
    }
  }
}

function resolveManifestI18nValue(manifest, extensionDir, value) {
  const messageMatch = typeof value === "string" && value.match(/^__MSG_([A-Za-z0-9_@]+)__$/);
  if (!messageMatch) return value;
  if (!manifest.default_locale) {
    throw new Error(`${manifest.name} manifest uses localized fields but has no default_locale.`);
  }
  const messagesPath = path.join(extensionDir, "_locales", manifest.default_locale, "messages.json");
  if (!fs.existsSync(messagesPath)) {
    throw new Error(`${manifest.name} manifest default locale messages are missing: ${messagesPath}.`);
  }
  const messages = JSON.parse(fs.readFileSync(messagesPath, "utf8"));
  const message = messages[messageMatch[1]]?.message;
  if (!message) {
    throw new Error(`${manifest.name} manifest references missing i18n message ${messageMatch[1]}.`);
  }
  return message;
}

function assertExtensionChannelBranding() {
  const telegramManifest = JSON.parse(fs.readFileSync(path.join(TELEGRAM_EXTENSION_DIR, "manifest.json"), "utf8"));
  const telegramBackground = fs.readFileSync(path.join(TELEGRAM_EXTENSION_DIR, "background.js"), "utf8");
  const telegramContent = fs.readFileSync(path.join(TELEGRAM_EXTENSION_DIR, "content-script.js"), "utf8");
  const telegramPopup = fs.readFileSync(path.join(TELEGRAM_EXTENSION_DIR, "popup.js"), "utf8");
  const telegramKeywordConfig = fs.readFileSync(path.join(TELEGRAM_EXTENSION_DIR, "keyword-filter-config.js"), "utf8");
  const telegramHtml = fs.readFileSync(path.join(TELEGRAM_EXTENSION_DIR, "popup.html"), "utf8");
  const telegramCss = fs.readFileSync(path.join(TELEGRAM_EXTENSION_DIR, "popup.css"), "utf8");
  const telegramIcon = fs.readFileSync(path.join(TELEGRAM_EXTENSION_DIR, "icons", "telegram-signal-128.png"));
  const helperServer = fs.readFileSync(path.join(REPO_ROOT, "apps/workspace-helper/src-tauri/src/server.rs"), "utf8");
  const helperSettings = fs.readFileSync(path.join(REPO_ROOT, "apps/workspace-helper/src/sections/Settings.tsx"), "utf8");
  const telegramManifestName = resolveManifestI18nValue(telegramManifest, TELEGRAM_EXTENSION_DIR, telegramManifest.name);
  if (telegramManifestName !== "grpsignal Telegram Monitor") {
    throw new Error("Telegram manifest name must clearly identify Telegram monitoring.");
  }
  const popupExpectedVersion = telegramPopup.match(/EXPECTED_MONITOR_VERSION = "([^"]+)"/)?.[1];
  const contentMonitorVersion = telegramContent.match(/MONITOR_VERSION = "([^"]+)"/)?.[1];
  if (!popupExpectedVersion || popupExpectedVersion !== contentMonitorVersion) {
    throw new Error("Telegram popup expected monitor version must match the content script version.");
  }
  if (telegramContent.includes("content script already loaded") ||
    !telegramContent.includes('existingScript?.deactivate) existingScript.deactivate("script-replaced")')) {
    throw new Error("Telegram content script must replace stale same-version page hooks after extension reloads.");
  }
  if (!telegramPopup.includes("monitor.monitor_version && monitor.monitor_version !== EXPECTED_MONITOR_VERSION")) {
    throw new Error("Telegram popup must only show the reload banner for explicit old content-script versions.");
  }
  assertManifestIconSet(telegramManifest, TELEGRAM_EXTENSION_DIR, "telegram");
  if (!telegramHtml.includes('src="icons/telegram-signal-48.png"') || telegramHtml.includes(">S</span>")) {
    throw new Error("Telegram popup must render the packaged grpsignal PNG without the old Signal S.");
  }
  if (!telegramHtml.includes("Access") ||
    !telegramHtml.includes("Free extension installed") ||
    !telegramHtml.includes('id="startPilotAccess"') ||
    !telegramHtml.includes("Get free Helper pilot") ||
    !telegramHtml.includes("data-license-enforced-only") ||
    !telegramHtml.includes("billingStatus") ||
    !telegramBackground.includes('const LICENSE_RELEASE_MODE = "free"') ||
    !telegramBackground.includes('const HELPER_PILOT_URL = "https://grpsignal.com/early-access/";') ||
    !telegramBackground.includes("function startHelperPilotFlow") ||
    !telegramBackground.includes("groupalert_telegram_monitor_helper_pilot_start") ||
    !telegramBackground.includes('return LICENSE_RELEASE_MODE === "licensed"') ||
    !telegramBackground.includes("isFreeReleaseBillingState") ||
    !telegramPopup.includes("billingLicenseEnforced") ||
    !telegramPopup.includes("helperMonitoringBlock") ||
    !telegramPopup.includes("startHelperPilot") ||
    !telegramHtml.includes("Monitoring uses active grpsignal access in Workspace Helper.")) {
    throw new Error("Telegram popup must ship a free extension with Helper pilot access context.");
  }
  if (!(telegramPopup.includes("Pilot access ended. Open grpsignal account to upgrade.") ||
      telegramPopup.includes('t("block.pilotEnded")')) ||
    !telegramBackground.includes("groupalert_telegram_monitor_helper_access_check") ||
    !/function helperAccessBlocksMonitoring\(\)\s*{\s*return false;\s*}/.test(telegramBackground) ||
    telegramBackground.includes("pauseMonitoringForHelperAccess") ||
    telegramBackground.includes('error: "helper_access_required"') ||
    telegramBackground.includes('status_reason: "helper_access_required"')) {
    throw new Error("Telegram extension must keep Helper access contextual without blocking extension monitoring.");
  }
  if (!helperServer.includes("helper_access_status_from_license") ||
    !helperServer.includes("\"licenseRequired\": true") ||
    !helperServer.includes("\"reports\": true") ||
    !helperServer.includes("\"exports\": true") ||
    !helperSettings.includes("Activate your free pilot or paid license") ||
    !helperSettings.includes("Managed AI Reviews use your AI credits or provider keys.")) {
    throw new Error("Workspace Helper must gate monitoring on signed grpsignal access while keeping reports/export capability visible.");
  }
  if (!telegramHtml.includes("keyword-negative") ||
    !telegramPopup.includes("groupalert_telegram_monitor_keyword_negative_words") ||
    !telegramContent.includes("findSuppressedKeyword") ||
    !telegramBackground.includes("set_negative_keywords")) {
    throw new Error("Telegram monitor must expose and apply excluded-word filters.");
  }
  if (!telegramHtml.includes("helper-connect-hint") ||
    !telegramHtml.includes("helper-group-list") ||
    !telegramHtml.includes("Connect Helper") ||
    !telegramHtml.includes("Support diagnostics") ||
    !telegramPopup.includes("renderHelperGroupDisconnects") ||
    !telegramPopup.includes("supportDiagnosticsText") ||
    !(telegramPopup.includes("Sync Helper") ||
      telegramPopup.includes('t("button.syncHelper")')) ||
    !telegramPopup.includes("helper_auth_rejected") ||
    !telegramBackground.includes("function helperHttpError") ||
    !telegramBackground.includes("helper_auth_rejected") ||
    !(telegramPopup.includes("Disconnect") ||
      telegramPopup.includes('t("button.disconnect")')) ||
    telegramPopup.includes("Reconnect Helper") ||
    telegramHtml.includes("helperGroupSelect") ||
    telegramHtml.includes("helperGroupToggle") ||
    telegramPopup.includes("toggleSelectedHelperGroup") ||
    telegramPopup.includes("Disconnect group")) {
    throw new Error("Telegram Helper settings must expose app-level pairing plus simple per-monitor disconnect controls.");
  }
  if (!telegramPopup.includes("groupalert_telegram_monitor_keyword_config_by_hash_v1") ||
    !telegramPopup.includes("activeKeywordScope") ||
    !telegramContent.includes("keywordScope(monitorHash || getCurrentHash())") ||
    !telegramBackground.includes("updateScopedKeywordConfig")) {
    throw new Error("Telegram monitor search terms must be scoped per group hash.");
  }
  if (telegramContent.includes("return activeCustomTerms.length ? activeCustomTerms : KEYWORDS") ||
    telegramHtml.includes("Leave blank to use the built-in seed terms") ||
    telegramPopup.includes("Using built-in seed terms")) {
    throw new Error("Telegram monitor must not silently match built-in seed terms when search terms are blank.");
  }
  if (!telegramContent.includes("const legacyFallback = scope ? {} : items;") ||
    !telegramPopup.includes("ensureKeywordScopeForSave") ||
    telegramPopup.includes("const patch = activeKeywordScope")) {
    throw new Error("Telegram monitor search term saves must stay scoped to the active group hash.");
  }
  if (!telegramBackground.includes("ensureExtensionInstanceId()") ||
    !telegramBackground.includes("extensionInstanceId: ensureExtensionInstanceId()") ||
    !telegramBackground.includes("/local/v1/commands?source=telegram&instanceId=") ||
    !telegramBackground.includes("/local/v1/command-results") ||
    !telegramBackground.includes("\"X-GroupSignal-Token\": helper.token") ||
    !telegramBackground.includes("postHelperCommandResult(command, \"started\"") ||
    !telegramBackground.includes("postHelperCommandResult(command, \"stopped\"") ||
    !telegramBackground.includes("postHelperCommandResult(command, \"cleared\"") ||
    !telegramBackground.includes("postHelperCommandResult(command, \"saved\"") ||
    !telegramBackground.includes("HELPER_RECENT_MATCH_PREVIEW_LIMIT = 100") ||
    !telegramBackground.includes("HELPER_RECENT_MATCH_WARNING_LIMIT = 80") ||
    !telegramBackground.includes("HELPER_RECENT_MATCH_PAYLOAD_BUDGET_BYTES = 48 * 1024") ||
    !telegramBackground.includes("HELPER_RECENT_MATCH_TEXT_LIMIT = 12000") ||
    !telegramBackground.includes("HELPER_RECENT_MATCH_COMPACT_TEXT_LIMIT = 800") ||
    telegramBackground.includes("HELPER_RECENT_MATCH_FULL_TEXT_ITEM_LIMIT") ||
    !telegramBackground.includes("textOriginalLength") ||
    !telegramBackground.includes("helperRecentMatchesPayloadBytes(items)") ||
    !telegramBackground.includes("helperRecentMatchItem(match, HELPER_RECENT_MATCH_TEXT_LIMIT)") ||
    !telegramBackground.includes("HELPER_RECENT_MATCH_COMPACT_TEXT_LIMIT,") ||
    !telegramBackground.includes("helperRecentMatchItem(selectedMatches[index], 0)") ||
    telegramBackground.includes("payloadBytes + nextBytes > HELPER_RECENT_MATCH_PAYLOAD_BUDGET_BYTES) break") ||
    !telegramBackground.includes("history_limit_status") ||
    !(telegramPopup.includes("Match history limit hit. Clear history.") ||
      telegramPopup.includes('t("helper.status.historyHit")')) ||
    !telegramBackground.includes("runHelperInstanceCommand(command") ||
    !telegramBackground.includes("\"set_filter_profile\"") ||
    !telegramBackground.includes("\"signal_bot_connect\"") ||
    !telegramBackground.includes("\"set_browser_notifications\"") ||
    !telegramBackground.includes("\"billing_checkout\"") ||
    !telegramBackground.includes("focusHelperTarget(target)") ||
    !telegramBackground.includes("\"focus_window\"") ||
    !telegramBackground.includes("\"focused\"") ||
    !telegramBackground.includes("clearHelperFeedForTarget(target)") ||
    !telegramBackground.includes("\"window_not_found\"") ||
    !telegramBackground.includes("pending_starts") ||
    !telegramBackground.includes("helperCommandId(command)") ||
    !telegramBackground.includes("target,") ||
    !telegramBackground.includes("status,") ||
    !telegramBackground.includes("message,")) {
    throw new Error("Telegram helper remote-control must long-poll commands and POST command result ACK bodies.");
  }
  if (!telegramBackground.includes("monitorEntriesByHash(target)") ||
    !telegramBackground.includes("retireDuplicateMonitors(scope, key)") ||
    !telegramBackground.includes("dedupeMonitorsByHash()") ||
    !telegramBackground.includes("deactivateMonitorRecordsForTab") ||
    !telegramBackground.includes("helperStopSuppressed") ||
    !telegramBackground.includes("stopped_at_by_hash") ||
    !telegramBackground.includes("for (const [monitorKey] of monitors)") ||
    !telegramBackground.includes("removeMonitorRecord(key")) {
    throw new Error("Telegram helper stop/remove must operate by Telegram hash and retire duplicate monitor records.");
  }
  const contentScripts = telegramManifest.content_scripts?.[0]?.js || [];
  const contentMatches = telegramManifest.content_scripts?.[0]?.matches || [];
  if (!contentMatches.includes("https://web.telegram.org/k/*") ||
    !contentMatches.includes("https://web.telegram.org/a/*") ||
    contentScripts[0] !== "keyword-filter-config.js" ||
    contentScripts[1] !== "content-script.js" ||
    !telegramKeywordConfig.includes("normalizeKeywordScope") ||
    !telegramKeywordConfig.includes("^#@[a-z0-9_]") ||
    !telegramKeywordConfig.includes("^#-\\d") ||
    !telegramKeywordConfig.includes("MAX_KEYWORD_TERMS = 200") ||
    !telegramPopup.includes("snapshot.monitor_hash") ||
    !telegramPopup.includes("snapshot.monitor_hash || snapshot.current_hash")) {
    throw new Error("Telegram per-group search scopes must use the shared validated hash helper and prefer monitor_hash.");
  }
  if (!telegramBackground.includes("TELEGRAM_WEB_TAB_URLS") ||
    !telegramBackground.includes("wakeExistingTelegramTabs") ||
    !telegramBackground.includes("groupalert_telegram_monitor_snapshot") ||
    !telegramBackground.includes("chrome.scripting.executeScript") ||
    !telegramManifest.host_permissions?.includes("https://web.telegram.org/*") ||
    !telegramBackground.includes("wakeExistingTelegramTabs(\"popup_state\")") ||
    !telegramBackground.includes("wakeExistingTelegramTabs(\"startup\")") ||
    !telegramBackground.includes("wakeExistingTelegramTabs(\"helper_pairing\"") ||
    telegramBackground.includes("pushHelperTabSeen") ||
    telegramBackground.includes("groupalert_telegram_monitor_register_current_helper_group") ||
    telegramPopup.includes("registerCurrentHelperGroup(")) {
    throw new Error("Telegram helper connection must wake tabs without creating helper cards before monitoring starts.");
  }
  if (!telegramHtml.includes("Signal Bot Alerts") ||
    !telegramHtml.includes("connectTelegram") ||
    !telegramHtml.includes("Connect signal bot") ||
    !telegramHtml.includes("Signal bot not connected") ||
    !telegramHtml.includes("Optional: sends matched alert text through the grpsignal relay to Telegram.") ||
    !(telegramPopup.includes("Signal bot service is unavailable. Try again in a moment.") ||
      telegramPopup.includes('t("bot.serviceUnavailableLong")')) ||
    !(telegramPopup.includes("Signal bot relay is not configured for this build.") ||
      telegramPopup.includes('t("bot.relayMissing")')) ||
    !telegramPopup.includes("openBotStartUrl") ||
    !telegramPopup.includes("signalBotConfigMissing") ||
    !telegramBackground.includes("SIGNAL_BOT_RELAY_MODE = \"hosted\"") ||
    !telegramBackground.includes("HOSTED_RELAY_URL = \"https://ycqlbpapfzdynjlcwuye.functions.supabase.co/signal-relay\"") ||
    !telegramBackground.includes("DEV_RELAY_URLS = [\"http://127.0.0.1:8787\", \"http://localhost:8787\"]") ||
    !telegramBackground.includes("relayDevModeEnabled()") ||
    !telegramBackground.includes("signalBotHostedRelayConfigured()") ||
    !telegramBackground.includes("signalBotConnectionError") ||
    !telegramBackground.includes("webhook_url") ||
    !(telegramPopup.includes("Signal bot start link is missing. Try again later or contact support.") ||
      telegramPopup.includes('t("bot.startMissing")')) ||
    !(telegramPopup.includes("Signal bot relay configuration is missing. Try again later or contact support.") ||
      telegramPopup.includes('t("bot.configMissing")')) ||
    telegramBackground.includes("DEFAULT_RELAY_URL = \"http://127.0.0.1:8787\"") ||
    telegramBackground.includes("kelly-passage-clients-thought.trycloudflare.com") ||
    !telegramManifest.host_permissions?.includes("https://ycqlbpapfzdynjlcwuye.functions.supabase.co/*") ||
    telegramManifest.host_permissions?.includes("https://grpsignal.com/*") ||
    telegramManifest.host_permissions?.includes("https://relay.grpsignal.com/*") ||
    telegramManifest.host_permissions?.includes("http://127.0.0.1:8787/*") ||
    telegramManifest.host_permissions?.includes("http://localhost:8787/*") ||
    telegramManifest.host_permissions?.includes("https://kelly-passage-clients-thought.trycloudflare.com/*")) {
    throw new Error("Telegram Signal Bot connection must use the direct Supabase relay by default and keep localhost relay out of release manifests.");
  }
  if (!telegramHtml.includes("Scan recent loaded messages") ||
    !telegramHtml.includes("Last 15 minutes") ||
    !telegramHtml.includes("Last 1 hour") ||
    !telegramHtml.includes("It does not fetch unloaded chat history") ||
    !telegramPopup.includes("LOOKBACK_FIFTEEN_MINUTES_MS") ||
    !telegramContent.includes("LOOKBACK_FIFTEEN_MINUTES_MS") ||
    !telegramBackground.includes("LOOKBACK_FIFTEEN_MINUTES_MS")) {
    throw new Error("Telegram popup must expose live-only, 15-minute, and 1-hour loaded-message scan options.");
  }
  if (!telegramCss.includes("--green: #2fbf6e") ||
    !telegramCss.includes("min-width: 42px") ||
    !telegramCss.includes(".telegram-signal-mark") ||
    !telegramCss.includes("display: block") ||
    !telegramCss.includes("height: 34px")) {
    throw new Error("Telegram popup must size the packaged grpsignal mark.");
  }
  assertCenteredSignalIcon(telegramIcon, "Telegram icon");
}

function assertBrowserNotificationsOptIn() {
  const telegramBackground = fs.readFileSync(path.join(TELEGRAM_EXTENSION_DIR, "background.js"), "utf8");
  const telegramPopup = fs.readFileSync(path.join(TELEGRAM_EXTENSION_DIR, "popup.js"), "utf8");
  const telegramHtml = fs.readFileSync(path.join(TELEGRAM_EXTENSION_DIR, "popup.html"), "utf8");
  if (!telegramBackground.includes("const DEFAULT_BROWSER_NOTIFICATIONS_ENABLED = false;")) {
    throw new Error("Telegram browser notifications must default to off.");
  }
  if (!telegramBackground.includes("browser_notifications_enabled === true")) {
    throw new Error("Telegram background must gate browser notifications on an explicit opt-in (=== true).");
  }
  if (telegramBackground.includes("browser_notifications_enabled !== false") ||
    telegramPopup.includes("browser_notifications_enabled !== false")) {
    throw new Error("Telegram must not treat a missing browser notification setting as enabled (!== false).");
  }
  if (!telegramHtml.includes("toggleBrowserAlerts") || !telegramHtml.includes("browserNotificationStatus")) {
    throw new Error("Telegram popup settings must expose the browser notification toggle.");
  }
}

function assertTelegramPriceParserNuance() {
  const config = require(path.join(TELEGRAM_EXTENSION_DIR, "keyword-filter-config.js"));
  const cases = [
    {
      label: "bare sale price at end",
      text: "MacBook Air M3 13 16 ram 256 gb 4000",
      includes: [4000],
      excludes: [13, 16, 256],
    },
    {
      label: "currency-marked price",
      text: "Logitech mouse - 50 GEL",
      includes: [50],
    },
    {
      label: "currency range",
      text: "selling today 100-150 GEL",
      includes: [100, 150],
    },
    {
      label: "english word price",
      text: "asking two thousand for the set",
      includes: [2000],
    },
    {
      label: "hundred word price with currency",
      text: "fifteen hundred dollars firm",
      includes: [1500],
    },
    {
      label: "spec numbers ignored",
      text: "iPhone 13 128GB, battery 90%, 2 pcs",
      exact: [],
    },
    {
      label: "weight and phone ignored",
      text: "16kg kettlebell, call 5551234567",
      exact: [],
    },
    {
      label: "4k display spec ignored",
      text: "Samsung monitor 4k",
      exact: [],
    },
    {
      label: "k shorthand with price context",
      text: "asking 2k cash",
      includes: [2000],
    },
    {
      label: "deposit ignored",
      text: "$500 deposit",
      exact: [],
    },
    {
      label: "fee ignored",
      text: "$100 fee",
      exact: [],
    },
    {
      label: "salary ignored",
      text: "salary $5000",
      exact: [],
    },
  ];
  for (const testCase of cases) {
    const values = config.extractPriceValues(testCase.text);
    if (testCase.exact) {
      const actual = JSON.stringify(values);
      const expected = JSON.stringify(testCase.exact);
      if (actual !== expected) {
        throw new Error(`${testCase.label}: expected ${expected}, got ${actual}`);
      }
      continue;
    }
    for (const value of testCase.includes || []) {
      if (!values.includes(value)) {
        throw new Error(`${testCase.label}: expected ${value} in ${JSON.stringify(values)}`);
      }
    }
    for (const value of testCase.excludes || []) {
      if (values.includes(value)) {
        throw new Error(`${testCase.label}: did not expect ${value} in ${JSON.stringify(values)}`);
      }
    }
  }
  function assertPriceDecision(label, text, range, expected) {
    const decision = config.priceRangeDecision(text, range);
    if (decision.matched !== expected.matched) {
      throw new Error(`${label}: expected matched=${expected.matched}, got ${decision.matched}`);
    }
    if (expected.decision && decision.decision !== expected.decision) {
      throw new Error(`${label}: expected decision=${expected.decision}, got ${decision.decision}`);
    }
  }
  assertPriceDecision("inactive price range", "rent $5000", {}, { matched: true, decision: "inactive" });
  assertPriceDecision("invalid empty price range", "rent $5000", { min: "invalid", max: "" }, {
    matched: true,
    decision: "inactive",
  });
  assertPriceDecision("word-number price in range", "price two thousand", { min: 1500, max: 2500 }, {
    matched: true,
    decision: "in_range",
  });
  assertPriceDecision("max-only price in range", "rent $2500", { max: 3000 }, {
    matched: true,
    decision: "in_range",
  });
  assertPriceDecision("max-only price out of range", "rent $5000", { max: 3000 }, {
    matched: false,
    decision: "out_of_range",
  });
  assertPriceDecision("min-only price out of range", "rent $1500", { min: 2000 }, {
    matched: false,
    decision: "out_of_range",
  });
  assertPriceDecision("min-only price in range", "rent $2500", { min: 2000 }, {
    matched: true,
    decision: "in_range",
  });
  assertPriceDecision("min max below range", "rent $1500", { min: 2000, max: 3000 }, {
    matched: false,
    decision: "out_of_range",
  });
  assertPriceDecision("min max above range", "rent $3500", { min: 2000, max: 3000 }, {
    matched: false,
    decision: "out_of_range",
  });
  assertPriceDecision("min max in range", "rent $2500", { min: 2000, max: 3000 }, {
    matched: true,
    decision: "in_range",
  });
  assertPriceDecision("spec-only numbers pass price gate", "iPhone 13 128GB", { min: 100, max: 500 }, {
    matched: true,
    decision: "unknown",
  });
  assertPriceDecision("unsupported decimal-k pass price gate", "rent 1.2k", { max: 1000 }, {
    matched: true,
    decision: "unknown",
  });
  assertPriceDecision("deposit only passes price gate", "$500 deposit", { max: 300 }, {
    matched: true,
    decision: "unknown",
  });
  assertPriceDecision("mixed deposit and rent out of range", "$500 deposit, rent $5000", { max: 3000 }, {
    matched: false,
    decision: "out_of_range",
  });
  assertPriceDecision("mixed rent and deposit in range", "rent $2500 + $500 deposit", { max: 3000 }, {
    matched: true,
    decision: "in_range",
  });
  const popupSource = fs.readFileSync(path.join(TELEGRAM_EXTENSION_DIR, "popup.js"), "utf8");
  if (!popupSource.includes("KeywordFilterConfig?.priceRangeDecision") ||
    !popupSource.includes("if (!prices.length) return true;")) {
    throw new Error("Telegram popup audit price gate must be recall-first for unknown prices.");
  }
}

function assertHelperBrowserReporter() {
  const telegramBackground = fs.readFileSync(path.join(TELEGRAM_EXTENSION_DIR, "background.js"), "utf8");
  const telegramPopup = fs.readFileSync(path.join(TELEGRAM_EXTENSION_DIR, "popup.js"), "utf8");
  if (!telegramBackground.includes("function helperBrowserId()")) {
    throw new Error("Telegram helper reports must include browser detection.");
  }
  if (!telegramBackground.includes("browser: helperBrowserId()")) {
    throw new Error("Telegram helper status posts must send the browser id.");
  }
  if (!telegramBackground.includes("browserBrands: helperBrowserBrands()") ||
    !telegramBackground.includes("browserUserAgent: helperBrowserUserAgent()")) {
    throw new Error("Telegram helper status posts must send browser diagnostic hints.");
  }
  if (!telegramBackground.includes("navigator.userAgentData?.brands")) {
    throw new Error("Telegram helper browser detection must inspect browser brands.");
  }
  if (!telegramBackground.includes("\\bEdg\\/") || !telegramBackground.includes("\\bFirefox\\/")) {
    throw new Error("Telegram helper browser detection must distinguish Edge and Firefox.");
  }
  if (!telegramBackground.includes("groupalert_telegram_monitor_helper_resync") ||
    !telegramBackground.includes("forceAdd: true") ||
    !telegramPopup.includes("groupalert_telegram_monitor_helper_resync")) {
    throw new Error("Telegram helper reconnect must resync active monitors and force-add removed cards intentionally.");
  }
}

function assertFirefoxAddOnPackaging() {
  const manifest = JSON.parse(fs.readFileSync(path.join(TELEGRAM_EXTENSION_DIR, "manifest.json"), "utf8"));
  const firefoxManifest = JSON.parse(fs.readFileSync(path.join(TELEGRAM_EXTENSION_DIR, "manifest.firefox.json"), "utf8"));
  const background = fs.readFileSync(path.join(TELEGRAM_EXTENSION_DIR, "background.js"), "utf8");
  const popupHtml = fs.readFileSync(path.join(TELEGRAM_EXTENSION_DIR, "popup.html"), "utf8");
  const compat = fs.readFileSync(path.join(TELEGRAM_EXTENSION_DIR, "browser-compat.js"), "utf8");
  const packager = fs.readFileSync(path.join(REPO_ROOT, "tools", "extension-packager.js"), "utf8");
  const packageJson = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));

  if (!manifest.browser_specific_settings?.gecko?.id ||
    !manifest.browser_specific_settings?.gecko?.strict_min_version) {
    throw new Error("Telegram manifest must keep Gecko add-on settings for Firefox packages.");
  }
  if (firefoxManifest.background?.service_worker ||
    !firefoxManifest.background?.scripts?.includes("browser-compat.js") ||
    !firefoxManifest.background?.scripts?.includes("keyword-filter-config.js") ||
    !firefoxManifest.background?.scripts?.includes("background.js")) {
    throw new Error("Telegram Firefox manifest must use Firefox background scripts, not a service worker.");
  }
  if (firefoxManifest.browser_specific_settings?.gecko?.id !== manifest.browser_specific_settings.gecko.id ||
    firefoxManifest.browser_specific_settings?.gecko?.strict_min_version !== manifest.browser_specific_settings.gecko.strict_min_version) {
    throw new Error("Telegram Firefox manifest must keep the same Gecko ID/version as the source manifest.");
  }
  const dataPermissions = manifest.browser_specific_settings.gecko.data_collection_permissions?.required || [];
  const firefoxDataPermissions = firefoxManifest.browser_specific_settings.gecko.data_collection_permissions?.required || [];
  if (!dataPermissions.includes("personalCommunications") ||
    !dataPermissions.includes("websiteContent") ||
    !firefoxDataPermissions.includes("personalCommunications") ||
    !firefoxDataPermissions.includes("websiteContent")) {
    throw new Error("Firefox manifest must declare Telegram message/content data collection permissions honestly.");
  }
  if (!background.includes("importScripts(\"browser-compat.js\", \"keyword-filter-config.js\")")) {
    throw new Error("Telegram background must load the Firefox compatibility shim before keyword config.");
  }
  if (!popupHtml.includes("<script src=\"browser-compat.js\"></script>")) {
    throw new Error("Telegram popup must load the Firefox compatibility shim before popup logic.");
  }
  if (!compat.includes("__groupSignalCompatInstalled") ||
    !compat.includes("[\"storage\", \"local\", \"get\"]") ||
    !compat.includes("[\"tabs\", \"sendMessage\"]") ||
    !compat.includes("[\"scripting\", \"executeScript\"]")) {
    throw new Error("Firefox compatibility shim must cover storage, tabs messaging, and script injection.");
  }
  if (!packager.includes("function firefoxManifestFromSource") ||
    !packager.includes("scripts: [\"browser-compat.js\", \"keyword-filter-config.js\", \"background.js\"]") ||
    !packager.includes("delete chromiumManifest.background?.scripts") ||
    !packager.includes("manifest.background?.service_worker")) {
    throw new Error("Extension packager must generate separate Firefox and Chromium background manifests.");
  }
  if (packageJson.scripts?.["package:firefox-add-ons"] !== "node tools/package-firefox-add-ons.js" ||
    packageJson.scripts?.["package:firefox-add-ons:telegram"] !== "node tools/package-firefox-add-ons.js telegram") {
    throw new Error("Root package scripts must expose Firefox Telegram packaging.");
  }
}

function assertFirefoxCompatDoesNotRecurse() {
  const compatCode = fs.readFileSync(path.join(TELEGRAM_EXTENSION_DIR, "browser-compat.js"), "utf8");
  let sendMessageCalls = 0;
  const sharedApi = {
    runtime: { lastError: null },
    storage: {
      local: {
        get(_key, callback) {
          callback({});
        },
        set(_value, callback) {
          if (callback) callback();
        },
      },
    },
    tabs: {
      sendMessage(_tabId, _message, callback) {
        sendMessageCalls += 1;
        if (sendMessageCalls > 1) {
          throw new Error("recursive tabs.sendMessage call");
        }
        if (callback) callback({ ok: true });
      },
    },
    windows: {},
    scripting: {},
    notifications: {},
    alarms: {},
  };
  const sandbox = {
    chrome: sharedApi,
    browser: sharedApi,
    Promise,
    Error,
    setTimeout,
    clearTimeout,
  };
  vm.createContext(sandbox);
  vm.runInContext(compatCode, sandbox, { filename: "browser-compat.js" });
  const result = sandbox.chrome.tabs.sendMessage(1, { type: "probe" });
  if (!result || typeof result.then !== "function") {
    throw new Error("compat tabs.sendMessage without callback must return a Promise.");
  }
  if (sendMessageCalls !== 1) {
    throw new Error(`compat tabs.sendMessage recursed ${sendMessageCalls} times.`);
  }
}

function assertFirefoxCompatNoopsWithoutBrowser() {
  const compatCode = fs.readFileSync(path.join(TELEGRAM_EXTENSION_DIR, "browser-compat.js"), "utf8");
  const originalSendMessage = function sendMessage(_tabId, _message, callback) {
    if (callback) callback({ ok: true });
  };
  const chromeOnlyApi = {
    runtime: { lastError: null },
    tabs: { sendMessage: originalSendMessage },
    storage: { local: {} },
    windows: {},
    scripting: {},
    notifications: {},
    alarms: {},
  };
  const sandbox = {
    chrome: chromeOnlyApi,
    Promise,
    Error,
  };
  vm.createContext(sandbox);
  vm.runInContext(compatCode, sandbox, { filename: "browser-compat.js" });
  if (sandbox.chrome.tabs.sendMessage !== originalSendMessage) {
    throw new Error("compat shim must not patch Chromium when browser API is absent.");
  }
  if (sandbox.chrome.__groupSignalCompatInstalled) {
    throw new Error("compat shim must not mark Chromium as compatibility-patched.");
  }
}

function assertTelegramScannerBackpressure() {
  const content = fs.readFileSync(path.join(TELEGRAM_EXTENSION_DIR, "content-script.js"), "utf8");
  if (!content.includes("SNAPSHOT_BASELINE_SEEN_LIMIT") ||
    !content.includes("SNAPSHOT_LOOKBACK_PROCESS_LIMIT") ||
    !content.includes("MUTATION_BUBBLE_LIMIT") ||
    !content.includes("BUBBLE_PROCESS_QUEUE_LIMIT") ||
    !content.includes("BUBBLE_PROCESS_BATCH_SIZE") ||
    !content.includes("BUBBLE_PROCESS_YIELD_MS")) {
    throw new Error("Telegram content scanner must keep startup/mutation/queue backpressure limits.");
  }
  if (!content.includes("allBubbles.slice(-SNAPSHOT_BASELINE_SEEN_LIMIT)") ||
    !content.includes("allBubbles.slice(-SNAPSHOT_LOOKBACK_PROCESS_LIMIT).reverse()") ||
    !content.includes("function baselineExistingBubble") ||
    !content.includes("baselineExistingBubble(bubble)") ||
    !content.includes("auditedStateByMid.set(mid") ||
    !content.includes("seen.add(mid)") ||
    !content.includes("noteScannerDrop(\"queue-cap\"") ||
    !content.includes("noteScannerDrop(\"mutation-cap\"") ||
    !content.includes("scanner-overflow:") ||
    !content.includes("await sleep(BUBBLE_PROCESS_YIELD_MS)")) {
    throw new Error("Telegram activation scan must baseline old audit state, surface overflow, and yield while draining work.");
  }
  if (!content.includes("if (m.type === \"characterData\") collectBubblesFromNode(m.target, bubbles);") ||
    !content.includes("characterData: true")) {
    throw new Error("Telegram scanner must keep characterData observation so hydrated message text is revisited.");
  }
  if (!content.includes("SUPPRESSED_MATCH_RECHECK_MS") ||
    !content.includes("SUPPRESSED_MATCH_RECHECK_LIMIT") ||
    !content.includes("queueSuppressedMatchRecheck") ||
    !content.includes("greenRecheckCount")) {
    throw new Error("Telegram wake-burst matches must defer fresh suppressed matches until a green recheck.");
  }
  if (content.includes("new WheelEvent(\"wheel\"")) {
    throw new Error("Telegram scanner must not dispatch synthetic wheel events.");
  }
}

function assertTelegramReaderHealthDiagnostics() {
  const content = fs.readFileSync(path.join(TELEGRAM_EXTENSION_DIR, "content-script.js"), "utf8");
  const background = fs.readFileSync(path.join(TELEGRAM_EXTENSION_DIR, "background.js"), "utf8");
  const helperServer = fs.readFileSync(path.join(REPO_ROOT, "apps/workspace-helper/src-tauri/src/server.rs"), "utf8");
  const helperState = fs.readFileSync(path.join(REPO_ROOT, "apps/workspace-helper/src-tauri/src/state.rs"), "utf8");
  const helperTypes = fs.readFileSync(path.join(REPO_ROOT, "apps/workspace-helper/src/types.ts"), "utf8");

  [
    "const BUBBLE_SELECTOR = \".bubble[data-mid]\"",
    "const PRIMARY_CONTAINER_SELECTOR = \".bubbles-inner.is-chat:not(.bubbles-remover)\"",
    "const CANDIDATE_CONTAINER_SELECTOR = \".bubbles-inner:not(.bubbles-remover)\"",
    "const CLEAN_TEXT_SELECTOR = \".message .translatable-message\"",
    "const READER_STRATEGY = \"telegram_web_dom_v1\"",
    "function extractReaderTextParts",
    "function readerHealthSnapshot",
    "lastDomMutationAt = now",
    "lastReadableMessageAt",
    "lastReadableTextLength",
    "messageContainerCount",
    "readableMessageCount",
    "zeroReadableStreak",
    "extractionFailureCount",
    "selectorSummary",
    "domFingerprint",
    "readerHealthStatusReason",
    "markRed(readerStatusReason)",
  ].forEach((needle) => {
    if (!content.includes(needle)) {
      throw new Error(`Telegram reader health instrumentation is missing ${needle}.`);
    }
  });

  [
    "no_telegram_web",
    "no_chat_open",
    "no_message_containers",
    "containers_without_readable_text",
    "dom_mutating_but_no_text",
    "tab_hidden_or_inactive",
    "helper_disconnected",
  ].forEach((reason) => {
    if (!content.includes(`\"${reason}\"`) && !content.includes(reason)) {
      throw new Error(`Telegram reader health must report extractor failure reason ${reason}.`);
    }
  });

  if (!content.includes("seen.has(mid)") ||
    !content.includes("audited.has(mid)") ||
    !content.includes("alertedMids.has(mid)")) {
    throw new Error("Telegram reader must keep dedupe gates so repeated rescans do not duplicate matches.");
  }
  if (content.includes("text.length <") || content.includes(".length < 2")) {
    throw new Error("Telegram reader health pass must not discard tiny readable messages.");
  }
  if (content.includes("readerHealth") && (content.includes("readerHealth.raw") || content.includes("readerHealth.text"))) {
    throw new Error("Telegram readerHealth diagnostics must not include raw text fields.");
  }

  if (!background.includes("function helperReaderHealth") ||
    !background.includes("readerHealth,") ||
    !background.includes("tabId: monitor.tab_id") ||
    !background.includes("windowId: monitor.window_id") ||
    !background.includes("/local/v1/source-status")) {
    throw new Error("Telegram background must include readerHealth in the Helper source-status payload.");
  }
  if (!helperServer.includes("fn sanitize_reader_health") ||
    !helperServer.includes("reader_health_from_payload") ||
    !helperServer.includes("\"readerHealth\".into()")) {
    throw new Error("Helper server must accept and sanitize readerHealth diagnostics.");
  }
  if (!helperState.includes("fn reader_health_detail") ||
    !helperTypes.includes("export interface ReaderHealth") ||
    !helperTypes.includes("readerHealth?: ReaderHealth | null")) {
    throw new Error("Helper app state/types must expose readerHealth diagnostics.");
  }
}

function assertTelegramHelperRecentMatchBudgetKeepsRows() {
  const background = fs.readFileSync(path.join(TELEGRAM_EXTENSION_DIR, "background.js"), "utf8");
  const constantsStart = background.indexOf("const HELPER_RECENT_MATCH_PREVIEW_LIMIT");
  const constantsEnd = background.indexOf("const TELEGRAM_WEB_TAB_URLS");
  const helpersStart = background.indexOf("function stripLoneSurrogates");
  const helpersEnd = background.indexOf("function updateHelperHistoryLimitState");
  if ([constantsStart, constantsEnd, helpersStart, helpersEnd].some((index) => index < 0)) {
    throw new Error("Telegram Helper recent match budget helpers must remain discoverable for preflight.");
  }
  const helperSource = [
    background.slice(constantsStart, constantsEnd),
    background.slice(helpersStart, helpersEnd),
  ].join("\n");
  const makeMatch = (index, text) => ({
    identity: `message-${index}`,
    observed_at: `2026-06-23T18:${String(index).padStart(2, "0")}:00.000Z`,
    matched_keyword: "rent",
    clean_text: text,
    payload: {
      message_id: `message-${index}`,
      message_time: `2026-06-23T18:${String(index).padStart(2, "0")}:00.000Z`,
    },
  });
  const runBudget = (matches) => {
    const sandbox = { TextEncoder, matches, result: null };
    vm.createContext(sandbox);
    vm.runInContext(
      `${helperSource}\nresult = helperRecentMatchesForMatches(matches);`,
      sandbox,
      { filename: "telegram-helper-recent-match-budget-preflight.js" },
    );
    return sandbox.result;
  };

  const tinyText = "Tiny Telegram rent listing with contact details.";
  const tinyMatches = Array.from({ length: 80 }, (_, index) => makeMatch(index, tinyText));
  const tinyResult = runBudget(tinyMatches);
  if (!tinyResult || tinyResult.items.length !== tinyMatches.length || tinyResult.omitted !== 0) {
    throw new Error("Telegram Helper recent match budgeting must keep many tiny match rows.");
  }
  if (!tinyResult.items.every((item) => item.textLimit === 12000 && !item.textTruncated)) {
    throw new Error("Telegram Helper recent match budgeting must keep many tiny matches full when the payload fits.");
  }

  const longText = "Long Telegram listing ".repeat(800);
  const matches = Array.from({ length: 8 }, (_, index) => makeMatch(index, `${longText} unique-${index}`));
  const result = runBudget(matches);
  if (!result || result.items.length !== matches.length || result.omitted !== 0) {
    throw new Error("Telegram Helper recent match budgeting must keep all long match rows by shrinking text first.");
  }
  if (result.payloadBytes > 48 * 1024) {
    throw new Error("Telegram Helper recent match budgeting must stay within the Helper payload budget.");
  }
  if (!result.items.some((item) => item.textLimit === 800) ||
    !result.items.some((item) => item.textLimit === 12000)) {
    throw new Error("Telegram Helper recent match budgeting must shrink largest text rows before sacrificing row identity.");
  }
  if (!result.items.every((item) => item.textOriginalLength > 800) ||
    !result.items.some((item) => item.textTruncated)) {
    throw new Error("Telegram Helper recent match overflow items must keep truncation metadata.");
  }

  const mixedMatches = [
    makeMatch(0, tinyText),
    makeMatch(1, tinyText),
    ...Array.from({ length: 12 }, (_, index) => makeMatch(index + 2, longText)),
  ];
  const mixedResult = runBudget(mixedMatches);
  if (!mixedResult || mixedResult.items.length !== mixedMatches.length || mixedResult.omitted !== 0) {
    throw new Error("Telegram Helper recent match budgeting must preserve all mixed rows.");
  }
  if (!mixedResult.items.slice(0, 2).every((item) => item.textLimit === 12000 && !item.textTruncated)) {
    throw new Error("Telegram Helper recent match budgeting must keep tiny rows full before shrinking large rows.");
  }

  const crowdedMatches = Array.from({ length: 100 }, (_, index) => makeMatch(index, longText));
  const crowdedResult = runBudget(crowdedMatches);
  if (!crowdedResult || crowdedResult.items.length !== crowdedMatches.length || crowdedResult.omitted !== 0) {
    throw new Error("Telegram Helper recent match budgeting must preserve row identity before text.");
  }
  if (crowdedResult.payloadBytes > 48 * 1024) {
    throw new Error("Telegram Helper recent match metadata fallback must stay within the Helper payload budget.");
  }
  if (!crowdedResult.items.some((item) => item.textLimit === 0)) {
    throw new Error("Telegram Helper recent match budgeting must use metadata-only rows as the last resort.");
  }
}

function main() {
  const options = parseArgs(process.argv);
  const checks = [];

  console.log("grpsignal preflight");
  console.log("");

  for (const filePath of SYNTAX_FILES) {
    checks.push(runCheck(`syntax ${filePath}`, ["--check", filePath]));
  }

  checks.push(runStaticCheck("extension channel branding", assertExtensionChannelBranding));

  checks.push(runStaticCheck("browser notifications opt-in", assertBrowserNotificationsOptIn));

  checks.push(runStaticCheck("Telegram price parser nuance", assertTelegramPriceParserNuance));

  checks.push(runStaticCheck("helper browser reporter", assertHelperBrowserReporter));

  checks.push(runStaticCheck("Firefox add-on packaging", assertFirefoxAddOnPackaging));

  checks.push(runStaticCheck("Firefox compat recursion guard", assertFirefoxCompatDoesNotRecurse));

  checks.push(runStaticCheck("Firefox compat Chromium no-op", assertFirefoxCompatNoopsWithoutBrowser));

  checks.push(runStaticCheck("Telegram scanner backpressure", assertTelegramScannerBackpressure));

  checks.push(runStaticCheck("Telegram reader health diagnostics", assertTelegramReaderHealthDiagnostics));

  checks.push(runStaticCheck("Telegram Helper recent match budget", assertTelegramHelperRecentMatchBudgetKeepsRows));

  checks.push(runCheck(
    "report-doctor self-test",
    ["extensions/telegram-monitor/tools/report-doctor-selftest.js"],
    { showStdoutOnPass: true }
  ));

  if (!options.skipReport) {
    checks.push(runCheck(
      "latest exported report",
      ["extensions/telegram-monitor/tools/report-doctor.js"],
      { showStdoutOnPass: true }
    ));
  }

  if (options.withRelay) {
    checks.push(runCheck(
      "relay pairing smoke test",
      ["relay/tools/pairing-smoke-test.js"],
      { showStdoutOnPass: true }
    ));
  }

  const failed = checks.filter((check) => !check.ok);
  console.log("");
  if (failed.length) {
    console.log(`Preflight: FAIL (${failed.length}/${checks.length} failed)`);
    process.exit(1);
  }

  console.log(`Preflight: PASS (${checks.length}/${checks.length} checks)`);
}

try {
  main();
} catch (error) {
  console.error(`preflight: ${error.message || error}`);
  process.exit(2);
}
