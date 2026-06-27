import {
  addDays,
  badRequest,
  hmacSha256Hex,
  json,
  adminClient,
  storePaymentEvent,
  timingSafeEqual,
} from "../_shared/license.ts";

function parseStripeSignature(header: string) {
  const parts = header.split(",");
  const out: { timestamp?: string; signatures: string[] } = { signatures: [] };
  for (const part of parts) {
    const [key, value] = part.split("=");
    if (key === "t") out.timestamp = value;
    if (key === "v1") out.signatures.push(value);
  }
  return out;
}

function stripeProviderEnabled() {
  if (Deno.env.get("STRIPE_WEBHOOK_ENABLED") === "true") return true;
  return (Deno.env.get("PAYMENT_PROVIDERS") ?? "paypal")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .includes("stripe");
}

async function verifyStripe(rawBody: string, header: string) {
  const secret = Deno.env.get("STRIPE_WEBHOOK_SECRET");
  if (!secret) throw new Error("STRIPE_WEBHOOK_SECRET is required.");
  const parsed = parseStripeSignature(header);
  if (!parsed.timestamp || parsed.signatures.length === 0) return false;
  const ageSeconds = Math.abs(Math.floor(Date.now() / 1000) - Number(parsed.timestamp));
  if (!Number.isFinite(ageSeconds) || ageSeconds > 300) return false;
  const expected = await hmacSha256Hex(secret, `${parsed.timestamp}.${rawBody}`);
  return parsed.signatures.some((sig) => timingSafeEqual(sig, expected));
}

function periodEndFrom(object: Record<string, unknown>) {
  const value = Number(object.current_period_end ?? object.period_end ?? 0);
  return value > 0 ? new Date(value * 1000).toISOString() : null;
}

function trialEndFrom(object: Record<string, unknown>) {
  const value = Number(object.trial_end ?? 0);
  return value > 0 ? new Date(value * 1000).toISOString() : null;
}

async function applySubscriptionEvent(supabase: ReturnType<typeof adminClient>, eventType: string, object: Record<string, unknown>) {
  const metadata = (object.metadata ?? {}) as Record<string, string>;
  const licenseId = metadata.license_id;
  const userId = metadata.user_id;
  const accessPath = metadata.access_path === "monthly" ? "monthly" : "annual";
  if (!licenseId || !userId) return;

  const status = String(eventType.endsWith(".deleted") ? "canceled" : object.status ?? "unknown");
  const customerId = typeof object.customer === "string" ? object.customer : null;
  const subscriptionId = typeof object.id === "string" ? object.id : null;
  const periodEnd = periodEndFrom(object);
  const trialEnd = trialEndFrom(object);

  if (subscriptionId) {
    const { error } = await supabase.from("subscriptions").upsert({
      user_id: userId,
      license_id: licenseId,
      provider: "stripe",
      provider_customer_id: customerId,
      provider_subscription_id: subscriptionId,
      provider_plan_id: null,
      plan: accessPath,
      provider_status: status,
      next_billing_at: periodEnd,
    }, { onConflict: "provider,provider_subscription_id" });
    if (error) throw error;
  }

  if (status === "trialing") {
    await supabase.from("licenses").update({
      access_path: "annual",
      state: "trial_limited",
      trial_ends_at: trialEnd,
      current_period_end: periodEnd,
    }).eq("id", licenseId);
  } else if (status === "active") {
    await supabase.from("licenses").update({
      access_path: accessPath,
      state: "active_paid",
      paid_started_at: new Date().toISOString(),
      current_period_end: periodEnd,
      grace_ends_at: null,
    }).eq("id", licenseId);
  } else if (["past_due", "unpaid", "incomplete"].includes(status)) {
    await supabase.from("licenses").update({
      access_path: accessPath,
      state: "past_due_grace",
      current_period_end: periodEnd,
      grace_ends_at: addDays(new Date(), 7),
    }).eq("id", licenseId);
  } else if (["canceled", "incomplete_expired"].includes(status)) {
    await supabase.from("licenses").update({
      access_path: accessPath,
      state: "canceled",
      current_period_end: periodEnd,
    }).eq("id", licenseId);
  }
}

