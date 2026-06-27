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

function assertNotIncludes(name, text, needle) {
  if (text.includes(needle)) throw new Error(`${name}: unexpectedly includes ${needle}`);
}

function assertMatch(name, text, pattern) {
  if (!pattern.test(text)) throw new Error(`${name}: missing pattern ${pattern}`);
}

function normalizePilotState(input, nowMs) {
  if (input.state === "free_sandbox" && input.pilot_ends_at && Date.parse(input.pilot_ends_at) < nowMs) {
    return "upgrade_required";
  }
  return input.state;
}

function allowsActivation(state) {
  return ["free_sandbox", "trial_limited", "active_paid", "past_due_grace", "canceled"].includes(state);
}

const migration = read("migrations/20260626090000_activation_tickets.sql");
const schema = read("schema.sql");
const shared = read("functions/_shared/license.ts");
const createTicket = read("functions/create-activation-ticket/index.ts");
const redeemTicket = read("functions/redeem-activation-ticket/index.ts");
const activateLicense = read("functions/activate-license/index.ts");
const licenseStatus = read("functions/license-status/index.ts");
const accountPage = read("../app/account/AccountContent.tsx");
const translations = read("../lib/translations.ts");

for (const [name, sql] of [["migration", migration], ["schema", schema]]) {
  assertIncludes(name, sql, "public.activation_tickets");
  assertIncludes(name, sql, "ticket_hash text not null unique");
  assertIncludes(name, sql, "user_id uuid not null references auth.users(id)");
  assertIncludes(name, sql, "license_id uuid not null references public.licenses(id)");
  assertIncludes(name, sql, "expires_at timestamptz not null");
  assertIncludes(name, sql, "used_at timestamptz");
  assertIncludes(name, sql, "used_device_id text");
  assertIncludes(name, sql, "used_device_name text");
  assertIncludes(name, sql, "enable row level security");
}
assertIncludes("migration", migration, "add column if not exists device_name text");
assertIncludes("migration", migration, "grant select, insert, update, delete on public.activation_tickets to service_role");
assertIncludes("migration", migration, "revoke all on public.activation_tickets from anon, authenticated");
assertIncludes("schema", schema, "device_name text");
assertNotIncludes("migration", migration, "license_key");
assertNotIncludes("migration", migration, "activation_token");
assertNotIncludes("migration", migration, "entitlement");

assertIncludes("shared", shared, "state = \"upgrade_required\"");
assertIncludes("shared", shared, "stateAllowsActivation(state: LicenseState)");
assertIncludes("shared", shared, "state === \"free_sandbox\"");
assertIncludes("shared", shared, "state === \"active_paid\"");
assertIncludes("shared", shared, "accessPath === \"lifetime\"");
assertIncludes("shared", shared, "activateLicenseForDevice");
assertIncludes("shared", shared, "activationStatusPayload");
assertIncludes("shared", shared, "signedEntitlementForLicense");
assertIncludes("shared", shared, "device_name");
assertIncludes("shared", shared, "randomToken(\"gsa\")");
assertIncludes("shared", shared, "DEFAULT_MAX_DEVICES = 2");
assertIncludes("shared", shared, ".eq(\"device_id\", deviceId)");
assertIncludes("shared", shared, "error: existingError");
assertIncludes("shared", shared, "const existingIsActive = Boolean(existing && !existing.revoked_at)");
assertIncludes("shared", shared, "revoked_at: null");
assertIncludes("shared", shared, "!existingIsActive && (count ?? 0) >= Number(license.max_devices ?? DEFAULT_MAX_DEVICES)");
assertNotIncludes("shared", shared, ".eq(\"device_id\", deviceId)\n    .is(\"revoked_at\", null)\n    .maybeSingle();");

