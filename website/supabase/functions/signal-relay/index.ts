import { createClient } from "https://esm.sh/@supabase/supabase-js@2.108.1";

type JsonObject = Record<string, unknown>;
type SupabaseClient = ReturnType<typeof createClient>;

const MAX_JSON_BODY_BYTES = 128 * 1024;
const MAX_SESSION_BODY_BYTES = 4096;
const TELEGRAM_MESSAGE_LIMIT = 4096;
const TELEGRAM_SAFE_MESSAGE_LIMIT = 3900;
const PAIRING_TTL_MS = 10 * 60 * 1000;
const SESSION_RATE_LIMIT_PER_HOUR = 60;
const ALERT_RATE_LIMIT_PER_MINUTE = 120;
const DISPLAY_TIME_ZONE = Deno.env.get("SIGNAL_RELAY_DISPLAY_TIME_ZONE") ??
  Deno.env.get("GROUPALERT_DISPLAY_TIME_ZONE") ??
  "Asia/Tbilisi";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return corsPreflight(req);

  return withCors(req, await handleSignalRelayRequest(req));
});

async function handleSignalRelayRequest(req: Request) {
  try {
    const url = new URL(req.url);
    const path = relayPath(url.pathname);
    const supabase = adminClient();

    if (requestBodyTooLarge(req, req.method === "POST" && path === "/session" ? MAX_SESSION_BODY_BYTES : MAX_JSON_BODY_BYTES)) {
      return json({ ok: false, error: "body_too_large" }, 413);
    }

    if (req.method === "GET" && path === "/health") return health();
    if (req.method === "POST" && path === "/session") return createSession(req, supabase);
    if (req.method === "POST" && path === "/telegram/pairing") return createPairing(req, supabase);
    if (req.method === "GET" && path === "/telegram/connection") return telegramConnection(req, supabase, url);
    if (req.method === "POST" && path === "/telegram/webhook") return telegramWebhook(req, supabase);
    if (req.method === "POST" && path === "/alert") return sendAlert(req, supabase);

    return json({ ok: false, error: "not_found" }, 404);
  } catch (error) {
    return json({ ok: false, error: errorMessage(error, "signal_relay_error") }, 500);
  }
}

function relayPath(pathname: string) {
  const normalized = pathname.replace(/\/+$/, "") || "/";
  return normalized.replace(/^\/signal-relay(?=\/|$)/, "") || "/";
}

function isAllowedExtensionOrigin(origin: string | null) {
  return Boolean(origin?.startsWith("chrome-extension://") || origin?.startsWith("moz-extension://"));
}

function corsHeaders(req: Request) {
  const origin = req.headers.get("origin");
  if (!isAllowedExtensionOrigin(origin)) return {};
  return {
    "access-control-allow-origin": origin || "",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "authorization, content-type, x-groupalert-install-id",
    "access-control-max-age": "86400",
    "vary": "Origin",
  };
}

function corsPreflight(req: Request) {
  return new Response(null, {
    status: 204,
    headers: corsHeaders(req),
  });
}

