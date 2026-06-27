import { AccessPath, badRequest, ensureLicense, json, requireUser, TRIAL_DAYS } from "../_shared/license.ts";
import { foundingStatus } from "../_shared/founding.ts";

type Provider = "stripe" | "paypal";

function env(name: string) {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

function configuredSiteUrl() {
  return (Deno.env.get("SITE_URL") ?? "https://grpsignal.com").replace(/\/+$/, "");
}

function checkoutReturnUrl(req: Request) {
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
      // Fall back to the configured public site URL.
    }
  }
  return configuredSiteUrl();
}

function enabledProviders() {
  const raw = Deno.env.get("PAYMENT_PROVIDERS") ?? "paypal";
  const providers = raw
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter((value): value is Provider => value === "paypal" || value === "stripe");
  return new Set<Provider>(providers.length ? providers : ["paypal"]);
}

function providerIsEnabled(provider: Provider) {
  if (provider === "stripe" && Deno.env.get("STRIPE_CHECKOUT_ENABLED") === "true") return true;
  if (provider === "paypal" && Deno.env.get("PAYPAL_CHECKOUT_ENABLED") === "false") return false;
  return enabledProviders().has(provider);
}

function hasPaidCheckoutLock(license: Record<string, unknown>) {
  const accessPath = String(license.access_path ?? "free");
  const state = String(license.state ?? "");
  return accessPath !== "free" && ["active_paid", "trial_limited", "pending_payment", "past_due_grace"].includes(state);
}

function formBody(params: Record<string, string | number | undefined>) {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") body.set(key, String(value));
  }
  return body;
}

function stripePriceId(accessPath: AccessPath) {
  if (accessPath === "monthly") return env("STRIPE_MONTHLY_PRICE_ID");
  if (accessPath === "annual") return env("STRIPE_ANNUAL_PRICE_ID");
  if (accessPath === "lifetime") return env("STRIPE_LIFETIME_PRICE_ID");
  throw new Error("Free access does not use checkout.");
}

async function createStripeCheckout(args: {
  accessPath: AccessPath;
  userId: string;
  email?: string;
  licenseId: string;
  returnUrl: string;
}) {
  const mode = args.accessPath === "lifetime" ? "payment" : "subscription";
  const params: Record<string, string | number | undefined> = {
    mode,
    success_url: `${args.returnUrl}/billing/success/?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${args.returnUrl}/billing/cancel/`,
    client_reference_id: args.licenseId,
    customer_email: args.email,
    "line_items[0][price]": stripePriceId(args.accessPath),
    "line_items[0][quantity]": 1,
    "metadata[user_id]": args.userId,
    "metadata[license_id]": args.licenseId,
    "metadata[access_path]": args.accessPath,
  };

  if (mode === "subscription") {
    params["subscription_data[metadata][user_id]"] = args.userId;
    params["subscription_data[metadata][license_id]"] = args.licenseId;
    params["subscription_data[metadata][access_path]"] = args.accessPath;
    if (args.accessPath === "annual") params["subscription_data[trial_period_days]"] = TRIAL_DAYS;
  }

  const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${env("STRIPE_SECRET_KEY")}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: formBody(params),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.error?.message ?? "Stripe checkout failed.");
  return payload.url as string;
}

