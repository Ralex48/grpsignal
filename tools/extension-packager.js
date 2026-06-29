const fs = require("fs");
const path = require("path");

const REPO_ROOT = path.join(__dirname, "..");
const ICON_SIZES = ["16", "32", "48", "128"];
const SIGNAL_RELAY_PLACEHOLDER_ORIGIN = "https://example-project-ref.functions.supabase.co";
const SIGNAL_RELAY_PLACEHOLDER_URL = `${SIGNAL_RELAY_PLACEHOLDER_ORIGIN}/signal-relay`;

const EXTENSIONS = {
  telegram: {
    slug: "grpsignal-telegram-monitor",
    sourceDir: path.join(REPO_ROOT, "extensions", "telegram-monitor"),
    extraFiles: [
      "browser-compat.js",
      "i18n.js",
      "popup.css",
      "popup.js",
      "keyword-filter-config.js",
    ],
    dirs: ["icons", "_locales"],
  },
};

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function ensureFile(filePath, label) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    throw new Error(`${label} is missing: ${path.relative(REPO_ROOT, filePath)}`);
  }
}

function ensureDir(dirPath, label) {
  if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) {
    throw new Error(`${label} is missing: ${path.relative(REPO_ROOT, dirPath)}`);
  }
}

function emptyDir(dirPath) {
  fs.rmSync(dirPath, { recursive: true, force: true });
  fs.mkdirSync(dirPath, { recursive: true });
}

function copyFile(sourceRoot, targetRoot, relativePath, buildConfig = {}) {
  const sourcePath = path.join(sourceRoot, relativePath);
  const targetPath = path.join(targetRoot, relativePath);
  ensureFile(sourcePath, "runtime file");
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  if (relativePath === "background.js" && buildConfig.signalRelayUrl) {
    const source = fs.readFileSync(sourcePath, "utf8");
    const output = source.split(SIGNAL_RELAY_PLACEHOLDER_URL).join(buildConfig.signalRelayUrl);
    fs.writeFileSync(targetPath, output);
    return;
  }
  fs.copyFileSync(sourcePath, targetPath);
}

function copyDir(sourceRoot, targetRoot, relativePath, buildConfig = {}) {
  const sourcePath = path.join(sourceRoot, relativePath);
  const targetPath = path.join(targetRoot, relativePath);
  ensureDir(sourcePath, "runtime directory");
  fs.mkdirSync(targetPath, { recursive: true });
  for (const entry of fs.readdirSync(sourcePath, { withFileTypes: true })) {
    if (entry.name === ".DS_Store") continue;
    const childRelativePath = path.join(relativePath, entry.name);
    if (entry.isDirectory()) {
      copyDir(sourceRoot, targetRoot, childRelativePath, buildConfig);
    } else if (entry.isFile()) {
      copyFile(sourceRoot, targetRoot, childRelativePath, buildConfig);
    }
  }
}

function normalizeSignalRelayUrl(rawValue) {
  const raw = String(rawValue || "").trim();
  if (!raw) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("GRPSIGNAL_SIGNAL_RELAY_URL must be an absolute HTTPS URL.");
  }
  if (url.protocol !== "https:") {
    throw new Error("GRPSIGNAL_SIGNAL_RELAY_URL must use https:// for store packages.");
  }
  url.hash = "";
  url.search = "";
  url.pathname = url.pathname.replace(/\/+$/, "");
  if (!url.pathname || url.pathname === "/") url.pathname = "/signal-relay";
  if (!url.pathname.endsWith("/signal-relay")) {
    throw new Error("GRPSIGNAL_SIGNAL_RELAY_URL must point to the signal-relay function or its Functions origin.");
  }
  return url;
}

