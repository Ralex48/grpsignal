# grpsignal Supabase Payments

Supabase is the source of truth for access. PayPal is the production payment source for now. Stripe code and Edge Functions remain in the repo, but Stripe checkout should stay disabled unless `PAYMENT_PROVIDERS` explicitly includes `stripe`.

## Schema

The deployable migration is:

```text
supabase/migrations/20260615000000_payments_licensing.sql
supabase/migrations/20260624000000_ai_credits.sql
supabase/migrations/20260626090000_activation_tickets.sql
```

It mirrors `supabase/schema.sql` and is intentionally idempotent so it can be applied to an existing project.

Push it with either the linked project or a direct database URL:

```sh
supabase db push --linked

# or
supabase db push --db-url "$SUPABASE_DB_URL" --include-all
```

## Required Secrets

Set these in Supabase Edge Function secrets:

```sh
SUPABASE_URL=https://<project>.supabase.co
GRPSIGNAL_SUPABASE_SERVICE_ROLE_KEY=<service-role-key>
SITE_URL=https://grpsignal.com
PAYMENT_PROVIDERS=paypal

PAYPAL_ENV=live
PAYPAL_CLIENT_ID=...
PAYPAL_CLIENT_SECRET=...
PAYPAL_WEBHOOK_ID=...
PAYPAL_MONTHLY_PLAN_ID=...
PAYPAL_ANNUAL_PLAN_ID=...
FOUNDING_LIFETIME_SOLD_OFFSET=7

MANAGED_AI_CREDITS_ENABLED=false
MANAGED_AI_STARTER_CREDITS=10
MANAGED_AI_TRIAL_CREDITS=20
AI_CREDIT_ORDER_EXPIRES_MINUTES=180
AI_CREDIT_ORDER_REF_SECRET=<high-entropy-secret>
PAYPAL_AI_CREDIT_WEBHOOK_ID=...

ENTITLEMENT_SIGNING_PRIVATE_JWK='{"kty":"EC","crv":"P-256",...}'
ENTITLEMENT_SIGNING_KEY_ID=grpsignal-entitlement-v1
```

Optional future Stripe secrets, only when Stripe is legally ready and enabled:

```sh
PAYMENT_PROVIDERS=paypal,stripe
STRIPE_SECRET_KEY=<stripe-secret-key>
STRIPE_WEBHOOK_SECRET=<stripe-webhook-secret>
STRIPE_MONTHLY_PRICE_ID=price_...
STRIPE_ANNUAL_PRICE_ID=price_...
STRIPE_LIFETIME_PRICE_ID=price_...
```

Use `PAYPAL_ENV=sandbox` or `PAYPAL_API_BASE=https://api-m.sandbox.paypal.com` while testing.
For local sandbox checkout testing, keep `SITE_URL` pointed at the production site. `create-checkout` automatically returns localhost callers to their local origin while `PAYPAL_ENV` is not `live`.

Generate the signing key pair once, store only the private JWK as a Supabase secret, and put the public JWK in the Helper build env as `VITE_GRPSIGNAL_ENTITLEMENT_PUBLIC_JWK`.

```sh
node - <<'NODE'
const { webcrypto } = require("node:crypto");

(async () => {
  const keys = await webcrypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"]
  );
  console.log("ENTITLEMENT_SIGNING_PRIVATE_JWK=");
  console.log(JSON.stringify(await webcrypto.subtle.exportKey("jwk", keys.privateKey)));
  console.log("VITE_GRPSIGNAL_ENTITLEMENT_PUBLIC_JWK=");
  console.log(JSON.stringify(await webcrypto.subtle.exportKey("jwk", keys.publicKey)));
})();
NODE
```

Apply secrets from a local env file:

```sh
supabase secrets set --project-ref <project-ref> --env-file supabase/.env.supabase
```

## Webhook URLs

```text
https://<project>.functions.supabase.co/paypal-webhook
https://<project>.functions.supabase.co/paypal-ai-credit-webhook
```

Keep the Stripe webhook function deployed only for future readiness; do not configure it as a production entitlement source while Stripe is disabled.

## Functions

Deploy the public account/payment functions:

```sh
supabase functions deploy --project-ref <project-ref> --use-api \
  create-checkout capture-paypal-order create-portal stripe-webhook paypal-webhook \
  activate-license license-status revoke-device rotate-license-key founding-status create-pilot-license \
  create-activation-ticket redeem-activation-ticket ai-credit-products ai-credit-status \
  create-ai-credit-checkout capture-ai-credit-order paypal-ai-credit-webhook
```

Use `--use-api` when Docker is not running locally.

Webhook and Helper license functions must keep JWT verification disabled in the Supabase dashboard or be deployed with:

```sh
supabase functions deploy --project-ref <project-ref> --use-api --no-verify-jwt \
  stripe-webhook paypal-webhook paypal-ai-credit-webhook activate-license license-status redeem-activation-ticket \
  ai-credit-products ai-credit-status create-ai-credit-checkout capture-ai-credit-order
```

## AI Review Credit Infrastructure

The first managed AI milestone is intentionally dormant:

```text
MANAGED_AI_CREDITS_ENABLED=false
```

The AI credit products migration seeds `ai_reviews_small`, `ai_reviews_medium`, and `ai_reviews_large` with `active=false`. Keep products inactive until you are ready to sell packs. When enabled later, the app and website must fetch active/effective products from `ai-credit-products`; clients send only `sku` to checkout and never send trusted prices or credit counts.

