# Website Launch Checklist

Use this before public launch of `website/`.

## SEO And Content Intent

Do a focused keyword-mapping pass before launch. Do not rely on the deprecated
`meta keywords` tag; use the map to shape page titles, H1s, section headings,
body copy, FAQ questions, internal links, canonical URLs, and localized copy.

Minimum mapping:

```text
home      -> one primary intent, 2-4 supporting phrases
pricing   -> one pricing/buying intent, 2-4 supporting phrases
download  -> one install/download intent, 2-4 supporting phrases
faq       -> question-led intents from real buyer objections
account   -> noindex unless there is a clear public reason to index it
login     -> noindex unless there is a clear public reason to index it
```

For each public language (`en`, `ru`, `es`, `ar`), use natural local-language
phrasing instead of direct literal translations. Keep the product promise honest:
local-first Telegram group watching, local dashboard/reporting, privacy, and
PayPal-first licensing.

Launch acceptance:

```text
each indexable public page has one clear primary search intent
title and H1 match the intent without sounding stuffed
description explains the page in plain buyer language
FAQ uses localized wording such as "Вопросы и ответы" instead of raw "FAQ" where appropriate
hreflang and canonical links still render correctly
account/login/payment callback pages are reviewed for noindex/index behavior
```

## Auth Redirects

External testers must use a public website URL, not a local `127.0.0.1` link.
For production or shared testing, set:

```text
NEXT_PUBLIC_AUTH_REDIRECT_ORIGIN=https://grpsignal.com
```

Also add this allowed redirect URL in Supabase Auth settings:

```text
https://grpsignal.com/auth/callback/
```

Keep local-only callback URLs such as `http://127.0.0.1:3000/auth/callback/`
only for testing on the same Mac that is running the dev server.