function extensionBuildConfig() {
  const relayUrl = normalizeSignalRelayUrl(process.env.GRPSIGNAL_SIGNAL_RELAY_URL);
  if (!relayUrl) {
    if (process.env.GRPSIGNAL_EXTENSION_RELEASE === "1") {
      throw new Error("Set GRPSIGNAL_SIGNAL_RELAY_URL before building release extension packages.");
    }
    return {
      releaseConfigured: false,
      signalRelayUrl: SIGNAL_RELAY_PLACEHOLDER_URL,
      signalRelayOrigin: SIGNAL_RELAY_PLACEHOLDER_ORIGIN,
    };
  }
  return {
    releaseConfigured: true,
    signalRelayUrl: relayUrl.toString(),
    signalRelayOrigin: relayUrl.origin,
  };
}

function chromiumManifestFromSource(manifest) {
  const chromiumManifest = JSON.parse(JSON.stringify(manifest));
  delete chromiumManifest.browser_specific_settings;
  delete chromiumManifest.background?.scripts;
  return chromiumManifest;
}

function firefoxManifestFromSource(manifest, key, sourceDir) {
  const firefoxManifestPath = path.join(sourceDir, "manifest.firefox.json");
  if (fs.existsSync(firefoxManifestPath)) {
    return readJson(firefoxManifestPath);
  }
  const firefoxManifest = JSON.parse(JSON.stringify(manifest));
  if (key === "telegram") {
    firefoxManifest.background = {
      scripts: ["browser-compat.js", "keyword-filter-config.js", "background.js"],
    };
  }
  return firefoxManifest;
}

function manifestFromSource(manifest, key, target, sourceDir) {
  if (target === "firefox") return firefoxManifestFromSource(manifest, key, sourceDir);
  return chromiumManifestFromSource(manifest);
}

function applyBuildConfigToManifest(manifest, buildConfig) {
  const output = JSON.parse(JSON.stringify(manifest));
  output.host_permissions = (output.host_permissions || []).map((permission) =>
    permission === `${SIGNAL_RELAY_PLACEHOLDER_ORIGIN}/*`
      ? `${buildConfig.signalRelayOrigin}/*`
      : permission
  );
  return output;
}

function validateVersion(version, label) {
  const parts = String(version || "").split(".");
  if (parts.length < 1 || parts.length > 4 || parts.some((part) => !/^\d+$/.test(part))) {
    throw new Error(`${label} has invalid Chromium extension version: ${version}`);
  }
  for (const part of parts) {
    const value = Number(part);
    if (!Number.isInteger(value) || value < 0 || value > 65535) {
      throw new Error(`${label} version part is outside Chromium's 0-65535 range: ${version}`);
    }
  }
}

function validateManifestReferences(manifest, rootDir, label) {
  if (manifest.manifest_version !== 3) {
    throw new Error(`${label} must use Manifest V3.`);
  }
  if (!manifest.name || manifest.name.length > 75) {
    throw new Error(`${label} manifest name is missing or too long.`);
  }
  if (!manifest.description || manifest.description.length > 132) {
    throw new Error(`${label} manifest description is missing or too long.`);
  }
  validateVersion(manifest.version, label);

  for (const size of ICON_SIZES) {
    const iconPath = manifest.icons?.[size];
    const actionIconPath = manifest.action?.default_icon?.[size];
    if (!iconPath) throw new Error(`${label} manifest is missing ${size}px store icon.`);
    if (!actionIconPath) throw new Error(`${label} manifest is missing ${size}px toolbar icon.`);
    ensureFile(path.join(rootDir, iconPath), `${label} ${size}px store icon`);
    ensureFile(path.join(rootDir, actionIconPath), `${label} ${size}px toolbar icon`);
  }

  if (manifest.action?.default_popup) {
    ensureFile(path.join(rootDir, manifest.action.default_popup), `${label} action popup`);
  }
  if (manifest.background?.service_worker) {
    ensureFile(path.join(rootDir, manifest.background.service_worker), `${label} service worker`);
  }
  for (const scriptPath of manifest.background?.scripts || []) {
    ensureFile(path.join(rootDir, scriptPath), `${label} background script`);
  }
  if (!manifest.background?.service_worker && !(manifest.background?.scripts || []).length) {
    throw new Error(`${label} manifest is missing a background worker or script.`);
  }
  for (const entry of manifest.content_scripts || []) {
    for (const scriptPath of entry.js || []) {
      ensureFile(path.join(rootDir, scriptPath), `${label} content script`);
    }
  }
}