function paypalBase() {
  return Deno.env.get("PAYPAL_API_BASE") ?? (Deno.env.get("PAYPAL_ENV") === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com");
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

function paypalPlanId(accessPath: AccessPath) {
  if (accessPath === "monthly") return env("PAYPAL_MONTHLY_PLAN_ID");
  if (accessPath === "annual") return env("PAYPAL_ANNUAL_PLAN_ID");
  throw new Error("PayPal subscription checkout only supports monthly and annual plans.");
}

async function createPayPalApproval(args: {
  accessPath: AccessPath;
  userId: string;
  licenseId: string;
  returnUrl: string;
}) {
  const token = await paypalAccessToken();
  const response = await fetch(`${paypalBase()}/v1/billing/subscriptions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      plan_id: paypalPlanId(args.accessPath),
      custom_id: `${args.userId}:${args.licenseId}:${args.accessPath}`,
      application_context: {
        brand_name: "grpsignal",
        user_action: "SUBSCRIBE_NOW",
        return_url: `${args.returnUrl}/billing/success/`,
        cancel_url: `${args.returnUrl}/billing/cancel/`,
      },
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.message ?? "PayPal approval creation failed.");
  const approval = payload.links?.find((link: { rel: string }) => link.rel === "approve" || link.rel === "payer-action")?.href;
  if (!approval) throw new Error("PayPal approval URL was not returned.");
  return { url: approval as string, subscriptionId: payload.id as string, planId: paypalPlanId(args.accessPath) };
}

async function createPayPalLifetimeOrder(args: {
  userId: string;
  licenseId: string;
  returnUrl: string;
  amount: string;
}) {
  const token = await paypalAccessToken();
  const response = await fetch(`${paypalBase()}/v2/checkout/orders`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "paypal-request-id": crypto.randomUUID(),
    },
    body: JSON.stringify({
      intent: "CAPTURE",
      purchase_units: [
        {
          reference_id: args.licenseId,
          custom_id: `${args.userId}:${args.licenseId}:lifetime`,
          description: "grpsignal founding lifetime access",
          amount: {
            currency_code: "USD",
            value: args.amount,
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
            return_url: `${args.returnUrl}/billing/success/?provider=paypal&access_path=lifetime`,
            cancel_url: `${args.returnUrl}/billing/cancel/?provider=paypal&access_path=lifetime`,
          },
        },
      },
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.message ?? "PayPal order creation failed.");
  const approval = payload.links?.find((link: { rel: string }) => link.rel === "approve" || link.rel === "payer-action")?.href;
  if (!approval || typeof payload.id !== "string") throw new Error("PayPal order approval URL was not returned.");
  return { url: approval as string, orderId: payload.id as string, payload };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return json({ ok: true });
  if (req.method !== "POST") return badRequest("Method not allowed.", 405);

  try {
    const { supabase, user } = await requireUser(req);
    const body = await req.json().catch(() => ({}));
    const provider = String(body.provider ?? "") as Provider;
    const accessPath = String(body.accessPath ?? "") as AccessPath;
    if (provider !== "stripe" && provider !== "paypal") return badRequest("Provider must be stripe or paypal.");
    if (!["monthly", "annual", "lifetime"].includes(accessPath)) return badRequest("Checkout access path must be monthly, annual, or lifetime.");
    if (!providerIsEnabled(provider)) return badRequest(`${provider} checkout is not enabled.`, 403);

    const license = await ensureLicense(supabase, user.id, "free");
    if (hasPaidCheckoutLock(license)) {
      return badRequest("This account already has active or pending paid access.", 409);
    }
    const returnUrl = checkoutReturnUrl(req);

    if (provider === "stripe") {
      const url = await createStripeCheckout({
        accessPath,
        userId: user.id,
        email: user.email ?? undefined,
        licenseId: license.id,
        returnUrl,
      });
      return json({ ok: true, provider, checkoutUrl: url });
    }

    if (accessPath === "lifetime") {
      const funding = await foundingStatus(supabase);
      if (funding.soldOut) return badRequest("Founding lifetime access is sold out.", 409);
      const paypal = await createPayPalLifetimeOrder({
        userId: user.id,
        licenseId: license.id,
        returnUrl,
        amount: funding.amount,
      });
      const { error: orderError } = await supabase.from("payment_orders").upsert({
        user_id: user.id,
        license_id: license.id,
        provider: "paypal",
        provider_order_id: paypal.orderId,
        access_path: "lifetime",
        provider_status: "created",
        amount_cents: funding.amountCents,
        currency: "USD",
        payload_json: { ...paypal.payload, grpsignal_founding_status: funding },
      }, { onConflict: "provider,provider_order_id" });
      if (orderError) throw orderError;
      return json({ ok: true, provider, checkoutUrl: paypal.url, orderId: paypal.orderId });
    }

    const paypal = await createPayPalApproval({ accessPath, userId: user.id, licenseId: license.id, returnUrl });
    const { error: subscriptionError } = await supabase.from("subscriptions").upsert({
      user_id: user.id,
      license_id: license.id,
      provider: "paypal",
      provider_subscription_id: paypal.subscriptionId,
      provider_order_id: null,
      provider_plan_id: paypal.planId,
      plan: accessPath,
      provider_status: "approval_created",
    }, { onConflict: "provider,provider_subscription_id" });
    if (subscriptionError) throw subscriptionError;
    return json({ ok: true, provider, checkoutUrl: paypal.url });
  } catch (error) {
    return badRequest(error instanceof Error ? error.message : "Checkout failed.", 500);
  }
});
