import { createClient } from "https://esm.sh/@supabase/supabase-js@2.108.1";

export type AccessPath = "free" | "monthly" | "annual" | "lifetime";
export type LicenseState =
  | "free_sandbox"
  | "trial_limited"
  | "pending_payment"
  | "active_paid"
  | "past_due_grace"
  | "canceled"
  | "locked"
  | "upgrade_required";
export type Provider = "stripe" | "paypal";
export type LicenseRecord = Record<string, unknown> & {
  id?: string;
  state: LicenseState;
  access_path?: AccessPath;
  trial_ends_at?: string | null;
  grace_ends_at?: string | null;
  current_period_end?: string | null;
  pilot_ends_at?: string | null;
  support_until?: string | null;
  max_devices?: number;
};

export const TRIAL_DAYS = 7;
export const OFFLINE_GRACE_DAYS = 7;
export const FREE_PILOT_DAYS = 180;
export const DEFAULT_MAX_DEVICES = 2;
export const ENTITLEMENT_SCHEMA_VERSION = 1;

export const corsHeaders = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, x-client-info, apikey, content-type, x-grpsignal-activation, stripe-signature, paypal-auth-algo, paypal-cert-url, paypal-transmission-id, paypal-transmission-sig, paypal-transmission-time",
  "access-control-allow-methods": "GET, POST, OPTIONS",
};

export function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "content-type": "application/json" },
  });
}

export function badRequest(message: string, status = 400) {
  return json({ ok: false, error: message }, status);
}

export function errorMessage(error: unknown, fallback: string) {
  if (error instanceof Error) return error.message;
  if (typeof error === "string" && error) return error;
  if (error && typeof error === "object") {
    const candidate = (error as { message?: unknown; error?: unknown; details?: unknown }).message ??
      (error as { error?: unknown }).error ??
      (error as { details?: unknown }).details;
    if (typeof candidate === "string" && candidate) return candidate;
  }
  return fallback;
}

export function adminClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const key = serviceRoleKey();
  if (!url || !key) throw new Error("SUPABASE_URL and a service-role key are required.");
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

function serviceRoleKey() {
  const custom = Deno.env.get("GRPSIGNAL_SUPABASE_SERVICE_ROLE_KEY");
  if (custom) return custom;
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SECRET_KEY");
  if (legacy) return legacy;
  const rawSecretKeys = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (!rawSecretKeys) return "";
  try {
    const secretKeys = JSON.parse(rawSecretKeys) as Record<string, unknown>;
    const defaultKey = secretKeys.default;
    if (typeof defaultKey === "string" && defaultKey) return defaultKey;
    const firstKey = Object.values(secretKeys).find((value) => typeof value === "string" && value);
    return typeof firstKey === "string" ? firstKey : "";
  } catch {
    return "";
  }
}

export async function requireUser(req: Request) {
  const authHeader = req.headers.get("authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) throw new Error("Authentication required.");
  const supabase = adminClient();
  const token = authHeader.slice("bearer ".length);
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) throw new Error("Authentication required.");
  return { supabase, user: data.user };
}

export function addDays(date: Date, days: number) {
  return new Date(date.getTime() + days * 24 * 60 * 60 * 1000).toISOString();
}

export function freePilotEndsAt(now = new Date()) {
  const fixed = Deno.env.get("FREE_PILOT_ENDS_AT");
  if (fixed && Number.isFinite(Date.parse(fixed))) return new Date(fixed).toISOString();
  const rawDays = Number(Deno.env.get("FREE_PILOT_DAYS") ?? FREE_PILOT_DAYS);
  const days = Number.isFinite(rawDays) && rawDays > 0 ? rawDays : FREE_PILOT_DAYS;
  return addDays(now, days);
}

function minIso(...values: Array<string | null | undefined>) {
  const timestamps = values
    .map((value) => value ? Date.parse(value) : NaN)
    .filter((value) => Number.isFinite(value));
  if (!timestamps.length) return null;
  return new Date(Math.min(...timestamps)).toISOString();
}