function runtimeFilesFromManifest(manifest) {
  const files = new Set();
  if (manifest.background?.service_worker) {
    files.add(manifest.background.service_worker);
  }
  for (const scriptPath of manifest.background?.scripts || []) {
    files.add(scriptPath);
  }
  if (manifest.action?.default_popup) {
    files.add(manifest.action.default_popup);
  }
  for (const entry of manifest.content_scripts || []) {
    for (const scriptPath of entry.js || []) files.add(scriptPath);
    for (const stylePath of entry.css || []) files.add(stylePath);
  }
  return files;
}

function assertNoPrivateFiles(buildDir, storeName) {
  const forbidden = new Set(["tools", "reports", "private-evidence", "private-evidence-template"]);
  const entries = fs.readdirSync(buildDir, { withFileTypes: true });
  for (const entry of entries) {
    if (forbidden.has(entry.name)) {
      throw new Error(`${storeName} package must not include ${entry.name}.`);
    }
  }
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < table.length; i += 1) {
    let value = i;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
    }
    table[i] = value >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = CRC32_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const value = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const year = Math.min(2107, Math.max(1980, value.getFullYear()));
  const month = value.getMonth() + 1;
  const day = value.getDate();
  const hours = value.getHours();
  const minutes = value.getMinutes();
  const seconds = Math.floor(value.getSeconds() / 2);
  return {
    time: (hours << 11) | (minutes << 5) | seconds,
    date: ((year - 1980) << 9) | (month << 5) | day,
  };
}

function collectZipFiles(rootDir, relativeDir = "") {
  const entries = fs.readdirSync(path.join(rootDir, relativeDir), { withFileTypes: true })
    .filter((entry) => entry.name !== ".DS_Store")
    .sort((left, right) => left.name.localeCompare(right.name));
  const files = [];
  for (const entry of entries) {
    const relativePath = path.join(relativeDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectZipFiles(rootDir, relativePath));
    } else if (entry.isFile()) {
      files.push(relativePath);
    }
  }
  return files;
}

