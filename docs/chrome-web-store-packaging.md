# Chromium Store Packaging

grpsignal public v1 ships one Chromium extension package:

- `grpsignal Telegram Monitor` from `extensions/telegram-monitor`

Build Chrome Web Store upload ZIPs:

```sh
npm run package:chrome-web-store
```

Build Firefox Add-ons readiness ZIPs:

```sh
npm run package:firefox-add-ons:telegram
```

Chrome outputs are written to `dist/chrome-web-store/`; Firefox outputs are
written to `dist/firefox-add-ons/`. Each ZIP has `manifest.json` at the archive root and
includes only runtime extension files. Tooling and report templates are excluded.

The source manifest keeps `browser_specific_settings` for local cross-browser
work. The Chromium package builders strip that Firefox-only key from the ZIP
manifest copy before upload.

Before uploading a release:

1. Run `npm run test:telegram-monitor`.
2. Inspect the packaged manifest for Telegram-only host permissions.
3. Load the ZIP contents in a clean browser profile and confirm the Helper can
   pair with the extension.
