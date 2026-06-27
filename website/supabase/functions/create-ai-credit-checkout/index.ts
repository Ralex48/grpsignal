import {
  checkoutReturnUrl,
  createPayPalAiCreditOrder,
  managedAiCreditsEnabled,
  noStoreJson,
  normalizeSku,
  objectValue,
  optionalIntEnv,
  readActiveProduct,
  resolveCreditSubject,
  signedShortRef,
} from "../_shared/ai_credits.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return noStoreJson({ ok: true });
  if (req.method !== "POST") return noStoreJson({ ok: false, error: "Method not allowed." }, 405);
  if (!managedAiCreditsEnabled()) {
    return noStoreJson({ ok: false, error: "AI Review credit purchases are not available." }, 403);
  }

  try {
    const body = objectValue(await req.json().catch(() => ({})));
    const sku = normalizeSku(body.sku);
    const subject = await resolveCreditSubject(req, body);
    const product = await readActiveProduct(subject.supabase, sku);

    if (product.max_purchases_per_user !== null) {
      const { count, error: countError } = await subject.supabase
        .from("ai_credit_orders")
        .select("id", { count: "exact", head: true })
        .eq("user_id", subject.userId)
        .eq("sku", sku)
        .eq("status", "credited");
      if (countError) throw countError;
      if ((count ?? 0) >= product.max_purchases_per_user) {
        return noStoreJson({ ok: false, error: "This AI Review pack purchase limit has been reached." }, 409);
      }
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + optionalIntEnv("AI_CREDIT_ORDER_EXPIRES_MINUTES", 180) * 60_000)
      .toISOString();
    const shortRef = await signedShortRef();

    const { data: order, error: insertError } = await subject.supabase
      .from("ai_credit_orders")
      .insert({
        short_ref: shortRef,
        user_id: subject.userId,
        license_id: subject.licenseId,
        sku: product.sku,
        expected_price_cents: product.price_cents,
        expected_currency: product.currency,
        expected_credits: product.credits,
        status: "created",
        expires_at: expiresAt,
      })
      .select("*")
      .single();
    if (insertError) throw insertError;

    try {
      const paypal = await createPayPalAiCreditOrder({
        shortRef,
        orderId: String(order.id),
        product,
        returnUrl: checkoutReturnUrl(req),
      });
      const paypalStatus = String(paypal.payload.status ?? "CREATED");
      const { error: updateError } = await subject.supabase
        .from("ai_credit_orders")
        .update({
          paypal_order_id: paypal.orderId,
          paypal_status: paypalStatus,
          status: "paypal_created",
          failure_reason: null,
        })
        .eq("id", order.id);
      if (updateError) throw updateError;

      return noStoreJson({
        ok: true,
        status: "paypal_created",
        checkoutUrl: paypal.approvalUrl,
        paypalOrderId: paypal.orderId,
        orderId: order.id,
        expiresAt,
        product: {
          sku: product.sku,
          label: product.label,
          credits: product.credits,
          price_cents: product.price_cents,
          currency: product.currency,
        },
      });
    } catch (error) {
      await subject.supabase
        .from("ai_credit_orders")
        .update({
          status: "failed",
          failure_reason: error instanceof Error ? error.message : "PayPal order creation failed.",
        })
        .eq("id", order.id);
      throw error;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "AI Review checkout could not be created.";
    return noStoreJson({ ok: false, error: message }, 500);
  }
});
