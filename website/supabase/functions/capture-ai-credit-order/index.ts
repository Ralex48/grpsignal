import {
  amountMatches,
  captureDetailsFromOrder,
  capturePayPalOrder,
  grantPurchasedCredits,
  noStoreJson,
  objectValue,
  resolveCreditSubject,
  verifyShortRef,
} from "../_shared/ai_credits.ts";
import type { SupabaseAdmin } from "../_shared/ai_credits.ts";

function orderLookup(body: Record<string, unknown>) {
  const paypalOrderId = String(body.orderId ?? body.paypalOrderId ?? body.token ?? "").trim();
  const shortRef = String(body.shortRef ?? body.orderRef ?? "").trim();
  return { paypalOrderId, shortRef };
}

async function accountBalance(supabase: SupabaseAdmin, userId: string, licenseId: string) {
  const { data, error } = await supabase
    .from("ai_credit_accounts")
    .select("balance_cached")
    .eq("user_id", userId)
    .eq("license_id", licenseId)
    .maybeSingle();
  if (error) throw error;
  return Number(data?.balance_cached ?? 0);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return noStoreJson({ ok: true });
  if (req.method !== "POST") return noStoreJson({ ok: false, error: "Method not allowed." }, 405);

  try {
    const body = objectValue(await req.json().catch(() => ({})));
    const { paypalOrderId, shortRef } = orderLookup(body);
    if (!paypalOrderId && !shortRef) return noStoreJson({ ok: false, error: "PayPal order ID is required." }, 400);
    if (shortRef && !(await verifyShortRef(shortRef))) {
      return noStoreJson({ ok: false, error: "AI Review credit order reference is invalid." }, 400);
    }

    const subject = await resolveCreditSubject(req, body);
    let query = subject.supabase
      .from("ai_credit_orders")
      .select("*")
      .eq("user_id", subject.userId)
      .eq("license_id", subject.licenseId);
    query = paypalOrderId ? query.eq("paypal_order_id", paypalOrderId) : query.eq("short_ref", shortRef);
    const { data: order, error: orderError } = await query.maybeSingle();
    if (orderError) throw orderError;
    if (!order) return noStoreJson({ ok: false, error: "AI Review credit order was not found." }, 404);

    const balanceBefore = await accountBalance(subject.supabase, subject.userId, subject.licenseId);
    if (order.status === "credited") {
      return noStoreJson({
        ok: true,
        status: "credited",
        duplicate: true,
        credits: {
          balanceBefore,
          creditsGranted: 0,
          balanceAfter: balanceBefore,
        },
      });
    }
    if (["refunded", "disputed", "payment_after_expiry", "failed_needs_reconciliation"].includes(String(order.status))) {
      return noStoreJson({ ok: false, error: "AI Review credit order needs support review." }, 409);
    }
    if (!order.paypal_order_id) {
      return noStoreJson({ ok: false, error: "PayPal order is not ready for capture." }, 409);
    }
    if (Date.parse(String(order.expires_at)) <= Date.now()) {
      await subject.supabase
        .from("ai_credit_orders")
        .update({ status: "expired", failure_reason: "Order expired before capture." })
        .eq("id", order.id)
        .neq("status", "credited");
      return noStoreJson({ ok: false, error: "AI Review credit order expired." }, 409);
    }

    const payload = await capturePayPalOrder(String(order.paypal_order_id));
    const details = captureDetailsFromOrder(payload);
    const captureId = details.captureId;
    const captureCompleted = details.orderStatus === "COMPLETED" && details.captureStatus === "COMPLETED" && captureId;

    if (!captureCompleted) {
      await subject.supabase
        .from("ai_credit_orders")
        .update({
          status: "failed",
          paypal_status: details.captureStatus || details.orderStatus || "capture_not_completed",
          failure_reason: "PayPal capture did not complete.",
        })
        .eq("id", order.id);
      return noStoreJson({ ok: false, error: "PayPal capture did not complete." }, 402);
    }

    if (details.customId !== order.short_ref || !(await verifyShortRef(details.customId))) {
      await subject.supabase
        .from("ai_credit_orders")
        .update({
          status: "failed_needs_reconciliation",
          paypal_capture_id: captureId,
          paypal_status: details.captureStatus,
          failure_reason: "PayPal order reference did not match the stored AI credit order.",
          completed_at: new Date().toISOString(),
        })
        .eq("id", order.id);
      return noStoreJson({ ok: false, error: "PayPal order reference did not match." }, 409);
    }

    if (!amountMatches(details.captureAmount, Number(order.expected_price_cents)) || details.captureCurrency !== String(order.expected_currency)) {
      await subject.supabase
        .from("ai_credit_orders")
        .update({
          status: "failed_needs_reconciliation",
          paypal_capture_id: captureId,
          paypal_status: details.captureStatus,
          failure_reason: "PayPal amount or currency did not match the stored AI credit order.",
          completed_at: new Date().toISOString(),
        })
        .eq("id", order.id);
      return noStoreJson({ ok: false, error: "PayPal amount or currency did not match." }, 409);
    }

    if (Date.parse(String(order.expires_at)) <= Date.now()) {
      await subject.supabase
        .from("ai_credit_orders")
        .update({
          status: "payment_after_expiry",
          paypal_capture_id: captureId,
          paypal_status: details.captureStatus,
          failure_reason: "PayPal payment completed after the local AI credit order expired.",
          completed_at: new Date().toISOString(),
        })
        .eq("id", order.id);
      return noStoreJson({ ok: false, error: "Payment completed after order expiry and needs support review." }, 409);
    }

    const grant = await grantPurchasedCredits(subject.supabase, order, captureId);
    const completedAt = new Date().toISOString();
    const { error: updateError } = await subject.supabase
      .from("ai_credit_orders")
      .update({
        status: "credited",
        paypal_capture_id: captureId,
        paypal_status: details.captureStatus,
        failure_reason: null,
        completed_at: completedAt,
      })
      .eq("id", order.id);
    if (updateError) throw updateError;

    return noStoreJson({
      ok: true,
      status: "credited",
      duplicate: !grant.applied,
      credits: {
        balanceBefore,
        creditsGranted: grant.applied ? Number(order.expected_credits) : 0,
        balanceAfter: grant.balance,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "AI Review credit order capture failed.";
    return noStoreJson({ ok: false, error: message }, 500);
  }
});
