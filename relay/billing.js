"use strict";

const crypto = require("crypto");
const https = require("https");

const ACTIVE_SUBSCRIPTION_STATUSES = new Set(["active", "trialing"]);
const STRIPE_API_HOST = "api.stripe.com";
const STRIPE_API_VERSION = "2024-06-20";

function envFlag(value) {
  return /^(1|true|yes|on)$/i.test(String(value || "").trim());
}

function positiveInt(value, fallback) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
}

function compactUrl(value, fallback) {
  const text = String(value || "").trim();
  return /^https?:\/\//i.test(text) ? text : fallback;
}

function billingConfigFromEnv(env = process.env) {
  const monthlyUnitAmount = positiveInt(env.GROUPALERT_PAYMENT_MONTHLY_CENTS, 400);
  const annualMonthlyUnitAmount = positiveInt(env.GROUPALERT_PAYMENT_ANNUAL_MONTHLY_CENTS, 199);
  return {
    required: envFlag(env.GROUPALERT_BILLING_REQUIRED),
    provider: "stripe",
    currency: String(env.GROUPALERT_PAYMENT_CURRENCY || "usd").toLowerCase(),
    monthly_unit_amount: monthlyUnitAmount,
    annual_monthly_unit_amount: annualMonthlyUnitAmount,
    annual_unit_amount: positiveInt(env.GROUPALERT_PAYMENT_ANNUAL_CENTS, annualMonthlyUnitAmount * 12),
    trial_period_days: positiveInt(env.GROUPALERT_PAYMENT_TRIAL_DAYS, 7),
    stripe_secret_key: String(env.GROUPALERT_STRIPE_SECRET_KEY || "").trim(),
    stripe_price_id: String(env.GROUPALERT_STRIPE_PRICE_ID || "").trim(),
    stripe_monthly_price_id: String(env.GROUPALERT_STRIPE_MONTHLY_PRICE_ID || "").trim(),
    stripe_annual_price_id: String(env.GROUPALERT_STRIPE_ANNUAL_PRICE_ID || env.GROUPALERT_STRIPE_PRICE_ID || "").trim(),
    stripe_webhook_secret: String(env.GROUPALERT_STRIPE_WEBHOOK_SECRET || "").trim(),
    allow_unsigned_webhooks: envFlag(env.GROUPALERT_BILLING_ALLOW_UNSIGNED_WEBHOOKS),
    owner_token: String(env.GROUPALERT_BILLING_OWNER_TOKEN || "").trim(),
    success_url: compactUrl(
      env.GROUPALERT_PAYMENT_SUCCESS_URL,
      "https://groupalert.app/billing/success?session_id={CHECKOUT_SESSION_ID}"
    ),
    cancel_url: compactUrl(env.GROUPALERT_PAYMENT_CANCEL_URL, "https://groupalert.app/billing/cancel"),
  };
}

function publicPlan(config) {
  return {
    provider: config.provider,
    currency: config.currency,
    monthly_unit_amount: config.monthly_unit_amount,
    annual_monthly_unit_amount: config.annual_monthly_unit_amount,
    annual_unit_amount: config.annual_unit_amount,
    trial_period_days: config.trial_period_days,
    stripe_monthly_price_id_configured: Boolean(config.stripe_monthly_price_id),
    stripe_annual_price_id_configured: Boolean(config.stripe_annual_price_id),
    checkout_configured: Boolean(config.stripe_secret_key),
  };
}

function formEncodeValue(value) {
  return encodeURIComponent(String(value));
}

function formBody(params = {}) {
  const pairs = [];
  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined || value === "") continue;
    pairs.push(`${encodeURIComponent(key)}=${formEncodeValue(value)}`);
  }
  return pairs.join("&");
}

