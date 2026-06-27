# grpsignal Workspace Helper

Tauri desktop companion for grpsignal. It pairs with the Chrome extension, keeps workspace settings and reports local, handles one-click license activation, and exposes a localhost API for the extension.

## Responsibilities

- Receive `grpsignal://activate?ticket=...` deep links from the website.
- Redeem short-lived activation tickets with the grpsignal Supabase backend.
- Store signed entitlement locally and show active access in Settings.
- Keep manual license-key activation available as a fallback.
- Provide a `127.0.0.1` API for extension pairing, monitoring status, local reports, and workspace sync.
- Keep Telegram content processing local unless the user explicitly configures an external AI provider.

The Chrome extension asks Helper whether monitoring is allowed. The extension does not store or redeem licenses.

## Stack

Tauri 2, Rust, React, TypeScript, and Vite.

## Develop

```bash
npm install
npm run tauri -- dev
npm run dev
cargo test --manifest-path src-tauri/Cargo.toml
```

Requires Rust stable and Node 20+.

## Build

```bash
npm run build
npm run tauri -- build
```

Set `VITE_GRPSIGNAL_ENTITLEMENT_PUBLIC_JWK` in the build environment so the app can verify signed entitlements.

## Windows Store MSIX

The Partner Center product is reserved as `grpsignal` with this Store identity:

```text
Package/Identity/Name: Ralex.grpsignal
Package/Identity/Publisher: CN=F964D2A4-98AD-42C3-B868-879C809C4A85
Package/Properties/PublisherDisplayName: Ralex
Package Family Name: Ralex.grpsignal_d9b8gx2dx1m62
Store ID: 9MZ423LHV31X
```

Store packaging uses Microsoft WinApp CLI on Windows:

```powershell
npm ci
npm run store:pack:windows-msix
```

The Microsoft Store signs the submitted MSIX. Do not embed user license keys, activation tickets, or entitlement payloads in the package.

For Windows 11 sideload testing before Store signing:

```powershell
npm run store:sign-test:windows-msix
```

This writes `store-package-local-test/` with a signed local-test `.msix`, exported `.cer`, checksum, and install note. The local-test package is for smoke testing only, not Partner Center submission.

## Local API

The API binds to `127.0.0.1`, default port `17872`. Requests use the pairing token from Settings via `X-GroupSignal-Token: <token>` or `Authorization: Bearer <token>`.

| Route | Effect |
| --- | --- |
| `GET /local/v1/health` | Liveness and version |
| `POST /local/v1/source-status` | Extension monitoring status |
| `POST /local/v1/window-heartbeat` | Browser window heartbeat |

CORS is answered only for browser-extension origins.