function base64Url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const input = value as Record<string, unknown>;
  return `{${Object.keys(input)
    .filter((key) => input[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(input[key])}`)
    .join(",")}}`;
}

export async function sha256Hex(value: string) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomToken(prefix: string) {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const body = btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  return `${prefix}_${body}`;
}

export function accessLimits(accessPath: AccessPath, state: LicenseState) {
  const paid = state === "active_paid" || state === "past_due_grace" || (accessPath !== "free" && state === "canceled");
  const limitedActive = state === "free_sandbox" || state === "trial_limited";
  if (!paid) {
    return {
      telegram_monitoring: limitedActive,
      reports: true,
      exports: true,
      ai_review: false,
      local_ai_connection: limitedActive,
      signal_bot: limitedActive,
      max_devices: DEFAULT_MAX_DEVICES,
      max_sources: 1,
      max_matches: 5000,
      sources: 1,
      searches: 5,
      sourceMode: "single_source",
      csvPdfExports: true,
      localDashboard: true,
      cloudStorage: false,
      hostedAi: false,
      teamSeats: 1,
    };
  }
  return {
    telegram_monitoring: true,
    reports: true,
    exports: true,
    ai_review: false,
    local_ai_connection: true,
    signal_bot: true,
    max_devices: DEFAULT_MAX_DEVICES,
    max_sources: 8,
    max_matches: 50000,
    sources: 8,
    searches: 500,
    sourceMode: "multi_source",
    csvPdfExports: true,
    localDashboard: true,
    cloudStorage: false,
    hostedAi: false,
    teamSeats: 1,
    lifetimeCoreLocalApp: accessPath === "lifetime",
  };
}

export function stateAllowsActivation(state: LicenseState) {
  return state === "free_sandbox" || state === "trial_limited" || state === "active_paid" || state === "past_due_grace" || state === "canceled";
}

export function normalizeDeviceName(value: unknown) {
  const name = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  return name.slice(0, 120) || null;
}

export async function normalizeLicenseState(
  supabase: ReturnType<typeof adminClient>,
  license: Record<string, unknown>,
): Promise<LicenseRecord> {
  let state = String(license.state ?? "locked") as LicenseState;
  const now = Date.now();
  if (state === "free_sandbox" && license.pilot_ends_at && Date.parse(String(license.pilot_ends_at)) < now) {
    state = "upgrade_required";
  }
  if (state === "trial_limited" && license.trial_ends_at && Date.parse(String(license.trial_ends_at)) < now) {
    state = "locked";
  }
  if (state === "past_due_grace" && license.grace_ends_at && Date.parse(String(license.grace_ends_at)) < now) {
    state = "locked";
  }
  if (state === "canceled" && license.current_period_end && Date.parse(String(license.current_period_end)) < now) {
    state = "locked";
  }
  if (state !== license.state) {
    const { error } = await supabase.from("licenses").update({ state }).eq("id", license.id);
    if (error) throw error;
  }
  return { ...license, state } as LicenseRecord;
}

function entitlementActive(license: Record<string, unknown>, state: LicenseState, now = new Date()) {
  const nowMs = now.getTime();
  if (state === "free_sandbox" && license.pilot_ends_at && Date.parse(String(license.pilot_ends_at)) < nowMs) return false;
  if (state === "trial_limited" && license.trial_ends_at && Date.parse(String(license.trial_ends_at)) < nowMs) return false;
  if (state === "past_due_grace" && license.grace_ends_at && Date.parse(String(license.grace_ends_at)) < nowMs) return false;
  if (state === "canceled" && (!license.current_period_end || Date.parse(String(license.current_period_end)) < nowMs)) return false;
  return state === "free_sandbox" || state === "trial_limited" || state === "active_paid" || state === "past_due_grace" || state === "canceled";
}

function offlineUntilForLicense(license: Record<string, unknown>, state: LicenseState, now: Date) {
  const graceLimit = addDays(now, OFFLINE_GRACE_DAYS);
  if (state === "locked" || state === "pending_payment" || state === "upgrade_required") return now.toISOString();
  if (state === "free_sandbox") return minIso(graceLimit, license.pilot_ends_at as string | null | undefined) ?? graceLimit;
  if (state === "trial_limited") return minIso(graceLimit, license.trial_ends_at as string | null | undefined) ?? graceLimit;
  if (state === "past_due_grace") return minIso(graceLimit, license.grace_ends_at as string | null | undefined) ?? now.toISOString();
  if (state === "canceled") return minIso(graceLimit, license.current_period_end as string | null | undefined) ?? now.toISOString();
  return graceLimit;
}

async function entitlementSigningKey() {
  const raw = Deno.env.get("ENTITLEMENT_SIGNING_PRIVATE_JWK");
  if (!raw) throw new Error("ENTITLEMENT_SIGNING_PRIVATE_JWK is required.");
  const jwk = JSON.parse(raw);
  return crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
}

export async function signedEntitlementForLicense(
  license: Record<string, unknown>,
  activation: Record<string, unknown> | null,
) {
  const state = String(license.state ?? "locked") as LicenseState;
  const now = new Date();
  const issuedAt = now.toISOString();
  const refreshAfter = addDays(now, 1);
  const offlineUntil = offlineUntilForLicense(license, state, now);
  const active = entitlementActive(license, state, now) && Date.parse(offlineUntil) > now.getTime();
  const payload = {
    schemaVersion: ENTITLEMENT_SCHEMA_VERSION,
    licenseId: String(license.id ?? ""),
    activationId: activation?.id ? String(activation.id) : null,
    deviceId: activation?.device_id ? String(activation.device_id) : null,
    accessPath: String(license.access_path ?? "free"),
    state,
    active,
    limits: accessLimits(String(license.access_path ?? "free") as AccessPath, state),
    maxDevices: Number(license.max_devices ?? DEFAULT_MAX_DEVICES),
    issuedAt,
    refreshAfter,
    offlineUntil,
    currentPeriodEnd: license.current_period_end ?? null,
    graceEndsAt: license.grace_ends_at ?? null,
    pilotEndsAt: license.pilot_ends_at ?? null,
    expiresAt: license.pilot_ends_at ?? null,
    supportUntil: license.support_until ?? null,
  };
  const signatureBytes = new Uint8Array(await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    await entitlementSigningKey(),
    new TextEncoder().encode(canonicalJson(payload)),
  ));
  return {
    alg: "ES256",
    kid: Deno.env.get("ENTITLEMENT_SIGNING_KEY_ID") ?? "grpsignal-entitlement-v1",
    payload,
    signature: base64Url(signatureBytes),
  };
}

export async function activateLicenseForDevice(
  supabase: ReturnType<typeof adminClient>,
  license: Record<string, unknown>,
  deviceId: string,
  deviceName?: string | null,
) {
  const normalizedForActivation = await normalizeLicenseState(supabase, license);
  if (!stateAllowsActivation(normalizedForActivation.state)) {
    const error = new Error("License is not active.") as Error & { status?: number; state?: string };
    error.status = 403;
    error.state = normalizedForActivation.state;
    throw error;
  }
  const now = Date.now();
  if (normalizedForActivation.state === "trial_limited" && normalizedForActivation.trial_ends_at && Date.parse(normalizedForActivation.trial_ends_at) < now) {
    const error = new Error("Trial has ended.") as Error & { status?: number; state?: string };
    error.status = 403;
    error.state = normalizedForActivation.state;
    throw error;
  }
  if (normalizedForActivation.state === "past_due_grace" && normalizedForActivation.grace_ends_at && Date.parse(normalizedForActivation.grace_ends_at) < now) {
    const error = new Error("Grace period has ended.") as Error & { status?: number; state?: string };
    error.status = 403;
    error.state = normalizedForActivation.state;
    throw error;
  }
  if (normalizedForActivation.state === "canceled" && (!normalizedForActivation.current_period_end || Date.parse(normalizedForActivation.current_period_end) < now)) {
    const error = new Error("License is canceled.") as Error & { status?: number; state?: string };
    error.status = 403;
    error.state = normalizedForActivation.state;
    throw error;
  }

  const { data: existing, error: existingError } = await supabase
    .from("license_activations")
    .select("*")
    .eq("license_id", license.id)
    .eq("device_id", deviceId)
    .maybeSingle();
  if (existingError) throw existingError;
  const existingIsActive = Boolean(existing && !existing.revoked_at);

  const { count, error: countError } = await supabase
    .from("license_activations")
    .select("id", { count: "exact", head: true })
    .eq("license_id", license.id)
    .is("revoked_at", null);
  if (countError) throw countError;
  if (!existingIsActive && (count ?? 0) >= Number(license.max_devices ?? DEFAULT_MAX_DEVICES)) {
    const error = new Error("Device limit reached. Revoke a device in your account before activating another one.") as Error & { status?: number };
    error.status = 403;
    throw error;
  }

  const activationToken = randomToken("gsa");
  const activationHash = await sha256Hex(activationToken);
  const payload: Record<string, unknown> = {
    license_id: license.id,
    device_id: deviceId,
    activation_token_hash: activationHash,
    last_seen_at: new Date().toISOString(),
    revoked_at: null,
  };
  const normalizedDeviceName = normalizeDeviceName(deviceName);
  if (normalizedDeviceName) payload.device_name = normalizedDeviceName;

  const { error: activationError } = existing
    ? await supabase.from("license_activations").update(payload).eq("id", existing.id)
    : await supabase.from("license_activations").insert(payload);
  if (activationError) throw activationError;
  const { data: activation, error: activationReadError } = await supabase
    .from("license_activations")
    .select("*")
    .eq("activation_token_hash", activationHash)
    .maybeSingle();
  if (activationReadError) throw activationReadError;
  if (!activation) throw new Error("Activation was not stored.");

  return {
    activation,
    activationToken,
    license: await normalizeLicenseState(supabase, normalizedForActivation),
  };
}

export async function activationStatusPayload(
  license: LicenseRecord,
  activation: Record<string, unknown>,
  activationToken?: string,
) {
  const signedEntitlement = await signedEntitlementForLicense(license, activation);
  const accessPath = license.access_path ?? "free";
  return {
    ok: true,
    ...(activationToken ? { activationToken } : {}),
    state: license.state,
    accessPath,
    limits: accessLimits(accessPath, license.state),
    current_period_end: license.current_period_end,
    grace_ends_at: license.grace_ends_at,
    pilot_ends_at: license.pilot_ends_at,
    expires_at: license.pilot_ends_at,
    support_until: license.support_until,
    max_devices: license.max_devices,
    checked_at: new Date().toISOString(),
    entitlement: signedEntitlement.payload,
    signedEntitlement,
  };
}

export async function ensureLicense(supabase: ReturnType<typeof adminClient>, userId: string, accessPath: AccessPath = "free") {
  const { data: existing, error: readError } = await supabase
    .from("licenses")
    .select("*")
    .eq("user_id", userId)
    .neq("state", "locked")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (readError) throw readError;
  if (existing) return existing;

  const { data, error } = await supabase
    .from("licenses")
    .insert({
      user_id: userId,
      access_path: accessPath,
      state: accessPath === "free" ? "free_sandbox" : "pending_payment",
      pilot_ends_at: accessPath === "free" ? freePilotEndsAt() : null,
      max_devices: DEFAULT_MAX_DEVICES,
    })
    .select("*")
    .single();
  if (error) throw error;
  return data;
}

export async function storePaymentEvent(
  supabase: ReturnType<typeof adminClient>,
  provider: Provider,
  providerEventId: string,
  eventType: string,
  payload: unknown,
  refs: { providerSubscriptionId?: string | null; providerOrderId?: string | null } = {},
) {
  const { error } = await supabase.from("payment_events").insert({
    provider,
    event_id: providerEventId,
    provider_event_id: providerEventId,
    event_type: eventType,
    provider_subscription_id: refs.providerSubscriptionId ?? null,
    provider_order_id: refs.providerOrderId ?? null,
    payload_json: payload,
  });
  if (!error) return true;
  if (String(error.code) === "23505") return false;
  throw error;
}

export async function hmacSha256Hex(secret: string, value: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function timingSafeEqual(left: string, right: string) {
  if (left.length !== right.length) return false;
  let out = 0;
  for (let i = 0; i < left.length; i += 1) out |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return out === 0;
}
