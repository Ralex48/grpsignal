# grpsignal Access and AI Credits

grpsignal app access is account-based:

- Users sign in at `grpsignal.com`, choose free pilot, monthly, annual, lifetime, or future AI credits paths, then generate a one-time grpsignal access key.
- Access keys are stored in Supabase only as hashes.
- The Workspace Helper activates an access key for one local device and stores an activation token plus a signed entitlement.
- Browser extensions can run local Telegram monitoring as a free install. They ask the local Helper for Helper sync/account context and no longer create anonymous billing identities or local trial clocks.
- AI Review is a separate capability in the signed limits model and may remain disabled until the feature is ready.

## Runtime Gate

The Helper is the local source of truth for Helper app access and Helper-managed extension sync. A successful online activation or refresh returns:

- `activationToken`: a per-device token used for future access status checks.
- `signedEntitlement`: an ES256 signed payload with `state`, `accessPath`, `limits`, `refreshAfter`, `offlineUntil`, and optional `pilotEndsAt` / `expiresAt`.
- `offlineUntil`: the latest time the cached entitlement may be trusted without another online check.

The browser extension is free to install and does not stop local Telegram monitoring solely because Helper reports access_required. Free pilot access uses the existing `free` / `free_sandbox` path, has `pilot_ends_at`, and resolves to `upgrade_required` after expiry. When access expires, Helper-managed source-status ingestion and Helper-only features can pause, while saved local reports remain viewable/exportable according to Helper behavior.

Signed limits should expose capabilities rather than pricing assumptions:

- `telegram_monitoring`
- `reports`
- `exports`
- `ai_review`
- `local_ai_connection`
- `signal_bot`
- `max_devices`
- `max_sources`
- `max_matches`

## Supabase

Supabase owns access, subscription, payment-order, payment-event, and activation records. Deploy the SQL schema and Edge Functions from `website/supabase`.

Required signing secrets:

```sh
ENTITLEMENT_SIGNING_PRIVATE_JWK='<P-256 private JWK>'
ENTITLEMENT_SIGNING_KEY_ID=grpsignal-entitlement-v1
```

The Helper build must receive the matching public JWK:

```sh
VITE_GRPSIGNAL_ENTITLEMENT_PUBLIC_JWK='<P-256 public JWK>'
```

## Payments

PayPal is the production payment source for now. Stripe code remains in the repo, but Stripe checkout/UI stays hidden unless explicitly enabled later.

- `monthly`: PayPal subscription; `active_paid` only after verified subscription payment.
- `annual`: PayPal subscription with a 7-day trial; `trial_limited` after verified subscription activation, then `active_paid` after verified subscription payment.
- `lifetime`: PayPal one-time Checkout order; `active_paid` only after completed server-side capture or verified capture webhook.

Webhook endpoints:

```text
https://<project>.functions.supabase.co/paypal-webhook
```

Frontend callbacks never grant entitlement. They can only call authenticated server functions such as `capture-paypal-order`, and those functions must verify PayPal server responses before updating the access record.

## Production Notes

- Rotate access key revokes existing device activations immediately.
- Revoke device clears only that activation.
- Locking access makes future status checks fail and causes cached entitlements to expire at their signed `offlineUntil`.
- The old relay owner bypass and anonymous install subscription gate are deprecated; keep relay entitlement enforcement disabled until it is migrated to signed grpsignal entitlements.
- The relay queue/branded-endpoint migration does not require a Helper update unless Helper licensing calls are intentionally moved to versioned `api.grpsignal.com` endpoints later.

## Manual Support SQL

Until an admin UI exists, use Supabase SQL with service-role access.

Approve a sandbox request:

```sql
update public.sandbox_requests
set status = 'approved',
    approved_by = '<support-user>',
    reviewed_at = now()
where email = '<user@example.com>';
```

Inspect a user's access and activations:

```sql
select l.*, a.id as activation_id, a.device_id, a.last_seen_at, a.revoked_at
from public.licenses l
left join public.license_activations a on a.license_id = l.id
where l.user_id = '<user-uuid>'
order by l.created_at desc, a.last_seen_at desc;
```

Lock access:

```sql
update public.licenses
set state = 'locked'
where id = '<access-license-uuid>';
```

Revoke one device:

```sql
update public.license_activations
set revoked_at = now()
where id = '<activation-uuid>'
  and revoked_at is null;
```

Inspect provider webhook history:

```sql
select provider, provider_event_id, provider_subscription_id, provider_order_id, event_type, processed_at, payload_json
from public.payment_events
order by processed_at desc
limit 50;
```

Inspect one-time orders:

```sql
select provider, provider_order_id, provider_event_id, access_path, provider_status, captured_at
from public.payment_orders
where user_id = '<user-uuid>'
order by created_at desc;
```
