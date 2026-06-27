import { adminClient } from "../_shared/license.ts";
import {
  amountMatches,
  captureDetailsFromWebhookResource,
  grantPurchasedCredits,
  noStoreJson,
  objectValue,
  verifyPayPalWebhook,
  verifyShortRef,
} from "../_shared/ai_credits.ts";

type SupabaseAdmin = ReturnType<typeof adminClient>;

async function beginWebhookEvent(
  supabase: SupabaseAdmin,
  eventId: string,
  rawEventType: string,
  resourceId: string,
) {
  const { data: existing, error: readError } = await supabase
    .from("paypal_webhook_events")
    .select("id,status")
    .eq("paypal_event_id", eventId)
    .maybeSingle();
  if (readError) throw readError;

  if (existing?.status === "processed") return { id: String(existing.id), skip: true };

  if (existing) {
    const { error } = await supabase
      .from("paypal_webhook_events")
      .update({
        raw_event_type: rawEventType,
        event_type: rawEventType,
        resource_id: resourceId || null,
        status: "processing",
        processing_error: null,
      })
      .eq("id", existing.id);
    if (error) throw error;
    return { id: String(existing.id), skip: false };
  }

  const { data, error } = await supabase
    .from("paypal_webhook_events")
    .insert({
      paypal_event_id: eventId,
      raw_event_type: rawEventType,
      event_type: rawEventType,
      resource_id: resourceId || null,
      status: "processing",
    })
    .select("id")
    .single();
  if (error) throw error;
  return { id: String(data.id), skip: false };
}

async function finishWebhookEvent(
  supabase: SupabaseAdmin,
  eventRowId: string,
  status: "processed" | "failed" | "retryable" | "skipped",
  processingError: string | null = null,
) {
  const { error } = await supabase
    .from("paypal_webhook_events")
    .update({
      status,
      processing_error: processingError,
      processed_at: status === "processed" || status === "skipped" ? new Date().toISOString() : null,
    })
    .eq("id", eventRowId);
  if (error) throw error;
}

async function findOrderForCapture(
  supabase: SupabaseAdmin,
  details: ReturnType<typeof captureDetailsFromWebhookResource>,
) {
  if (details.captureId) {
    const { data, error } = await supabase
      .from("ai_credit_orders")
      .select("*")
      .eq("paypal_capture_id", details.captureId)
      .maybeSingle();
    if (error) throw error;
    if (data) return data;
  }

  if (details.orderId) {
    const { data, error } = await supabase
      .from("ai_credit_orders")
      .select("*")
      .eq("paypal_order_id", details.orderId)
      .maybeSingle();
    if (error) throw error;
    if (data) return data;
  }

  if (details.customId && await verifyShortRef(details.customId)) {
    const { data, error } = await supabase
      .from("ai_credit_orders")
      .select("*")
      .eq("short_ref", details.customId)
      .maybeSingle();
    if (error) throw error;
    if (data) return data;
  }

  return null;
}

async function markOrderNeedsReconciliation(
  supabase: SupabaseAdmin,
  orderId: string,
  captureId: string,
  paypalStatus: string,
  reason: string,
  status = "failed_needs_reconciliation",
) {
  const { error } = await supabase
    .from("ai_credit_orders")
    .update({
      status,
      paypal_capture_id: captureId || null,
      paypal_status: paypalStatus || null,
      failure_reason: reason,
      completed_at: new Date().toISOString(),
    })
    .eq("id", orderId);
  if (error) throw error;
}

async function applyCaptureCompleted(
  supabase: SupabaseAdmin,
  resource: Record<string, unknown>,
) {
  const details = captureDetailsFromWebhookResource(resource);
  if (details.captureStatus !== "COMPLETED" || !details.captureId) return { status: "ignored" };

  const order = await findOrderForCapture(supabase, details);
  if (!order) throw new Error("AI credit order was not found for completed PayPal capture.");
  if (order.status === "credited") return { status: "credited", duplicate: true };

  if (details.customId && (details.customId !== order.short_ref || !(await verifyShortRef(details.customId)))) {
    await markOrderNeedsReconciliation(
      supabase,
      String(order.id),
      details.captureId,
      details.captureStatus,
      "PayPal capture reference did not match the stored AI credit order.",
    );
    return { status: "failed_needs_reconciliation" };
  }

  if (!amountMatches(details.captureAmount, Number(order.expected_price_cents)) || details.captureCurrency !== String(order.expected_currency)) {
    await markOrderNeedsReconciliation(
      supabase,
      String(order.id),
      details.captureId,
      details.captureStatus,
      "PayPal capture amount or currency did not match the stored AI credit order.",
    );
    return { status: "failed_needs_reconciliation" };
  }

  if (Date.parse(String(order.expires_at)) <= Date.now()) {
    await markOrderNeedsReconciliation(
      supabase,
      String(order.id),
      details.captureId,
      details.captureStatus,
      "PayPal payment completed after the local AI credit order expired.",
      "payment_after_expiry",
    );
    return { status: "payment_after_expiry" };
  }

  const grant = await grantPurchasedCredits(supabase, order, details.captureId);
  const { error } = await supabase
    .from("ai_credit_orders")
    .update({
      status: "credited",
      paypal_capture_id: details.captureId,
      paypal_status: details.captureStatus,
      failure_reason: null,
      completed_at: new Date().toISOString(),
    })
    .eq("id", order.id);
  if (error) throw error;
  return { status: "credited", duplicate: !grant.applied };
}

