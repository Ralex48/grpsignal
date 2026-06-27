# grpsignal Extension Store Listing Draft

## Extension

- Name: grpsignal Telegram Monitor
- One-line summary: Monitor selected Telegram Web groups locally with optional Helper sync and user-controlled alerts.
- Category recommendation: Productivity
- Beta recommendation: Private/local Chrome beta is ready for early testing. Public Web Store upload is blocked until the privacy, support, and download URLs are live.
- Public endpoint note: The current private-beta package uses the direct Supabase Edge Function host for optional Signal Bot relay. A branded relay endpoint is recommended before wider public launch.
- Chrome-first target: Yes. Firefox is readiness/prep only until explicitly approved.

## Short Description

Monitor selected Telegram Web groups locally, save useful matches with grpsignal Helper, and optionally receive user-controlled Telegram alert bot messages.

## Full Description

grpsignal Telegram Monitor helps you monitor Telegram Web groups you choose in your own browser. Add keywords, keep Telegram Web open, and the extension marks useful matches locally.

The free extension can run by itself for live monitoring. The optional grpsignal Workspace Helper adds local saved history, reports, support diagnostics, and AI filters. Optional Signal Bot alerts send matched alert text through the grpsignal relay and Telegram after you connect the bot.

grpsignal is not an official Telegram, Meta, Facebook, Chrome, Mozilla, or browser product, and is not partnered with those services.

## Single Purpose

Connect user-selected Telegram Web groups to local grpsignal monitoring, optional local Helper sync, and optional user-controlled alert delivery.

## Permission Justifications

- `storage`: Stores user settings, keywords, monitored group state, local match history, pairing state, and Signal Bot connection state.
- `unlimitedStorage`: Keeps longer local match history and diagnostic reports on the user's device without dropping rows unexpectedly.
- `activeTab`: Reads the current tab state when the user opens the popup and starts monitoring a selected Telegram Web group.
- `scripting`: Reattaches or wakes the content script on Telegram Web after extension reloads, browser restarts, or Helper commands.
- `notifications`: Optional local browser notifications for matches when the user enables them.
- `alarms`: Periodic local Helper heartbeat and status checks.

## Host Permission Justifications

- `https://web.telegram.org/*`: Required to monitor Telegram Web groups selected by the user.
- `https://ycqlbpapfzdynjlcwuye.functions.supabase.co/*`: Required for optional Signal Bot pairing and alert delivery through the hosted relay in the private-beta package. The bot token is never bundled in the extension. Before wider public launch, replace this with a branded relay host such as `https://relay.grpsignal.com/*` or `https://api.grpsignal.com/*` after DNS/proxy deployment is live.
- `http://127.0.0.1:17872/*` through `http://127.0.0.1:17876/*`: Required to discover and pair with the local grpsignal Workspace Helper on the default port and finite fallback range.

No `<all_urls>` permission is used.
grpsignal website/account/download links open in a normal browser tab and do not require host permission.

## Privacy Practices Draft

- Raw monitored Telegram content is processed locally by the extension and local Helper flow.
- The extension does not send raw monitored content to grpsignal servers by default.
- Optional Signal Bot delivery sends matched alert text through the hosted grpsignal relay and Telegram after the user connects the bot.
- Helper pairing and source-status traffic uses `127.0.0.1` on the user's device.
- Licensing/account state is separate from monitored source content.
- No analytics or telemetry are added by this extension release.
- No private Supabase service keys, OpenAI keys, Anthropic keys, PayPal/Stripe secrets, bot tokens, or local test tokens are bundled in the extension.

## Data Handling Draft

- User content: Telegram Web message text may be read locally to match user keywords. It is not uploaded by default.
- Local storage: Keywords, excluded words, monitored group state, local matches, pairing state, and diagnostics are stored in browser storage.
- Optional local Helper: The extension can send matched rows and reader health metadata to `127.0.0.1` for local history, reports, and diagnostics.
- Optional Signal Bot: If connected, matched alert text is sent to the grpsignal relay for Telegram delivery. Delivery logs should store status/error only, not raw alert text.
- Support diagnostics: The popup can copy safe status fields such as extension version, Helper state, port, current-tab support, and last sanitized error. It excludes message text, tokens, and keys.
- Account/payment data: Not collected by this extension for monitoring.

## Public URLs

- Website URL: `https://grpsignal.com/`
- Helper download URL: `https://grpsignal.com/download/`
- Privacy policy URL: `https://grpsignal.com/privacy/` (verify before store submission)
- Support/contact URL: `https://grpsignal.com/support/` (verify before store submission)

Do not submit a public listing until the privacy, support, and download URLs
return live pages. A private/local beta package can be tested before those pages
are public.

## Endpoint Readiness

- Private/local beta: The direct Supabase Edge Function host is acceptable because it keeps the current working Signal Bot path intact.
- Wider public launch: Use a branded relay endpoint after `relay.grpsignal.com` or `api.grpsignal.com` forwards to the Signal Bot relay. Static website hosting alone is not enough for this relay.
- Do not change the extension relay URL until the branded endpoint is live and smoke-tested.

## Keywords

Telegram monitor, local monitoring, group alerts, keyword alerts, Telegram Web, productivity, saved matches, reports, AI filters, grpsignal.

## Screenshot Checklist

- Popup first-run state on a Telegram Web group.
- Search terms and excluded words configured.
- Active monitored group card.
- Helper connected state.
- Helper missing state.
- Optional Signal Bot connected or pairing state.
- Recent matches panel with sensitive content redacted.
- Settings panel with free pilot and Helper download button.
- Settings support diagnostics section with sensitive content absent.
- Verify current Chrome Web Store dashboard screenshot size and count requirements during upload.

## Known Limitations

- Telegram Web must stay open in the browser for live local monitoring.
- Recent-message scan only checks messages currently loaded in Telegram Web; it does not fetch unloaded history.
- Helper is optional, but saved history, reports, support diagnostics, and AI filters require the local Helper app.
- Signal Bot alerts are optional and send matched alert text through the grpsignal relay only after the user connects the bot.
- Private-beta Signal Bot relay uses a direct Supabase function URL. Replace with a branded relay endpoint before broad public promotion if possible.

## Submission Notes

- Avoid saying "official" or implying partnership with Telegram, Meta, Facebook, Chrome, or Mozilla.
- Avoid "scraping" language in public copy.
- Use "local monitoring", "user-selected sources", "local Helper", "optional alerts", and "user-controlled" wording.
- Chrome is the immediate upload target. Firefox ZIPs are readiness artifacts unless explicitly approved.