function withCors(req: Request, response: Response) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders(req))) headers.set(key, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function errorMessage(error: unknown, fallback: string) {
  if (error instanceof Error && error.message) return error.message.slice(0, 200);
  if (typeof error === "string" && error) return error.slice(0, 200);
  return fallback;
}

function adminClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("GRPSIGNAL_SUPABASE_SERVICE_ROLE_KEY") ??
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ??
    Deno.env.get("SUPABASE_SECRET_KEY");
  if (!url || !key) throw new Error("supabase_service_role_missing");
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

function secretPepper() {
  const value = Deno.env.get("SIGNAL_RELAY_INSTALL_SECRET_PEPPER") ??
    Deno.env.get("SIGNAL_RELAY_SECRET_PEPPER") ??
    Deno.env.get("GROUPALERT_RELAY_SECRET_PEPPER") ??
    "";
  if (!value) throw new Error("signal_relay_secret_pepper_missing");
  return value;
}

function botUsername() {
  return String(Deno.env.get("SIGNAL_BOT_USERNAME") ?? Deno.env.get("GROUPALERT_BOT_USERNAME") ?? "")
    .trim()
    .replace(/^@/, "");
}

function botToken() {
  return String(Deno.env.get("SIGNAL_BOT_TOKEN") ?? Deno.env.get("GROUPALERT_BOT_TOKEN") ?? "").trim();
}

function webhookSecret() {
  return String(Deno.env.get("SIGNAL_BOT_WEBHOOK_SECRET") ?? Deno.env.get("GROUPALERT_TELEGRAM_WEBHOOK_SECRET") ?? "").trim();
}

async function readJson(req: Request): Promise<JsonObject> {
  const raw = await req.text();
  if (new TextEncoder().encode(raw).byteLength > MAX_JSON_BODY_BYTES) throw new Error("body_too_large");
  if (!raw.trim()) return {};
  const value = JSON.parse(raw);
  return isRecord(value) ? value : {};
}

function requestBodyTooLarge(req: Request, maxBytes: number) {
  const contentLength = Number(req.headers.get("content-length") || 0);
  return Number.isFinite(contentLength) && contentLength > maxBytes;
}

function isRecord(value: unknown): value is JsonObject {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function textValue(value: unknown) {
  return String(value ?? "").trim();
}

function stripLoneSurrogates(value: unknown) {
  const text = textValue(value);
  let output = "";
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        output += text[index] + text[index + 1];
        index += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    output += text[index];
  }
  return output;
}

function clientIp(req: Request) {
  const direct = req.headers.get("cf-connecting-ip") || req.headers.get("x-real-ip") || "";
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "";
  return direct || forwarded || "unknown";
}

async function sha256Hex(value: string) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function secretHash(value: string) {
  return sha256Hex(`${secretPepper()}:${value}`);
}

function randomToken(prefix: string, byteLength = 24) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  const body = btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
  return `${prefix}_${body}`;
}

