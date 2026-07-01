import { createClient } from "https://esm.sh/@supabase/supabase-js@2.108.1";
import { alertMessage, telegramSafeText, textValue } from "../_shared/signal_relay_format.ts";

type JsonObject = Record<string, unknown>;
type SupabaseClient = ReturnType<typeof createClient<any, "public", any>>;

const DEFAULT_BATCH_SIZE = 5;
const MAX_BATCH_SIZE = 25;
const DEFAULT_LEASE_SECONDS = 60;
const MAX_LEASE_SECONDS = 300;
const MIN_LEASE_SECONDS = 30;
const TELEGRAM_MESSAGE_LIMIT = 4096;

class WorkerConfigError extends Error {}

class TelegramDeliveryError extends Error {
  constructor(
    message: string,
    readonly kind: "retryable" | "permanent" | "configuration",
    readonly retryAfterSeconds = 0,
    readonly deadLetterReason = "",
  ) {
    super(message);
  }
}

Deno.serve(async (req) => {
  try {
    return await handleWorkerRequest(req);
  } catch (error) {
    const status = error instanceof WorkerConfigError ? 503 : 500;
    return json({ ok: false, error: safeErrorCode(error, "signal_worker_error") }, status);
  }
});

async function handleWorkerRequest(req: Request) {
  if (req.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
  if (!workerEnabled()) return json({ ok: false, error: "not_found" }, 404);

  const expectedSecret = workerSecret();
  const providedSecret = req.headers.get("x-grpsignal-worker-secret") || "";
  if (!await secretMatches(providedSecret, expectedSecret)) {
    return json({ ok: false, error: "invalid_worker_secret" }, 401);
  }

  const body = await readJson(req);
  const batchSize = clampInt(body.batch_size, DEFAULT_BATCH_SIZE, 1, MAX_BATCH_SIZE);
  const leaseSeconds = clampInt(body.lease_seconds, DEFAULT_LEASE_SECONDS, MIN_LEASE_SECONDS, MAX_LEASE_SECONDS);
  const dryRun = workerDryRun();
  const workerId = workerIdFromBody(body);
  const supabase = adminClient();
  const token = dryRun ? "" : botToken();

  if (!dryRun) await verifyBotToken(token);

  const tasks = await claimTasks(supabase, workerId, batchSize, leaseSeconds);
  if (dryRun) {
    await releaseClaimedTasks(supabase, workerId, tasks);
    return json({
      ok: true,
      mode: "dry_run",
      claimed: tasks.length,
      released: taskIds(tasks),
      delivered: [],
      retryable: [],
      dead_lettered: [],
    });
  }

  const result = await deliverTasks(supabase, workerId, token, tasks);
  return json({
    ok: true,
    mode: "real_send",
    claimed: tasks.length,
    delivered: result.delivered,
    retryable: result.retryable,
    dead_lettered: result.deadLettered,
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

async function readJson(req: Request): Promise<JsonObject> {
  const raw = await req.text();
  if (!raw.trim()) return {};
  const parsed = JSON.parse(raw);
  return isRecord(parsed) ? parsed : {};
}

function isRecord(value: unknown): value is JsonObject {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function workerEnabled() {
  return Deno.env.get("SIGNAL_BOT_WORKER_ENABLED") === "true";
}

function workerDryRun() {
  return Deno.env.get("SIGNAL_BOT_WORKER_DRY_RUN") !== "false";
}

function workerSecret() {
  const value = textValue(Deno.env.get("SIGNAL_BOT_WORKER_SECRET"));
  if (!value) throw new WorkerConfigError("worker_secret_missing");
  return value;
}

function botToken() {
  const value = textValue(Deno.env.get("SIGNAL_BOT_TOKEN") ?? Deno.env.get("GROUPALERT_BOT_TOKEN"));
  if (!value) throw new WorkerConfigError("telegram_bot_token_missing");
  return value;
}

function adminClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("GRPSIGNAL_SUPABASE_SERVICE_ROLE_KEY") ??
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ??
    Deno.env.get("SUPABASE_SECRET_KEY");
  if (!url || !key) throw new WorkerConfigError("supabase_service_role_missing");
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

async function sha256Hex(value: string) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fixedLengthEqual(left: string, right: string) {
  const maxLength = Math.max(left.length, right.length);
  let diff = left.length ^ right.length;
  for (let index = 0; index < maxLength; index += 1) {
    diff |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0);
  }
  return diff === 0;
}

async function secretMatches(provided: string, expected: string) {
  if (!provided || !expected) return false;
  const [providedHash, expectedHash] = await Promise.all([sha256Hex(provided), sha256Hex(expected)]);
  return fixedLengthEqual(providedHash, expectedHash);
}

function clampInt(value: unknown, fallback: number, min: number, max: number) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(Math.floor(parsed), max));
}

function workerIdFromBody(body: JsonObject) {
  const bodyValue = textValue(body.worker_id).replace(/[^A-Za-z0-9:_-]/g, "").slice(0, 80);
  return bodyValue || `signal-relay-worker:${crypto.randomUUID()}`;
}

async function claimTasks(supabase: SupabaseClient, workerId: string, batchSize: number, leaseSeconds: number) {
  const { data, error } = await supabase.rpc("claim_signal_bot_delivery_tasks", {
    worker_id: workerId,
    batch_size: batchSize,
    lease_seconds: leaseSeconds,
  });
  if (error) throw error;
  return (Array.isArray(data) ? data : []) as JsonObject[];
}

function taskIds(tasks: JsonObject[]) {
  return tasks.map((task) => textValue(task.id)).filter(Boolean);
}

async function releaseClaimedTasks(supabase: SupabaseClient, workerId: string, tasks: JsonObject[]) {
  const ids = taskIds(tasks);
  if (!ids.length) return;
  const { error } = await supabase
    .from("signal_bot_delivery_tasks")
    .update({
      locked_by: null,
      locked_until: null,
      updated_at: new Date().toISOString(),
    })
    .in("id", ids)
    .eq("locked_by", workerId);
  if (error) throw error;
}

async function verifyBotToken(token: string) {
  const response = await fetch(`https://api.telegram.org/bot${token}/getMe`, { method: "POST" });
  const payload = await response.json().catch(() => ({}));
  if (response.status >= 500) throw new WorkerConfigError("telegram_getme_unavailable");
  if (!response.ok || payload?.ok === false) {
    throw new WorkerConfigError("telegram_bot_token_invalid");
  }
}

async function deliverTasks(supabase: SupabaseClient, workerId: string, token: string, tasks: JsonObject[]) {
  const delivered: string[] = [];
  const retryable: string[] = [];
  const deadLettered: string[] = [];

  for (let index = 0; index < tasks.length; index += 1) {
    const task = tasks[index];
    const taskId = textValue(task.id);
    if (!taskId) continue;

    if (textValue(task.target_type) !== "telegram_bot") {
      await markDeadLettered(supabase, workerId, task, "unknown_target_type", "unknown_target_type");
      deadLettered.push(taskId);
      continue;
    }

    const currentAttempts = numberValue(task.attempt_count);
    const maxAttempts = Math.max(1, numberValue(task.max_attempts) || 5);
    if (currentAttempts >= maxAttempts) {
      await markDeadLettered(supabase, workerId, task, "max_attempts_exhausted", "max_attempts_exhausted");
      deadLettered.push(taskId);
      continue;
    }

    const connection = await connectedTelegramConnection(supabase, textValue(task.target_id));
    if (!connection) {
      await markDeadLettered(supabase, workerId, task, "telegram_connection_missing", "telegram_connection_missing");
      deadLettered.push(taskId);
      continue;
    }

    let attemptCount = currentAttempts;
    try {
      const message = alertMessage(payloadJson(task));
      attemptCount = await incrementAttemptCount(supabase, workerId, task);
      const telegram = await sendTelegramMessage(token, textValue(connection.telegram_chat_id), message);
      await markDelivered(supabase, workerId, task, textValue((telegram as JsonObject).message_id));
      delivered.push(taskId);
    } catch (error) {
      if (error instanceof TelegramDeliveryError && error.kind === "configuration") {
        await markRetryable(supabase, workerId, task, "telegram_configuration_error", retryAtIso(300));
        retryable.push(taskId);
        await releaseClaimedTasks(supabase, workerId, tasks.slice(index + 1));
        break;
      }
      if (error instanceof TelegramDeliveryError && error.kind === "permanent") {
        await markDeadLettered(supabase, workerId, task, error.deadLetterReason || "telegram_permanent_error", error.message);
        deadLettered.push(taskId);
        continue;
      }

      const retryError = error instanceof TelegramDeliveryError ? error : new TelegramDeliveryError("telegram_network_error", "retryable");
      if (attemptCount >= maxAttempts) {
        await markDeadLettered(supabase, workerId, task, "max_attempts_exhausted", retryError.message);
        deadLettered.push(taskId);
      } else {
        await markRetryable(
          supabase,
          workerId,
          task,
          retryError.message,
          retryAtIso(retryError.retryAfterSeconds || backoffSeconds(attemptCount)),
        );
        retryable.push(taskId);
      }
    }
  }

  return { delivered, retryable, deadLettered };
}

function numberValue(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function payloadJson(task: JsonObject) {
  return isRecord(task.payload_json) ? task.payload_json : {};
}

async function connectedTelegramConnection(supabase: SupabaseClient, installId: string) {
  if (!installId) return null;
  const { data, error } = await supabase
    .from("signal_bot_connections")
    .select("install_id,telegram_chat_id,status")
    .eq("install_id", installId)
    .eq("status", "connected")
    .maybeSingle();
  if (error) throw error;
  return (data as JsonObject | null) || null;
}

async function incrementAttemptCount(supabase: SupabaseClient, workerId: string, task: JsonObject) {
  const nextAttemptCount = numberValue(task.attempt_count) + 1;
  const { data, error } = await supabase
    .from("signal_bot_delivery_tasks")
    .update({
      attempt_count: nextAttemptCount,
      updated_at: new Date().toISOString(),
    })
    .eq("id", task.id)
    .eq("locked_by", workerId)
    .select("attempt_count")
    .single();
  if (error) throw error;
  return numberValue((data as JsonObject | null)?.attempt_count) || nextAttemptCount;
}

async function sendTelegramMessage(token: string, chatId: string, text: string) {
  const safeText = telegramSafeText(text);
  if (Array.from(safeText).length > TELEGRAM_MESSAGE_LIMIT) {
    throw new TelegramDeliveryError("telegram_message_too_long", "permanent", 0, "telegram_message_too_long");
  }

  let response: Response;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: safeText,
        disable_web_page_preview: true,
      }),
    });
  } catch {
    throw new TelegramDeliveryError("telegram_network_error", "retryable");
  }

  const payload = await response.json().catch(() => ({}));
  if (response.ok && payload?.ok !== false) return payload?.result || {};

  const description = safeErrorCode(textValue(payload?.description), `telegram_http_${response.status}`);
  if (response.status === 429) {
    throw new TelegramDeliveryError(description, "retryable", retryAfterSeconds(payload));
  }
  if (response.status >= 500) {
    throw new TelegramDeliveryError(description, "retryable");
  }
  if (response.status === 401) {
    throw new TelegramDeliveryError("telegram_configuration_error", "configuration");
  }
  if (response.status === 400 || response.status === 403 || response.status === 404) {
    throw new TelegramDeliveryError(description, "permanent", 0, permanentReason(response.status, description));
  }
  throw new TelegramDeliveryError(description, "retryable");
}

