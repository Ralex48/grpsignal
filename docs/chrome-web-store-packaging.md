# Chromium Store Packaging

grpsignal public v1 ships one Chromium extension package:

- `grpsignal Telegram Monitor` from `extensions/telegram-monitor`

Build Chrome Web Store upload ZIPs:

```sh
npm run extension:package:chrome
```

Build Firefox Add-ons and Edge Add-ons ZIPs:

```sh
npm run extension:package:firefox
npm run extension:package:edge
```

Chrome outputs are written to `dist/chrome-web-store/`, Firefox outputs to
`dist/firefox-add-ons/`, and Edge outputs to `dist/edge-add-ons/`. Each ZIP has
`manifest.json` at the archive root and includes only runtime extension files.
Tooling, reports, private evidence, local env files, and generated artifacts are
excluded.

Public source uses the placeholder host
`https://example-project-ref.functions.supabase.co/*`. Before building a store
upload that enables Signal Bot, inject the real hosted relay URL from your local
environment:

```sh
GRPSIGNAL_SIGNAL_RELAY_URL="https://<project-ref>.functions.supabase.co/signal-relay" \
GRPSIGNAL_EXTENSION_RELEASE=1 \
npm run extension:package:chrome
```

Use the same environment variables for Firefox and Edge packaging. Do not commit
the production project ref or generated ZIPs.

The source manifest keeps `browser_specific_settings` for local cross-browser
work. The Chromium package builders strip that Firefox-only key from the ZIP
manifest copy before upload.

Before uploading a release:

1. Run `npm run extension:check`.
2. Build with `GRPSIGNAL_EXTENSION_RELEASE=1` and `GRPSIGNAL_SIGNAL_RELAY_URL`.
3. Inspect the packaged manifest for Telegram, hosted relay, and localhost-only
   host permissions.
4. Load the ZIP contents in a clean browser profile and confirm the Helper can
   pair with the extension.
