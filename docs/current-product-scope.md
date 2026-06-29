# Current Product Scope

grpsignal is a Telegram Web monitoring workflow for noisy local groups. The
current public product is intentionally focused: users choose Telegram groups,
define what they care about, review saved matches locally, and activate desktop
access through their grpsignal account.

## Included Now

- Telegram Web monitoring through the Chrome extension.
- Per-group keywords, excluded words, price bounds, and match controls.
- Optional Signal Bot delivery through the hosted grpsignal relay after the
  user connects the Telegram bot.
- Workspace Helper as the local desktop app for configuration, source history,
  reports, pairing, signed entitlement storage, and optional AI Review.
- Website account access for pilot, paid, and lifetime entitlements.
- Cloudflare-hosted public website and domain email routing for `grpsignal.com`.
- Supabase Auth sign-in through Google OAuth and magic links.
- One-click Helper activation from the website with `grpsignal://activate`.
- Local-first reports and exports.
- Manual license-key activation as a fallback support path.

## Not Included Now

- Other messaging or social platforms.
- Extension-side licensing or entitlement signing.
- Managed AI processing of source content by default.
- Vertical preset packs as shipped product features.
- Public storage of raw monitored Telegram group content.

## Repository Boundaries

This repository contains the current implementation and supporting release docs:

- `website/` for account, download, license, and activation flows.
- `website/supabase/` for database schema, migrations, and Edge Functions.
- `extensions/telegram-monitor/` for the Chrome extension.
- `apps/workspace-helper/` for the Tauri desktop Helper.
- `docs/` for current release, packaging, activation, deployment, and architecture notes.

Internal planning drafts, unshipped product research, generated installers,
local reports, and private evidence captures should stay out of the public
repository.

## Product Positioning

The product solves a practical workflow problem: local groups contain useful
posts, but the useful posts are buried in noise. grpsignal keeps the monitoring
decision close to the user, keeps source data local by default, and lets the
desktop Helper own access control so the browser extension stays focused on
Telegram observation.
