import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

function read(path) {
  return readFileSync(resolve(root, path), "utf8");
}

function assertIncludes(name, text, needle) {
  if (!text.includes(needle)) throw new Error(`${name}: missing ${needle}`);
}

const rustQueue = read("src-tauri/src/deep_link.rs");
const rustLib = read("src-tauri/src/lib.rs");
const rustCommands = read("src-tauri/src/commands.rs");
const rustServer = read("src-tauri/src/server.rs");
const licenseActivation = read("src/licenseActivation.ts");
const state = read("src/state.tsx");
const settings = read("src/sections/Settings.tsx");
const packageJson = read("package.json");
const entitlementEnvCheck = read("tools/check-entitlement-env.mjs");

assertIncludes("deep_link.rs", rustQueue, "PENDING_DEEP_LINKS");
assertIncludes("deep_link.rs", rustQueue, "push_pending");
assertIncludes("deep_link.rs", rustQueue, "take_pending");
assertIncludes("deep_link.rs", rustQueue, "urls_from_args");
assertIncludes("deep_link.rs", rustQueue, "activation_url_from_ticket");
assertIncludes("lib.rs", rustLib, "deep_link::push_pending(&urls)");
assertIncludes("lib.rs", rustLib, "commands::take_pending_deep_links");
assertIncludes("commands.rs", rustCommands, "pub fn take_pending_deep_links()");
assertIncludes("commands.rs", rustCommands, "crate::deep_link::take_pending()");
assertIncludes("server.rs", rustServer, "/local/v1/activation-ticket");
assertIncludes("server.rs", rustServer, "website_activation_origin");
assertIncludes("server.rs", rustServer, "activation handoff requires grpsignal origin");
assertIncludes("server.rs", rustServer, "handle_activation_ticket");
assertIncludes("server.rs", rustServer, "Access-Control-Allow-Private-Network");
assertIncludes("licenseActivation.ts", licenseActivation, "url.hostname || url.pathname");
assertIncludes("licenseActivation.ts", licenseActivation, "entitlementVerifierProblem");
assertIncludes("state.tsx", state, "take_pending_deep_links");
assertIncludes("state.tsx", state, "drainPendingDeepLinks");
assertIncludes("state.tsx", state, "window.setInterval");
assertIncludes("state.tsx", state, "grpsignal-deep-link");
assertIncludes("state.tsx", state, "deepLink.onOpenUrl");
assertIncludes("state.tsx", state, "Activating grpsignal access...");
assertIncludes("Settings.tsx", settings, "entitlementVerifierProblem");
assertIncludes("Settings.tsx", settings, "licenseError");
assertIncludes("package.json", packageJson, "node ./tools/check-entitlement-env.mjs && tsc && vite build");
assertIncludes("check-entitlement-env.mjs", entitlementEnvCheck, "VITE_GRPSIGNAL_ENTITLEMENT_PUBLIC_JWK");
assertIncludes("check-entitlement-env.mjs", entitlementEnvCheck, "Workspace Helper entitlement verifier configured");

console.log("Workspace Helper deep-link activation checks passed.");
