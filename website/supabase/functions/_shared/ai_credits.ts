import {
  adminClient,
  corsHeaders,
  hmacSha256Hex,
  normalizeLicenseState,
  requireUser,
  sha256Hex,
  stateAllowsActivation,
} from "./license.ts";

export type SupabaseAdmin = ReturnType<typeof adminClient>;

export type CreditSubject = {
  supabase: SupabaseAdmin;
  authMode: "activation" | "user";
  userId: string;
  licenseId: string;
  activationId: string | null;
  license: Record<string, unknown>;
};

export type PublicAiCreditProduct = {
  sku: string;
  label: string;
  description: string | null;
  credits: number;
  price_cents: number;
  currency: string;
  badge: string | null;
  is_featured: boolean;
  sort_order: number;
};

export type AiCreditProduct = PublicAiCreditProduct & {
  max_purchases_per_user: number | null;
  paypal_item_name: string;
};

type BalanceMutation = {
  userId: string;
  licenseId: string;
  activationId?: string | null;
  creditSource: "starter" | "trial" | "topup" | "admin_grant" | "refund" | "purchase_adjustment";
  kind: "grant" | "debit" | "refund" | "purchase" | "adjustment";
  amount: number;
  idempotencyKey?: string | null;
  reason: string;
  requestId?: string | null;
  paypalOrderId?: string | null;
  paypalCaptureId?: string | null;
  sku?: string | null;
};

export function noStoreJson(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders,
      "content-type": "application/json",
      "cache-control": "no-store",
    },
  });
}

export function managedAiCreditsEnabled() {
  return Deno.env.get("MANAGED_AI_CREDITS_ENABLED") === "true";
}

