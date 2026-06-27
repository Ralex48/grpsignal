# grpsignal Windows 11 Beta Checklist

This checklist is the Windows 11 beta gate for the grpsignal Workspace Helper plus the Chrome extension.

Do not mark a Windows result as verified unless it was run inside Windows 11. macOS or Linux checks can prove source health only.

## Beta Scope

- Workspace Helper on Windows 11 x64.
- Chrome and Microsoft Edge launch for Telegram Web.
- Chrome extension pairing with the Helper.
- Localhost Helper API on `127.0.0.1` with fallback ports `17873-17876`.
- Local config, SQLite history, license activation, and provider-key storage behavior.
- Windows installer install, launch, and uninstall behavior.

Deferred for this beta:

- Firefox and Brave Helper launch on Windows.
- Native Messaging.
- Facebook support.
- OS-level page-content inspection.

## Prerequisites

- Windows 11 x64 VM with network access.
- Git for Windows.
- Node.js 20.x.
- Rust stable with the MSVC target.
- Visual Studio 2022 Build Tools with the Desktop development C++ workload.
- Google Chrome installed.
- Microsoft Edge installed.
- WebView2 Evergreen Runtime available. Windows 11 normally includes it, but the installer is configured to download the bootstrapper silently if the runtime is missing or too old.
- A beta/pilot license key from the staging or beta account flow.
- The matching entitlement verification public JWK for that beta environment.
- A Telegram test account and a Telegram group where test messages can be posted.

Suggested setup commands in an elevated PowerShell:

```powershell
winget install --id Git.Git -e
winget install --id OpenJS.NodeJS.LTS -e
winget install --id Rustlang.Rustup -e
winget install --id Microsoft.VisualStudio.2022.BuildTools -e --override "--quiet --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
rustup default stable
rustup target add x86_64-pc-windows-msvc
```

Restart PowerShell after installing Node or Build Tools.

## Clone And Checkout

Run inside a normal PowerShell window:

```powershell
mkdir C:\src
cd C:\src
git clone https://github.com/Ralex48/groupalert.git GroupAlert
cd GroupAlert
git fetch origin codex/windows-11-beta-helper
git checkout codex/windows-11-beta-helper
git status --short --branch
```

Expected:

- Branch is `codex/windows-11-beta-helper`.
- Working tree is clean after clone/checkout.

## Build Commands

Run from the repo root inside the Windows 11 VM:

```powershell
cd C:\src\GroupAlert
cd apps\workspace-helper
$env:VITE_GRPSIGNAL_ENTITLEMENT_PUBLIC_JWK = '<P-256 public JWK for the beta license signer>'
npm ci
npm run build
cd src-tauri
cargo test
cd ..
npm run tauri build
Get-ChildItem .\src-tauri\target\release\bundle -Recurse -File | Select-Object FullName
```

