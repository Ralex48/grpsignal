#!/usr/bin/env node

const { packageExtensions, printPackages } = require("./extension-packager");

const STORE_NAME = "Firefox Add-ons";

const USAGE = [
  "Usage:",
  "  node tools/package-firefox-add-ons.js [telegram]",
  "",
  "Builds Firefox Add-ons upload ZIPs in dist/firefox-add-ons/.",
  "Firefox support is production-scoped to the Telegram monitor for this pass.",
].join("\n");

try {
  const packages = packageExtensions({
    argv: process.argv,
    outputSubdir: "firefox-add-ons",
    storeName: STORE_NAME,
    usage: USAGE,
    manifestTarget: "firefox",
    defaultTarget: "telegram",
    allowedTargets: ["telegram"],
  });
  printPackages(STORE_NAME, packages);
} catch (error) {
  console.error(error?.message || error);
  process.exit(1);
}