function safeHexEqual(left, right) {
  const leftBuffer = Buffer.from(String(left || ""), "hex");
  const rightBuffer = Buffer.from(String(right || ""), "hex");
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function isOwnerToken(configuredToken, providedToken) {
  const configured = String(configuredToken || "");
  const provided = String(providedToken || "");
  if (!configured || !provided) return false;
  const left = Buffer.from(configured);
  const right = Buffer.from(provided);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function parseStripeSignature(header) {
  const parts = String(header || "").split(",");
  const parsed = { signatures: [] };
  for (const part of parts) {
    const [key, ...valueParts] = part.split("=");
    const value = valueParts.join("=");
    if (key === "t") parsed.timestamp = value;
    if (key === "v1") parsed.signatures.push(value);
  }
  return parsed;
}

function verifyStripeSignature(rawBody, signatureHeader, secret, nowMs = Date.now()) {
  if (!secret) return false;
  const parsed = parseStripeSignature(signatureHeader);
  const timestamp = Number(parsed.timestamp);
  if (!Number.isFinite(timestamp)) return false;
  if (Math.abs(Math.floor(nowMs / 1000) - timestamp) > 300) return false;
  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${parsed.timestamp}.${rawBody}`)
    .digest("hex");
  return parsed.signatures.some((signature) => safeHexEqual(signature, expected));
}

function stripeRequest(secretKey, method, pathname, params) {
  return new Promise((resolve, reject) => {
    const body = formBody(params);
    const request = https.request(
      {
        hostname: STRIPE_API_HOST,
        path: pathname,
        method,
        headers: {
          authorization: `Bearer ${secretKey}`,
          "stripe-version": STRIPE_API_VERSION,
          "content-type": "application/x-www-form-urlencoded",
          "content-length": Buffer.byteLength(body),
        },
      },
      (response) => {
        let raw = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          raw += chunk;
        });
        response.on("end", () => {
          let data = {};
          try {
            data = raw ? JSON.parse(raw) : {};
          } catch {
            data = { raw };
          }
          if (response.statusCode < 200 || response.statusCode >= 300) {
            const error = new Error(data.error?.message || `stripe_http_${response.statusCode}`);
            error.status = response.statusCode;
            error.stripe = data;
            reject(error);
            return;
          }
          resolve(data);
        });
      }
    );
    request.on("error", reject);
    request.write(body);
    request.end();
  });
}

function normalizePlan(value) {
  return String(value || "").toLowerCase() === "monthly" ? "monthly" : "annual";
}

function checkoutParams(config, install, plan = "annual") {
  const normalizedPlan = normalizePlan(plan);
  const priceId = normalizedPlan === "monthly"
    ? config.stripe_monthly_price_id
    : config.stripe_annual_price_id;
  const params = {
    mode: "subscription",
    success_url: config.success_url,
    cancel_url: config.cancel_url,
    client_reference_id: install.install_id,
    "metadata[install_id]": install.install_id,
    "metadata[user_id]": install.user_id,
    "subscription_data[trial_period_days]": config.trial_period_days,
    "subscription_data[metadata][install_id]": install.install_id,
    "subscription_data[metadata][user_id]": install.user_id,
    "subscription_data[metadata][plan]": normalizedPlan,
    "line_items[0][quantity]": 1,
  };
  if (priceId) {
    params["line_items[0][price]"] = priceId;
    return params;
  }
  params["line_items[0][price_data][currency]"] = config.currency;
  params["line_items[0][price_data][unit_amount]"] = normalizedPlan === "monthly"
    ? config.monthly_unit_amount
    : config.annual_unit_amount;
  params["line_items[0][price_data][recurring][interval]"] = normalizedPlan === "monthly" ? "month" : "year";
  params["line_items[0][price_data][product_data][name]"] = normalizedPlan === "monthly"
    ? "GroupSignal Monthly Subscription"
    : "GroupSignal Annual Subscription";
  params["line_items[0][price_data][product_data][description]"] =
    "GroupSignal monitoring with Signal bot delivery";
  return params;
}

function subscriptionFromStripeObject(object = {}, fallback = {}) {
  const installId = String(
    object.metadata?.install_id ||
    object.client_reference_id ||
    fallback.install_id ||
    ""
  ).trim();
  if (!installId) return null;
  return {
    install_id: installId,
    user_id: String(object.metadata?.user_id || fallback.user_id || installId),
    provider: "stripe",
    plan: String(object.metadata?.plan || fallback.plan || "annual"),
    stripe_customer_id: String(object.customer || fallback.stripe_customer_id || ""),
    stripe_subscription_id: String(object.subscription || object.id || fallback.stripe_subscription_id || ""),
    status: String(fallback.status || object.status || "trialing"),
    current_period_end: object.current_period_end
      ? new Date(Number(object.current_period_end) * 1000).toISOString()
      : (fallback.current_period_end || null),
    trial_end: object.trial_end
      ? new Date(Number(object.trial_end) * 1000).toISOString()
      : (fallback.trial_end || null),
    updated_at: new Date().toISOString(),
  };
}

class BillingService {
  constructor(options = {}) {
    this.config = billingConfigFromEnv(options.env || process.env);
    // POSTGRES_MIGRATION_TARGET: this Map is legacy state-file storage for
    // licenses. Replace it with relay_subscriptions after schema parity tests.
    this.subscriptions = new Map(Array.isArray(options.subscriptions) ? options.subscriptions : []);
    this.onChange = typeof options.onChange === "function" ? options.onChange : () => {};
  }

  snapshotSubscriptions() {
    return Array.from(this.subscriptions.entries());
  }

  configPayload() {
    return {
      billing_required: this.config.required,
      owner_bypass_configured: Boolean(this.config.owner_token),
      plan: publicPlan(this.config),
    };
  }

  health() {
    return {
      billing_required: this.config.required,
      provider: this.config.provider,
      checkout_configured: Boolean(this.config.stripe_secret_key),
      stripe_monthly_price_id_configured: Boolean(this.config.stripe_monthly_price_id),
      stripe_annual_price_id_configured: Boolean(this.config.stripe_annual_price_id),
      subscriptions: this.subscriptions.size,
      plan: publicPlan(this.config),
    };
  }

  isOwner(token) {
    return isOwnerToken(this.config.owner_token, token);
  }

  statusForInstall(install, options = {}) {
    const installId = String(install.install_id || install.user_id || "").trim();
    const userId = String(install.user_id || installId).trim();
    const owner = this.isOwner(options.ownerToken);
    if (owner) {
      return {
        ok: true,
        install_id: installId,
        user_id: userId,
        billing_required: this.config.required,
        owner: true,
        entitlement: { active: true, status: "owner", source: "owner_bypass" },
        subscription: null,
        plan: publicPlan(this.config),
      };
    }
    const subscription = this.subscriptions.get(userId) || this.subscriptions.get(installId) || null;
    const active = this.isSubscriptionActive(subscription);
    return {
      ok: true,
      install_id: installId,
      user_id: userId,
      billing_required: this.config.required,
      owner: false,
      entitlement: {
        active: this.config.required ? active : true,
        status: this.config.required
          ? (subscription?.status || "inactive")
          : (subscription?.status || "not_required"),
        source: subscription ? "stripe" : (this.config.required ? "none" : "billing_not_required"),
      },
      subscription,
      plan: publicPlan(this.config),
    };
  }

  isSubscriptionActive(subscription) {
    if (!subscription || !ACTIVE_SUBSCRIPTION_STATUSES.has(subscription.status)) return false;
    const periodEnd = subscription.current_period_end || subscription.trial_end;
    if (!periodEnd) return true;
    return Date.parse(periodEnd) > Date.now();
  }

  requireEntitlement(install, options = {}) {
    const status = this.statusForInstall(install, options);
    if (status.entitlement.active) return { ok: true, billing: status };
    return { ok: false, error: "subscription_required", billing: status };
  }

  statusForInstallId(installId, options = {}) {
    const id = String(installId || "").trim();
    return this.statusForInstall({ install_id: id, user_id: id }, options);
  }

  async createCheckoutSession(install, plan = "annual") {
    if (!this.config.stripe_secret_key) {
      const error = new Error("stripe_not_configured");
      error.status = 503;
      throw error;
    }
    const session = await stripeRequest(
      this.config.stripe_secret_key,
      "POST",
      "/v1/checkout/sessions",
      checkoutParams(this.config, install, plan)
    );
    return {
      ok: true,
      provider: "stripe",
      checkout_url: session.url || null,
      stripe_checkout_session_id: session.id || null,
      plan: normalizePlan(plan),
      billing: this.statusForInstall(install),
    };
  }

  applySubscription(subscription) {
    if (!subscription?.install_id) return null;
    this.subscriptions.set(subscription.user_id || subscription.install_id, subscription);
    this.onChange();
    return subscription;
  }

  handleStripeEvent(event = {}) {
    const object = event.data?.object || {};
    if (event.type === "checkout.session.completed") {
      const subscription = subscriptionFromStripeObject(object, {
        status: object.payment_status === "paid" ? "active" : "trialing",
      });
      return { handled: Boolean(this.applySubscription(subscription)), subscription };
    }
    if (/^customer\.subscription\.(created|updated|deleted)$/.test(event.type || "")) {
      const subscription = subscriptionFromStripeObject(object, {
        status: event.type === "customer.subscription.deleted" ? "canceled" : object.status,
      });
      return { handled: Boolean(this.applySubscription(subscription)), subscription };
    }
    return { handled: false, subscription: null };
  }

  handleWebhook(rawBody, headers = {}) {
    const signature = headers["stripe-signature"] || headers["Stripe-Signature"] || "";
    if (this.config.stripe_webhook_secret) {
      if (!verifyStripeSignature(rawBody, signature, this.config.stripe_webhook_secret)) {
        const error = new Error("invalid_stripe_signature");
        error.status = 400;
        throw error;
      }
    } else if (!this.config.allow_unsigned_webhooks) {
      const error = new Error("stripe_webhook_secret_missing");
      error.status = 503;
      throw error;
    }

    let event;
    try {
      event = JSON.parse(rawBody || "{}");
    } catch {
      const error = new Error("invalid_json");
      error.status = 400;
      throw error;
    }
    const result = this.handleStripeEvent(event);
    return {
      ok: true,
      provider: "stripe",
      event_type: event.type || null,
      ...result,
    };
  }
}

function createBillingService(options = {}) {
  return new BillingService(options);
}

module.exports = {
  ACTIVE_SUBSCRIPTION_STATUSES,
  billingConfigFromEnv,
  createBillingService,
  isOwnerToken,
  verifyStripeSignature,
};
