# grpsignal Telegram Monitor

Telegram Web monitoring extension for grpsignal. It watches manually opened
Telegram Web chats for configured keywords, dedupes matches, and relays alerts
through the shared Signal/Core delivery path.

## Current access model

The extension is free to install and can run local Telegram monitoring without
Helper access. Workspace Helper remains the signed-entitlement gate for Helper
app features, local sync/history, reports, AI Review, and account activation.
If Helper access expires, Helper-managed sync/status can pause, but the
extension does not stop local Telegram monitoring solely because Helper reports
access_required. AI Review is represented as a separate future capability.

## 1. Set your keywords

Open the extension popup on the Telegram Web group, enter explicit search terms,
then click `Save`. Blank search terms mean the monitor has no positive match
terms for that group.

Case-insensitive substring match. For load simulation, use several common
buy/sell/rent/currency terms so matches happen often enough to stress the
monitor.

## 2. Load the extension

1. Open `chrome://extensions/`.
2. Toggle **Developer mode** on (top-right).
3. Click **Load unpacked** and select this `extensions/telegram-monitor/` directory.
4. The extension appears as **grpsignal Telegram Monitor** with a Telegram-blue Signal icon.
5. Pin/open the extension popup to view the monitor cockpit.

If you edit `content-script.js` later, click the **reload** (↻) button on the extension card and refresh every open Telegram Web monitor window. Chrome does not reliably inject the new content script into already-open pages after an unpacked-extension reload.

For Firefox local testing, build the Firefox package first:

```sh
npm run package:firefox-add-ons
```

Then open Firefox 142 or newer, go to `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…**, and select `dist/firefox-add-ons/grpsignal-telegram-monitor-0.0.7/manifest.json`. Use this generated Firefox folder rather than the Chromium source folder; it swaps the background service worker for Firefox background scripts.

## 3. Open Telegram Web

Go to `https://web.telegram.org/k/` and select the one chat you want to monitor. Keep one Telegram Web window per monitored group. The current script can soft-recover from a stale chat container, but a recovery gap is still untrusted time.

Open DevTools (`Cmd+Opt+J`). In the Console you should see:

```
[grpsignal Telegram Monitor] starting v63-hydration-recheck, saved_keywords=[...]
[grpsignal Telegram Monitor] waiting for popup activation
```

Open the extension popup from that Telegram window and click `Start monitoring this group`. Then the console should show:

```
[grpsignal Telegram Monitor] monitor locked {page_instance_id: "...", monitor_hash: "#...", storage: "...", reason: "manual-activate"}
[grpsignal Telegram Monitor] YELLOW unarmed reason=manual-activate grace_ms=1000 note="startup/recovery DOM hydration is untrusted"
[grpsignal Telegram Monitor] container attached reason=manual-activate <div class="bubbles-inner …">
[grpsignal Telegram Monitor] snapshot complete reason=manual-activate, added=N, total=N
[grpsignal Telegram Monitor] observer attached reason=manual-activate
[grpsignal Telegram Monitor] GREEN armed live_alerts=true reason=manual-activate
```

Begin counting the monitor as live only after `GREEN armed live_alerts=true`. A required page refresh after reloading the unpacked extension is setup behavior, not monitor downtime.

Each Telegram Web window locks to the URL hash of the group you activated. If you switch chats in that window, the monitor pauses with `WRONG_CHAT monitor_paused` instead of silently watching the wrong group. To monitor a different group in that window, open/select that group and click `Start monitoring this group` again intentionally.

Open the extension popup. Each refreshed Telegram monitor window should appear as one row with:

```
green / yellow / red / silent / wrong
heartbeat age
DOM activity age
last MATCH
recovery count
red time
```

The popup marks a row `silent` if no heartbeat has arrived for about 15 seconds. That is the watchdog for the scary case where a page/script stops talking.

If a monitored Telegram tab/window is closed, its popup row is removed from active monitors. Opening the group again creates a fresh monitor row and resets the running timer for that new tab.

