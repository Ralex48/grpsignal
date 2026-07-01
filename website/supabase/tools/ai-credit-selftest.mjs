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

const migration = read("planned-migrations/20260624000000_ai_credits.sql");
const schema = read("schema.sql");
const shared = read("functions/_shared/ai_credits.ts");
const products = read("functions/ai-credit-products/index.ts");
const status = read("functions/ai-credit-status/index.ts");
const checkout = read("functions/create-ai-credit-checkout/index.ts");
const capture = read("functions/capture-ai-credit-order/index.ts");
const webhook = read("functions/paypal-ai-credit-webhook/index.ts");

for (const [name, sql] of [["migration", migration], ["schema", schema]]) {
  for (const table of [
    "ai_credit_products",
    "ai_credit_accounts",
    "ai_credit_ledger",
    "ai_credit_orders",
    "paypal_webhook_events",
    "ai_credit_product_audit",
  ]) {
    assertIncludes(name, sql, `public.${table}`);
  }
  assertIncludes(name, sql, "short_ref text not null unique");
  assertIncludes(name, sql, "on public.ai_credit_ledger (license_id, idempotency_key)");
  assertIncludes(name, sql, "on public.ai_credit_orders (paypal_capture_id)");
  assertIncludes(name, sql, "grant execute on function public.ai_credit_mutate_balance");
  assertIncludes(name, sql, "to service_role");
  assertIncludes(name, sql, "status in ('received', 'processing', 'processed', 'failed', 'retryable', 'skipped')");
  assertIncludes(name, sql, "public.log_ai_credit_product_audit()");
  assertIncludes(name, sql, "create trigger ai_credit_products_audit");
  assertIncludes(name, sql, "check (action in ('insert', 'update', 'delete'))");
  assertIncludes(name, sql, "'payment_after_expiry'");
  assertIncludes(name, sql, "'failed_needs_reconciliation'");
  assertMatch(name, sql, /'ai_reviews_small'[\s\S]*false/);
  assertMatch(name, sql, /'ai_reviews_medium'[\s\S]*false/);
  assertMatch(name, sql, /'ai_reviews_large'[\s\S]*false/);
}

assertIncludes("shared", shared, "Deno.env.get(\"MANAGED_AI_CREDITS_ENABLED\") === \"true\"");
assertIncludes("shared", shared, "`starter:${subject.licenseId}:v1`");
assertIncludes("shared", shared, "`trial:${subject.licenseId}:v1`");
assertIncludes("shared", shared, ".eq(\"active\", true)");
assertIncludes("shared", shared, "effective_from");
assertIncludes("shared", shared, "effective_to");
assertIncludes("shared", shared, "AI_CREDIT_ORDER_REF_SECRET");
assertIncludes("shared", shared, "`purchase:${captureId}`");

assertIncludes("products", products, "listActiveProducts");
assertIncludes("products", products, "noStoreJson");
assertIncludes("shared", shared, "\"cache-control\": \"no-store\"");
assertNotIncludes("products", products, "paypal_product_id");
assertNotIncludes("products", products, "metadata_json");

assertIncludes("status", status, "resolveCreditSubject");
assertIncludes("status", status, "ensureAiCreditStatus");

assertIncludes("checkout", checkout, "normalizeSku(body.sku)");
assertNotIncludes("checkout", checkout, "body.price");
assertNotIncludes("checkout", checkout, "body.credits");
assertIncludes("checkout", checkout, ".eq(\"status\", \"credited\")");
assertIncludes("checkout", checkout, "max_purchases_per_user");
assertIncludes("checkout", checkout, "AI_CREDIT_ORDER_EXPIRES_MINUTES");

assertIncludes("capture", capture, "grantPurchasedCredits");
assertIncludes("capture", capture, "amountMatches");
assertIncludes("capture", capture, "payment_after_expiry");
assertIncludes("capture", capture, "failed_needs_reconciliation");

assertIncludes("webhook", webhook, "beginWebhookEvent");
assertIncludes("webhook", webhook, "status === \"processed\"");
assertIncludes("webhook", webhook, "\"retryable\"");
assertIncludes("webhook", webhook, "CHECKOUT.ORDER.APPROVED");
assertIncludes("webhook", webhook, "PAYMENT.CAPTURE.COMPLETED");
assertIncludes("webhook", webhook, "grantPurchasedCredits");
assertIncludes("webhook", webhook, "amountMatches");

console.log("AI credit milestone static checks passed.");
