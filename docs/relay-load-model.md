# grpsignal Relay Load Model

Checked against provider docs on 2026-07-01. Re-verify limits before a public
traffic migration or paid capacity decision.

## Scope

This note evaluates the Signal Bot relay path only:

```text
Extension
  -> Cloudflare
  -> relay.grpsignal.com
  -> versioned relay API
  -> signal_bot_delivery_tasks
  -> delivery workers
  -> Telegram Bot API
```

Website/account/billing traffic remains separate behind `api.grpsignal.com`.
Helper is not in the alert delivery path and does not need an update for the
queue migration.

The live `/signal-relay/alert` endpoint remains synchronous until the queued
path is introduced behind a feature/version gate. The queued path must not break
current Chrome `0.0.5`, Edge `0.0.6`, or synchronized source `0.0.7` extension
behavior.

As of Step 5, `/v1/alert` exists behind `SIGNAL_RELAY_QUEUE_ENABLED` and remains
dark by default. The manual `signal-relay-worker` exists behind
`SIGNAL_BOT_WORKER_ENABLED` and defaults to dry-run. Branded DNS traffic,
automatic schedules, and extension migration are not active yet.

## Current Load Ceiling

The current direct relay path authenticates the install, checks the Telegram
connection, counts recent deliveries, reserves a dedupe row, calls Telegram
`sendMessage`, then updates delivery status before returning to the extension.

That is acceptable for MVP traffic, but it couples request latency and success
to Telegram latency. Under load, the limiting factors are:

- Telegram global bot broadcast limits.
- Telegram per-chat and group delivery limits.
- Synchronous Edge Function time spent waiting on Telegram.
- Postgres/Data API write latency for delivery log rows.

The existing `ALERT_RATE_LIMIT_PER_MINUTE = 120` is an extension/install intake
guard. It must not be interpreted as a safe Telegram delivery rate for one chat,
because Telegram guidance is much lower per chat/group.

## Target Contract

The queued `/v1/alert` path should return quickly after:

1. request body limit check,
2. install authentication,
3. payload validation,
4. idempotency/dedupe check using `dedupe_key_hash`,
5. successful insert into `signal_bot_delivery_tasks`.

Success response:

```text
202 Accepted
```

This means "accepted into the relay queue." It must not imply that Telegram has
delivered the message. Delivery status is recorded asynchronously by workers.

Delivery semantics are:

```text
at-least-once internal processing
+ idempotency-based duplicate suppression
+ no exactly-once delivery claim
```

## Capacity Model

Telegram is the primary sustained-throughput ceiling. For the free Bot API path,
design worker defaults below the documented hard edges:

| Limit surface | Conservative starting cap |
| --- | ---: |
| Global bot sends | 20-25 messages/second |
| One private chat | 1 message/second |
| One group chat | 20 messages/minute |
| Worker claim batch | 25 tasks |
| Worker lease | 60 seconds |
| Max lease | 300 seconds |

Backlog drain examples at 25 successful sends/second:

| Queue depth | Approximate drain time |
| ---: | ---: |
| 1,000 | 40 seconds |
| 10,000 | 6.7 minutes |
| 100,000 | 67 minutes |

These examples are global-best-case estimates. A backlog concentrated on one
Telegram target drains at that target's cap, so 100 messages to one private chat
is roughly 100 seconds even if the global queue is otherwise empty.

Paid Telegram broadcasts may allow higher bulk throughput, but that is a product
and cost decision. It should not be the default architecture assumption.

## Measured Baseline

Production checks on 2026-07-01 measured the dark worker path while extension
traffic still used the existing synchronous `/signal-relay/alert` endpoint.

| Test | Result |
| --- | --- |
| Dry-run queue load | 250 synthetic tasks claimed and released |
| Dry-run concurrency | 10 worker invocations, batch size 25 |
| Dry-run internal rate | about 145 task claims/releases per second |
| Dry-run correctness | 0 duplicate claims, 0 attempt consumption, 0 locked leftovers |
| Real Telegram canary | 20 controlled worker sends |
| Real canary result | 20 delivered, 0 retryable, 0 dead-lettered |
| Real canary latency | p50 1837 ms, p90 2558 ms, max 3616 ms |

Interpretation:

- The queue claim/release path is not the first bottleneck at current scale.
- Telegram delivery is slower than queue work and must be paced deliberately.
- The tested worker path is suitable for a low-volume scheduled drain after
  metrics and throttles are in place.
- These numbers are a baseline, not a maximum capacity claim. Larger real-send
  tests should use a canary chat or staging bot before increasing live volume.

## User Capacity Translation

Capacity should be discussed as product activity, not only infrastructure
throughput.

Use this model for planning:

```text
peak_alerts_per_second =
  active_users
  x bot_connected_rate
  x monitored_groups_per_user
  x messages_per_group_per_second
  x keyword_match_rate
  x peak_multiplier
```

For quick planning from observed product data:

```text
peak_alerts_per_second =
  active_bot_connected_users
  x average_alerts_per_user_per_day
  x peak_multiplier
  / 86400
```

`peak_multiplier` accounts for alerts arriving during busy windows instead of
evenly over a full day. Use 5x for normal planning and 10x for stress planning
until production telemetry shows a better number.

Conservative planning examples:

