import { addDays, adminClient, badRequest, json, storePaymentEvent } from "../_shared/license.ts";

function env(name: string) {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

function paypalBase() {
  return Deno.env.get("PAYPAL_API_BASE") ??
    (Deno.env.get("PAYPAL_ENV") === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com");
}

async function paypalAccessToken() {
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

async function verifyPayPalWebhook(req: Request, event: unknown) {
  const token = await paypalAccessToken();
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
      webhook_id: env("PAYPAL_WEBHOOK_ID"),
      webhook_event: event,
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.message ?? "PayPal webhook verification failed.");
  return payload.verification_status === "SUCCESS";
}

function parseCustomId(value: unknown) {
  const [userId, licenseId, accessPath] = String(value ?? "").split(":");
  return { userId, licenseId, accessPath };
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function listValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function subscriptionIdFromResource(resource: Record<string, unknown>) {
  const supplementary = objectValue(resource.supplementary_data);
  const relatedIds = objectValue(supplementary.related_ids);
  return String(
    resource.billing_agreement_id ??
      resource.subscription_id ??
      relatedIds.subscription_id ??
      (String(resource.id ?? "").startsWith("I-") ? resource.id : "") ??
      "",
  );
}

function orderIdFromResource(resource: Record<string, unknown>, fallbackOrderId = "") {
  const supplementary = objectValue(resource.supplementary_data);
  const relatedIds = objectValue(supplementary.related_ids);
  const direct = relatedIds.order_id ?? resource.order_id;
  if (direct) return String(direct);
  const resourceId = String(resource.id ?? "");
  if (resourceId.startsWith("ORDER-")) return resourceId;
  return fallbackOrderId;
}

function nextBillingFromResource(resource: Record<string, unknown>) {
  const billingInfo = objectValue(resource.billing_info);
  return typeof billingInfo.next_billing_time === "string" ? billingInfo.next_billing_time : null;
}

function payerIdFromResource(resource: Record<string, unknown>) {
  const subscriber = objectValue(resource.subscriber);
  const payer = objectValue(resource.payer);
  const paymentSource = objectValue(resource.payment_source);
  const paypal = objectValue(paymentSource.paypal);
  return String(subscriber.payer_id ?? payer.payer_id ?? paypal.account_id ?? "") || null;
}

async function readSubscription(supabase: ReturnType<typeof adminClient>, subscriptionId: string) {
  if (!subscriptionId) return null;
  const { data, error } = await supabase
    .from("subscriptions")
    .select("*")
    .eq("provider", "paypal")
    .eq("provider_subscription_id", subscriptionId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function readCompletedSaleEvent(supabase: ReturnType<typeof adminClient>, saleId: string) {
  if (!saleId) return null;
  const { data, error } = await supabase
    .from("payment_events")
    .select("provider_subscription_id,payload_json,processed_at")
    .eq("provider", "paypal")
    .eq("event_type", "PAYMENT.SALE.COMPLETED")
    .order("processed_at", { ascending: false })
    .limit(50);
  if (error) throw error;
  return (data ?? []).find((event) => {
    const payload = objectValue(event.payload_json);
    const resource = objectValue(payload.resource);
    return String(resource.id ?? "") === saleId;
  }) ?? null;
}

async function subscriptionIdForSaleResource(
  supabase: ReturnType<typeof adminClient>,
  resource: Record<string, unknown>,
) {
  const direct = subscriptionIdFromResource(resource);
  if (direct) return direct;

  const saleId = String(resource.sale_id ?? "");
  if (!saleId) return "";

  const completedSaleEvent = await readCompletedSaleEvent(supabase, saleId);
  if (!completedSaleEvent) return "";
  if (completedSaleEvent.provider_subscription_id) return String(completedSaleEvent.provider_subscription_id);

  const payload = objectValue(completedSaleEvent.payload_json);
  const completedResource = objectValue(payload.resource);
  return subscriptionIdFromResource(completedResource);
}

async function readLicense(supabase: ReturnType<typeof adminClient>, licenseId: string) {
  if (!licenseId) return null;
  const { data, error } = await supabase
    .from("licenses")
    .select("access_path,state")
    .eq("id", licenseId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

function hasLifetimeAccess(license: { access_path?: string | null; state?: string | null } | null) {
  return license?.access_path === "lifetime" && license.state === "active_paid";
}

async function applySubscriptionUpdate(
  supabase: ReturnType<typeof adminClient>,
  eventType: string,
  resource: Record<string, unknown>,
) {
  const subscriptionId = subscriptionIdFromResource(resource);
  const existing = await readSubscription(supabase, subscriptionId);
  const parsed = parseCustomId(resource.custom_id);
  const userId = parsed.userId || existing?.user_id;
  const licenseId = parsed.licenseId || existing?.license_id;
  const plan = parsed.accessPath === "monthly" || parsed.accessPath === "annual"
    ? parsed.accessPath
    : existing?.plan ?? "monthly";
  const status = String(resource.status ?? eventType).toLowerCase();
  const planId = typeof resource.plan_id === "string" ? resource.plan_id : existing?.provider_plan_id ?? null;
  const nextBillingAt = nextBillingFromResource(resource) ?? existing?.next_billing_at ?? null;

  if (userId && licenseId && subscriptionId) {
    const { error } = await supabase.from("subscriptions").upsert({
      user_id: userId,
      license_id: licenseId,
      provider: "paypal",
      provider_customer_id: payerIdFromResource(resource) ?? existing?.provider_customer_id ?? null,
      provider_subscription_id: subscriptionId,
      provider_order_id: null,
      provider_plan_id: planId,
      plan,
      provider_status: status,
      next_billing_at: nextBillingAt,
    }, { onConflict: "provider,provider_subscription_id" });
    if (error) throw error;
  }

  if (!licenseId) return;

  const license = await readLicense(supabase, licenseId);
  if (hasLifetimeAccess(license)) return;

  if (eventType === "BILLING.SUBSCRIPTION.ACTIVATED") {
    if (license?.state === "active_paid") return;

    if (plan === "annual") {
      await supabase.from("licenses").update({
        access_path: "annual",
        state: "trial_limited",
        trial_ends_at: addDays(new Date(), 7),
        current_period_end: nextBillingAt,
        grace_ends_at: null,
      }).eq("id", licenseId);
    } else {
      await supabase.from("licenses").update({
        access_path: "monthly",
        state: "pending_payment",
        current_period_end: nextBillingAt,
        grace_ends_at: null,
      }).eq("id", licenseId);
    }
  } else if (eventType === "BILLING.SUBSCRIPTION.PAYMENT.FAILED" || ["suspended", "past_due"].includes(status)) {
    await supabase.from("licenses").update({
      access_path: plan,
      state: "past_due_grace",
      grace_ends_at: addDays(new Date(), 7),
      current_period_end: nextBillingAt,
    }).eq("id", licenseId);
  } else if (["cancelled", "canceled", "expired"].includes(status) || eventType.endsWith("CANCELLED")) {
    await supabase.from("licenses").update({
      access_path: plan,
      state: "canceled",
      current_period_end: nextBillingAt ?? new Date().toISOString(),
    }).eq("id", licenseId);
  }
}

async function applySubscriptionPaymentCompleted(supabase: ReturnType<typeof adminClient>, resource: Record<string, unknown>) {
  const subscriptionId = subscriptionIdFromResource(resource);
  const subscription = await readSubscription(supabase, subscriptionId);
  if (!subscription) return;
  const nextBillingAt = nextBillingFromResource(resource) ?? subscription.next_billing_at ?? null;

  await supabase.from("subscriptions").update({
    provider_customer_id: payerIdFromResource(resource) ?? subscription.provider_customer_id,
    provider_status: "active",
    next_billing_at: nextBillingAt,
  }).eq("id", subscription.id);

  const license = await readLicense(supabase, subscription.license_id);
  if (hasLifetimeAccess(license)) return;

  await supabase.from("licenses").update({
    access_path: subscription.plan,
    state: "active_paid",
    paid_started_at: new Date().toISOString(),
    trial_ends_at: null,
    current_period_end: nextBillingAt,
    grace_ends_at: null,
  }).eq("id", subscription.license_id);
}

async function applySubscriptionPaymentProblem(
  supabase: ReturnType<typeof adminClient>,
  resource: Record<string, unknown>,
  providerStatus: string,
) {
  const subscriptionId = await subscriptionIdForSaleResource(supabase, resource);
  const subscription = await readSubscription(supabase, subscriptionId);
  if (!subscription) return;
  const terminal = providerStatus === "refunded" || providerStatus === "reversed" || providerStatus === "denied";

  await supabase.from("subscriptions").update({
    provider_status: providerStatus,
  }).eq("id", subscription.id);

  const license = await readLicense(supabase, subscription.license_id);
  if (hasLifetimeAccess(license)) return;

  await supabase.from("licenses").update({
    access_path: subscription.plan,
    state: terminal ? "locked" : "past_due_grace",
    current_period_end: terminal ? new Date().toISOString() : subscription.next_billing_at,
    grace_ends_at: terminal ? null : addDays(new Date(), 7),
  }).eq("id", subscription.license_id);
}

async function readPaymentOrder(supabase: ReturnType<typeof adminClient>, orderId: string) {
  if (!orderId) return null;
  const { data, error } = await supabase
    .from("payment_orders")
    .select("*")
    .eq("provider", "paypal")
    .eq("provider_order_id", orderId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function applyLifetimeCaptureCompleted(supabase: ReturnType<typeof adminClient>, resource: Record<string, unknown>) {
  const orderId = orderIdFromResource(resource);
  const existing = await readPaymentOrder(supabase, orderId);
  const parsed = parseCustomId(resource.custom_id);
  const userId = parsed.userId || existing?.user_id;
  const licenseId = parsed.licenseId || existing?.license_id;
  const accessPath = parsed.accessPath || existing?.access_path;
  const captureId = String(resource.id ?? "");

  if (accessPath !== "lifetime" || !userId || !licenseId || !captureId) return;
  if (String(resource.status ?? "").toUpperCase() !== "COMPLETED") return;

  const now = new Date().toISOString();
  if (orderId || existing?.id) {
    let update = supabase.from("payment_orders").update({
      provider_customer_id: payerIdFromResource(resource) ?? existing?.provider_customer_id ?? null,
      provider_event_id: captureId,
      provider_status: "completed",
      captured_at: now,
      payload_json: resource,
    }).eq("provider", "paypal");
    update = orderId ? update.eq("provider_order_id", orderId) : update.eq("id", existing.id);
    const { error } = await update;
    if (error) throw error;
  }

  await supabase.from("licenses").update({
    access_path: "lifetime",
    state: "active_paid",
    paid_started_at: now,
    current_period_end: null,
    grace_ends_at: null,
  }).eq("id", licenseId).eq("user_id", userId);
}

async function applyLifetimePaymentProblem(
  supabase: ReturnType<typeof adminClient>,
  resource: Record<string, unknown>,
  providerStatus: string,
  fallbackOrderId = "",
) {
  const orderId = orderIdFromResource(resource, fallbackOrderId);
  const existing = await readPaymentOrder(supabase, orderId);
  const parsed = parseCustomId(resource.custom_id);
  const userId = parsed.userId || existing?.user_id;
  const licenseId = parsed.licenseId || existing?.license_id;
  const accessPath = parsed.accessPath || existing?.access_path;

  if (orderId || existing?.id) {
    let update = supabase.from("payment_orders").update({
      provider_status: providerStatus,
      payload_json: resource,
    }).eq("provider", "paypal");
    update = orderId ? update.eq("provider_order_id", orderId) : update.eq("id", existing.id);
    const { error } = await update;
    if (error) throw error;
  }

  if (accessPath === "lifetime" && userId && licenseId && ["refunded", "reversed", "denied"].includes(providerStatus)) {
    await supabase.from("licenses").update({
      access_path: "lifetime",
      state: "locked",
      current_period_end: new Date().toISOString(),
      grace_ends_at: null,
    }).eq("id", licenseId).eq("user_id", userId);
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return json({ ok: true });
  if (req.method !== "POST") return badRequest("Method not allowed.", 405);

  try {
    const event = await req.json();
    if (!(await verifyPayPalWebhook(req, event))) return badRequest("Invalid PayPal webhook signature.", 400);

    const supabase = adminClient();
    const resource = objectValue(event.resource);
    const type = String(event.event_type ?? "");
    let providerSubscriptionId = subscriptionIdFromResource(resource) || null;
    if (!providerSubscriptionId && ["PAYMENT.SALE.REFUNDED", "PAYMENT.SALE.REVERSED", "PAYMENT.SALE.DENIED"].includes(type)) {
      providerSubscriptionId = await subscriptionIdForSaleResource(supabase, resource) || null;
    }
    const fallbackOrderId = type.startsWith("CHECKOUT.") ? String(resource.id ?? "") : "";
    const providerOrderId = orderIdFromResource(resource, fallbackOrderId) || null;

    const firstSeen = await storePaymentEvent(supabase, "paypal", String(event.id), type, event, {
      providerSubscriptionId,
      providerOrderId,
    });
    if (!firstSeen) return json({ ok: true, duplicate: true });

    if (type.startsWith("BILLING.SUBSCRIPTION.")) {
      await applySubscriptionUpdate(supabase, type, resource);
    } else if (type === "PAYMENT.SALE.COMPLETED") {
      await applySubscriptionPaymentCompleted(supabase, resource);
    } else if (type === "PAYMENT.SALE.REFUNDED") {
      await applySubscriptionPaymentProblem(supabase, resource, "refunded");
    } else if (type === "PAYMENT.SALE.REVERSED") {
      await applySubscriptionPaymentProblem(supabase, resource, "reversed");
    } else if (type === "PAYMENT.SALE.DENIED") {
      await applySubscriptionPaymentProblem(supabase, resource, "denied");
    } else if (type === "PAYMENT.CAPTURE.COMPLETED") {
      await applyLifetimeCaptureCompleted(supabase, resource);
    } else if (type === "PAYMENT.CAPTURE.REFUNDED") {
      await applyLifetimePaymentProblem(supabase, resource, "refunded");
    } else if (type === "PAYMENT.CAPTURE.REVERSED" || type === "CHECKOUT.PAYMENT-APPROVAL.REVERSED") {
      await applyLifetimePaymentProblem(supabase, resource, "reversed", fallbackOrderId);
    } else if (type === "PAYMENT.CAPTURE.DENIED") {
      await applyLifetimePaymentProblem(supabase, resource, "denied");
    }

    return json({ ok: true });
  } catch (error) {
    return badRequest(error instanceof Error ? error.message : "PayPal webhook failed.", 500);
  }
});
