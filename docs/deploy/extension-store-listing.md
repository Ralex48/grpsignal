# grpsignal Extension Store Listing Draft

## Extension

- Name: grpsignal Telegram Monitor
- One-line summary: Monitor selected Telegram Web groups locally with optional Signal Bot alerts and Workspace Helper sync.
- Category recommendation: Productivity
- Browser targets: Chrome, Firefox, and Edge packages are maintained from the same extension source.

## Short Description

Monitor selected Telegram Web groups locally, filter noisy posts, and optionally send useful matches to Telegram through Signal Bot or sync them to grpsignal Workspace Helper.

## Full Description

grpsignal Telegram Monitor helps users keep up with high-volume Telegram Web groups without reading every message manually.

Choose a Telegram Web group, add keywords and exclusions, and start monitoring from the extension popup. Matching runs in the browser. Users can connect the optional Signal Bot to receive matched alerts in Telegram. Users who install the local grpsignal Workspace Helper can also save history, sync groups, generate reports, run diagnostics, and use AI-assisted review.

The extension is built for local-first workflows: Telegram message matching runs in the user's browser, Helper stores workspace data on the user's device when connected, and account/licensing state for Helper-backed features is checked through Helper instead of inside the extension.

grpsignal is not affiliated with Telegram.

## Single Purpose

Monitor user-selected Telegram Web groups locally, with optional Signal Bot delivery and Workspace Helper sync.

## Permission Justifications

- `storage`: Stores extension settings, keywords, excluded words, monitored group state, local match state, and Helper pairing state.
- `unlimitedStorage`: Keeps local match history and diagnostic state from being dropped unexpectedly during longer monitoring sessions.
- `activeTab`: Reads the current Telegram Web tab only after the user opens the popup and starts monitoring.
- `scripting`: Reattaches or wakes the content script on Telegram Web after extension reloads, browser restarts, or Helper commands.
- `notifications`: Enables optional local browser notifications for matches when the user turns them on.
- `alarms`: Runs periodic local checks for monitored tabs and optional Helper heartbeat/status.

## Host Permission Justifications

- `https://web.telegram.org/*`: Required to monitor Telegram Web groups selected by the user.
- `https://<project-ref>.functions.supabase.co/*`: Required only when the user connects Signal Bot, so the extension can create a bot pairing session and send matched alert payloads to the hosted grpsignal relay for Telegram delivery. The public source tree uses `https://example-project-ref.functions.supabase.co/*`; release packages inject the production relay host from local deployment environment.
- `http://127.0.0.1:17872/*` through `http://127.0.0.1:17876/*`: Required only when the user chooses to discover and pair with grpsignal Workspace Helper on the default localhost port and finite fallback range.

No `<all_urls>` permission is used.
grpsignal website/account/download links open in a normal browser tab and do not require host permission.

## Privacy Practices Draft

- Telegram Web message text is processed locally for user-configured matching.
- Raw monitored content is not sent to grpsignal servers by default. If the user connects Signal Bot, only matched alert payloads are sent to the hosted relay for Telegram delivery.
- Helper pairing and source-status traffic uses `127.0.0.1` on the user's device.
- Licensing/account state is separate from monitored source content.
- No analytics or telemetry are added by this extension release.
- No private Supabase service keys, provider API keys, payment secrets, pairing tokens, or local test tokens are bundled in the extension.

## Data Handling Draft

- User content: Telegram Web message text may be read locally to match user keywords.
- Local storage: Keywords, excluded words, monitored group state, local matches, pairing state, and diagnostics are stored in browser storage.
- Signal Bot relay: If the user connects Signal Bot, matched alert payloads and bot pairing/session metadata are sent to the hosted grpsignal relay only for Telegram delivery.
- Local Helper: If the user connects Helper, the extension can send matched rows and monitor health metadata to `127.0.0.1` for local history, reports, AI-assisted review, and diagnostics.
- Support diagnostics: The popup can copy safe status fields such as extension version, Helper state, Signal Bot state, port, current-tab support, and sanitized last error. It excludes message text, tokens, and keys.
- Account/payment data: Not collected by this extension for monitoring.

## Public URLs

- Website URL: `https://grpsignal.com/`
- Helper download URL: `https://grpsignal.com/download/`
- Privacy policy URL: `https://grpsignal.com/privacy/`
- Support/contact URL: `https://grpsignal.com/support/`

Do not submit a public listing until the privacy, support, and download URLs return live pages.

## Keywords

Telegram monitor, Telegram Web, local monitoring, group alerts, keyword alerts, workspace helper, saved matches, local reports, productivity, AI review.

## Screenshot Checklist

- Popup first-run state on a Telegram Web group.
- Search terms and excluded words configured.
- Active monitored group card.
- Signal Bot connected/not-connected state.
- Helper connected state.
- Helper missing state.
- Recent matches panel with sensitive content redacted.
- Settings panel with Helper download and pairing controls.
- Support diagnostics section with sensitive content absent.

Verify current Chrome Web Store dashboard screenshot size and count requirements during upload.

## Known Limitations

- Telegram Web must stay open in the browser for live local monitoring.
- Recent-message scan only checks messages currently loaded in Telegram Web; it does not fetch unloaded history.
- Saved history, reports, diagnostics, AI review, workspace sync, and one-click device activation require grpsignal Workspace Helper. Signal Bot delivery does not require Helper after the user connects the bot.

## Submission Notes

- Avoid saying "official" or implying partnership with Telegram, Chrome, Microsoft, or browser platforms.
- Avoid "scraping" language in public copy.
- Use "local monitoring", "user-selected groups", "local Helper", "local reports", and "user-controlled" wording.