function retryAfterSeconds(payload: unknown) {
  const body = isRecord(payload) ? payload : {};
  const params = isRecord(body.parameters) ? body.parameters : {};
  const retryAfter = Number(params.retry_after);
  return Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(Math.floor(retryAfter), 3600) : 60;
}

function permanentReason(status: number, description: string) {
  if (status === 403) return "telegram_bot_blocked";
  if (status === 404 || /chat.*not.*found/i.test(description)) return "telegram_chat_not_found";
  if (status === 400) return "telegram_malformed_request";
  return "telegram_permanent_error";
}

function retryAtIso(seconds: number) {
  const clamped = Math.max(30, Math.min(Math.floor(seconds || 60), 3600));
  return new Date(Date.now() + clamped * 1000).toISOString();
}

function backoffSeconds(attemptCount: number) {
  return Math.min(3600, Math.max(60, 60 * Math.pow(2, Math.max(0, attemptCount - 1))));
}

async function markDelivered(supabase: SupabaseClient, workerId: string, task: JsonObject, telegramMessageId: string) {
  const now = new Date().toISOString();
  const { error } = await supabase
    .from("signal_bot_delivery_tasks")
    .update({
      status: "delivered",
      telegram_message_id: telegramMessageId || null,
      last_error: null,
      dead_letter_reason: null,
      locked_by: null,
      locked_until: null,
      delivered_at: now,
      updated_at: now,
    })
    .eq("id", task.id)
    .eq("locked_by", workerId);
  if (error) throw error;
}