function randomCode() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function bearerToken(req: Request, body: JsonObject = {}) {
  const header = req.headers.get("authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return textValue(match?.[1] || body.session_token);
}

function installIdFromRequest(req: Request, body: JsonObject = {}, url: URL | null = null) {
  return textValue(
    req.headers.get("x-groupalert-install-id") ||
      req.headers.get("x-grpsignal-install-id") ||
      body.install_id ||
      url?.searchParams.get("install_id"),
  );
}

async function authenticateInstall(req: Request, supabase: SupabaseClient, body: JsonObject = {}, url: URL | null = null) {
  const installId = installIdFromRequest(req, body, url);
  const sessionToken = bearerToken(req, body);
  if (!installId || !sessionToken) return { ok: false as const, error: "missing_install_auth" };

  const { data, error } = await supabase
    .from("signal_bot_installs")
    .select("*")
    .eq("install_id", installId)
    .is("revoked_at", null)
    .maybeSingle();
  if (error) throw error;
  if (!data || data.session_token_hash !== await secretHash(sessionToken)) {
    return { ok: false as const, error: "invalid_install_auth" };
  }

  await supabase
    .from("signal_bot_installs")
    .update({ last_seen_at: new Date().toISOString() })
    .eq("install_id", installId);

  return { ok: true as const, install: data as JsonObject };
}

function connectionPayload(connection: JsonObject | null) {
  if (!connection) return { status: "disconnected", connected: false };
  return {
    status: connection.status || "disconnected",
    connected: connection.status === "connected",
    connected_at: connection.connected_at || null,
    disconnected_at: connection.disconnected_at || null,
    telegram_user_id: connection.telegram_user_id || null,
    telegram_username: connection.telegram_username || null,
    telegram_chat_id_tail: textValue(connection.telegram_chat_id).slice(-4) || null,
  };
}

async function health() {
  return json({
    ok: true,
    service: "grpsignal-signal-relay",
    bot_configured: Boolean(botToken()),
    bot_username_configured: Boolean(botUsername()),
    telegram_webhook_secret_configured: Boolean(webhookSecret()),
  });
}

async function createSession(req: Request, supabase: SupabaseClient) {
  const now = new Date();
  const ipHash = await secretHash(clientIp(req));
  const hourAgo = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
  const { count, error: countError } = await supabase
    .from("signal_bot_installs")
    .select("install_id", { count: "exact", head: true })
    .eq("ip_hash", ipHash)
    .gte("created_at", hourAgo);
  if (countError) throw countError;
  if ((count || 0) >= SESSION_RATE_LIMIT_PER_HOUR) {
    return json({ ok: false, error: "rate_limited" }, 429);
  }

  const installId = randomToken("ins", 18);
  const sessionToken = randomToken("gst", 32);
  const userAgentHash = await secretHash(req.headers.get("user-agent") || "");
  const row = {
    install_id: installId,
    session_token_hash: await secretHash(sessionToken),
    ip_hash: ipHash,
    user_agent_hash: userAgentHash,
    relay_client: "telegram_extension",
    created_at: now.toISOString(),
    last_seen_at: now.toISOString(),
  };
  const { error } = await supabase.from("signal_bot_installs").insert(row);
  if (error) throw error;
  return json({
    ok: true,
    install_id: installId,
    user_id: installId,
    session_token: sessionToken,
    created_at: row.created_at,
  });
}

async function createPairing(req: Request, supabase: SupabaseClient) {
  const username = botUsername();
  if (!username) return json({ ok: false, error: "telegram_bot_username_missing" }, 503);

  const body = await readJson(req);
  const auth = await authenticateInstall(req, supabase, body);
  if (!auth.ok) return json({ ok: false, error: auth.error }, 401);

  const code = randomCode();
  const now = Date.now();
  const expiresAt = new Date(now + PAIRING_TTL_MS).toISOString();
  const { error } = await supabase
    .from("signal_bot_pairing_codes")
    .insert({
      code_hash: await secretHash(code),
      install_id: textValue(auth.install.install_id),
      created_at: new Date(now).toISOString(),
      expires_at: expiresAt,
    });
  if (error) throw error;

  return json({
    ok: true,
    install_id: auth.install.install_id,
    user_id: auth.install.install_id,
    nonce: code,
    bot_username: username,
    bot_start_url: `https://t.me/${username}?start=${code}`,
    start_command: `/start ${code}`,
    expires_at: expiresAt,
  });
}

async function telegramConnection(req: Request, supabase: SupabaseClient, url: URL) {
  const auth = await authenticateInstall(req, supabase, {}, url);
  if (!auth.ok) return json({ ok: false, error: auth.error }, 401);

  const { data, error } = await supabase
    .from("signal_bot_connections")
    .select("*")
    .eq("install_id", auth.install.install_id)
    .maybeSingle();
  if (error) throw error;
  return json({
    ok: true,
    install_id: auth.install.install_id,
    user_id: auth.install.install_id,
    telegram: connectionPayload((data as JsonObject | null) || null),
  });
}

function telegramStartCode(update: JsonObject) {
  const message = (isRecord(update.message) ? update.message : isRecord(update.edited_message) ? update.edited_message : {}) as JsonObject;
  const text = textValue(message.text);
  const match = /^\/start(?:@\w+)?\s+([A-Za-z0-9_-]{20,})$/i.exec(text);
  return match?.[1] || "";
}

function telegramMessage(update: JsonObject) {
  return (isRecord(update.message) ? update.message : isRecord(update.edited_message) ? update.edited_message : {}) as JsonObject;
}

async function telegramWebhook(req: Request, supabase: SupabaseClient) {
  const configuredSecret = webhookSecret();
  if (!configuredSecret) return json({ ok: false, error: "telegram_webhook_secret_missing" }, 503);
  if (req.headers.get("x-telegram-bot-api-secret-token") !== configuredSecret) {
    return json({ ok: false, error: "invalid_webhook_secret" }, 401);
  }

  const update = await readJson(req);
  const code = telegramStartCode(update);
  if (!code) return json({ ok: true, handled: false, error: "missing_start_nonce" });

  const codeHash = await secretHash(code);
  const nowIso = new Date().toISOString();
  const { data: pairing, error: pairingError } = await supabase
    .from("signal_bot_pairing_codes")
    .select("*")
    .eq("code_hash", codeHash)
    .is("used_at", null)
    .gt("expires_at", nowIso)
    .maybeSingle();
  if (pairingError) throw pairingError;
  if (!pairing) return json({ ok: true, handled: false, error: "invalid_or_expired_nonce" });

  const message = telegramMessage(update);
  const chat = isRecord(message.chat) ? message.chat : {};
  const from = isRecord(message.from) ? message.from : {};
  const chatId = textValue(chat.id);
  if (!chatId) return json({ ok: true, handled: false, error: "missing_telegram_chat_id" });

  const connection = {
    install_id: textValue((pairing as JsonObject).install_id),
    telegram_chat_id: chatId,
    telegram_chat_id_hash: await secretHash(chatId),
    telegram_user_id: textValue(from.id) || null,
    telegram_username: textValue(from.username) || null,
    status: "connected",
    connected_at: nowIso,
    disconnected_at: null,
    updated_at: nowIso,
  };

  const { error: upsertError } = await supabase
    .from("signal_bot_connections")
    .upsert(connection, { onConflict: "install_id" });
  if (upsertError) throw upsertError;

  await supabase
    .from("signal_bot_pairing_codes")
    .update({ used_at: nowIso, telegram_chat_id_tail: chatId.slice(-4) })
    .eq("code_hash", codeHash);

  sendTelegramMessage(chatId, "GroupSignal Signal Bot connected.").catch(() => null);

  return json({
    ok: true,
    handled: true,
    telegram: connectionPayload(connection),
  });
}

function safeHttpUrl(value: unknown) {
  const url = textValue(value);
  return /^https?:\/\//i.test(url) ? url : "";
}

function trimText(value: unknown, maxLength = 1200) {
  const text = stripLoneSurrogates(value).replace(/\s+/g, " ");
  const chars = Array.from(text);
  if (chars.length <= maxLength) return text;
  return `${chars.slice(0, Math.max(0, maxLength - 3)).join("").trim()}...`;
}

function telegramSafeText(value: unknown) {
  const text = stripLoneSurrogates(value);
  const chars = Array.from(text);
  if (chars.length <= TELEGRAM_SAFE_MESSAGE_LIMIT) return text;
  return `${chars.slice(0, TELEGRAM_SAFE_MESSAGE_LIMIT - 3).join("").trim()}...`;
}

function formatLocalTime(value: unknown) {
  const date = new Date(textValue(value) || Date.now());
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
  try {
    return new Intl.DateTimeFormat("en-GB", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: DISPLAY_TIME_ZONE,
    }).format(safeDate);
  } catch {
    return safeDate.toISOString();
  }
}