| Active bot-connected users | Alerts/user/day | 5x peak send rate | 10x stress send rate |
| ---: | ---: | ---: | ---: |
| 50 | 20 | 0.06 msg/s | 0.12 msg/s |
| 100 | 20 | 0.12 msg/s | 0.23 msg/s |
| 250 | 20 | 0.29 msg/s | 0.58 msg/s |
| 500 | 20 | 0.58 msg/s | 1.16 msg/s |
| 1,000 | 20 | 1.16 msg/s | 2.31 msg/s |
| 500 | 50 | 1.45 msg/s | 2.89 msg/s |
| 1,000 | 50 | 2.89 msg/s | 5.79 msg/s |

At likely grpsignal user counts, a single bot plus paced worker drain is enough.
The architecture still needs the queue because spikes are bursty: a few active
groups can produce many matches at once, and `/alert` should not wait on
Telegram during that burst.

## Adoption Tiers

Use tiers to decide when to move architecture forward:

| Tier | Product shape | Relay architecture |
| --- | --- | --- |
| Live MVP | tens to low hundreds of users | current direct relay remains safe |
| Early growth | hundreds of users or noisy groups | enable queued `/v1/alert` for new versions only |
| Growth | low thousands or sustained queue age | scheduled workers with metrics and per-chat pacing |
| Scale | many thousands or Telegram 429 pressure | multiple worker lanes, shared throttling, possible bot sharding |

Suggested starting drain for the first scheduled worker:

- global cap: 1-5 real sends/second,
- per-target cap: 1 private-chat send/second,
- group cap: keep below Telegram group guidance,
- batch size: 5 initially, 25 maximum,
- stop increasing when retryable rate or oldest queued age worsens.

Readiness for the next jump is defined by observability, not raw worker count:

- queued count,
- retryable count,
- oldest queued age,
- p50/p90 accepted-to-delivered delay,
- Telegram 429 and `retry_after` count,
- dead-letter count by reason,
- per-target send rate.

## Worker Scaling

Workers scale queue draining, not Telegram limits.

Start with one worker process and a global throttle. Add more workers only when:

- queue depth or oldest queued age is increasing,
- Telegram `429` rate is low,
- database write/update latency is healthy,
- workers are CPU or network idle while the queue grows.

Do not add workers when the queue is growing because Telegram is returning
`429` or `retry_after`. In that case, adding workers makes delivery worse.

Before running more than one worker, add a cross-worker throttle. An in-memory
token bucket is acceptable only for a single worker. Multi-worker delivery needs
a shared limiter keyed by:

- bot/global,
- `target_type`,
- `target_id`.

Workers should treat Telegram `retry_after` as authoritative and update
`next_attempt_at` instead of spinning.

## Postgres And Supabase Scaling

The current Supabase Edge Function uses `@supabase/supabase-js` with the
service-role key, which talks to Supabase over HTTP/Data API. Future standalone
workers can either keep that model or connect to Postgres directly.

Rules for the queue:

- Keep `/v1/alert` DB work short: authenticate, dedupe, insert, return.
- Keep `payload_json` bounded to the alert fields needed for Telegram delivery.
- Do not store unmatched/raw Telegram history in queue payloads.
- Use the Step 5 claim function with `FOR UPDATE SKIP LOCKED`.
- Claiming leases tasks only; it must not increment `attempt_count` or move a
  task closer to dead-lettering.
- Dry-run workers may prove claim/release behavior, but they must not call
  Telegram, change retry timing, change status, or consume attempts.
- Clean up or archive delivered/dead-lettered rows before queue tables become
  operational history.

If standalone workers use direct Postgres connections, use a pooler suitable for
short-lived or auto-scaling clients. Dedicated pooler/transaction mode is the
upgrade path for high-performance paid-tier traffic.

Scale Supabase when these indicators persist after query/index review:

| Signal | Action |
| --- | --- |
| `/v1/alert` p95 enqueue latency above 500 ms | inspect DB/API latency and indexes |
| DB CPU high with healthy Telegram latency | upgrade compute or reduce query load |
| connection/client limits approached | use appropriate pooler or larger tier |
| queue table grows without cleanup | add retention/archive job |

## Cloudflare Layer

Cloudflare should sit in front of `relay.grpsignal.com` for WAF, TLS, DNS, and
abuse protection. Rate limiting rules are useful for shaping abusive traffic,
but they are not a precise origin-admission guarantee, so the relay must keep
its own install/session/rate checks.

Cloudflare Load Balancing is useful later if there are multiple healthy relay
origins. It is not required while the relay is a single Supabase Edge Function
origin plus queue.

## Release Gates

The queued relay can move from dark to live only after these gates pass:

- `/v1/alert` is enabled only for tested versions behind a feature/version gate.
- Current `/signal-relay/alert` behavior remains compatible.
- New extension versions prefer the branded relay endpoint only after testing.
- Old extension versions continue using the existing endpoint.
- Workers record delivered, retryable, failed, and dead-lettered outcomes.
- Global and per-target throttles are active.
- `retry_after` handling updates `next_attempt_at`.
- Queue depth and oldest queued age are observable.
- No service-role keys, bot tokens, webhook secrets, or private env values are
  committed to public grpsignal or private GroupAlert files.

## References

- Supabase Edge Function limits: https://supabase.com/docs/guides/functions/limits
- Supabase Postgres connection guidance: https://supabase.com/docs/guides/database/connecting-to-postgres
- Telegram Bot FAQ, broadcasting limits: https://core.telegram.org/bots/faq#broadcasting-to-users
- Cloudflare rate limiting rules: https://developers.cloudflare.com/waf/rate-limiting-rules/
- Cloudflare Load Balancing: https://developers.cloudflare.com/load-balancing/
