#!/usr/bin/env node

const { packageExtensions, printPackages } = require("./extension-packager");

const STORE_NAME = "Chrome Web Store";

const USAGE = [
  "Usage:",
  "  node tools/package-chrome-web-store.js [telegram|all]",
  "",
  "Builds Chrome Web Store upload ZIPs in dist/chrome-web-store/.",
].join("\n");

try {
  const packages = packageExtensions({
    argv: process.argv,
    outputSubdir: "chrome-web-store",
    storeName: STORE_NAME,
    usage: USAGE,
    allowedTargets: ["telegram"],
  });
  printPackages(STORE_NAME, packages);
} catch (error) {
  console.error(error?.message || error);
  process.exit(1);
}