async function markRetryable(supabase: SupabaseClient, workerId: string, task: JsonObject, errorCode: string, nextAttemptAt: string) {
  const { error } = await supabase
    .from("signal_bot_delivery_tasks")
    .update({
      status: "retryable",
      last_error: safeErrorCode(errorCode, "telegram_retryable_error"),
      locked_by: null,
      locked_until: null,
      next_attempt_at: nextAttemptAt,
      updated_at: new Date().toISOString(),
    })
    .eq("id", task.id)
    .eq("locked_by", workerId);
  if (error) throw error;
}

async function markDeadLettered(
  supabase: SupabaseClient,
  workerId: string,
  task: JsonObject,
  reason: string,
  lastError: string,
) {
  const now = new Date().toISOString();
  const { error } = await supabase
    .from("signal_bot_delivery_tasks")
    .update({
      status: "dead_lettered",
      last_error: safeErrorCode(lastError, "telegram_permanent_error"),
      dead_letter_reason: safeErrorCode(reason, "telegram_permanent_error"),
      locked_by: null,
      locked_until: null,
      dead_lettered_at: now,
      updated_at: now,
    })
    .eq("id", task.id)
    .eq("locked_by", workerId);
  if (error) throw error;
}

function safeErrorCode(error: unknown, fallback: string) {
  return textValue(error || fallback)
    .replace(/[^A-Za-z0-9_:-]/g, "_")
    .slice(0, 120) || fallback;
}
