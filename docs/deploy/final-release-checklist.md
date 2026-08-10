# grpsignal Final Release Gate

Use this as the last manual gate before a public Chrome Web Store upload or customer-facing launch.

## Website

- `https://grpsignal.com/privacy/` is live and reachable.
- `https://grpsignal.com/support/` is live and reachable.
- `https://grpsignal.com/download/` is live and reachable.
- Privacy copy says monitoring is local-first and does not claim raw monitored content is never sent when optional Signal Bot alerts are enabled.
- Support page gives a real contact path and tells users not to send tokens, keys, or raw group content by default.
- Download page explains the early-access/pilot state and does not expose the wrong artifact.

## Extension

- Chrome package is available for private/local beta or Web Store upload.
- The Firefox Add-ons listing is live; confirm the submitted version has completed AMO review before rollout.
- Recommended public launch version is reviewed; use `0.1.0` for paid/customer-facing launch if approved.
- Extension installs or loads unpacked without manifest errors.
- Helper pairing works through the popup.
- Extension reload keeps pairing without asking Allow again.
- Browser restart keeps pairing without asking Allow again.
- Helper restart reconnects automatically.
- Forced fallback port discovery works when `127.0.0.1:17872` is occupied.

## Product Smoke

- Helper app launches from a fresh state.
- Telegram Web group detection works.
- Start/stop monitoring works.
- Live Telegram monitoring finds a matching loaded message.
- Recent loaded-message scan does not duplicate matches.
- Recent matches and reports load in Helper.
- Selected match delete works and persists after refresh/restart.
- License/activation flow still works for free pilot, paid/lifetime access, and future AI Review capability.
- Free pilot staging gate:
  1. Create/approve a free pilot.
  2. Activate Helper with the pilot key.
  3. Confirm extension local monitoring works and Helper sync works while access is active.
  4. Set `pilot_ends_at` in the staging DB to the past.
  5. Call `license-status` and confirm the signed entitlement returns `upgrade_required`.
  6. Restart Helper and confirm Helper-managed sync/status pauses or reports access required.
  7. Confirm reports/history still view and export.
  8. Confirm extension local monitoring does not stop solely because Helper access expired.
  9. Confirm the extension shows the upgrade/account message, not a pairing failure.
  10. Confirm paid monthly/annual and founding lifetime still allow Helper sync.
  11. Confirm offline grace blocks Helper-managed access after `offlineUntil` and allows before it.
- Local monitoring does not send raw monitored content to Supabase by default.
- Optional Signal Bot disclosure matches behavior: matched alert text goes through the grpsignal relay and Telegram only after the user connects the bot.

## Store Upload

- Privacy/support/download URLs are entered in the Chrome Web Store listing.
- Store listing avoids official Telegram, Meta, Facebook, Chrome, or Mozilla affiliation claims.
- Permission justifications match the packaged manifest.
- Screenshots are current, redacted where needed, and meet current Chrome Web Store dashboard requirements.
- Microsoft Store Search terms avoid third-party product titles such as `Telegram` and use seven or fewer generic terms.