export function optionalIntEnv(name: string, fallback: number) {
  const value = Number(Deno.env.get(name) ?? "");
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

export function env(name: string) {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

export function configuredSiteUrl() {
  return (Deno.env.get("SITE_URL") ?? "https://grpsignal.com").replace(/\/+$/, "");
}

export function checkoutReturnUrl(req: Request) {
  const origin = req.headers.get("origin");
  const paypalEnv = Deno.env.get("PAYPAL_ENV") ?? "sandbox";
  if (origin && paypalEnv !== "live") {
    try {
      const url = new URL(origin);
      const isLocalHost = url.hostname === "127.0.0.1" || url.hostname === "localhost";
      if (isLocalHost && (url.protocol === "http:" || url.protocol === "https:")) {
        return origin.replace(/\/+$/, "");
      }
    } catch {
      // Fall through to configured site URL.
    }
  }
  return configuredSiteUrl();
}

export function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

export function listValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function centsToPayPalValue(cents: number) {
  return (Math.max(0, Math.floor(cents)) / 100).toFixed(2);
}

export function normalizeSku(value: unknown) {
  const sku = String(value ?? "").trim();
  if (!sku || sku.length > 80 || !/^[a-z0-9][a-z0-9_-]*$/.test(sku)) {
    throw new Error("AI credit pack is invalid.");
  }
  return sku;
}

function subjectFromLicense(
  supabase: SupabaseAdmin,
  authMode: "activation" | "user",
  license: Record<string, unknown>,
  activationId: string | null,
) {
  return {
    supabase,
    authMode,
    userId: String(license.user_id ?? ""),
    licenseId: String(license.id ?? ""),
    activationId,
    license,
  } satisfies CreditSubject;
}

async function subjectFromActivation(req: Request): Promise<CreditSubject | null> {
  const activationToken = req.headers.get("x-grpsignal-activation")?.trim();
  if (!activationToken) return null;
  const supabase = adminClient();
  const tokenHash = await sha256Hex(activationToken);
  const { data: activation, error } = await supabase
    .from("license_activations")
    .select("*, licenses(*)")
    .eq("activation_token_hash", tokenHash)
    .maybeSingle();
  if (error) throw error;
  if (!activation || activation.revoked_at) throw new Error("Activation is not valid.");

  const license = await normalizeLicenseState(supabase, activation.licenses);
  if (!stateAllowsActivation(license.state)) throw new Error("License is not active.");

  await supabase
    .from("license_activations")
    .update({ last_seen_at: new Date().toISOString() })
    .eq("id", activation.id);

  return subjectFromLicense(supabase, "activation", license, String(activation.id));
}

async function activeUserLicenses(supabase: SupabaseAdmin, userId: string) {
  const { data, error } = await supabase
    .from("licenses")
    .select("*")
    .eq("user_id", userId)
    .neq("state", "locked")
    .order("created_at", { ascending: false });
  if (error) throw error;

  const normalized = [];
  for (const license of data ?? []) {
    const next = await normalizeLicenseState(supabase, license);
    if (stateAllowsActivation(next.state)) normalized.push(next);
  }
  return normalized;
}

async function subjectFromUser(req: Request, body: Record<string, unknown>): Promise<CreditSubject> {
  const { supabase, user } = await requireUser(req);
  const requestedLicenseId = String(body.licenseId ?? body.license_id ?? "").trim();
  if (requestedLicenseId) {
    const { data, error } = await supabase
      .from("licenses")
      .select("*")
      .eq("id", requestedLicenseId)
      .eq("user_id", user.id)
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new Error("License was not found for this account.");
    const license = await normalizeLicenseState(supabase, data);
    if (!stateAllowsActivation(license.state)) throw new Error("License is not active.");
    return subjectFromLicense(supabase, "user", license, null);
  }

  const licenses = await activeUserLicenses(supabase, user.id);
  if (licenses.length === 0) throw new Error("Activate a grpsignal license before buying AI Reviews.");
  if (licenses.length > 1) throw new Error("Select which license should receive AI Review credits.");
  return subjectFromLicense(supabase, "user", licenses[0], null);
}

export async function resolveCreditSubject(req: Request, body: Record<string, unknown> = {}) {
  return (await subjectFromActivation(req)) ?? await subjectFromUser(req, body);
}

export async function mutateBalance(supabase: SupabaseAdmin, input: BalanceMutation) {
  const { data, error } = await supabase.rpc("ai_credit_mutate_balance", {
    p_user_id: input.userId,
    p_license_id: input.licenseId,
    p_activation_id: input.activationId ?? null,
    p_credit_source: input.creditSource,
    p_kind: input.kind,
    p_amount: input.amount,
    p_idempotency_key: input.idempotencyKey ?? null,
    p_reason: input.reason,
    p_request_id: input.requestId ?? null,
    p_paypal_order_id: input.paypalOrderId ?? null,
    p_paypal_capture_id: input.paypalCaptureId ?? null,
    p_sku: input.sku ?? null,
  });
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  return {
    balance: Number(row?.balance ?? 0),
    applied: row?.applied === true,
    ledgerId: row?.ledger_id ? String(row.ledger_id) : null,
  };
}

export async function ensureAiCreditStatus(subject: CreditSubject) {
  const state = String(subject.license.state ?? "");
  const grants: Array<{ key: string; applied: boolean; amount: number; source: string }> = [];
  let mutationResult: Awaited<ReturnType<typeof mutateBalance>> | null = null;

  if (state === "free_sandbox") {
    const amount = optionalIntEnv("MANAGED_AI_STARTER_CREDITS", 10);
    const key = `starter:${subject.licenseId}:v1`;
    mutationResult = await mutateBalance(subject.supabase, {
      userId: subject.userId,
      licenseId: subject.licenseId,
      activationId: subject.activationId,
      creditSource: "starter",
      kind: "grant",
      amount,
      idempotencyKey: key,
      reason: "One-time starter AI Review credits",
    });
    grants.push({ key, applied: mutationResult.applied, amount, source: "starter" });
  } else if (state === "trial_limited") {
    const amount = optionalIntEnv("MANAGED_AI_TRIAL_CREDITS", 20);
    const key = `trial:${subject.licenseId}:v1`;
    mutationResult = await mutateBalance(subject.supabase, {
      userId: subject.userId,
      licenseId: subject.licenseId,
      activationId: subject.activationId,
      creditSource: "trial",
      kind: "grant",
      amount,
      idempotencyKey: key,
      reason: "One-time trial AI Review credits",
    });
    grants.push({ key, applied: mutationResult.applied, amount, source: "trial" });
  } else {
    await subject.supabase
      .from("ai_credit_accounts")
      .upsert({
        user_id: subject.userId,
        license_id: subject.licenseId,
        balance_cached: 0,
      }, { onConflict: "user_id,license_id", ignoreDuplicates: true });
  }

  const { data: account, error } = await subject.supabase
    .from("ai_credit_accounts")
    .select("balance_cached,updated_at")
    .eq("user_id", subject.userId)
    .eq("license_id", subject.licenseId)
    .maybeSingle();
  if (error) throw error;

  return {
    balance: Number(account?.balance_cached ?? mutationResult?.balance ?? 0),
    updatedAt: account?.updated_at ?? null,
    grants,
  };
}

export async function listActiveProducts(supabase: SupabaseAdmin) {
  if (!managedAiCreditsEnabled()) {
    return { products: [] as PublicAiCreditProduct[], pricingVersion: null as string | null };
  }
  const { data, error } = await supabase
    .from("ai_credit_products")
    .select("sku,label,description,credits,price_cents,currency,badge,is_featured,sort_order,effective_from,effective_to,updated_at")
    .eq("active", true)
    .order("sort_order", { ascending: true })
    .order("sku", { ascending: true });
  if (error) throw error;

  const now = Date.now();
  let pricingVersion: string | null = null;
  const products = (data ?? [])
    .filter((product) => {
      const from = product.effective_from ? Date.parse(String(product.effective_from)) : NaN;
      const to = product.effective_to ? Date.parse(String(product.effective_to)) : NaN;
      return (!Number.isFinite(from) || now >= from) && (!Number.isFinite(to) || now < to);
    })
    .map((product) => {
      const updatedAt = product.updated_at ? String(product.updated_at) : null;
      if (updatedAt && (!pricingVersion || updatedAt > pricingVersion)) pricingVersion = updatedAt;
      return {
        sku: String(product.sku),
        label: String(product.label),
        description: product.description ? String(product.description) : null,
        credits: Number(product.credits),
        price_cents: Number(product.price_cents),
        currency: String(product.currency),
        badge: product.badge ? String(product.badge) : null,
        is_featured: product.is_featured === true,
        sort_order: Number(product.sort_order ?? 100),
      };
    });

  return { products, pricingVersion };
}

export async function readActiveProduct(supabase: SupabaseAdmin, sku: string) {
  if (!managedAiCreditsEnabled()) throw new Error("AI Review credits are not available.");
  const { data, error } = await supabase
    .from("ai_credit_products")
    .select("sku,label,description,credits,price_cents,currency,badge,is_featured,sort_order,effective_from,effective_to,max_purchases_per_user,paypal_item_name")
    .eq("sku", sku)
    .eq("active", true)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("AI Review pack is not available.");

  const now = Date.now();
  const from = data.effective_from ? Date.parse(String(data.effective_from)) : NaN;
  const to = data.effective_to ? Date.parse(String(data.effective_to)) : NaN;
  if ((Number.isFinite(from) && now < from) || (Number.isFinite(to) && now >= to)) {
    throw new Error("AI Review pack is not available.");
  }

  return {
    sku: String(data.sku),
    label: String(data.label),
    description: data.description ? String(data.description) : null,
    credits: Number(data.credits),
    price_cents: Number(data.price_cents),
    currency: String(data.currency),
    badge: data.badge ? String(data.badge) : null,
    is_featured: data.is_featured === true,
    sort_order: Number(data.sort_order ?? 100),
    max_purchases_per_user: data.max_purchases_per_user === null || data.max_purchases_per_user === undefined
      ? null
      : Number(data.max_purchases_per_user),
    paypal_item_name: String(data.paypal_item_name ?? data.label),
  } satisfies AiCreditProduct;
}

function randomBase64Url(byteLength: number) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function shortRefSecret() {
  return Deno.env.get("AI_CREDIT_ORDER_REF_SECRET") ?? Deno.env.get("ENTITLEMENT_SIGNING_PRIVATE_JWK") ?? "";
}

export async function signedShortRef() {
  const secret = shortRefSecret();
  if (!secret) throw new Error("AI_CREDIT_ORDER_REF_SECRET is required.");
  const body = randomBase64Url(18);
  const signature = (await hmacSha256Hex(secret, body)).slice(0, 24);
  return `aic_${body}_${signature}`;
}

export async function verifyShortRef(value: string) {
  const secret = shortRefSecret();
  if (!secret) return false;
  const match = /^aic_([A-Za-z0-9_-]{20,})_([0-9a-f]{24})$/.exec(value);
  if (!match) return false;
  const expected = (await hmacSha256Hex(secret, match[1])).slice(0, 24);
  return expected === match[2];
}

export function paypalBase() {
  return Deno.env.get("PAYPAL_API_BASE") ??
    (Deno.env.get("PAYPAL_ENV") === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com");
}

export async function paypalAccessToken() {
  const credentials = btoa(`${env("PAYPAL_CLIENT_ID")}:${env("PAYPAL_CLIENT_SECRET")}`);
  const response = await fetch(`${paypalBase()}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      authorization: `Basic ${credentials}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.error_description ?? "PayPal authentication failed.");
  return payload.access_token as string;
}

export async function verifyPayPalWebhook(req: Request, event: unknown) {
  const token = await paypalAccessToken();
  const webhookId = Deno.env.get("PAYPAL_AI_CREDIT_WEBHOOK_ID") ?? env("PAYPAL_WEBHOOK_ID");
  const response = await fetch(`${paypalBase()}/v1/notifications/verify-webhook-signature`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      auth_algo: req.headers.get("paypal-auth-algo"),
      cert_url: req.headers.get("paypal-cert-url"),
      transmission_id: req.headers.get("paypal-transmission-id"),
      transmission_sig: req.headers.get("paypal-transmission-sig"),
      transmission_time: req.headers.get("paypal-transmission-time"),
      webhook_id: webhookId,
      webhook_event: event,
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.message ?? "PayPal webhook verification failed.");
  return payload.verification_status === "SUCCESS";
}

export function approvalUrlFromPayPalPayload(payload: Record<string, unknown>) {
  const approval = listValue(payload.links)
    .map(objectValue)
    .find((link) => link.rel === "approve" || link.rel === "payer-action");
  const href = approval?.href;
  if (typeof href !== "string" || !href) throw new Error("PayPal approval URL was not returned.");
  return href;
}

export async function createPayPalAiCreditOrder(args: {
  shortRef: string;
  orderId: string;
  product: AiCreditProduct;
  returnUrl: string;
}) {
  const token = await paypalAccessToken();
  const response = await fetch(`${paypalBase()}/v2/checkout/orders`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "paypal-request-id": `ai-credit-create-${args.orderId}`,
    },
    body: JSON.stringify({
      intent: "CAPTURE",
      purchase_units: [
        {
          reference_id: args.orderId,
          custom_id: args.shortRef,
          description: args.product.paypal_item_name || args.product.label,
          amount: {
            currency_code: args.product.currency,
            value: centsToPayPalValue(args.product.price_cents),
          },
        },
      ],
      payment_source: {
        paypal: {
          experience_context: {
            brand_name: "grpsignal",
            landing_page: "LOGIN",
            shipping_preference: "NO_SHIPPING",
            user_action: "PAY_NOW",
            return_url: `${args.returnUrl}/billing/success/?provider=paypal&kind=ai_credits`,
            cancel_url: `${args.returnUrl}/billing/cancel/?provider=paypal&kind=ai_credits`,
          },
        },
      },
    }),
  });
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new Error(String(payload?.message ?? "PayPal AI credit order creation failed."));
  if (typeof payload.id !== "string" || !payload.id) throw new Error("PayPal order ID was not returned.");
  return {
    orderId: payload.id,
    approvalUrl: approvalUrlFromPayPalPayload(payload),
    payload,
  };
}

export async function capturePayPalOrder(orderId: string) {
  const token = await paypalAccessToken();
  const response = await fetch(`${paypalBase()}/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "paypal-request-id": `ai-credit-capture-${orderId}`,
    },
  });
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new Error(String(payload?.message ?? "PayPal AI credit order capture failed."));
  return payload;
}

export function captureDetailsFromOrder(payload: Record<string, unknown>) {
  const purchaseUnit = objectValue(listValue(payload.purchase_units)[0]);
  const payments = objectValue(purchaseUnit.payments);
  const capture = objectValue(listValue(payments.captures)[0]);
  const amount = objectValue(capture.amount);
  return {
    orderStatus: String(payload.status ?? "").toUpperCase(),
    purchaseUnit,
    capture,
    captureId: String(capture.id ?? ""),
    captureStatus: String(capture.status ?? "").toUpperCase(),
    captureAmount: String(amount.value ?? ""),
    captureCurrency: String(amount.currency_code ?? ""),
    customId: String(capture.custom_id ?? purchaseUnit.custom_id ?? ""),
  };
}

export function captureDetailsFromWebhookResource(resource: Record<string, unknown>) {
  const amount = objectValue(resource.amount);
  const supplementary = objectValue(resource.supplementary_data);
  const relatedIds = objectValue(supplementary.related_ids);
  return {
    orderId: String(relatedIds.order_id ?? resource.order_id ?? ""),
    captureId: String(resource.id ?? ""),
    captureStatus: String(resource.status ?? "").toUpperCase(),
    captureAmount: String(amount.value ?? ""),
    captureCurrency: String(amount.currency_code ?? ""),
    customId: String(resource.custom_id ?? ""),
  };
}

export function amountMatches(captureAmount: string, expectedPriceCents: number) {
  return captureAmount === centsToPayPalValue(expectedPriceCents);
}

export async function grantPurchasedCredits(
  supabase: SupabaseAdmin,
  order: Record<string, unknown>,
  captureId: string,
) {
  return mutateBalance(supabase, {
    userId: String(order.user_id),
    licenseId: String(order.license_id),
    activationId: null,
    creditSource: "topup",
    kind: "purchase",
    amount: Number(order.expected_credits),
    idempotencyKey: `purchase:${captureId}`,
    reason: "Verified PayPal AI Review credit purchase",
    paypalOrderId: String(order.paypal_order_id ?? ""),
    paypalCaptureId: captureId,
    sku: String(order.sku ?? ""),
  });
}
