#!/usr/bin/env node

const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const repoRoot = path.join(__dirname, "..", "..", "..");
const extensionDir = path.join(repoRoot, "extensions", "telegram-monitor");
const SIGNAL_RELAY_PLACEHOLDER_ORIGIN = "https://example-project-ref.functions.supabase.co";
const SIGNAL_RELAY_PLACEHOLDER_URL = `${SIGNAL_RELAY_PLACEHOLDER_ORIGIN}/signal-relay`;

const syntaxFiles = [
  "extensions/telegram-monitor/background.js",
  "extensions/telegram-monitor/browser-compat.js",
  "extensions/telegram-monitor/content-script.js",
  "extensions/telegram-monitor/i18n.js",
  "extensions/telegram-monitor/keyword-filter-config.js",
  "extensions/telegram-monitor/popup.js",
  "extensions/telegram-monitor/tools/preflight.js",
  "tools/extension-packager.js",
  "tools/package-chrome-web-store.js",
  "tools/package-firefox-add-ons.js",
  "tools/package-edge-add-ons.js",
].filter((file) => fs.existsSync(path.join(repoRoot, file)));

function read(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
}

function readJson(relativePath) {
  return JSON.parse(read(relativePath));
}

function fail(message) {
  throw new Error(message);
}

function check(label, fn) {
  process.stdout.write(`- ${label}... `);
  try {
    fn();
    console.log("PASS");
    return true;
  } catch (error) {
    console.log("FAIL");
    console.log(`    ${error.message || error}`);
    return false;
  }
}

