#!/usr/bin/env node

const { packageExtensions, printPackages } = require("./extension-packager");

const STORE_NAME = "Edge Add-ons";

const USAGE = [
  "Usage:",
  "  node tools/package-edge-add-ons.js [telegram]",
  "",
  "Builds Edge Add-ons upload ZIPs in dist/edge-add-ons/.",
  "Edge support is production-scoped to the Telegram monitor for this pass.",
].join("\n");

try {
  const packages = packageExtensions({
    argv: process.argv,
    outputSubdir: "edge-add-ons",
    storeName: STORE_NAME,
    usage: USAGE,
    defaultTarget: "telegram",
    allowedTargets: ["telegram"],
  });
  printPackages(STORE_NAME, packages);
} catch (error) {
  console.error(error?.message || error);
  process.exit(1);
}
