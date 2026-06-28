# grpsignal Architecture

grpsignal is a local-first monitoring workflow for noisy Telegram Web groups.
The product is split across four runtime surfaces:

- Cloudflare-hosted website for marketing, account access, downloads, and device activation.
- Supabase for authentication, account state, licensing, entitlement signing, and Edge Functions.
- Tauri Workspace Helper for local settings, source history, reports, AI Review configuration, and signed entitlement storage.
- Chrome extension for observing user-selected Telegram Web groups.

The design keeps raw monitored group content local by default. The website and
backend manage access; the extension does not handle license keys or entitlement
logic.

## System Context

```mermaid
flowchart TB
  User["User"]
  Telegram["Telegram Web"]
  Extension["Chrome extension"]
  Helper["Workspace Helper<br/>Tauri desktop app"]
  LocalStore["Local settings, reports,<br/>pairing, signed entitlement"]
  Cloudflare["Cloudflare<br/>Pages, DNS, Email Routing"]
  Website["Static Next.js website<br/>grpsignal.com"]
  SupabaseAuth["Supabase Auth<br/>Google OAuth + magic links"]
  SupabaseFunctions["Supabase Edge Functions"]
  SupabaseDb["Supabase Postgres"]
  PayPal["PayPal"]
  SupportInbox["Support inbox"]

  User --> Website
  Cloudflare --> Website
  Website --> SupabaseAuth
  Website --> SupabaseFunctions
  Website --> PayPal
  SupabaseFunctions --> SupabaseDb
  PayPal --> SupabaseFunctions
  Cloudflare --> SupportInbox

  User --> Telegram
  Telegram --> Extension
  Extension --> Helper
  Helper --> LocalStore
  Helper --> SupabaseFunctions
```

## Runtime Responsibilities

| Layer | Responsibility | Notes |
| --- | --- | --- |
| Cloudflare | DNS, static website delivery, production security headers, and domain email routing. | The website is exported as static HTML/CSS/JS and deployed to Cloudflare Pages. Email aliases such as support/contact mail are routed through Cloudflare Email Routing. |
| Website | Public pages, localized copy, login, account status, download UI, license key fallback, and one-click Helper activation. | The website is not the entitlement signer. It calls Supabase functions for trusted operations. |
| Supabase Auth | User identity through Google OAuth and magic links. | Google OAuth brand verification supports the production sign-in path. |
| Supabase Edge Functions | Activation tickets, license activation, license status refresh, device revocation, PayPal capture/webhooks, and signed entitlement payloads. | Functions use service-role access and never expose service keys to the browser or extension. |
| Supabase Postgres | Accounts, requests, licenses, activation records, payment events, AI credit state, and hashed ticket/key/token records. | Random secrets are stored hashed where possible. |
| Workspace Helper | Local dashboard, settings, reports, source history, pairing, entitlement verification, deep-link redemption, and optional AI Review settings. | Helper is the local source of truth for whether monitoring is allowed. |
| Chrome extension | Telegram Web observation, lightweight matching, popup controls, and Helper sync. | The extension asks Helper for access status and does not handle licensing itself. |

## Activation Flow

```mermaid
sequenceDiagram
  actor User
  participant CF as Cloudflare Pages
  participant Website as grpsignal.com account
  participant Auth as Supabase Auth
  participant Ticket as create-activation-ticket
  participant OS as OS protocol handler
  participant Helper as Workspace Helper
  participant Redeem as redeem-activation-ticket
  participant Store as Local entitlement storage

  User->>CF: Open grpsignal.com
  CF->>Website: Serve static account UI
  Website->>Auth: Confirm signed-in user
  User->>Website: Click "Activate Helper on this device"
  Website->>Ticket: Request short-lived one-time ticket
  Ticket-->>Website: Return grpsignal://activate URL
  Website->>OS: Open protocol URL
  OS->>Helper: Launch or focus Helper
  Helper->>Redeem: Redeem ticket with device_id and device_name
  Redeem-->>Helper: Return signed entitlement and activation token
  Helper->>Store: Persist local entitlement
```

Security properties:

- Activation tickets are random, short-lived, one-time-use, and stored hashed.
- Tickets do not contain license keys, activation tokens, or entitlement data.
- Helper sends `device_id` and `device_name` during redemption.
- Supabase returns the same signed entitlement shape used by manual activation.
- Manual license-key activation remains available as a fallback support path.

## Monitoring Flow

```mermaid
sequenceDiagram
  actor User
  participant Telegram as Telegram Web
  participant Extension as Chrome extension
  participant Helper as Workspace Helper localhost API
  participant Store as Local source history

  User->>Extension: Choose groups and filters
  Telegram->>Extension: Render group messages
  Extension->>Helper: Ask whether monitoring is allowed
  Helper-->>Extension: Return local signed entitlement status
  Extension->>Extension: Apply group filters, exclusions, and price checks
  Extension->>Helper: Send eligible observations
  Helper->>Store: Deduplicate and store local history
  Helper-->>User: Show reports, exports, and optional AI Review
```

The extension only observes Telegram Web pages the user opens and configures. It
does not upload raw monitored content to grpsignal servers by default.

## Trust Boundaries

| Boundary | Data crossing | Control |
| --- | --- | --- |
| Browser to Cloudflare/Supabase | Login session, account status requests, activation-ticket requests, payment callbacks. | Supabase Auth session and Edge Function authorization. |
| Website to Helper | `grpsignal://activate?ticket=...` and localhost activation handoff when Helper is already running. | Ticket is short-lived and contains no entitlement data. |
| Extension to Helper | Pairing, source status, commands, matched observations, monitoring status. | Helper binds to `127.0.0.1`, requires pairing, and restricts extension origins. |
| Helper to Supabase | Ticket redemption, manual key activation, license status refresh, AI credit status. | Activation tokens and keys are stored hashed server-side; responses are signed. |
| Cloudflare Email Routing to inbox | Domain support/contact mail. | Cloudflare forwards mail; inbox spam filtering is separate from routing success. |

## Deployment Notes

- `website/next.config.mjs` uses `output: "export"` so the website can be served by Cloudflare Pages without a Node server.
- `website/public/_headers` defines cache, CSP, HSTS, frame, content-type, referrer, and permissions headers for the deployed site.
- Production auth redirect origin is `https://grpsignal.com`; Supabase Auth must allow `https://grpsignal.com/auth/callback/`.
- Supabase Edge Function secrets, PayPal secrets, signing keys, and provider keys are deployment secrets and are not committed.
- Google OAuth verification belongs to the production Google Cloud project used by Supabase Auth.
- Windows MSIX packages are built by GitHub Actions and uploaded as artifacts; local installers and checksums are ignored by git.
- Chrome Web Store packages are generated from `extensions/telegram-monitor/` using the packaging tools in this repo.

## What Stays Local

- Telegram group source content.
- Workspace Helper settings and pairing state.
- Source history, saved matches, reports, and exports.
- User-managed provider keys for optional local AI workflows.
- Signed entitlement cache and activation status.

## What The Backend Owns

- Authenticated account identity.
- Pilot, paid, lifetime, and future AI credit access state.
- Hashed license keys, activation tokens, and activation tickets.
- Device activation records and revocation state.
- PayPal order/subscription verification and webhook history.
- Signed entitlement generation.

## Non-Goals

- The extension does not perform licensing.
- The website does not store raw Telegram group monitoring content by default.
- Cloudflare does not own entitlement decisions; it serves the site and routes domain email.
- Google OAuth is used for account sign-in, not for Telegram monitoring.
- grpsignal is not affiliated with Telegram.