function syntaxCheck(file) {
  const result = spawnSync(process.execPath, ["--check", file], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (result.status !== 0) {
    fail((result.stderr || result.stdout || `syntax check failed for ${file}`).trim());
  }
}

function assertManifestShape() {
  const manifest = readJson("extensions/telegram-monitor/manifest.json");
  const firefox = readJson("extensions/telegram-monitor/manifest.firefox.json");
  if (manifest.manifest_version !== 3 || firefox.manifest_version !== 3) fail("Both manifests must be MV3.");
  if (manifest.version !== "0.0.6" || firefox.version !== manifest.version) {
    fail("Chrome and Firefox manifests must both be version 0.0.6.");
  }
  if (!manifest.background?.service_worker) fail("Chromium manifest must use a service worker.");
  if (!firefox.background?.scripts?.includes("browser-compat.js") ||
    !firefox.background?.scripts?.includes("keyword-filter-config.js") ||
    !firefox.background?.scripts?.includes("background.js")) {
    fail("Firefox manifest must use background scripts with browser compat and keyword config.");
  }
  for (const permission of [
    "https://web.telegram.org/*",
    `${SIGNAL_RELAY_PLACEHOLDER_ORIGIN}/*`,
    "http://127.0.0.1:17872/*",
    "http://127.0.0.1:17876/*",
  ]) {
    if (!manifest.host_permissions?.includes(permission)) fail(`Manifest missing host permission ${permission}.`);
  }
}

function assertOutOfBoxMonitoring() {
  const background = read("extensions/telegram-monitor/background.js");
  const popup = read("extensions/telegram-monitor/popup.js");
  if (!background.includes('const LICENSE_RELEASE_MODE = "free"')) {
    fail("Extension release mode must stay free; Helper access is licensed separately.");
  }
  if (!/function helperAccessBlocksMonitoring\(\)\s*\{\s*return false;\s*\}/.test(background)) {
    fail("Helper access must not block extension-local monitoring.");
  }
  if (background.includes("pauseMonitoringForHelperAccess") ||
    background.includes("helperAccessPauseInFlight") ||
    background.includes('reason: "helper_access_required"') ||
    background.includes('status_reason: "helper_access_required"') ||
    background.includes('sendResponse({ ok: false, error: "helper_access_required" })')) {
    fail("Matches/raw messages must not be rejected because Helper access is missing or expired.");
  }
  if (!/if \(!paired\)\s*\{\s*return \{\s*blocked: false/.test(popup)) {
    fail("Popup must not block Start monitoring when Helper is not paired.");
  }
  if (!popup.includes('request({ type: "grpsignal_telegram_monitor_helper_access_check" })')) {
    fail("Popup should still check Helper access for status visibility.");
  }
}

function assertPilotAutomation() {
  const html = read("extensions/telegram-monitor/popup.html");
  const popup = read("extensions/telegram-monitor/popup.js");
  const background = read("extensions/telegram-monitor/background.js");
  const i18n = read("extensions/telegram-monitor/i18n.js");
  const account = read("website/app/account/AccountContent.tsx");
  const earlyAccess = read("website/app/components/EarlyAccessRequest.tsx");
  if (!html.includes('id="startPilotAccess"') || !i18n.includes('"button.startHelperPilot"')) {
    fail("Popup must expose the free Helper pilot CTA.");
  }
  if (!popup.includes("grpsignal_telegram_monitor_helper_pilot_start") ||
    !background.includes("grpsignal_telegram_monitor_helper_pilot_start")) {
    fail("Popup/background pilot-start message is missing.");
  }
  if (!background.includes('const HELPER_PILOT_URL = "https://grpsignal.com/early-access/"') ||
    !background.includes('activateHelper: "1"') ||
    !background.includes("helperPort")) {
    fail("Extension pilot flow must open early-access with Helper activation context.");
  }
  if (!account.includes("helperActivationPorts") ||
    !account.includes("HELPER_FALLBACK_PORT_END = 17876") ||
    !account.includes("/local/v1/activation-ticket") ||
    !account.includes("activateHelper") ||
    !account.includes("helperPortHintFromParams")) {
    fail("Account page must hand activation tickets to Helper across fallback ports.");
  }
  if (!earlyAccess.includes("helperActivationQuery") ||
    !earlyAccess.includes("/account/") ||
    !earlyAccess.includes("activateHelper")) {
    fail("Early access page must continue extension-started pilot flows to Helper activation.");
  }
}

function assertSignalBotRelay() {
  const manifest = readJson("extensions/telegram-monitor/manifest.json");
  const background = read("extensions/telegram-monitor/background.js");
  const popup = read("extensions/telegram-monitor/popup.js");
  const packager = read("tools/extension-packager.js");
  if (!manifest.host_permissions?.includes(`${SIGNAL_RELAY_PLACEHOLDER_ORIGIN}/*`)) {
    fail("Signal Bot hosted relay placeholder permission is missing.");
  }
  if (manifest.host_permissions?.some((permission) =>
    /\.functions\.supabase\.co\/\*/.test(permission) &&
    !permission.startsWith(SIGNAL_RELAY_PLACEHOLDER_ORIGIN))) {
    fail("Source manifest must not commit the production Supabase project ref.");
  }
  for (const snippet of [
    'const TELEGRAM_RELAY_CHANNEL = "telegram_relay"',
    `const HOSTED_RELAY_URL = "${SIGNAL_RELAY_PLACEHOLDER_URL}"`,
    "function signalBotRelayUrlIsPlaceholder",
    "async function startTelegramPairing",
    "async function deliverTelegramRelay",
  ]) {
    if (!background.includes(snippet)) fail(`Signal Bot relay code missing: ${snippet}`);
  }
  if (!packager.includes("GRPSIGNAL_SIGNAL_RELAY_URL") ||
    !packager.includes("GRPSIGNAL_EXTENSION_RELEASE") ||
    !packager.includes("SIGNAL_RELAY_PLACEHOLDER_URL") ||
    !packager.includes(SIGNAL_RELAY_PLACEHOLDER_ORIGIN)) {
    fail("Store packager must inject the production relay URL from env.");
  }
  if (!popup.includes("connectTelegram") || !popup.includes("renderTelegramConnection")) {
    fail("Popup must keep Signal Bot pairing controls.");
  }
}

function assertEdgePortingGuidelines() {
  const manifest = readJson("extensions/telegram-monitor/manifest.json");
  if (manifest.update_url) {
    fail("Microsoft Edge package must not include manifest.update_url.");
  }
  if (/\bChrome\b/i.test(String(manifest.name || "")) ||
    /\bChrome\b/i.test(String(manifest.description || ""))) {
    fail("Microsoft Edge manifest name/description must not use Chrome branding.");
  }
  for (const permission of manifest.permissions || []) {
    if (![
      "activeTab",
      "alarms",
      "notifications",
      "scripting",
      "storage",
      "unlimitedStorage",
    ].includes(permission)) {
      fail(`Review Microsoft Edge API support before shipping permission: ${permission}`);
    }
  }
}

function assertPackagingInputs() {
  const required = [
    "manifest.json",
    "manifest.firefox.json",
    "background.js",
    "browser-compat.js",
    "content-script.js",
    "i18n.js",
    "keyword-filter-config.js",
    "popup.css",
    "popup.html",
    "popup.js",
    "icons/telegram-signal-128.png",
    "_locales/en/messages.json",
  ];
  for (const file of required) {
    const fullPath = path.join(extensionDir, file);
    if (!fs.existsSync(fullPath)) fail(`Required extension runtime file missing: ${file}`);
  }
}

console.log("grpsignal Telegram extension preflight\n");

let ok = true;
for (const file of syntaxFiles) {
  ok = check(`syntax ${file}`, () => syntaxCheck(file)) && ok;
}
ok = check("manifest shape", assertManifestShape) && ok;
ok = check("out-of-box monitoring boundary", assertOutOfBoxMonitoring) && ok;
ok = check("extension-started pilot automation", assertPilotAutomation) && ok;
ok = check("Signal Bot relay boundary", assertSignalBotRelay) && ok;
ok = check("Microsoft Edge porting boundary", assertEdgePortingGuidelines) && ok;
ok = check("packaging inputs", assertPackagingInputs) && ok;

if (!ok) process.exit(1);
console.log("\nPreflight: PASS");
