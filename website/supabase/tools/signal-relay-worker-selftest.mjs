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

function functionBody(source, name) {
  const start = source.indexOf(name);
  if (start === -1) throw new Error(`worker: missing ${name}`);
  const open = source.indexOf("{", start);
  if (open === -1) throw new Error(`worker: missing opening brace for ${name}`);
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    const char = source[index];
    if (char === "{") depth += 1;
    if (char === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open, index + 1);
    }
  }
  throw new Error(`worker: missing closing brace for ${name}`);
}

const worker = read("functions/signal-relay-worker/index.ts");
const formatter = read("functions/_shared/signal_relay_format.ts");
const handleBody = functionBody(worker, "async function handleWorkerRequest");
const releaseBody = functionBody(worker, "async function releaseClaimedTasks");
const deliverBody = functionBody(worker, "async function deliverTasks");
const incrementBody = functionBody(worker, "async function incrementAttemptCount");
const sendBody = functionBody(worker, "async function sendTelegramMessage");

assertIncludes("worker", worker, "import { alertMessage, telegramSafeText, textValue } from \"../_shared/signal_relay_format.ts\";");
assertIncludes("formatter", formatter, "export function alertMessage");
assertIncludes("worker", worker, "const DEFAULT_BATCH_SIZE = 5");
assertIncludes("worker", worker, "const MAX_BATCH_SIZE = 25");
assertIncludes("worker", worker, "const MIN_LEASE_SECONDS = 30");
assertIncludes("worker", worker, "const MAX_LEASE_SECONDS = 300");

assertIncludes("handle", handleBody, "if (req.method !== \"POST\") return json({ ok: false, error: \"method_not_allowed\" }, 405);");
assertIncludes("handle", handleBody, "if (!workerEnabled()) return json({ ok: false, error: \"not_found\" }, 404);");
assertIncludes("worker", worker, "Deno.env.get(\"SIGNAL_BOT_WORKER_ENABLED\") === \"true\"");
assertIncludes("worker", worker, "Deno.env.get(\"SIGNAL_BOT_WORKER_DRY_RUN\") !== \"false\"");
assertIncludes("worker", worker, "Deno.env.get(\"SIGNAL_BOT_WORKER_SECRET\")");
assertIncludes("worker", worker, "req.headers.get(\"x-grpsignal-worker-secret\")");
assertIncludes("worker", worker, "fixedLengthEqual(providedHash, expectedHash)");
assertIncludes("worker", worker, "return createClient(url, key");
assertIncludes("worker", worker, "SIGNAL_BOT_TOKEN");

assertMatch("handle", handleBody, /if \(!dryRun\) await verifyBotToken\(token\);[\s\S]*const tasks = await claimTasks/);
assertIncludes("worker", worker, ".rpc(\"claim_signal_bot_delivery_tasks\"");
assertIncludes("worker", worker, "batch_size: batchSize");
assertIncludes("worker", worker, "lease_seconds: leaseSeconds");

assertIncludes("release", releaseBody, "locked_by: null");
assertIncludes("release", releaseBody, "locked_until: null");
assertNotIncludes("release", releaseBody, "attempt_count");
assertNotIncludes("release", releaseBody, "next_attempt_at");
assertNotIncludes("release", releaseBody, "status:");

assertIncludes("deliver", deliverBody, "textValue(task.target_type) !== \"telegram_bot\"");
assertIncludes("deliver", deliverBody, "unknown_target_type");
assertIncludes("deliver", deliverBody, "currentAttempts >= maxAttempts");
assertIncludes("deliver", deliverBody, "max_attempts_exhausted");
assertIncludes("deliver", deliverBody, "let attemptCount = currentAttempts");
assertIncludes("deliver", deliverBody, "attemptCount = await incrementAttemptCount");
assertIncludes("deliver", deliverBody, "const message = alertMessage(payloadJson(task));");
assertIncludes("deliver", deliverBody, "await sendTelegramMessage(token, textValue(connection.telegram_chat_id), message)");
assertMatch(
  "deliver",
  deliverBody,
  /const message = alertMessage\(payloadJson\(task\)\);[\s\S]*attemptCount = await incrementAttemptCount[\s\S]*await sendTelegramMessage/,
);
assertIncludes("deliver", deliverBody, "telegram_configuration_error");
assertIncludes("deliver", deliverBody, "releaseClaimedTasks(supabase, workerId, tasks.slice(index + 1))");

assertIncludes("increment", incrementBody, "attempt_count: nextAttemptCount");
assertIncludes("increment", incrementBody, ".eq(\"locked_by\", workerId)");

assertIncludes("send", sendBody, "const safeText = telegramSafeText(text);");
assertIncludes("send", sendBody, "disable_web_page_preview: true");
assertIncludes("send", sendBody, "response.status === 429");
assertIncludes("send", sendBody, "response.status >= 500");
assertIncludes("send", sendBody, "response.status === 401");
assertIncludes("send", sendBody, "response.status === 400 || response.status === 403 || response.status === 404");

assertNotIncludes("worker", worker, "access-control-allow-origin");
assertNotIncludes("worker", worker, "cron.schedule");
assertNotIncludes("worker", worker, "pg_cron");
assertNotIncludes("worker", worker, "console.log");

console.log("Signal relay worker static checks passed.");
