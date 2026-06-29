import type { LicenseConfig, SignedEntitlement } from "./types";

const LICENSE_DEVICE_KEY = "grpsignal_license_device_id_v1";
const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
const LICENSE_FUNCTIONS_URL = (env?.VITE_SUPABASE_FUNCTIONS_URL ?? "").replace(/\/+$/, "");
const ENTITLEMENT_PUBLIC_JWK = env?.VITE_GRPSIGNAL_ENTITLEMENT_PUBLIC_JWK ?? "";

export function stableLicenseDeviceId(): string {
  const existing = localStorage.getItem(LICENSE_DEVICE_KEY);
  if (existing) return existing;
  const next =
    typeof crypto.randomUUID === "function"
      ? `gsd_${crypto.randomUUID()}`
      : `gsd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
  localStorage.setItem(LICENSE_DEVICE_KEY, next);
  return next;
}

export function licenseDeviceName(): string {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform || navigator.platform || "this device";
  const name = `grpsignal Helper on ${platform}`.replace(/\s+/g, " ").trim();
  return name.slice(0, 120);
}

export function entitlementVerifierProblem(): string | null {
  if (!ENTITLEMENT_PUBLIC_JWK) {
    return "This Helper build cannot verify grpsignal access. Reinstall the latest Helper.";
  }
  try {
    const jwk = JSON.parse(ENTITLEMENT_PUBLIC_JWK) as Record<string, unknown>;
    if (
      jwk.kty !== "EC" ||
      jwk.crv !== "P-256" ||
      typeof jwk.x !== "string" ||
      typeof jwk.y !== "string" ||
      typeof jwk.d === "string"
    ) {
      return "This Helper build has an invalid entitlement verifier. Reinstall the latest Helper.";
    }
  } catch {
    return "This Helper build has an invalid entitlement verifier. Reinstall the latest Helper.";
  }
  return null;
}

export async function activateWithLicenseKey(licenseKey: string, deviceId = stableLicenseDeviceId()): Promise<LicenseConfig> {
  const payload = await callLicenseFunction("activate-license", {
    licenseKey,
    deviceId,
    deviceName: licenseDeviceName(),
  });
  const signedEntitlement = await verifySignedEntitlement(payload.signedEntitlement);
  return licenseRecordFromStatus(payload, String(payload.activationToken), deviceId, signedEntitlement);
}

export async function redeemActivationTicket(ticket: string, deviceId = stableLicenseDeviceId()): Promise<LicenseConfig> {
  const payload = await callLicenseFunction("redeem-activation-ticket", {
    ticket,
    deviceId,
    deviceName: licenseDeviceName(),
  });
  const signedEntitlement = await verifySignedEntitlement(payload.signedEntitlement);
  return licenseRecordFromStatus(payload, String(payload.activationToken), deviceId, signedEntitlement);
}

export async function refreshLicenseActivation(localLicense: LicenseConfig): Promise<LicenseConfig> {
  const payload = await callLicenseFunction("license-status", {
    activationToken: localLicense.activationToken,
  });
  const signedEntitlement = await verifySignedEntitlement(payload.signedEntitlement);
  return licenseRecordFromStatus(payload, localLicense.activationToken, localLicense.deviceId, signedEntitlement);
}

export function activationTicketFromUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "grpsignal:") return null;
    const target = url.hostname || url.pathname.replace(/^\/+/, "");
    if (target !== "activate") return null;
    const ticket = url.searchParams.get("ticket")?.trim() ?? "";
    if (!ticket.startsWith("gst_") || ticket.length < 24 || ticket.length > 140) return null;
    return ticket;
  } catch {
    return null;
  }
}

async function callLicenseFunction(path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!LICENSE_FUNCTIONS_URL) {
    throw new Error("VITE_SUPABASE_FUNCTIONS_URL is not configured for this Helper build.");
  }
  const response = await fetch(`${LICENSE_FUNCTIONS_URL}/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.ok === false) {
    throw new Error(payload.error || `${path}_failed_${response.status}`);
  }
  return payload;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const input = value as Record<string, unknown>;
  return `{${Object.keys(input)
    .filter((key) => input[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(input[key])}`)
    .join(",")}}`;
}

function base64UrlBytes(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
}

async function verifySignedEntitlement(envelope: unknown): Promise<SignedEntitlement> {
  if (!ENTITLEMENT_PUBLIC_JWK) {
    throw new Error("Entitlement public key is not configured in the helper build.");
  }
  const signed = envelope as SignedEntitlement;
  if (!signed?.payload || signed.alg !== "ES256" || !signed.signature) {
    throw new Error("Signed entitlement payload is missing.");
  }
  const publicKey = await crypto.subtle.importKey(
    "jwk",
    JSON.parse(ENTITLEMENT_PUBLIC_JWK),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  const ok = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    publicKey,
    base64UrlBytes(signed.signature),
    new TextEncoder().encode(canonicalJson(signed.payload)),
  );
  if (!ok) throw new Error("Signed entitlement verification failed.");
  const offlineUntilMs = Date.parse(String(signed.payload.offlineUntil || ""));
  if (signed.payload.active !== true || !Number.isFinite(offlineUntilMs) || offlineUntilMs <= Date.now()) {
    throw new Error("Signed entitlement is expired.");
  }
  return signed;
}

function licenseRecordFromStatus(
  payload: Record<string, unknown>,
  activationToken: string,
  deviceId: string,
  signedEntitlement: SignedEntitlement,
): LicenseConfig {
  const entitlement = signedEntitlement.payload;
  return {
    activationToken,
    deviceId,
    state: String(payload.state ?? entitlement.state),
    accessPath: String(payload.accessPath ?? entitlement.accessPath),
    limits: (payload.limits ?? entitlement.limits) as Record<string, unknown>,
    currentPeriodEnd: (payload.current_period_end ?? entitlement.currentPeriodEnd ?? null) as string | null,
    graceEndsAt: (payload.grace_ends_at ?? entitlement.graceEndsAt ?? null) as string | null,
    pilotEndsAt: (payload.pilot_ends_at ?? payload.expires_at ?? entitlement.pilotEndsAt ?? entitlement.expiresAt ?? null) as string | null,
    supportUntil: (payload.support_until ?? entitlement.supportUntil ?? null) as string | null,
    checkedAt: (payload.checked_at ?? entitlement.issuedAt ?? new Date().toISOString()) as string,
    refreshAfter: entitlement.refreshAfter,
    offlineUntil: entitlement.offlineUntil,
    signedEntitlement,
    lastError: null,
  };
}
