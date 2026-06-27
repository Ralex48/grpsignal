import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

function parseEnvFile(path) {
  if (!existsSync(path)) return {};
  const entries = {};
  for (const rawLine of readFileSync(path, "utf8").split(/\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const index = line.indexOf("=");
    if (index <= 0) continue;
    const key = line.slice(0, index).trim();
    let value = line.slice(index + 1).trim();
    if (
      (value.startsWith("'") && value.endsWith("'")) ||
      (value.startsWith("\"") && value.endsWith("\""))
    ) {
      value = value.slice(1, -1);
    }
    entries[key] = value;
  }
  return entries;
}

function entitlementPublicJwk() {
  const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
  const envFiles = [".env.local", ".env.production", ".env"].map((name) => parseEnvFile(resolve(root, name)));
  return process.env.VITE_GRPSIGNAL_ENTITLEMENT_PUBLIC_JWK ||
    envFiles.find((env) => env.VITE_GRPSIGNAL_ENTITLEMENT_PUBLIC_JWK)?.VITE_GRPSIGNAL_ENTITLEMENT_PUBLIC_JWK ||
    "";
}

function fail(message) {
  console.error(`Workspace Helper entitlement verifier misconfigured: ${message}`);
  process.exit(1);
}

const raw = entitlementPublicJwk();
if (!raw) fail("VITE_GRPSIGNAL_ENTITLEMENT_PUBLIC_JWK is missing.");

let jwk;
try {
  jwk = JSON.parse(raw);
} catch {
  fail("VITE_GRPSIGNAL_ENTITLEMENT_PUBLIC_JWK is not valid JSON.");
}

if (jwk.kty !== "EC" || jwk.crv !== "P-256" || typeof jwk.x !== "string" || typeof jwk.y !== "string") {
  fail("expected an EC P-256 public JWK with x and y coordinates.");
}
if (jwk.d) fail("public JWK must not include the private d coordinate.");

const fingerprint = createHash("sha256")
  .update(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y }))
  .digest("hex")
  .slice(0, 12);

console.log(`Workspace Helper entitlement verifier configured (${fingerprint}).`);