For v1, AI credit pack edits can be made directly in the Supabase dashboard. Later, add an internal protected admin page at `/admin/ai-credits` for creating, editing, and deactivating packs; changing `credits`, `price_cents`, active/effective dates, featured/badge/sort order, and `max_purchases_per_user`; and viewing recent PayPal order snapshots plus product audit history. Normal users must never write product/pricing tables. Product edits are service-role/admin-only and every insert, update, or delete writes `ai_credit_product_audit`.

Do not expose provider/model cost or provider configuration in user-facing AI credit screens. Users only see AI Review packs. Existing PayPal orders always reconcile from the stored `ai_credit_orders` snapshot, not the current product table.

AI credit status can be resolved two ways:

- Helper calls may send `X-Grpsignal-Activation`.
- Website/account calls may use the Supabase user session and optionally a `licenseId`.

If a website user has multiple active licenses, the request must include `licenseId`. If there is no active license, AI credit purchase is blocked.

Starter/trial grants are idempotent and license-state gated:

- `free_sandbox` -> `starter:<license_id>:v1` for `MANAGED_AI_STARTER_CREDITS` credits.
- `trial_limited` -> `trial:<license_id>:v1` for `MANAGED_AI_TRIAL_CREDITS` credits.
- Paid, lifetime, and founding licenses receive no recurring AI credits unless explicitly configured later.

PayPal AI credit checkout is a create order -> user approval -> server capture -> webhook confirmation flow. Credits are granted only after a verified completed capture, through the ledger idempotency key `purchase:<paypal_capture_id>`. The authenticated capture endpoint and the webhook use the same idempotent grant path, so whichever sees the completed capture second no-ops.

Client success/return pages never grant credits. PayPal approval-only events never grant credits. Webhooks grant from the stored `ai_credit_orders` snapshot, not the current product table.

## Access Rules

- Free sandbox uses `free_sandbox`.
- Annual starts in `trial_limited`.
- Monthly and annual unlock `active_paid` only after a verified PayPal subscription payment event.
- Lifetime unlocks `active_paid` only after verified PayPal webhook capture or the authenticated server-side `capture-paypal-order` function receives a completed capture from PayPal.
- PayPal approval alone does not unlock paid access.
- Frontend callbacks never grant or upgrade paid entitlement by themselves.
- License key rotation revokes existing app activations immediately.

## Sandbox Checklist

- PayPal plans:
  - Monthly subscription plan -> `PAYPAL_MONTHLY_PLAN_ID`.
  - Annual subscription plan with a 7-day trial -> `PAYPAL_ANNUAL_PLAN_ID`.
- PayPal one-time order:
  - Founding lifetime tiers are server-calculated as first 50 at $48, next tier at $72, later tier at $99.
  - Optional starting counter -> `FOUNDING_LIFETIME_SOLD_OFFSET`.
- PayPal webhook endpoint: `https://<project>.functions.supabase.co/paypal-webhook`.
  - Subscribe to subscription sale, refund, reverse, failed-payment, canceled, suspended, and capture events.
- PayPal AI credit webhook endpoint: `https://<project>.functions.supabase.co/paypal-ai-credit-webhook`.
  - Subscribe to checkout approval, capture completed, capture refunded/reversed/denied, and dispute events.
  - Keep `MANAGED_AI_CREDITS_ENABLED=false` and seeded products inactive until purchase packs are intentionally enabled.
- Website env:
  - `NEXT_PUBLIC_SUPABASE_URL`.
  - `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`.
  - `NEXT_PUBLIC_PAYMENT_PROVIDERS=paypal`.
  - `NEXT_PUBLIC_FOUNDING_LIFETIME_SOLD_OFFSET=7`.
- Helper env:
  - `VITE_GRPSIGNAL_SITE_URL=https://grpsignal.com`.
  - `VITE_SUPABASE_FUNCTIONS_URL=https://<project>.functions.supabase.co`.
  - `VITE_GRPSIGNAL_ENTITLEMENT_PUBLIC_JWK=<public-jwk-json>`.

## Flow Test

1. Sign in on the website and approve or create a sandbox/license user.
2. Use `/account` to Download Helper and Activate Helper on this device; confirm the device count increases up to the license `max_devices` limit.
3. Generate a license key on `/account`; the raw key is shown once and remains the manual fallback.
4. Start PayPal sandbox monthly checkout and confirm the webhook updates `licenses.state` to `active_paid`.
5. Start PayPal sandbox annual checkout and confirm activation starts `trial_limited`, then the first verified payment promotes to `active_paid`.
6. Start PayPal sandbox lifetime checkout and confirm `capture-paypal-order` or the verified capture webhook grants `lifetime`/`active_paid` only after completed capture.
7. Activate the key in Workspace Helper Settings as a fallback.
8. Confirm Helper stores `signedEntitlement`, `offlineUntil`, and `refreshAfter`.
9. Confirm the Telegram extension reports license status from Helper, not anonymous trial state.
10. Repeat cancel, suspended, failed-payment, refund/reversal, rotate key, and revoke device flows.
11. Confirm `ai-credit-products` returns no packs while disabled/inactive.
12. Confirm `ai-credit-status` creates an account and grants starter/trial credits only once for eligible license states.
13. In sandbox, activate one AI credit product manually, create an AI credit order by `sku`, approve it, and confirm only completed capture/webhook grants credits.
