# grpsignal Telegram Monitor

Browser extension for monitoring selected Telegram Web groups as part of the
grpsignal local workflow.

The extension runs in the user's browser, observes only Telegram Web groups the
user explicitly starts, and applies local keyword, exclusion, price, and scan
mode filters. It can monitor locally without Workspace Helper. Optional Signal
Bot delivery sends matched alert payloads through the hosted grpsignal relay
after the user connects the bot. Optional Workspace Helper sync sends matches
and health metadata to the local desktop Helper over `127.0.0.1`.

## Current Access Model

- Extension-local Telegram monitoring works out of the box.
- Signal Bot alerts are optional and user-initiated.
- Workspace Helper is the licensed companion app for reports, saved history,
  diagnostics, AI review, and one-click device activation.
- The extension does not store license keys, sign entitlements, or decide paid
  Helper access by itself.

## Architecture

```mermaid
flowchart LR
  Telegram["Telegram Web group"] --> ContentScript["Content script"]
  Popup["Extension popup"] --> Background["Background service worker"]
  ContentScript --> Background
  Background --> LocalState["Extension local state"]
  Background -. optional bot alerts .-> Relay["grpsignal Signal Bot relay"]
  Relay --> Bot["Telegram bot"]
  Background -. optional sync .-> Helper["Workspace Helper localhost API"]
  Helper --> Reports["Local reports and workspace state"]
```

## Local Install

1. Open `chrome://extensions`.
2. Enable Developer mode.
3. Click **Load unpacked**.
4. Select `extensions/telegram-monitor/`.
5. Open `https://web.telegram.org/k/`, choose a group, add search terms, and
   start monitoring from the popup.

For Firefox temporary testing, build the Firefox package and load the generated
manifest from `dist/firefox-add-ons/`.

For Microsoft Edge temporary testing, build the Edge package and sideload the
generated folder from `dist/edge-add-ons/`.

## Development Checks

Run these from the repository root:

```bash
npm run extension:check
npm run extension:package:chrome
npm run extension:package:firefox
npm run extension:package:edge
```

Useful manual checks:

- Load the unpacked extension without manifest errors.
- Start monitoring one Telegram Web group while Workspace Helper is closed.
- Confirm a live keyword match appears in Recent Matches.
- Connect Signal Bot, tap Start in Telegram, and confirm matched alerts arrive.
- Pair Workspace Helper and confirm match/status sync still works.
- Reload the extension and Telegram tab, then confirm monitoring can restart.

## Privacy Notes

- Monitoring happens in the user's browser on Telegram Web pages they open.
- Raw monitored content is not sent to grpsignal servers by default.
- If Signal Bot is connected, only matched alert payloads and bot pairing
  metadata are sent to the hosted relay for Telegram delivery.
- Helper sync uses `127.0.0.1` only and is optional.
- Diagnostics should not include message text, pairing tokens, license keys, bot
  tokens, or raw credentials.
- grpsignal is not affiliated with Telegram.
