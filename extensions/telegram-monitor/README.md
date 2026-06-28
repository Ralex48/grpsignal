# grpsignal Telegram Monitor

Chrome extension for monitoring selected Telegram Web groups as part of the
grpsignal local workflow.

The extension runs in the user's browser, observes only Telegram Web groups the
user explicitly starts, and applies local keyword/exclusion/price filters. It
can monitor locally without Workspace Helper. When Helper is paired, the
extension can also sync match/status data to Helper over localhost for saved
reports, workspace state, AI review, and device activation.

## What It Solves

Local Telegram groups can be valuable but extremely noisy. This extension helps
users watch selected groups for relevant posts without constantly reading every
message.

Typical use cases:

- Apartment and real-estate listings.
- Local jobs and services.
- Cars or marketplace posts.
- Urgent local requests.
- Any group where a few keywords matter more than the full chat stream.

## Architecture

```mermaid
flowchart LR
  Telegram["Telegram Web group"] --> ContentScript["Content script"]
  Popup["Extension popup"] --> Background["Background service worker"]
  ContentScript --> Background
  Background --> LocalState["Extension local state"]
  Background -. optional sync .-> Helper["Workspace Helper localhost API"]
  Helper --> Reports["Local reports and workspace state"]
  Helper --> Access["Signed local entitlement"]
```

## Responsibilities

- Detect supported Telegram Web tabs.
- Start and stop monitoring per selected group.
- Apply per-group keywords, excluded words, and price filters.
- Deduplicate already-seen Telegram messages.
- Store lightweight local monitor state in the extension.
- Optionally report monitor health, matches, and errors to Workspace Helper.
- Display local monitoring plus optional Helper pairing status in the popup.

The extension does not store license keys, sign entitlements, or decide paid
Helper access by itself.

## Local Install

1. Open `chrome://extensions/`.
2. Enable Developer mode.
3. Click Load unpacked.
4. Select `extensions/telegram-monitor/`.
5. Open Telegram Web, choose a group, and start monitoring from the popup.

For a packaged Chrome Web Store build from the repository root:

```bash
npm run extension:package:chrome
```

## Development Checks

Run these from the repository root:

```bash
npm run extension:check
npm run extension:package:chrome
```

Useful manual checks:

- Load the unpacked extension without manifest errors.
- Start monitoring one Telegram Web group.
- Confirm monitoring works when Workspace Helper is closed.
- Pair the extension with Workspace Helper.
- Confirm matching loaded messages can sync to Helper reports.
- Confirm excluded words suppress unwanted matches.
- Reload the extension and verify pairing persists.

## Privacy Notes

- Monitoring happens in the user's browser on Telegram Web pages they open.
- Helper sync uses `127.0.0.1` only and is optional.
- Workspace data, reports, and signed entitlements are owned by Helper.
- Diagnostics should not include tokens, license keys, or raw credentials.
- grpsignal is not affiliated with Telegram.