function createStoreZip(buildDir, zipPath) {
  const chunks = [];
  const centralDirectory = [];
  let offset = 0;

  for (const relativePath of collectZipFiles(buildDir)) {
    const absolutePath = path.join(buildDir, relativePath);
    const data = fs.readFileSync(absolutePath);
    const name = Buffer.from(relativePath.split(path.sep).join("/"));
    const stat = fs.statSync(absolutePath);
    const { time, date } = dosDateTime(stat.mtime);
    const checksum = crc32(data);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(time, 10);
    localHeader.writeUInt16LE(date, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(data.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(name.length, 26);
    localHeader.writeUInt16LE(0, 28);
    chunks.push(localHeader, name, data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(time, 12);
    centralHeader.writeUInt16LE(date, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(data.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(name.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    centralDirectory.push(centralHeader, name);

    offset += localHeader.length + name.length + data.length;
  }

  const centralDirectoryOffset = offset;
  const centralDirectorySize = centralDirectory.reduce((sum, chunk) => sum + chunk.length, 0);
  const fileCount = centralDirectory.filter((_, index) => index % 2 === 0).length;
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0);
  endRecord.writeUInt16LE(0, 4);
  endRecord.writeUInt16LE(0, 6);
  endRecord.writeUInt16LE(fileCount, 8);
  endRecord.writeUInt16LE(fileCount, 10);
  endRecord.writeUInt32LE(centralDirectorySize, 12);
  endRecord.writeUInt32LE(centralDirectoryOffset, 16);
  endRecord.writeUInt16LE(0, 20);

  fs.writeFileSync(zipPath, Buffer.concat([...chunks, ...centralDirectory, endRecord]));
}

function zipDirectory(buildDir, zipPath, storeName) {
  fs.rmSync(zipPath, { force: true });
  createStoreZip(buildDir, zipPath);
  ensureFile(zipPath, `${storeName} ZIP`);
}

function packageExtension(key, options) {
  const config = EXTENSIONS[key];
  if (!config) throw new Error(`Unknown package target: ${key}`);
  const buildConfig = extensionBuildConfig();
  const sourceManifest = readJson(path.join(config.sourceDir, "manifest.json"));
  validateManifestReferences(sourceManifest, config.sourceDir, sourceManifest.name || config.slug);

  const manifest = applyBuildConfigToManifest(
    manifestFromSource(sourceManifest, key, options.manifestTarget || "chromium", config.sourceDir),
    buildConfig,
  );
  const buildDir = path.join(options.outputRoot, `${config.slug}-${manifest.version}`);
  const zipPath = `${buildDir}.zip`;

  emptyDir(buildDir);
  const runtimeFiles = new Set([
    ...runtimeFilesFromManifest(sourceManifest),
    ...(config.extraFiles || []),
  ]);
  for (const filePath of runtimeFiles) {
    copyFile(config.sourceDir, buildDir, filePath, buildConfig);
  }
  for (const dirPath of config.dirs) {
    copyDir(config.sourceDir, buildDir, dirPath, buildConfig);
  }
  fs.writeFileSync(path.join(buildDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

  validateManifestReferences(manifest, buildDir, manifest.name || config.slug);
  if (options.manifestTarget !== "firefox" && manifest.browser_specific_settings) {
    throw new Error(`${manifest.name} package manifest still has browser_specific_settings.`);
  }
  if (options.manifestTarget !== "firefox" && manifest.background?.scripts) {
    throw new Error(`${manifest.name} Chromium package manifest still has background scripts.`);
  }
  if (options.manifestTarget === "firefox" && manifest.background?.service_worker) {
    throw new Error(`${manifest.name} Firefox package manifest still has a background service worker.`);
  }
  assertNoPrivateFiles(buildDir, options.storeName);
  zipDirectory(buildDir, zipPath, options.storeName);

  return {
    name: manifest.name,
    version: manifest.version,
    buildDir,
    zipPath,
    releaseConfigured: buildConfig.releaseConfigured,
  };
}

function parseTargets(argv, usage, defaultTarget = "all", allowedTargets = Object.keys(EXTENSIONS)) {
  const allowed = new Set(allowedTargets);
  const target = argv[2] || defaultTarget;
  if (target === "--help" || target === "-h") {
    console.log(usage);
    process.exit(0);
  }
  if (target === "all") return Object.keys(EXTENSIONS).filter((key) => allowed.has(key));
  if (EXTENSIONS[target] && allowed.has(target)) return [target];
  throw new Error(`Unknown package target: ${target}`);
}

function packageExtensions({
  argv,
  outputSubdir,
  storeName,
  usage,
  manifestTarget = "chromium",
  defaultTarget = "all",
  allowedTargets = Object.keys(EXTENSIONS),
}) {
  const outputRoot = path.join(REPO_ROOT, "dist", outputSubdir);
  const targets = parseTargets(argv, usage, defaultTarget, allowedTargets);
  fs.mkdirSync(outputRoot, { recursive: true });
  return targets.map((target) => packageExtension(target, { outputRoot, storeName, manifestTarget }));
}

function printPackages(storeName, packages) {
  console.log(`${storeName} packages:`);
  for (const item of packages) {
    console.log(`- ${item.name} ${item.version}`);
    console.log(`  build: ${path.relative(REPO_ROOT, item.buildDir)}`);
    console.log(`  zip:   ${path.relative(REPO_ROOT, item.zipPath)}`);
    if (!item.releaseConfigured) {
      console.log("  note: Signal Bot relay uses the public placeholder; set GRPSIGNAL_SIGNAL_RELAY_URL for store upload.");
    }
  }
}

module.exports = {
  packageExtensions,
  printPackages,
};
