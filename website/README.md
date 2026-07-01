# grpsignal website

This repository deploys the public grpsignal website to Cloudflare Pages, but it
also contains Supabase migrations, Edge Functions, and static self-tests.

## Cloudflare Pages boundary

Cloudflare Pages should treat `supabase/` as server-side project material, not as
a website deployment trigger.

Recommended Cloudflare Pages setting:

- Project: `grpsignal-web`
- Area: `Settings` -> `Build` -> `Build watch paths`
- Include paths: leave empty
- Exclude paths:

```text
supabase/*
supabase/**
```

With this setting, Supabase-only commits do not create website deployments.
Commits that change website files still deploy normally.

Supabase migrations and Edge Functions are deployed separately with the Supabase
CLI and should not rely on Cloudflare Pages.