function alertMessage(alert: JsonObject) {
  const match = isRecord(alert.match) ? alert.match : {};
  const payload = isRecord(match.payload) ? match.payload : {};
  const messageLink = safeHttpUrl(payload.public_message_link) || safeHttpUrl(payload.message_link);
  const ownerLink = safeHttpUrl(payload.owner_public_link) || safeHttpUrl(payload.owner_link);
  const lines = [
    "GroupSignal",
    trimText(match.group_title || match.monitor_hash || "Telegram", 120),
    `Keyword: ${trimText(match.matched_keyword || "keyword", 80)}`,
    "",
    trimText(match.text || "(no text preview)"),
    "",
  ];
  if (messageLink) lines.push(`Open message: ${messageLink}`);
  if (ownerLink) lines.push(`Open profile: ${ownerLink}`);
  lines.push(`Detected: ${formatLocalTime(match.observed_at || alert.created_at)}`);
  return telegramSafeText(lines.join("\n"));
}

async function sendTelegramMessage(chatId: string, text: string) {
  const token = botToken();
  if (!token) throw new Error("telegram_bot_token_missing");
  const safeText = telegramSafeText(text);
  if (Array.from(safeText).length > TELEGRAM_MESSAGE_LIMIT) throw new Error("telegram_message_too_long");
  const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text: safeText,
      disable_web_page_preview: true,
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload?.ok === false) {
    throw new Error(textValue(payload?.description) || `telegram_http_${response.status}`);
  }
  return payload?.result || {};
}

function errorCode(error: unknown) {
  return errorMessage(error, "telegram_delivery_failed")
    .replace(/[^A-Za-z0-9_:-]/g, "_")
    .slice(0, 120);
}