async function applyCheckoutEvent(supabase: ReturnType<typeof adminClient>, object: Record<string, unknown>) {
  const metadata = (object.metadata ?? {}) as Record<string, string>;
  const licenseId = metadata.license_id;
  const userId = metadata.user_id;
  const accessPath = metadata.access_path;
  if (!licenseId || !userId || !accessPath) return;
  const paymentStatus = String(object.payment_status ?? "");
  const customerId = typeof object.customer === "string" ? object.customer : null;
  const subscriptionId = typeof object.subscription === "string" ? object.subscription : null;

  if (accessPath === "lifetime") {
    if (paymentStatus === "paid") {
      await supabase.from("licenses").update({
        access_path: "lifetime",
        state: "active_paid",
        paid_started_at: new Date().toISOString(),
        current_period_end: null,
        grace_ends_at: null,
      }).eq("id", licenseId);
    } else {
      await supabase.from("licenses").update({
        access_path: "lifetime",
        state: "pending_payment",
      }).eq("id", licenseId);
    }
    return;
  }

  if (subscriptionId) {
    const { error } = await supabase.from("subscriptions").upsert({
      user_id: userId,
      license_id: licenseId,
      provider: "stripe",
      provider_customer_id: customerId,
      provider_subscription_id: subscriptionId,
      plan: accessPath,
      provider_status: paymentStatus === "paid" ? "active" : "checkout_completed",
    }, { onConflict: "provider,provider_subscription_id" });
    if (error) throw error;
  }

  if (accessPath === "annual" && paymentStatus !== "paid") {
    await supabase.from("licenses").update({
      access_path: "annual",
      state: "trial_limited",
      trial_ends_at: addDays(new Date(), 7),
    }).eq("id", licenseId);
  } else if (paymentStatus === "paid") {
    await supabase.from("licenses").update({
      access_path: accessPath,
      state: "active_paid",
      paid_started_at: new Date().toISOString(),
    }).eq("id", licenseId);
  } else {
    await supabase.from("licenses").update({
      access_path: accessPath,
      state: "pending_payment",
    }).eq("id", licenseId);
  }
}

async function applyInvoicePaid(supabase: ReturnType<typeof adminClient>, object: Record<string, unknown>) {
  const subscriptionId = typeof object.subscription === "string" ? object.subscription : null;
  if (!subscriptionId) return;
  const { data: subscription } = await supabase
    .from("subscriptions")
    .select("*")
    .eq("provider", "stripe")
    .eq("provider_subscription_id", subscriptionId)
    .maybeSingle();
  if (!subscription) return;
  const periodEnd = periodEndFrom(object);
  await supabase.from("subscriptions").update({
    provider_status: "active",
    next_billing_at: periodEnd,
  }).eq("id", subscription.id);
  await supabase.from("licenses").update({
    state: "active_paid",
    paid_started_at: new Date().toISOString(),
    current_period_end: periodEnd,
    grace_ends_at: null,
  }).eq("id", subscription.license_id);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return json({ ok: true });
  if (req.method !== "POST") return badRequest("Method not allowed.", 405);

  const rawBody = await req.text();
  if (!stripeProviderEnabled()) return json({ ok: true, disabled: true });

  try {
    const signature = req.headers.get("stripe-signature") ?? "";
    if (!(await verifyStripe(rawBody, signature))) return badRequest("Invalid Stripe signature.", 400);

    const event = JSON.parse(rawBody);
    const supabase = adminClient();
    const firstSeen = await storePaymentEvent(supabase, "stripe", String(event.id), String(event.type), event);
    if (!firstSeen) return json({ ok: true, duplicate: true });

    const object = event.data?.object as Record<string, unknown>;
    if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
      await applyCheckoutEvent(supabase, object);
    } else if (event.type === "invoice.payment_succeeded") {
      await applyInvoicePaid(supabase, object);
    } else if (/^customer\.subscription\.(created|updated|deleted)$/.test(String(event.type))) {
      await applySubscriptionEvent(supabase, String(event.type), object);
    }

    return json({ ok: true });
  } catch (error) {
    return badRequest(error instanceof Error ? error.message : "Stripe webhook failed.", 500);
  }
});