Expected build outputs are under `apps\workspace-helper\src-tauri\target\release\bundle\`. Record the exact NSIS `.exe` and MSI `.msi` paths produced by the VM.

## Installer Smoke

1. Install the NSIS `.exe` artifact as the current user.
2. If Windows SmartScreen warns because the app is unsigned, record the warning. For internal beta only, use More info then Run anyway. Public beta should use a signed installer.
3. Launch `grpsignal Workspace Helper` from Start.
4. Confirm no administrator prompt is required to run the app.
5. Confirm the Helper window opens and Settings shows the local API as running.
6. Quit and relaunch the Helper.
7. Uninstall from Windows Settings > Apps.
8. Confirm uninstall removes the application files. Do not expect local app data to be removed unless the installer explicitly offers that behavior.
9. Reinstall the same artifact and launch Helper again.
10. Confirm existing config and reports still load after reinstall.

## Storage Checks

After first launch, check the app data directory:

```powershell
$AppDir = Join-Path $env:APPDATA "com.groupsignal.workspace-helper"
Get-ChildItem $AppDir -Force
Get-Content (Join-Path $AppDir "config.json")
Test-Path (Join-Path $AppDir "source-history.sqlite")
Test-Path (Join-Path $AppDir "ai-learning.json")
```

Expected:

- `config.json` exists after first launch.
- `source-history.sqlite` exists after the Helper starts.
- `ai-learning.json` exists only after local AI learning creates data.
- The pairing token, activation token, device ID, groups, filters, and license entitlement are stored in `config.json`.
- Provider/API keys are not stored in `config.json`.
- Provider/API keys use Windows Credential Manager through the existing Rust `keyring` crate.
- There is no persistent Helper log file currently implemented. Use the Helper UI, extension diagnostics, browser console, and exported reports for beta diagnostics.

Provider-key verification:

```powershell
Select-String -Path (Join-Path $AppDir "config.json") -Pattern "sk-|apiKey|api_key|OpenRouter|openrouter"
cmdkey /list | findstr /I "GroupSignal"
```

Expected:

- `config.json` may contain provider metadata such as provider kind, label, model, and `hasSecret`.
- `config.json` must not contain the provider API key.
- Windows Credential Manager should contain an entry for the saved provider key. If secure storage fails, the Helper must show an error and must not silently save the provider key as plaintext.

## Browser Discovery

In Helper, open the group browser selector.

Expected:

- Chrome is listed as installed when Chrome is installed in Program Files, Program Files (x86), LocalAppData, or registered in Windows App Paths.
- Edge is listed as installed when Edge is installed in Program Files, Program Files (x86), LocalAppData, or registered in Windows App Paths.
- Firefox and Brave are not part of the Windows beta launch path.
- If Chrome is not installed, Chrome launch is disabled or returns `Chrome is not installed.`
- If Edge is not installed, Edge launch is disabled or returns `Edge is not installed.`

Manual path probes:

```powershell
Test-Path "$env:ProgramFiles\Google\Chrome\Application\chrome.exe"
Test-Path "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe"
Test-Path "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
reg query "HKLM\Software\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe" /ve
reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe" /ve

Test-Path "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
Test-Path "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
Test-Path "$env:LOCALAPPDATA\Microsoft\Edge\Application\msedge.exe"
reg query "HKLM\Software\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe" /ve
reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe" /ve
```

## Local API And Firewall

Default port:

```powershell
netstat -ano | findstr ":17872"
curl.exe -s http://127.0.0.1:17872/local/v1/health -H "X-GroupSignal-Token: <pairing-token>"
```

Expected:

- Helper listens on `127.0.0.1:17872`, not `0.0.0.0`.
- Health returns JSON with `"ok": true` when the correct token is supplied.
- Missing or wrong token returns `401`.
- Windows Firewall should not require a public inbound rule for loopback-only traffic. If a firewall prompt appears, cancel or deny public network access and verify pairing still works. File a beta bug with a screenshot.

Fallback port:

```powershell
$Listener = [System.Net.Sockets.TcpListener]::new([Net.IPAddress]::Parse("127.0.0.1"), 17872)
$Listener.Start()
netstat -ano | findstr ":17872"

# Start grpsignal Workspace Helper while 17872 is occupied.
netstat -ano | findstr ":17873"
netstat -ano | findstr ":17874"
netstat -ano | findstr ":17875"
netstat -ano | findstr ":17876"

$Listener.Stop()
```

Expected:

- Helper automatically binds the first available fallback port in `17873-17876`.
- Helper persists the selected port to config.
- The Chrome extension discovers the fallback port automatically.
- No user manual port editing is required.

## Chrome Extension Pairing

1. Open Chrome.
2. Go to `chrome://extensions`.
3. Enable Developer mode.
4. Click Load unpacked.
5. Select `C:\path\to\GroupAlert\extensions\telegram-monitor`.
6. Pin/open the grpsignal Telegram Monitor popup.
7. Click Connect Helper.
8. In Helper, approve the pairing request.

Expected:

- Popup shows connected on `127.0.0.1:<port>`.
- Helper shows the extension instance in Settings after it reports in.
- Pairing token is not exposed in diagnostics or logs.

