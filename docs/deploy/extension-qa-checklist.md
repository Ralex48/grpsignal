# grpsignal Extension Manual QA Checklist

## Package

- Confirm Chrome ZIP exists at `dist/chrome-web-store/grpsignal-telegram-monitor-0.0.7.zip`.
- Confirm Edge ZIP exists at `dist/edge-add-ons/grpsignal-telegram-monitor-0.0.7.zip`.
- Confirm Firefox ZIP exists at `dist/firefox-add-ons/grpsignal-telegram-monitor-0.0.7.zip`.
- Confirm Chrome unpacked folder exists at `dist/chrome-web-store/grpsignal-telegram-monitor-0.0.7`.
- Open the packaged ZIP and verify `manifest.json` is at the archive root.
- Verify no `.DS_Store`, `node_modules`, `tools`, `reports`, local config, or secret files are present.
- For Chrome upload, use `dist/chrome-web-store/grpsignal-telegram-monitor-0.0.7.zip`.
- For Edge upload, use `dist/edge-add-ons/grpsignal-telegram-monitor-0.0.7.zip`.
- For Firefox upload, use `dist/firefox-add-ons/grpsignal-telegram-monitor-0.0.7.zip`.

## Chrome Load Unpacked

- Open `chrome://extensions`.
- Enable Developer mode.
- Click "Load unpacked".
- Select `dist/chrome-web-store/grpsignal-telegram-monitor-0.0.7`.
- Confirm the extension loads without manifest errors.
- Pin/open the toolbar popup.

## First Run

- Popup opens cleanly.
- Header says `grpsignal Telegram Monitor`.
- First-run copy is short and explains Telegram monitoring plus optional Helper.
- The popup should feel public-ready: no developer-beta wording, no official Telegram/Facebook implication, and no scary automation language.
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

## Recent Loaded Message Scan

- Set scan mode to Live only and confirm old loaded messages are not scanned.
- Set scan mode to Last 15 minutes and confirm loaded recent matches are found once.
- Set scan mode to Last 1 hour and confirm older loaded matches are found once.
- Repeat scans and confirm duplicates are not created or resent.
- Confirm the copy says unloaded group history is not fetched.

## Signal Bot

- Confirm Signal Bot is shown as optional.
- Confirm the current private-beta package uses the direct Supabase relay host only because a branded relay endpoint is not live yet.
- If relay is configured, click Connect signal bot.
- Confirm a Telegram bot link opens or clear pairing instructions appear.
- Confirm no bot token appears in extension code or logs.
- If relay is unavailable, confirm the popup shows a clear error and the button is not a silent no-op.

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
- Confirm it shows extension version, Helper state, Helper port, paired yes/no, current-tab supported yes/no, content-script alive yes/no, last sync time, and sanitized last error.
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
- Confirm optional Signal Bot sends only matched alert text after user connection.
- Confirm Helper traffic goes to `127.0.0.1`.
- Open extension service worker console and Telegram page console.
- Confirm there are no serious runtime errors.
- Confirm logs do not expose API keys, bot tokens, Helper pairing tokens, or raw alert payloads unnecessarily.

## Public Upload Blockers

- Confirm `https://grpsignal.com/privacy/` is live.
- Confirm `https://grpsignal.com/support/` is live.
- Confirm `https://grpsignal.com/download/` is live.
- Do not submit a public Chrome Web Store listing until all three pages are live.

## Firefox Add-ons

- Confirm the public listing opens at `https://addons.mozilla.org/firefox/addon/grpsignal-telegram-monitor/`.
- Submit each new Firefox ZIP to AMO review before rollout; the listing being live does not bypass version review.
- Confirm Firefox manifest uses background scripts and includes Gecko settings.
- Run the Firefox package preflight and `web-ext lint` before upload.
- Load the package in Firefox's temporary add-on flow for the smoke test.
- Confirm popup opens and basic Telegram monitoring starts.
