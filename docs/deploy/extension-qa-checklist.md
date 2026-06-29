# grpsignal Extension Manual QA Checklist

## Package

- Confirm Chrome ZIP exists in `dist/chrome-web-store/`.
- Confirm Chrome unpacked folder exists at `dist/chrome-web-store/grpsignal-telegram-monitor-0.0.6`.
- Confirm Firefox readiness ZIP exists only if Firefox is being reviewed.
- Open the packaged ZIP and verify `manifest.json` is at the archive root.
- Verify no `.DS_Store`, `node_modules`, `tools`, `reports`, local config, or secret files are present.
- For upload, use `dist/chrome-web-store/grpsignal-telegram-monitor-0.0.6.zip`.
- For store upload builds, set `GRPSIGNAL_EXTENSION_RELEASE=1` and
  `GRPSIGNAL_SIGNAL_RELAY_URL=https://<project-ref>.functions.supabase.co/signal-relay`.
  Public source packages without these env vars intentionally keep the placeholder
  Signal Bot relay disabled.

## Chrome Load Unpacked

- Open `chrome://extensions`.
- Enable Developer mode.
- Click "Load unpacked".
- Select `dist/chrome-web-store/grpsignal-telegram-monitor-0.0.6`.
- Confirm the extension loads without manifest errors.
- Pin/open the toolbar popup.

## First Run

- Popup opens cleanly.
- Header says `grpsignal Telegram Monitor`.
- First-run copy is short and explains Telegram monitoring plus optional Helper.
- The popup should feel public-ready: no developer-beta wording, no official Telegram implication, and no scary automation language.
- Search term placeholders read `Enter keywords: word1, word2` and `Enter excluded words: word1, word2`.

## Helper Closed State

- Close grpsignal Workspace Helper.
- Open the popup.
- Click Connect Helper.
- Confirm it searches and then shows a clear Helper-not-reachable state.
- Confirm there is a visible website/download path for users who do not have Helper.

## Helper Open State

- Start grpsignal Workspace Helper on the default port `17872`.
- Click Connect Helper in the popup.
- Confirm Helper shows a pairing approval prompt.
- Click Allow in Helper.
- Confirm the popup shows connected on `127.0.0.1:17872`.
- Confirm the Helper button changes to `Sync Helper`.
- Confirm source status appears in Helper.

## Fallback Port

- Occupy or block port `17872`.
- Start Helper on a fallback port in the approved range `17873-17876`.
- Click Connect Helper.
- Confirm extension discovers the fallback port without manual editing.
- Confirm the popup displays the discovered `127.0.0.1:<port>` connection.

Repro command outline:

```sh
python3 -m http.server 17872 --bind 127.0.0.1 >/tmp/grpsignal-port-17872.log 2>&1 &
echo $! >/tmp/grpsignal-port-17872.pid
lsof -nP -iTCP:17872 -sTCP:LISTEN
# Start grpsignal Workspace Helper.
lsof -nP -iTCP:17873-17876 -sTCP:LISTEN
# Pair or reopen the extension popup and confirm the fallback port is shown.
kill "$(cat /tmp/grpsignal-port-17872.pid)"
rm -f /tmp/grpsignal-port-17872.pid /tmp/grpsignal-port-17872.log
```

## Telegram Source

- Open `https://web.telegram.org/k/` or `https://web.telegram.org/a/`.
- Open a Telegram group.
- Add at least one keyword.
- Click Start monitoring this group.
- Confirm the group card becomes active.
- Post or observe a loaded message containing the keyword.
- Confirm live monitoring still works and the match appears once.
- Switch to the wrong group and confirm the popup reports wrong group.
- Switch back and confirm it returns active.

## Signal Bot Delivery

- Open the popup and confirm the Signal Bot Alerts section is visible without Helper.
- Click Connect Signal Bot.
- Confirm Telegram opens to the grpsignal bot start link.
- Tap Start in Telegram and reopen the extension popup.
- Confirm the bot status changes to connected and matched posts are delivered to Telegram.
- If opening the bot in Telegram Web, confirm the already-monitored group tab stays alive and active.
- Confirm disconnecting or failing Helper does not disable local monitoring or Signal Bot delivery.

## Recent Loaded Message Scan

- Set scan mode to Live only and confirm previously loaded messages are not scanned.
- Set scan mode to Last 15 minutes and confirm loaded recent matches are found once.
- Set scan mode to Last 1 hour and confirm earlier loaded matches are found once.
- Repeat scans and confirm duplicates are not created or resent.
- Confirm the copy says unloaded group history is not fetched.

## Unsupported Page

- Open a non-Telegram page.
- Open the popup.
- Confirm unsupported/current-source copy is clear.
- Confirm monitoring cannot be started for an unsupported source.
- Confirm Settings still allows Helper pairing/download from unsupported pages.

## Browser Lifecycle

- Disable and re-enable the extension.
- Reload Telegram Web.
- Restart Chrome.
- Restart Helper.
- Restart the app.
- Confirm pairing token persists when expected.
- If token reset/revocation is supported, reset it and confirm the extension requires pairing again.
- Confirm a rejected pairing shows a clear reconnect/reset message and does not expose the token.

## Pairing Persistence

- Pair the extension with Helper once and click Allow in Helper.
- Confirm the popup shows connected on `127.0.0.1:17872` or the fallback port.
- Open `chrome://extensions/` and click Reload for `grpsignal Telegram Monitor`.
- Reopen the popup.
- Expected: Helper still shows connected or reconnects automatically. It must not ask Allow again.
- Quit and reopen Helper.
- Reopen the popup.
- Expected: Helper reconnects automatically after a short probe. It must not ask Allow again.
- Restart Chrome if practical, reopen Telegram Web and the popup, and confirm the same behavior.
- Only the Clear button or a Helper token rejection should require pairing again.

## Support Diagnostics

- Open Settings.
- Expand Support diagnostics.
- Confirm it shows extension version, Helper state, Signal Bot state, Helper port, paired yes/no, current-tab supported yes/no, content-script alive yes/no, last sync time, and sanitized last error.
- Click Copy diagnostics.
- Paste into a scratch note and confirm there is no Telegram message text, pairing token, license key, bot token, or private key.

## Store Screenshots

- Capture the connected Helper state.
- Capture the Helper missing/not reachable state.
- Capture a Telegram group detected but not monitoring yet.
- Capture monitoring active with sensitive match content redacted.
- Capture Support diagnostics expanded with tokens/content absent.
- Capture the local-first/privacy explanation if visible.
- During upload, verify the current Chrome Web Store dashboard screenshot size and count requirements before final submission.

## Privacy and Console

- Confirm local monitoring does not send raw content to Supabase by default.
- Confirm Supabase relay traffic only appears after the user connects Signal Bot and only for matched alert delivery.
- Confirm Helper traffic goes to `127.0.0.1`.
- Open extension service worker console and Telegram page console.
- Confirm there are no serious runtime errors.
- Confirm logs do not expose API keys, bot tokens, Helper pairing tokens, or raw alert payloads unnecessarily.

## Public Upload Blockers

- Confirm `https://grpsignal.com/privacy/` is live.
- Confirm `https://grpsignal.com/support/` is live.
- Confirm `https://grpsignal.com/download/` is live.
- Do not submit a public Chrome Web Store listing until all three pages are live.

## Firefox Readiness

- Use the Firefox ZIP only for readiness unless explicitly approved.
- Confirm Firefox manifest uses background scripts and includes Gecko settings.
- Load in Firefox temporary add-on flow if needed.
- Confirm popup opens and basic Telegram monitoring starts.