Persistence:

1. Reload the extension from `chrome://extensions`.
2. Reopen the popup and confirm pairing persists.
3. Restart Chrome and confirm pairing persists.
4. Quit and restart Helper and confirm the extension reconnects.
5. Rotate the Helper pairing token and confirm the extension must reconnect.

## License And Free Pilot

Activation:

1. Open Helper Settings.
2. Enter a beta or pilot access key.
3. Activate access.
4. Restart Helper.
5. Confirm activation token and device ID persist.
6. Pair or sync the extension.

Expected:

- Helper verifies and saves the signed entitlement.
- Extension reads license/access state from Helper.
- Extension does not independently decide licensing.
- Monitoring can start while access is active.

Expired pilot:

1. In the staging/beta license system, set the pilot entitlement to expired or `upgrade_required`.
2. In Helper, refresh access or restart the app.
3. Reopen the extension popup.
4. Try to start monitoring.
5. Open Reports and export saved report data.
6. Activate a paid or renewed beta entitlement.
7. Start monitoring again.

Expected:

- Expired pilot pauses new monitoring.
- Saved reports remain viewable.
- Saved reports remain exportable.
- Selected match delete still works and remains deleted after Helper restart.
- Extension shows Helper access required, not a pairing failure.
- Upgrade or renewed access restores the ability to start monitoring.

## Telegram Monitoring Smoke

1. In Helper, add a Telegram Web group URL.
2. Choose Chrome and click Open.
3. Confirm Chrome opens a normal browser window at Telegram Web.
4. Start monitoring from the extension popup.
5. Post a message in the group containing a configured keyword.
6. Confirm a browser notification appears.
7. Confirm Helper shows the group as Active after a fresh extension heartbeat.
8. Open Reports in Helper and confirm the match/report data loads.
9. Delete one selected match.
10. Restart Helper and confirm the deleted match stays deleted.
11. Stop monitoring.
12. Repeat launch and monitoring with Edge.

Expected:

- Helper uses a normal `--new-window` browser launch.
- Helper does not require admin rights.
- Helper does not use suspicious automation flags.
- Helper does not alter or destroy browser profiles.
- Helper does not inspect page content at the OS level.
- Extension heartbeat remains the source of truth for monitoring state.

## Restart And Reconnect Matrix

Record pass/fail for each row:

| Case | Expected |
| --- | --- |
| Reload extension | Pairing persists and reconnects |
| Restart Chrome | Pairing persists and reconnects |
| Restart Helper | Extension reconnects without re-pairing |
| Reboot Windows | Helper launches manually, extension reconnects after Helper opens |
| Occupy `17872` then start Helper | Helper uses `17873-17876`; extension discovers it |
| Rotate Helper token | Old extension token rejected; reconnect required |
| Expire pilot | Monitoring blocked; reports still available |
| Renew/upgrade access | Monitoring can start again |

## Known Limitations

- Windows runtime behavior is unverified until this checklist is run in Windows 11.
- Chrome and Edge are the Windows beta MVP browsers.
- Firefox and Brave Helper launch are deferred on Windows.
- Focus existing browser window is not implemented on Windows; use Open/Restore and rely on extension heartbeat state.
- The installer is unsigned unless a signing certificate is configured. SmartScreen warnings are expected for unsigned beta artifacts.
- No Native Messaging integration.
- No persistent Helper log file is currently written.
- Opening report/match links from Helper is still macOS-only in `open_external`; treat Windows link opening as a follow-up if it blocks the smoke.

## Sign-Off

Record:

- Windows 11 version/build:
- Helper version:
- Extension version:
- Chrome version:
- Edge version:
- Installer artifact path:
- MSI artifact path if generated:
- SmartScreen result:
- WebView2 result:
- Default port result:
- Fallback port result:
- Chrome monitoring result:
- Edge monitoring result:
- License active result:
- Expired pilot result:
- Provider key secure-storage result:
- Blockers:
