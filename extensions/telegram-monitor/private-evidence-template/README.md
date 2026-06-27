# Private Evidence Template

Purpose: provide a local-only structure for raw Telegram monitor evidence that must not be committed.

Copy this template into `extensions/telegram-monitor/private-evidence/run-YYYY-MM-DD/` when you need to preserve original messages, tags, screenshots, or review notes.

`extensions/telegram-monitor/private-evidence/` is ignored by git. Keep raw messages there only. Commit only sanitized examples or screenshots that are safe for the public portfolio.

Suggested local structure:

```text
extensions/telegram-monitor/private-evidence/run-YYYY-MM-DD/
  raw-matches.json
  review-notes.md
  screenshots/
```

Suggested tags:

```text
outside_geography
wrong_country
short_stay
low_urgency
rent_noise
buy_filter
sell_filter
edge_case
useful_lead_intent
```

Private review note shape:

```text
local_raw_ref:
source_group_type:
raw_message_location:
keywords_used:
tags:
review_decision:
sanitized_example_id:
notes:
```

Rules:

```text
Do not commit raw messages.
Do not commit private screenshots.
Do not commit private group names.
Do not commit handles, phone numbers, exact unit addresses, or private links.
Use committed sanitized examples for durable evidence only.
```