The popup also keeps a simple Recent Events history:

```
status changes
gap started / gap ended with duration
MATCH events
tab closed
```

Use this after a 3-4 hour run to scroll Telegram around any gap times and check whether a matching message appeared during an untrusted period.

Click `Export Report` after long runs. Chrome downloads a timestamped JSON report with monitor health, trusted/gap times, recent matches, and event history. Thumbnail bytes are omitted so the report stays small.

Run the report doctor after exports:

```sh
node extensions/telegram-monitor/tools/report-doctor.js ~/Downloads/groupalert-report-YYYY-MM-DDTHH-MM-SSZ.json
```

If no file is provided, it checks the newest `groupalert-report-*.json` in `~/Downloads`:

```sh
node extensions/telegram-monitor/tools/report-doctor.js
```

Run the offline preflight before a nightly verdict or intentional reload:

```sh
node extensions/telegram-monitor/tools/preflight.js
```

Add relay pairing only when you want the isolated localhost smoke test too:

```sh
node extensions/telegram-monitor/tools/preflight.js --with-relay
```

Before relying on the doctor after a code change, run its offline self-test:

```sh
node extensions/telegram-monitor/tools/report-doctor-selftest.js
```

Hosted Signal Bot relay:

The public extension targets
`https://ycqlbpapfzdynjlcwuye.functions.supabase.co/signal-relay` by default.
That hosted relay creates a short-lived pairing code, opens
`t.me/<bot>?start=<code>`, links the Telegram chat to the extension install, and
delivers matched alert text through Telegram. The Telegram credential is only
configured as a Supabase Edge Function secret; it must never be added to
extension files.

Use `https://relay.grpsignal.com/*` only after a proxy route forwards it to the
Supabase function. Static website hosting alone will not run the relay.

Deploy checklist, when you are ready to deploy:

```sh
supabase db push
supabase functions deploy signal-relay --no-verify-jwt
supabase secrets set ...
curl -X POST "https://api.telegram.org/bot<telegram-credential>/setWebhook" \
  -H "content-type: application/json" \
  -d '{"url":"https://ycqlbpapfzdynjlcwuye.functions.supabase.co/signal-relay/telegram/webhook","secret_token":"<webhook-secret>","allowed_updates":["message"]}'
```

For local relay dev/debug only, flip `SIGNAL_BOT_RELAY_MODE` in
`background.js` to `dev` in an unpacked local build and add temporary host
permissions for `127.0.0.1:8787`/`localhost:8787`. Do not ship that mode or
those relay permissions in a public build.

Optional local relay test:

```sh
node relay/server.js
```

Bot alert times are shown in `Asia/Tbilisi` by default. Override with `GROUPALERT_DISPLAY_TIME_ZONE` if needed. Bot alerts are text-only: `Open message:` uses the public message URL when available, and `Open profile:` uses a clickable Telegram text-link entity for `tg://user?id=<sender id>` when Telegram Web exposes the sender id.

There are no inline Telegram buttons in the bot alert.

Reload the extension, refresh the Telegram monitor tab, connect the Signal Bot,
then send a keyword match. Use `Browser Off` when you want overnight relay/bot
testing without Chrome desktop notifications.

Run the offline pairing smoke test before wiring pairing into the extension:

```sh
node relay/tools/pairing-smoke-test.js
```

Recent Matches now show extracted payload data:

```
clean message text from .message .translatable-message
message id / text id
peer/sender id guesses
message timestamp when available
media/link flags
Telegram-looking links if the DOM exposes them
best-effort t.me / Owner action links, including Telegram bot relay profile links when Telegram Web exposes a sender id
optional small rendered photo preview when Telegram already loaded an image
```

For public `@username` groups, the popup shows a `t.me` link by decoding Telegram Web's large `data-mid` value into the public message id. `Owner` is a best-effort sender peer-id link and must be tested against real Telegram behavior.
Photo previews are off by default. Turn on `Photos` in the popup to capture best-effort thumbnails from already-rendered Telegram Web images. If Telegram has not loaded a usable image yet, the popup keeps the text/links and shows a short preview status instead of failing the match.

