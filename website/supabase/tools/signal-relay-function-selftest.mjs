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
  if (start === -1) throw new Error(`relay: missing ${name}`);
  const open = source.indexOf("{", start);
  if (open === -1) throw new Error(`relay: missing opening brace for ${name}`);
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    const char = source[index];
    if (char === "{") depth += 1;
    if (char === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open, index + 1);
    }
  }
  throw new Error(`relay: missing closing brace for ${name}`);
}

const relay = read("functions/signal-relay/index.ts");
const handleBody = functionBody(relay, "async function handleSignalRelayRequest");
const enqueueBody = functionBody(relay, "async function enqueueAlert");
const queuePayloadBody = functionBody(relay, "function boundedQueuePayload");

assertIncludes("relay", relay, "function signalRelayQueueEnabled()");
assertIncludes("relay", relay, "Deno.env.get(\"SIGNAL_RELAY_QUEUE_ENABLED\") === \"true\"");
assertIncludes("relay", relay, "x-grpsignal-install-id");
assertIncludes("relay", relay, "import { alertMessage, safeHttpUrl, telegramSafeText, trimText } from \"../_shared/signal_relay_format.ts\";");

assertIncludes("handle", handleBody, "if (req.method === \"POST\" && path === \"/v1/alert\") return enqueueAlert(req, supabase);");
assertIncludes("handle", handleBody, "if (req.method === \"POST\" && path === \"/alert\") return sendAlert(req, supabase);");
assertMatch("handle", handleBody, /path === "\/v1\/alert"[\s\S]*path === "\/alert"/);

assertIncludes("enqueue", enqueueBody, "if (!signalRelayQueueEnabled()) return json({ ok: false, error: \"not_found\" }, 404);");
assertIncludes("enqueue", enqueueBody, "return json({ ok: false, error: \"invalid_alert_payload\" }, 400);");
assertIncludes("enqueue", enqueueBody, "const auth = await authenticateInstall(req, supabase, alert);");
assertIncludes("enqueue", enqueueBody, ".from(\"signal_bot_connections\")");
assertIncludes("enqueue", enqueueBody, ".from(\"signal_bot_delivery_tasks\")");
assertIncludes("enqueue", enqueueBody, "const dedupeKeyHash = await secretHash(textValue(alert.dedupe_key));");
assertIncludes("enqueue", enqueueBody, "const existing = await findDeliveryTask(supabase, installId, dedupeKeyHash);");
assertIncludes("enqueue", enqueueBody, "payload_json: boundedQueuePayload(alert)");
assertIncludes("enqueue", enqueueBody, "dedupe_key_hash: dedupeKeyHash");
assertIncludes("enqueue", enqueueBody, "target_type: \"telegram_bot\"");
assertIncludes("enqueue", enqueueBody, "target_id: installId");
assertIncludes("enqueue", enqueueBody, "status: \"queued\"");
assertIncludes("enqueue", enqueueBody, "accepted: true");
assertIncludes("enqueue", enqueueBody, "queued: true");
assertIncludes("enqueue", enqueueBody, "}, 202)");
assertNotIncludes("enqueue", enqueueBody, "sendTelegramMessage");
assertNotIncludes("enqueue", enqueueBody, "telegram_message_id");
assertNotIncludes("enqueue", enqueueBody, "status: \"delivered\"");

assertIncludes("queue-payload", queuePayloadBody, "alert_id: queuePayloadText(alert.alert_id, 200)");
assertIncludes("queue-payload", queuePayloadBody, "text: queuePayloadText(match.text, 500)");
assertIncludes("queue-payload", queuePayloadBody, "public_message_link: queuePayloadUrl(payload.public_message_link)");
assertIncludes("queue-payload", queuePayloadBody, "owner_public_link: queuePayloadUrl(payload.owner_public_link)");
assertNotIncludes("queue-payload", queuePayloadBody, "dedupe_key");
assertNotIncludes("queue-payload", queuePayloadBody, "entitlement");
assertNotIncludes("queue-payload", queuePayloadBody, "license_id");

console.log("Signal relay function static checks passed.");
