# grpsignal

grpsignal helps people monitor noisy local Telegram groups without sitting in chat all day. It turns selected Telegram Web groups into a focused local workflow: choose groups, define search and exclusion rules, review only relevant matches, keep reports on the device, and activate desktop access from the website in one click.

The project combines a browser extension, a local desktop companion app, and a Supabase-backed website. The extension watches user-selected Telegram Web groups, the Workspace Helper owns local state and reports, and the website manages account access, licensing, and device activation.

## Problem

Local community groups are useful, but they are noisy. People often need to catch only a few types of posts, such as apartment listings, local jobs, services, cars, or urgent requests, while ignoring repeated chatter, old messages, unrelated prices, and duplicate alerts.

grpsignal is built for that real-world workflow:

- Monitor only the groups the user chooses.
- Match configurable keywords and price ranges.
- Exclude unwanted terms per group.
- Keep reviewed matches and local reports organized.
- Let the extension ask the local Helper whether monitoring is allowed.
- Keep licensing out of the extension.

## Solution

```mermaid
flowchart LR
  User["User"] --> Website["grpsignal.com account"]
  Website --> Ticket["One-time activation ticket"]
  Ticket --> DeepLink["grpsignal://activate"]
  DeepLink --> Helper["Workspace Helper"]
  Helper --> Supabase["Supabase Edge Functions"]
  Supabase --> Entitlement["Signed entitlement"]
  Entitlement --> Helper
  Extension["Chrome extension"] --> HelperApi["localhost Helper API"]
  HelperApi --> Helper
  Telegram["Telegram Web groups"] --> Extension
  Extension --> Reports["Local matches and reports"]
  Helper --> Reports
```

## Main Components

- `website/` - Next.js website for marketing pages, login, account access, pilot requests, paid/lifetime access, device management, and one-click Helper activation.
- `website/supabase/` - Supabase migrations and Edge Functions for license status, license activation, activation tickets, PayPal access, AI credit infrastructure, and device revocation.
- `extensions/telegram-monitor/` - Chrome Manifest V3 extension that monitors selected Telegram Web groups and sends status/match data to the local Helper.
- `apps/workspace-helper/` - Tauri desktop app that stores local workspace settings, reports, signed entitlements, Helper pairing state, and optional AI review configuration.
- `tools/` - Packaging helpers for Chrome Web Store builds.
- `.github/workflows/` - Windows MSIX packaging workflow for the Workspace Helper.
- `docs/` - Release, deployment, billing, packaging, and activation-flow notes.

## Engineering Highlights

- Local-first desktop workflow with a browser-extension bridge.
- One-click device activation using short-lived one-time tickets.
- Signed entitlement model so the Helper can verify access locally.
- Extension-owned Telegram observation with Helper-owned licensing.
- Per-group keyword scopes, excluded words, price parsing, and backpressure limits for noisy chats.
- Localhost API with pairing token and extension-origin CORS controls.
- Supabase Edge Functions and forward-only migrations for account/license workflows.
- Windows MSIX packaging path for Microsoft Store submission and local test signing.
- Optional AI-assisted review that can use user-managed provider keys or managed credits.

## Tech Stack

- Frontend website: Next.js, React, TypeScript.
- Backend/account: Supabase Auth, Postgres, Edge Functions.
- Desktop app: Tauri 2, Rust, React, TypeScript, Vite.
- Browser extension: Chrome Manifest V3, plain JavaScript, localized UI.
- Packaging: Chrome Web Store zip packaging, Tauri bundles, Windows MSIX workflow.
- Payments/access: PayPal-backed access state, lifetime/founding access, pilot entitlement, signed device activation.

## Access And Activation Flow

1. User signs in on `grpsignal.com`.
2. Website checks whether the account has pilot, paid, or lifetime access.
3. Website creates a short-lived one-time activation ticket.
4. Browser opens `grpsignal://activate?ticket=...`.
5. Workspace Helper redeems the ticket with Supabase, sending `device_id` and `device_name`.
6. Supabase returns a signed entitlement.
7. Helper stores the entitlement locally and shows active access.
8. The Chrome extension asks Helper whether monitoring is allowed.

Manual license-key activation remains available as a fallback.

## Local Development

Use Node 20 for the website and Helper.

```bash
npm --prefix website install
npm --prefix apps/workspace-helper install
```

Common commands:

```bash
npm run website:dev
npm run website:build
npm run helper:dev
npm run helper:test:deep-link
npm run extension:check
npm run extension:package:chrome
```

The Helper production build requires:

```bash
VITE_GRPSIGNAL_ENTITLEMENT_PUBLIC_JWK='{"kty":"EC",...}'
```

Supabase and payment secrets belong in deployment secrets or local ignored `.env*` files.

## Tests And Checks

Useful checks for this repository:

```bash
npm run extension:check
npm run extension:package:chrome
npm run helper:test:deep-link
npm --prefix website run build
npm --prefix apps/workspace-helper run build
```

The Helper build intentionally fails if the entitlement public JWK is missing.

## Privacy And Security

- Telegram monitoring runs in the user’s browser on groups they choose.
- Workspace settings, reports, and signed entitlements are stored locally by the Helper.
- The extension does not handle license keys or entitlement signing.
- Activation tickets are random, short-lived, one-time-use, and stored hashed.
- Tickets do not contain license keys or entitlement data.
- Helper binds its local API to `127.0.0.1` and uses a pairing token.
- Local installers, release artifacts, checksums, private reports, and secrets are ignored by git.

## Documentation

- [Current product scope](docs/current-product-scope.md)
- [Telegram monitoring pipeline](docs/telegram-monitoring-pipeline.md)
- [Workspace Helper activation automation](docs/workspace-helper-activation-automation.md)
- [Chrome Web Store packaging](docs/chrome-web-store-packaging.md)
- [Windows 11 beta checklist](docs/deploy/windows-11-beta-checklist.md)
- [Final release checklist](docs/deploy/final-release-checklist.md)
- [Billing and entitlement notes](docs/billing.md)

## Current Status

grpsignal is in pilot release. The current product focus is Telegram Web monitoring, Workspace Helper activation, local reports, and account-based access.