## 4. Pre-test verification (do this before the real test day)

Filter the DevTools Console to `grpsignal` so you only see monitor output.

| # | Check | How |
|---|---|---|
| 1 | `data-mid` exists | Already verified — `document.querySelectorAll('[data-mid]')` returns bubbles |
| 2 | Live match fires <3s | From phone, post a message containing one configured keyword into the monitored group. Expect `console.warn` with `[grpsignal Telegram Monitor MATCH]` within 3s |
| 3 | No spurious alerts on history | Scroll up to load old messages — expect zero `MATCH` lines, even if configured keywords appear in history |
| 4 | Edit ≠ second alert | Edit your test message (still containing a configured keyword) — expect no second `MATCH` for the same `data-mid` |
| 5 | Reload persistence | Reload the page. The test message is re-observed but should NOT re-alert (its `data-mid` is in the per-chat `localStorage.groupalert_telegram_monitor_seen_<hash>` key) |
| 6 | Cockpit row updates | Open the extension popup. Expect the monitor row to show green after `GREEN armed`, heartbeat age under ~15s, and the same group/hash as the Telegram window |
| 7 | Message/owner links | In a public `@username` group match, click `t.me` and verify the exact message opens. Click `Owner` and verify it opens the seller profile/DM. |
| 8 | Photo preview | Turn on `Photos`, then wait for a matched listing with a photo. Expect one thumbnail in Recent Matches, or a `photo preview ...` status if Telegram did not expose a rendered photo. Turn it off for reliability-only runs. |

The exported cockpit report is the source of truth for long runs. The `console.warn` line is still useful as a live debug signal. Page-level sound was removed; production alerts belong in the grpsignal popup/sound/reply UI.

If any check fails, fix it before proceeding to the real test day.

## 5. Real test day

One reliability run, multiple load keywords, 3-5 visible Telegram Web windows if possible.

Keep monitor windows visible on the active desktop. Layered/overlapping work windows on the same desktop are acceptable based on current testing. Avoid macOS fullscreen spaces and separate virtual desktops for first-response runs; Telegram Web may delay rendering until you return, causing alerts to arrive as a backlog burst.

### Active latency probes (do 5–10 across the day)

| Probe | Phone "Send" time | MATCH seen | Δ (seconds) |
|---|---|---|---|
| 1 | | | |
| 2 | | | |
| 3 | | | |
| 4 | | | |
| 5 | | | |
| 6 | | | |
| 7 | | | |
| 8 | | | |
| 9 | | | |
| 10 | | | |

Compute foreground-tab p95 and background-tab p95 separately (note which probes were which). Spec thresholds: **≤3000ms foreground, ≤5000ms background**.

### Passive observation (whole day)

- Tab foreground for part of the day, background for part. Note rough split.
- Log any alert that fired for the **wrong** reason: `data-mid`, text, what made it spurious.
- Log any configured-keyword-matching message you saw in TG that did **not** trigger an alert: `data-mid`, text.
- Watch the popup for `red`, `silent`, and `wrong` states. Record start/end time, group, recovery count, and whether manual refresh was needed.

Spec thresholds: **0 false alerts, 0 missed matches**.

## 6. After the test — decision writeup

Append a result block to `key_decisions.md` using a pass / partial pass / fail template. Include:

- Date
- `identity_mode` (will be `"data-mid"` for this run — confirmed in DevTools)
- Foreground p95, background p95
- False-alert count and one example each
- Missed-match count and one example each
- Red/silent/wrong-chat count, longest gap, and whether recovery worked
- Final verdict

## 7. Cleanup

- **On pass:** keep `extensions/telegram-monitor/` as the seed of the production extension; the next planning session reframes `.cursorrules`.
- **On fail:** park `extensions/telegram-monitor/` and update `key_decisions.md` so this source is not re-litigated without new evidence.