assertIncludes("create-ticket", createTicket, "requireUser(req)");
assertIncludes("create-ticket", createTicket, "normalizeLicenseState");
assertIncludes("create-ticket", createTicket, "stateAllowsActivation");
assertIncludes("create-ticket", createTicket, "randomToken(\"gst\")");
assertIncludes("create-ticket", createTicket, "sha256Hex(ticket)");
assertIncludes("create-ticket", createTicket, "activation_tickets");
assertIncludes("create-ticket", createTicket, "license_id: activeLicense.id");
assertIncludes("create-ticket", createTicket, "grpsignal://activate?ticket=");
assertIncludes("create-ticket", createTicket, "upgrade_required");
assertMatch("create-ticket", createTicket, /Math\.min\(configured,\s*60\)/);
assertNotIncludes("create-ticket", createTicket, "licenseKey");
assertNotIncludes("create-ticket", createTicket, "license_key");

assertIncludes("redeem-ticket", redeemTicket, "adminClient()");
assertIncludes("redeem-ticket", redeemTicket, "ticket.startsWith(\"gst_\")");
assertIncludes("redeem-ticket", redeemTicket, "sha256Hex(ticket)");
assertIncludes("redeem-ticket", redeemTicket, ".eq(\"ticket_hash\", ticketHash)");
assertIncludes("redeem-ticket", redeemTicket, ".is(\"used_at\", null)");
assertIncludes("redeem-ticket", redeemTicket, ".gt(\"expires_at\", now)");
assertIncludes("redeem-ticket", redeemTicket, "used_at: now");
assertIncludes("redeem-ticket", redeemTicket, "used_device_id: deviceId");
assertIncludes("redeem-ticket", redeemTicket, "used_device_name: deviceName");
assertIncludes("redeem-ticket", redeemTicket, "Activation ticket is invalid, expired, or already used.");
assertIncludes("redeem-ticket", redeemTicket, "license.user_id !== row.user_id");
assertIncludes("redeem-ticket", redeemTicket, "activateLicenseForDevice");
assertIncludes("redeem-ticket", redeemTicket, "activationStatusPayload");
assertIncludes("redeem-ticket", redeemTicket, "upgrade_required");
assertNotIncludes("redeem-ticket", redeemTicket, "licenseKey");
assertNotIncludes("redeem-ticket", redeemTicket, "license_key");

assertIncludes("activate-license", activateLicense, "activateLicenseForDevice");
assertIncludes("activate-license", activateLicense, "activationStatusPayload");
assertIncludes("activate-license", activateLicense, "normalizeDeviceName");
assertIncludes("license-status", licenseStatus, "activationStatusPayload");
assertIncludes("account-page", accountPage, "createActivationTicket");
assertIncludes("account-page", accountPage, "sendActivationToLocalHelper");
assertIncludes("account-page", accountPage, "http://127.0.0.1:17872/local/v1/activation-ticket");
assertIncludes("account-page", accountPage, "window.location.href = link.activationUrl");
assertIncludes("account-page", accountPage, "account-section-head");
assertIncludes("account-page", accountPage, "d.account.deviceUsage");
assertIncludes("account-page", accountPage, "d.account.activateHelper");
assertIncludes("translations", translations, "{used} / {max} devices used");
assertIncludes("translations", translations, "Activate Helper on this device");
assertIncludes("translations", translations, "Helper received the activation link");

const now = Date.parse("2026-06-26T00:00:00.000Z");
const activePilot = normalizePilotState({ state: "free_sandbox", pilot_ends_at: "2026-07-01T00:00:00.000Z" }, now);
const expiredPilot = normalizePilotState({ state: "free_sandbox", pilot_ends_at: "2026-06-01T00:00:00.000Z" }, now);
if (activePilot !== "free_sandbox" || !allowsActivation(activePilot)) throw new Error("active free pilot should allow activation");
if (expiredPilot !== "upgrade_required" || allowsActivation(expiredPilot)) throw new Error("expired pilot should resolve to upgrade_required");
if (!allowsActivation("active_paid")) throw new Error("paid access should allow activation");
if (!allowsActivation("past_due_grace")) throw new Error("paid grace access should allow activation");
if (!shared.includes("lifetimeCoreLocalApp: accessPath === \"lifetime\"")) throw new Error("lifetime access path should stay represented in limits");

console.log("Activation ticket static checks passed.");
