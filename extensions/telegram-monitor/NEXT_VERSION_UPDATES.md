# grpsignal Telegram Monitor Next Version Updates

This file is the working checklist for follow-up fixes after the live Chrome
0.0.5 Signal Bot delivery investigation on 2026-06-30. Keep it updated as the
next extension version is prepared.

## Production Finding: Connected Bot With Missing Relay Session

Impact: not a launch blocker. Extension monitoring and keyword matching kept
working, and Signal Bot delivery recovered after reconnecting the bot.

Observed behavior:

- Telegram Web content script continued to log live matches.
- Supabase relay had no delivery rows while the issue was active.
- The relay itself stayed healthy and delivered for other installs.
- Reconnecting Signal Bot created a fresh install/session and delivery resumed.

Confirmed local Chrome extension state during the failure:

- `relay.enabled = true`
- `telegram_connection.connected = true`
- `relay_session = null`
- latest relay delivery error: `missing_install_auth`

Root cause hypothesis:

The extension can preserve `relay` and `telegram_connection` while losing
`relay_session`. In that state the popup can show Signal Bot as connected, but
background delivery cannot authenticate `/signal-relay/alert`.

Likely contributing path:

- `clearExtensionDashboardState()` preserves `relay` and `telegram_connection`.
- It does not preserve `relay_session`.
- A later match is detected and delivery is attempted without install auth.

## Current Workaround

If Signal Bot says connected but Telegram alerts stop:

1. Click `Reconnect signal bot`.
2. Complete `/start` in Telegram.
3. Do not clear dashboard immediately after reconnecting.
4. Wait for the next new matching post and confirm delivery.

## Candidate Fixes

Preferred fix for next public extension update:

- Treat `telegram_connection.connected && relay.enabled && !relay_session` as a
  recoverable auth/session state, not as a valid connected delivery state.
- Before sending `/signal-relay/alert`, ensure a valid relay session exists.
- If session refresh is possible, mint/refresh the session and continue.
- If session refresh is not enough because the install is not connected, show a
  clear reconnect-required state in the popup.
- Do not silently keep showing only "Signal bot connected" when delivery auth is
  missing.

Secondary UI improvements:

- Surface relay delivery state in the main Signal Bot section:
  - connected and delivery ready,
  - connected but reconnect required,
  - last relay delivery failed,
  - last successful relay delivery time.
- Make `Reconnect signal bot` the obvious recovery action when
  `missing_install_auth` occurs.
- Keep Signal Bot connection status separate from relay delivery readiness.

Delivery behavior improvements:

- When a relay entry fails with `missing_install_auth`, mark it as recoverable.
- After a fresh session is restored, allow retry for failed relay entries where
  the only error was missing install auth.
- Avoid a failed local delivery entry blocking future retry of the same message
  forever.

Data/model cleanup to consider later:

- Old connected install rows can coexist for the same Telegram chat. This is not
  currently breaking delivery, but future account/ops views should make the
  active install clearer.
- Consider a "superseded" or "last active" marker for repeated reconnects from
  the same browser/profile.

## Test Checklist For The Fix

- Start with a connected bot and a valid relay session.
- Simulate `relay_session = null` while keeping `telegram_connection.connected`
  and `relay.enabled`.
- Trigger a new matching Telegram post.
- Verify the extension does not silently fail with `missing_install_auth`.
- Verify either:
  - delivery refreshes session and sends successfully, or
  - popup clearly requests reconnect before claiming delivery readiness.
- Verify reconnect creates a fresh session and the next new match delivers.
- Verify clearing dashboard does not leave the extension in a misleading
  connected-but-unauthenticated state.
- Verify old behavior remains compatible for Chrome 0.0.5 / Edge 0.0.6 users
  until store updates are rolled out.

## Non-Goals

- Do not change Helper behavior for this fix.
- Do not move extension traffic to `/v1/alert` in this fix.
- Do not enable relay worker cron as part of this fix.
- Do not change Telegram message formatting.
- Do not remove internal `groupalert_*` compatibility keys.
