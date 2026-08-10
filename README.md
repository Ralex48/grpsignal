# grpsignal

grpsignal helps people monitor noisy local Telegram groups without sitting in chat all day. It turns selected Telegram Web groups into a focused local workflow: choose groups, define search and exclusion rules, review only relevant matches, keep reports on the device, and activate desktop access from the website in one click.

The project combines a browser extension, a local desktop companion app, a Cloudflare-hosted website, and a Supabase-backed account and entitlement system. The extension watches user-selected Telegram Web groups locally and can optionally deliver matched alerts through Signal Bot. Extension monitoring is free and local; Workspace Helper access gates Helper-backed reports, sync, AI review configuration, signed device activation, and desktop workspace features.

## Install

The grpsignal Telegram Monitor extension is available from the [Chrome Web Store](https://chromewebstore.google.com/detail/grpsignal-telegram-monito/hjnlbimfpmjohdgajnlmimkhkgplddoj), [Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/gklifdbflojnpbkfffdeihbdomibeebl), and [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/grpsignal-telegram-monitor/). The localized store links and setup guide are available at [grpsignal.com/download](https://grpsignal.com/download/).

## Problem

Local community groups are useful, but they are noisy. People often need to catch only a few types of posts, such as apartment listings, local jobs, services, cars, or urgent requests, while ignoring repeated chatter, old messages, unrelated prices, and duplicate alerts.

grpsignal is built for that real-world workflow:

- Monitor only the groups the user chooses.
- Match configurable keywords and price ranges.
- Exclude unwanted terms per group.
- Keep reviewed matches and local reports organized.
- Let the extension start local monitoring without forcing a desktop install.
- Keep license keys and entitlement signing out of the extension.

## Solution

```mermaid
flowchart LR
  User["User"] --> Website["grpsignal.com account"]
  Cloudflare["Cloudflare Pages / DNS"] --> Website
  Website --> Ticket["One-time activation ticket"]
  Website --> Auth["Supabase Auth<br/>Google OAuth + magic links"]
  Ticket --> DeepLink["grpsignal://activate"]
  DeepLink --> Helper["Workspace Helper"]
  Helper --> Supabase["Supabase Edge Functions"]
  Supabase --> Entitlement["Signed entitlement"]
  Entitlement --> Helper
  Extension["Chrome extension"] --> ExtensionState["Extension local state"]
  Extension -. optional bot delivery .-> Relay["Signal Bot Relay"]
  Relay --> Supabase
  Extension -. optional sync .-> HelperApi["localhost Helper API"]
  HelperApi --> Helper
  Telegram["Telegram Web groups"] --> Extension
  Extension --> Reports["Local matches and reports"]
  Helper --> Reports
```

## Current Public Scope

- The public grpsignal extension source lives in `extensions/telegram-monitor`; older `extensions/tg 0.0.x` snapshots are historical only.
- Telegram monitoring runs in the browser and is not disabled just because Helper access is missing or expired.
- Helper access is account context for desktop features, signed entitlement, local reports/history, and optional extension sync.
- Windows Helper is distributed through [Microsoft Store](https://apps.microsoft.com/detail/9mz423lhv31x?hl=en-US&gl=GE). macOS builds are private beta for approved users. Linux is planned.
- PayPal is the active production payment path for monthly, annual, and lifetime access. Payment callbacks never grant access without server-side verification.
- The current live Signal Bot relay path remains compatible. The versioned queue and manual worker are dark infrastructure: disabled by default, not scheduled by cron, and not used by extension traffic until a later migration.
- AI credit infrastructure is parked under `website/supabase/planned-migrations` and may never ship; it is not part of the current deployable migration path.

## Main Components

- `website/` - Next.js website for marketing pages, login, account access, pilot requests, paid/lifetime access, device management, and one-click Helper activation.
- `website/supabase/` - Supabase migrations and Edge Functions for license status, license activation, activation tickets, PayPal access, Signal Bot relay, the dark relay queue worker, and device revocation.
- `extensions/telegram-monitor/` - Browser extension that monitors selected Telegram Web groups locally, optionally sends matched alerts through Signal Bot, and optionally syncs status/match data to the local Helper.
- `apps/workspace-helper/` - Tauri desktop app that stores local workspace settings, reports, signed entitlements, Helper pairing state, and optional AI review configuration.
- `tools/` - Packaging helpers for Chrome Web Store, Edge Add-ons, and Firefox Add-ons builds.
- `.github/workflows/` - Windows MSIX packaging workflow for the Workspace Helper and Microsoft Store submission path.
- `docs/` - Release, deployment, billing, packaging, and activation-flow notes.

## Engineering Highlights

- Local-first desktop workflow with a browser-extension bridge.
- One-click device activation using short-lived one-time tickets.
- Signed entitlement model so the Helper can verify access locally.
- Extension-owned local Telegram monitoring and optional Signal Bot delivery, with Helper-backed reports, AI review, sync, and device activation.
- Per-group keyword scopes, excluded words, price parsing, and backpressure limits for noisy chats.
- Localhost API with pairing token and extension-origin CORS controls.
- Supabase Edge Functions and forward-only migrations for account/license workflows.
- Cloudflare Pages static hosting, DNS, security headers, and domain email routing for `grpsignal.com`.
- Supabase Auth with Google OAuth and magic-link sign-in for account access.
- Signed Windows Helper distribution through Microsoft Store, with generated installers and checksums kept out of git.
- Optional Helper-side AI-assisted review configuration; managed AI credits are parked for future evaluation.

## Tech Stack

- Frontend website: Next.js, React, TypeScript.
- Hosting/domain: Cloudflare Pages, DNS, and Email Routing.
- Auth/account: Supabase Auth with Google OAuth and magic links.
- Backend/entitlement: Supabase Postgres and Edge Functions.
- Desktop app: Tauri 2, Rust, React, TypeScript, Vite.
- Browser extension: WebExtensions for Chromium and Firefox, plain JavaScript, localized UI.
- Packaging: Chrome Web Store zip packaging, Tauri bundles, Windows MSIX workflow.
- Payments/access: PayPal-backed monthly, annual, and lifetime access state, pilot entitlement, and signed device activation.

## Access And Activation Flow

1. User signs in on `grpsignal.com`.
2. Supabase Auth confirms the account through Google OAuth or a magic link.
3. Website checks whether the account has pilot, paid, or lifetime access.
4. Website creates a short-lived one-time activation ticket.
5. Browser opens `grpsignal://activate?ticket=...`.
6. Workspace Helper redeems the ticket with Supabase, sending `device_id` and `device_name`.
7. Supabase returns a signed entitlement.
8. Helper stores the entitlement locally and shows active access.
9. The browser extension can monitor Telegram locally without handling license keys; when Signal Bot is connected, matched alerts can be delivered to Telegram, and when Helper is paired it syncs matches/status to Helper-backed reports and workspace state.

Manual license-key activation remains available as a fallback.

## Deployment Architecture

- The website is a static Next.js export deployed behind Cloudflare Pages and DNS.
- `website/public/_headers` defines production security headers for the Cloudflare-hosted site.
- Cloudflare Email Routing handles domain aliases such as support/contact mail for `grpsignal.com`.
- Supabase hosts Auth, Postgres, Edge Functions, signed entitlement creation, activation tickets, and payment webhook handling.
- The live Signal Bot relay keeps the existing `/signal-relay/alert` behavior; queued `/v1/alert` delivery and `signal-relay-worker` remain dark until an explicit migration.
- Google OAuth brand verification supports the production Google sign-in path.
- GitHub Actions builds the Windows MSIX package; generated installers, checksums, and store artifacts stay out of git.

## Local Development

Use Node 20 for the website and Helper.

```bash
cp .env.example .env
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

Public source uses placeholder Supabase URLs. Release extension packages inject
the hosted Signal Bot relay at build time from an ignored environment value:

```bash
GRPSIGNAL_SIGNAL_RELAY_URL="https://<project-ref>.functions.supabase.co/signal-relay" \
GRPSIGNAL_EXTENSION_RELEASE=1 \
npm run extension:package:chrome
```

The Helper production build also requires:

```bash
VITE_SUPABASE_FUNCTIONS_URL="https://<project-ref>.functions.supabase.co"
VITE_GRPSIGNAL_ENTITLEMENT_PUBLIC_JWK='{"kty":"EC",...}'
```

Supabase, Telegram Bot, payment, signing, and service-role secrets belong in
Supabase/GitHub/Cloudflare deployment secrets or local ignored `.env*` files.
Only `.env.example` files with placeholders should be committed.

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
- Public packages keep legacy internal compatibility names where needed, such as `groupalert_*` storage/message keys, without using the private GroupAlert project as public package source.
- Activation tickets are random, short-lived, one-time-use, and stored hashed.
- Tickets do not contain license keys or entitlement data.
- Helper binds its local API to `127.0.0.1` and uses a pairing token.
- Local installers, release artifacts, checksums, private reports, and secrets are ignored by git.
- Public source commits use example Supabase project refs; production project
  refs are injected by deploy/build configuration instead of being committed.
- Real service-role keys, bot tokens, PayPal secrets, webhook secrets, local Supabase temp state, private evidence, raw reports, and generated binaries must never be committed.

## Documentation

- [Current product scope](docs/current-product-scope.md)
- [Architecture](docs/architecture.md)
- [Telegram monitoring pipeline](docs/telegram-monitoring-pipeline.md)
- [Workspace Helper activation automation](docs/workspace-helper-activation-automation.md)
- [Chrome Web Store packaging](docs/chrome-web-store-packaging.md)
- [Windows 11 beta checklist](docs/deploy/windows-11-beta-checklist.md)
- [Final release checklist](docs/deploy/final-release-checklist.md)
- [Billing and entitlement notes](docs/billing.md)

## Current Status

grpsignal is in live pilot release. The current product focus is free local Telegram Web monitoring, optional Signal Bot alert delivery, Microsoft Store Windows Helper distribution, private macOS Helper beta access, local reports, and account-based Helper access through PayPal or granted pilot/lifetime entitlements.
