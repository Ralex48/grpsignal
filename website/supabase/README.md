# grpsignal Supabase Payments

Supabase is the source of truth for access. PayPal is the production payment source for now. Stripe code and Edge Functions remain in the repo, but Stripe checkout should stay disabled unless `PAYMENT_PROVIDERS` explicitly includes `stripe`.

## Schema

The deployable migrations are:

```text
supabase/migrations/20260615000000_payments_licensing.sql
supabase/migrations/20260616000000_grant_license_api_access.sql
supabase/migrations/20260616010000_paypal_first_payment_orders.sql
supabase/migrations/20260624130000_signal_bot_relay.sql
supabase/migrations/20260624170000_free_pilot_expiry.sql
supabase/migrations/20260626090000_activation_tickets.sql
supabase/migrations/20260630114959_signal_bot_delivery_tasks.sql
supabase/migrations/20260630125134_signal_bot_worker_contract.sql
```

The payment, activation, and Signal Bot relay tables mirror `supabase/schema.sql` where applicable. The Signal Bot relay migrations are deployable migration files that keep live relay data service-role-only while the branded queue migration is introduced safely.

Push it with either the linked project or a direct database URL:

```sh
supabase db push --linked

# or
supabase db push --db-url "$SUPABASE_DB_URL"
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

ENTITLEMENT_SIGNING_PRIVATE_JWK='{"kty":"EC","crv":"P-256",...}'
ENTITLEMENT_SIGNING_KEY_ID=grpsignal-entitlement-v1
```

Optional future Stripe secrets, only when Stripe is legally ready and enabled:

```sh
PAYMENT_PROVIDERS=paypal,stripe
STRIPE_SECRET_KEY=sk_live_...
STRIPE_WEBHOOK_SECRET=whsec_...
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
```

Keep the Stripe webhook function deployed only for future readiness; do not configure it as a production entitlement source while Stripe is disabled.

## Functions

Deploy the public account/payment functions:

```sh
supabase functions deploy --project-ref <project-ref> --use-api \
  create-checkout capture-paypal-order create-portal stripe-webhook paypal-webhook \
  activate-license license-status revoke-device rotate-license-key founding-status create-pilot-license \
  create-activation-ticket redeem-activation-ticket
```

Use `--use-api` when Docker is not running locally.

Webhook and Helper license functions must keep JWT verification disabled in the Supabase dashboard or be deployed with:

```sh
supabase functions deploy --project-ref <project-ref> --use-api --no-verify-jwt \
  stripe-webhook paypal-webhook activate-license license-status redeem-activation-ticket
```

## Signal Bot Relay Schema

The relay schema is split into two migrations:

```text
supabase/migrations/20260624130000_signal_bot_relay.sql
supabase/migrations/20260630114959_signal_bot_delivery_tasks.sql
supabase/migrations/20260630125134_signal_bot_worker_contract.sql
```

`20260624130000_signal_bot_relay.sql` supports the current direct `/signal-relay/alert` path. `20260630114959_signal_bot_delivery_tasks.sql` adds the service-role-only delivery queue. `20260630125134_signal_bot_worker_contract.sql` finalizes the dark worker contract by adding `max_attempts`, `dead_letter_reason`, the `telegram_bot` target type, and a corrected `claim_signal_bot_delivery_tasks(worker_id, batch_size, lease_seconds)` lease-only RPC.

The versioned `/v1/alert` enqueue path is dark by default. It is enabled only
when `SIGNAL_RELAY_QUEUE_ENABLED=true`; otherwise it returns `404 not_found`.
The current `/signal-relay/alert` path remains synchronous and compatible until
traffic is moved intentionally.

The queue contract supports at-least-once internal processing with idempotency-based duplicate suppression; it does not claim exactly-once delivery. Queue dedupe stores only `dedupe_key_hash`; raw dedupe keys are not stored. Queue payloads should contain only the bounded alert payload needed for Telegram delivery, not unmatched/raw Telegram history.

The manual `signal-relay-worker` Edge Function is dark by default and is not scheduled by cron. It returns `404 not_found` unless `SIGNAL_BOT_WORKER_ENABLED` is enabled. It defaults to dry-run unless `SIGNAL_BOT_WORKER_DRY_RUN` is explicitly disabled. Dry-run claims a small batch, calls no Telegram API, releases only `locked_by`/`locked_until`, and does not consume `attempt_count`, `max_attempts`, `status`, or `next_attempt_at`. Real-send mode additionally requires `SIGNAL_BOT_TOKEN` or the legacy-compatible bot token env name and verifies `getMe` before claiming tasks.

Worker configuration names are:

```text
SIGNAL_BOT_WORKER_ENABLED
SIGNAL_BOT_WORKER_DRY_RUN
SIGNAL_BOT_WORKER_SECRET
SIGNAL_BOT_TOKEN
GRPSIGNAL_SUPABASE_SERVICE_ROLE_KEY
SUPABASE_URL
```

Deploy the relay functions separately from billing/account functions:

```sh
supabase functions deploy --project-ref <project-ref> --use-api --no-verify-jwt \
  signal-relay signal-relay-worker
```

Run the static relay checks with:

```sh
node supabase/tools/signal-relay-queue-selftest.mjs
node supabase/tools/signal-relay-function-selftest.mjs
node supabase/tools/signal-relay-worker-selftest.mjs
deno run --allow-env supabase/tools/signal-relay-formatter-snapshot.ts
```

Before enabling `/v1/alert` or adding delivery workers, use the relay load model in
`../../docs/relay-load-model.md` as the capacity and scaling contract.

## Future AI Review Credit Infrastructure

AI Review credits are planned for later evaluation and may never ship. They are not part of the current deployable Supabase migration path.

The parked migration is:

```text
supabase/planned-migrations/20260624000000_ai_credits.sql
```

Do not move that file back into `supabase/migrations`, deploy AI credit functions, configure `paypal-ai-credit-webhook`, or set AI credit secrets unless AI Review credits become an accepted product milestone.

If this work is revived later, the parked migration seeds `ai_reviews_small`, `ai_reviews_medium`, and `ai_reviews_large` with `active=false`. Keep products inactive until you are ready to sell packs. When enabled later, the app and website must fetch active/effective products from `ai-credit-products`; clients send only `sku` to checkout and never send trusted prices or credit counts.

Future AI credit env var names may be documented when that milestone is restarted. Do not commit real provider secrets.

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
