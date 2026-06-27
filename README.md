# grpsignal

Clean product workspace for the current grpsignal release. This repository keeps the active website, Chrome extension, desktop helper, deployment workflow, and release notes together without the older experiments from the original GroupAlert history.

## What Is Included

- `website/` - Next.js website, account pages, license state, one-click Helper activation, and Supabase Edge Functions.
- `extensions/telegram-monitor/` - Chrome extension for user-selected Telegram Web groups.
- `apps/workspace-helper/` - Tauri desktop companion for local workspace sync, reports, AI-assisted review, and license activation.
- `tools/` - Extension packaging helpers for Chrome Web Store builds.
- `.github/workflows/` - Windows MSIX packaging workflow for the Workspace Helper.
- `docs/` - Current release, deployment, billing, and one-click activation documentation.

## Current Product Flow

1. A user signs in on `grpsignal.com`.
2. The website verifies free pilot, paid, or lifetime access.
3. The website creates a short-lived one-time activation ticket.
4. The browser opens `grpsignal://activate?ticket=...`.
5. Workspace Helper redeems the ticket with Supabase, stores the signed entitlement locally, and reports active access.
6. The Chrome extension continues to ask Workspace Helper whether monitoring is allowed. The extension does not handle licensing.

Manual license-key activation remains available as a fallback.

## Local Development

Install dependencies inside the project you are working on:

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

Local `.env*` files are intentionally ignored. Use deployment secrets for Supabase, PayPal, entitlement signing, and release packaging values.

## Security Boundaries

- Activation tickets are short-lived, one-time-use, and stored hashed in the database.
- Tickets do not contain license keys or entitlement data.
- Helper sends `device_id` and `device_name` when redeeming a ticket.
- Helper stores signed entitlement locally; the Chrome extension only asks Helper for access status.
- Release installers, local DMGs/MSIX files, checksums, private evidence, reports, and secrets are not committed.

## Release Notes

Current release docs live in:

- `docs/workspace-helper-activation-automation.md`
- `docs/deploy/final-release-checklist.md`
- `docs/deploy/windows-11-beta-checklist.md`
- `docs/chrome-web-store-packaging.md`
