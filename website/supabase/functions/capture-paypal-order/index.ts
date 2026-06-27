import { adminClient, badRequest, json, requireUser, storePaymentEvent } from "../_shared/license.ts";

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

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function listValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function parseCustomId(value: unknown) {
  const [userId, licenseId, accessPath] = String(value ?? "").split(":");
  return { userId, licenseId, accessPath };
}

function captureFromOrder(payload: Record<string, unknown>) {
  const purchaseUnits = listValue(payload.purchase_units);
  const purchaseUnit = objectValue(purchaseUnits[0]);
  const payments = objectValue(purchaseUnit.payments);
  const capture = objectValue(listValue(payments.captures)[0]);
  return { purchaseUnit, capture };
}

function payerIdFromOrder(payload: Record<string, unknown>) {
  const payer = objectValue(payload.payer);
  const paymentSource = objectValue(payload.payment_source);
  const paypal = objectValue(paymentSource.paypal);
  return String(paypal.account_id ?? payer.payer_id ?? "") || null;
}

async function grantLifetimeFromCapture(
  supabase: ReturnType<typeof adminClient>,
  args: {
    orderId: string;
    userId: string;
    licenseId: string;
    captureId: string;
    providerCustomerId: string | null;
    payload: Record<string, unknown>;
  },
) {
  const now = new Date().toISOString();
  const { error: orderError } = await supabase.from("payment_orders").update({
    provider_customer_id: args.providerCustomerId,
    provider_event_id: args.captureId,
    provider_status: "completed",
    captured_at: now,
    payload_json: args.payload,
  })
    .eq("provider", "paypal")
    .eq("provider_order_id", args.orderId)
    .eq("user_id", args.userId)
    .eq("license_id", args.licenseId);
  if (orderError) throw orderError;

  const { error: licenseError } = await supabase.from("licenses").update({
    access_path: "lifetime",
    state: "active_paid",
    paid_started_at: now,
    current_period_end: null,
    grace_ends_at: null,
  }).eq("id", args.licenseId).eq("user_id", args.userId);
  if (licenseError) throw licenseError;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return json({ ok: true });
  if (req.method !== "POST") return badRequest("Method not allowed.", 405);

  try {
    const { supabase, user } = await requireUser(req);
    const body = await req.json().catch(() => ({}));
    const orderId = String(body.orderId ?? body.token ?? "").trim();
    if (!orderId) return badRequest("PayPal order ID is required.");

    const { data: order, error: orderReadError } = await supabase
      .from("payment_orders")
      .select("*")
      .eq("provider", "paypal")
      .eq("provider_order_id", orderId)
      .eq("user_id", user.id)
      .maybeSingle();
    if (orderReadError) throw orderReadError;
    if (!order) return badRequest("PayPal order was not found for this account.", 404);
    if (order.access_path !== "lifetime") return badRequest("Only lifetime PayPal orders can be captured here.", 400);
    if (order.provider_status === "completed") return json({ ok: true, status: "completed", duplicate: true });

    const token = await paypalAccessToken();
    const response = await fetch(`${paypalBase()}/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "paypal-request-id": `capture-${orderId}`,
      },
    });
    const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
    if (!response.ok) throw new Error(String(payload?.message ?? "PayPal order capture failed."));

    const { purchaseUnit, capture } = captureFromOrder(payload);
    const captureId = String(capture.id ?? "");
    const orderStatus = String(payload.status ?? "").toUpperCase();
    const captureStatus = String(capture.status ?? "").toUpperCase();
    if (orderStatus !== "COMPLETED" || captureStatus !== "COMPLETED" || !captureId) {
      await supabase.from("payment_orders").update({
        provider_status: captureStatus || orderStatus || "capture_not_completed",
        payload_json: payload,
      }).eq("provider", "paypal").eq("provider_order_id", orderId);
      return badRequest("PayPal capture did not complete.", 402);
    }

    const { userId, licenseId, accessPath } = parseCustomId(capture.custom_id ?? purchaseUnit.custom_id);
    if (userId !== user.id || licenseId !== order.license_id || accessPath !== "lifetime") {
      return badRequest("PayPal order metadata did not match this account.", 403);
    }

    const firstSeen = await storePaymentEvent(supabase, "paypal", `capture:${captureId}`, "PAYPAL.ORDER.CAPTURED", payload, {
      providerOrderId: orderId,
    });
    if (firstSeen) {
      await grantLifetimeFromCapture(supabase, {
        orderId,
        userId,
        licenseId,
        captureId,
        providerCustomerId: payerIdFromOrder(payload),
        payload,
      });
    }

    return json({ ok: true, status: "completed" });
  } catch (error) {
    return badRequest(error instanceof Error ? error.message : "PayPal order capture failed.", 500);
  }
});