async function sendAlert(req: Request, supabase: SupabaseClient) {
  const alert = await readJson(req);
  if (!alert.dedupe_key || !alert.alert_id || !isRecord(alert.match)) {
    return json({ ok: false, error: "invalid_alert_payload" }, 400);
  }
  const auth = await authenticateInstall(req, supabase, alert);
  if (!auth.ok) return json({ ok: false, error: auth.error }, 401);

  const { data: connection, error: connectionError } = await supabase
    .from("signal_bot_connections")
    .select("*")
    .eq("install_id", auth.install.install_id)
    .eq("status", "connected")
    .maybeSingle();
  if (connectionError) throw connectionError;
  const connectionRow = (connection as JsonObject | null) || null;
  if (!connectionRow?.telegram_chat_id) return json({ ok: false, error: "telegram_not_connected" }, 409);

  const minuteAgo = new Date(Date.now() - 60 * 1000).toISOString();
  const { count, error: countError } = await supabase
    .from("signal_bot_delivery_log")
    .select("id", { count: "exact", head: true })
    .eq("install_id", auth.install.install_id)
    .gte("created_at", minuteAgo);
  if (countError) throw countError;
  if ((count || 0) >= ALERT_RATE_LIMIT_PER_MINUTE) {
    return json({ ok: false, error: "rate_limited" }, 429);
  }

  const dedupeKeyHash = await secretHash(textValue(alert.dedupe_key));
  const baseDelivery = {
    install_id: textValue(auth.install.install_id),
    dedupe_key_hash: dedupeKeyHash,
  };
  const reservation = await reserveDelivery(supabase, baseDelivery);
  if (reservation.duplicate) {
    return json({
      ok: true,
      duplicate: true,
      delivery: deliveryPayload(reservation.delivery || {}),
    });
  }
  if (!reservation.delivery?.id) throw new Error("delivery_reservation_failed");

  try {
    const telegram = await sendTelegramMessage(textValue(connectionRow.telegram_chat_id), alertMessage(alert));
    const nowIso = new Date().toISOString();
    const row = {
      ...baseDelivery,
      status: "delivered",
      telegram_message_id: textValue((telegram as JsonObject).message_id) || null,
      error_code: null,
      delivered_at: nowIso,
    };
    const { data, error } = await supabase
      .from("signal_bot_delivery_log")
      .update(row)
      .eq("id", reservation.delivery.id)
      .select("*")
      .single();
    if (error) throw error;
    return json({ ok: true, delivery: deliveryPayload((data as JsonObject | null) || row) });
  } catch (error) {
    const row = {
      ...baseDelivery,
      status: "failed",
      error_code: errorCode(error),
    };
    await supabase.from("signal_bot_delivery_log").update(row).eq("id", reservation.delivery.id);
    return json({ ok: false, error: row.error_code }, 502);
  }
}

async function reserveDelivery(supabase: SupabaseClient, baseDelivery: JsonObject) {
  const { data, error } = await supabase
    .from("signal_bot_delivery_log")
    .insert({ ...baseDelivery, status: "sending", error_code: null, delivered_at: null, telegram_message_id: null })
    .select("*")
    .single();
  if (!error && data) return { duplicate: false, delivery: data as JsonObject };

  const { data: existing, error: existingError } = await supabase
    .from("signal_bot_delivery_log")
    .select("*")
    .eq("install_id", baseDelivery.install_id)
    .eq("dedupe_key_hash", baseDelivery.dedupe_key_hash)
    .maybeSingle();
  if (existingError) throw existingError;
  const existingDelivery = (existing as JsonObject | null) || null;
  if (!existingDelivery) throw error || new Error("delivery_reservation_failed");
  if (existingDelivery.status === "delivered" || existingDelivery.status === "sending") {
    return { duplicate: true, delivery: existingDelivery };
  }

  const { data: retryDelivery, error: retryError } = await supabase
    .from("signal_bot_delivery_log")
    .update({ status: "sending", error_code: null, delivered_at: null, telegram_message_id: null })
    .eq("id", existingDelivery.id)
    .select("*")
    .single();
  if (retryError) throw retryError;
  return { duplicate: false, delivery: (retryDelivery as JsonObject | null) || existingDelivery };
}

function deliveryPayload(row: JsonObject) {
  return {
    status: row.status || null,
    dedupe_key_hash: row.dedupe_key_hash || null,
    telegram_message_id: row.telegram_message_id || null,
    error_code: row.error_code || null,
    delivered_at: row.delivered_at || null,
    created_at: row.created_at || null,
  };
}