## 8. Multi-user load simulation

Use the standalone Node simulator to model whether hundreds of users can still receive alerts under a 30 second delivery SLO:

```sh
node extensions/telegram-monitor/tools/load-sim.js \
  --users 500 \
  --groups-per-user 3 \
  --messages-per-group-day 1000 \
  --match-rate 0.4 \
  --minutes 60
```

The simulator separates two bottlenecks:

- **Local browser scanner latency**: per-user DOM processing plus raw/match acknowledgement. More users do not share this bottleneck because each browser does its own scanning.
- **Shared alert delivery queue**: matched alerts entering a backend/provider queue. This is where more users can slow delivery.

Run a burst scenario to learn the knee of the queue:

```sh
node extensions/telegram-monitor/tools/load-sim.js \
  --users 500 \
  --groups-per-user 3 \
  --messages-per-group-day 1000 \
  --match-rate 0.4 \
  --minutes 30 \
  --burst 10 \
  --cpu-sample 0
```

Interpretation:

- `p99` under `<30s` in the delivery table means the modeled worker count can keep the long tail inside the target.
- `queue_p99` near zero means workers are keeping up; growing `queue_p99` means alerts are waiting before delivery.
- The CPU/storage sample approximates the monitor background's current full-state persistence. It is useful for finding bad shapes in the monitor, not for final production sizing.

Current first-read result: with 500 users, 3 groups each, 1000 messages per group/day, and 40% keyword matches, the model needs roughly 8 delivery workers for p99 under 30s. At a 10x burst of the same traffic, it needs roughly 64 delivery workers.

Caveat: one extremely heavy browser can still become its own bottleneck. In the current model, 50 groups in one browser at a 10x burst stayed sub-second locally, while 200 groups in one browser at a 10x burst fell into minute-level local queueing. Production plans should cap groups per active browser/profile and recommend splitting very large watchlists across profiles/devices.

## Live-test hardening notes

Current overnight test version:

```text
v31-activation-retry
```

Changes added after the first clean `v19` audit baseline:

- `v20-acked-audit`: raw audit and match events now wait for a background acknowledgement. Raw messages are only marked audited after the background confirms receipt, and match/audit transport failures turn the monitor visibly untrusted instead of allowing a fake-clean `misses 0`.
- `v20-acked-audit`: background raw/match writes are forced through an immediate `chrome.storage.local` save path for critical events, and retry duplicates are deduped by `page_instance_id + monitor key + identity`.
- `v20-acked-audit`: unknown/starting statuses are treated as untrusted/yellow rather than green.
- `v20-acked-audit`: popup exposes `Transport` failures and report summaries include storage/transport error counters.
- `v20-acked-audit`: `misses` are split into `pending` and confirmed `misses` with a 10s grace window. The popup `Audit` section shows group, message id, keyword, source/policy, and text snippet for pending/missed/rawless events.
- `v21-live-tail` / `v22-tail-nudge`: Telegram sometimes does not render live incoming messages until the feed is nudged. The monitor now nudges the chat to the live tail on attach/recovery and keeps nudging periodically.
- `v23-immediate-live`: tail position no longer blocks activation. The monitor simulates the product flow: user presses Activate, the monitor arms quickly, and tail nudging/recovery runs in the background.
- `v24-auto-recovery`: auto-recovery now triggers on stuck pending audit, failed expected-match transport, missing/stale live container, and long suspicious lack of DOM activity. Quiet-only full recovery is delayed to 30 minutes to avoid creating artificial gaps in naturally quiet groups; tail nudges still happen sooner.
- `v25-independent-audit`: the popup/report recomputes expected alerts from raw recorded text and raw keyword lists. This recomputed value is now the source of truth for `pending` and `misses`; content-script `expected_alert` remains as a diagnostic and mismatches are shown as `MISMATCH`.
- `v26-edit-aware-audit`: already-seen Telegram bubbles are re-audited when their clean text changes. This catches posts that arrive without a keyword and are later edited to add price/currency/search terms; raw/match events now carry `audit_identity` as `data-mid + text hash` so the report can compare each visible text revision independently.
- `v26-edit-aware-audit`: report audit treats later keyword edits as covered when the same Telegram `data-mid` already produced an alert. This preserves one-alert-per-message product behavior while still recording the edited text revision under `covered edits`.
- `v27-liveness-preflight`: debug heartbeat logging is off for multi-tab tests so console noise does not become part of the load.
- `v27-liveness-preflight`: `unlimitedStorage` is requested for the monitor so a busy liveness run does not become untrusted only because Chrome's small default extension-storage quota was reached.
- `v27-liveness-preflight`: if a Telegram bubble mutates while its previous audit is still waiting for background acknowledgement, the content script queues one follow-up audit pass for that same `data-mid`. This protects fast edits from being skipped by the in-flight guard.
- `v28-manual-activate`: Telegram pages no longer auto-arm on load. Open the intended group, click `Start monitoring this group` in the popup, and the monitor locks to that concrete URL hash.
- `v29-activate-toggle`: the popup action toggles between `Start monitoring this group` and `Stop monitoring` for the current tab. Stopping monitoring halts the content script monitor and removes only that tab's row from the dashboard.
- `v30-activation-runtime`: each activation gets a fresh activation id and resets the monitor row runtime, heartbeat count, gap counters, raw/match counters, and last raw/match fields for that tab. `Running` now means time since activation, not time since page load or a previous test.
- `v31-activation-retry`: the popup now retries activation by injecting `content-script.js` into the current Telegram tab if the tab has no listener, which commonly happens after reloading the unpacked extension without refreshing the Telegram page. The content script is wrapped with a version guard so this retry is safe.