function captureIdFromProblemResource(resource: Record<string, unknown>) {
  const supplementary = objectValue(resource.supplementary_data);
  const relatedIds = objectValue(supplementary.related_ids);
  return String(relatedIds.capture_id ?? resource.capture_id ?? "");
}

async function applyPaymentProblem(
  supabase: SupabaseAdmin,
  resource: Record<string, unknown>,
  status: "refunded" | "disputed",
  reason: string,
) {
  const captureId = captureIdFromProblemResource(resource);
  if (!captureId) return { status: "ignored" };
  const { data: order, error } = await supabase
    .from("ai_credit_orders")
    .select("id")
    .eq("paypal_capture_id", captureId)
    .maybeSingle();
  if (error) throw error;
  if (!order) return { status: "ignored" };

  const { error: updateError } = await supabase
    .from("ai_credit_orders")
    .update({
      status,
      failure_reason: reason,
      paypal_status: status,
    })
    .eq("id", order.id);
  if (updateError) throw updateError;
  return { status };
}

async function applyApprovalOnly(supabase: SupabaseAdmin, resource: Record<string, unknown>) {
  const paypalOrderId = String(resource.id ?? "");
  if (!paypalOrderId) return;
  const { error } = await supabase
    .from("ai_credit_orders")
    .update({
      status: "approved",
      paypal_status: String(resource.status ?? "APPROVED"),
    })
    .eq("paypal_order_id", paypalOrderId)
    .in("status", ["paypal_created", "created"]);
  if (error) throw error;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return noStoreJson({ ok: true });
  if (req.method !== "POST") return noStoreJson({ ok: false, error: "Method not allowed." }, 405);

  const supabase = adminClient();
  let eventRowId = "";
  try {
    const event = objectValue(await req.json());
    if (!(await verifyPayPalWebhook(req, event))) {
      return noStoreJson({ ok: false, error: "Invalid PayPal webhook signature." }, 400);
    }

    const resource = objectValue(event.resource);
    const eventId = String(event.id ?? "");
    const rawEventType = String(event.event_type ?? "");
    const resourceId = String(resource.id ?? "");
    if (!eventId || !rawEventType) return noStoreJson({ ok: false, error: "PayPal webhook event is invalid." }, 400);

    const eventRow = await beginWebhookEvent(supabase, eventId, rawEventType, resourceId);
    eventRowId = eventRow.id;
    if (eventRow.skip) return noStoreJson({ ok: true, duplicate: true });

    if (rawEventType === "CHECKOUT.ORDER.APPROVED") {
      await applyApprovalOnly(supabase, resource);
    } else if (rawEventType === "PAYMENT.CAPTURE.COMPLETED") {
      await applyCaptureCompleted(supabase, resource);
    } else if (rawEventType === "PAYMENT.CAPTURE.REFUNDED") {
      await applyPaymentProblem(supabase, resource, "refunded", "PayPal capture was refunded; admin review required.");
    } else if (rawEventType === "PAYMENT.CAPTURE.REVERSED" || rawEventType === "PAYMENT.CAPTURE.DENIED") {
      await applyPaymentProblem(supabase, resource, "disputed", "PayPal capture was reversed or denied; admin review required.");
    } else if (rawEventType.startsWith("CUSTOMER.DISPUTE.")) {
      await applyPaymentProblem(supabase, resource, "disputed", "PayPal dispute opened; admin review required.");
    }

    await finishWebhookEvent(supabase, eventRowId, "processed");
    return noStoreJson({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "PayPal AI Review credit webhook failed.";
    if (eventRowId) {
      await finishWebhookEvent(supabase, eventRowId, "retryable", message).catch(() => {});
    }
    return noStoreJson({ ok: false, error: message }, 500);
  }
});