Interpretation during long runs:

- `pending > 0`: a trusted raw keyword message has been seen, but its match has not appeared yet. It should clear within about 10s.
- `misses > 0`: confirmed detector/audit failure; export the report immediately and inspect `audit.missing_alerts`.
- `MISMATCH > 0`: the content-script classification disagreed with the popup's independent recompute. Export immediately; this means the audit harness found a classifier/source-of-truth inconsistency.
- `edit rev N` in the Audit section/report: the same Telegram `data-mid` changed text after an earlier audit. If the edit introduces a keyword while the monitor is trusted, it is expected to produce a match.
- `edits covered N`: edited keyword revisions that did not produce duplicate alerts because the same Telegram message id was already matched earlier. These are not misses.
- `Transport > 0`: content script could not reliably send an event to the background; inspect the monitor reason and export.
- `STORAGE > 0`: background could not persist critical state; export and treat the run as untrusted.
- `Recovery > 0`: recovery activated. Compare the gap timestamp against Telegram history around that window.
- `Tail bottom/nudged/gap`: diagnostic only. Tail nudging keeps visible monitors near the live end, not as a startup gate.

## Known Monitor Limitations

- `bubble.textContent` includes sender name + timestamp in addition to message text — keywords can match against any of them. For a load test this is acceptable; production will need text-only extraction.
- Recovery is first aid only. If the heartbeat sees `connected=false` or `sameAsLive=false`, the script marks the monitor red/untrusted, reattaches to the live `.bubbles-inner`, nudges the chat to the bottom, and logs `GREEN recovered` only after the live container is attached again. Messages during the red gap may have been missed.
- Startup and recovery have a short yellow/unarmed hydration window. During that window matching messages are added to `seen` and logged as suppressed, not alerted, because Telegram may still be mounting already-visible history.
- If recovery logs `recovery_failed next_option=refresh_window`, refresh that Telegram window and wait for green heartbeats again.
- Message-id dedupe still uses Telegram-page `localStorage`; the watchdog cockpit uses extension `chrome.storage.local`.
- No full reconnect guarantee. If the Telegram tab disconnects and reconnects, missed messages might land as a burst or be hidden by the recovery snapshot; record the red gap instead of treating it as a green miss.
