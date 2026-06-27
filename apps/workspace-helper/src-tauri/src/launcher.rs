use crate::config::{monitor_target_for_url, Browser};
use serde::Serialize;
#[cfg(any(target_os = "macos", target_os = "windows"))]
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct BrowserInfo {
    pub browser: Browser,
    pub name: &'static str,
    pub installed: bool,
    pub new_window_guaranteed: bool,
    pub default_limit: u8,
}

#[derive(Debug, PartialEq, Eq)]
pub enum FocusExistingResult {
    Focused,
    NotFound,
    Unsupported(String),
}

#[cfg(target_os = "macos")]
fn app_bundle_name(browser: Browser) -> Option<&'static str> {
    match browser {
        Browser::Chrome => Some("Google Chrome"),
        Browser::Firefox => Some("Firefox"),
        Browser::Edge => Some("Microsoft Edge"),
        Browser::Brave => Some("Brave Browser"),
        Browser::System => None,
    }
}

#[cfg(target_os = "macos")]
fn app_binary_name(browser: Browser) -> Option<&'static str> {
    match browser {
        Browser::Chrome => Some("Google Chrome"),
        Browser::Firefox => Some("firefox"),
        Browser::Edge => Some("Microsoft Edge"),
        Browser::Brave => Some("Brave Browser"),
        Browser::System => None,
    }
}

#[cfg(target_os = "macos")]
fn app_bundle_path(name: &str) -> Option<PathBuf> {
    let global = Path::new("/Applications").join(format!("{name}.app"));
    if global.exists() {
        return Some(global);
    }
    if let Some(home) = std::env::var_os("HOME") {
        let local = Path::new(&home)
            .join("Applications")
            .join(format!("{name}.app"));
        if local.exists() {
            return Some(local);
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn app_binary_path(browser: Browser) -> Option<PathBuf> {
    let bundle = app_bundle_path(app_bundle_name(browser)?)?;
    Some(
        bundle
            .join("Contents")
            .join("MacOS")
            .join(app_binary_name(browser)?),
    )
}

#[cfg(target_os = "macos")]
fn bundle_installed(name: &str) -> bool {
    app_bundle_path(name).is_some()
}

#[cfg(target_os = "macos")]
pub fn detect_browsers() -> Vec<BrowserInfo> {
    [
        Browser::System,
        Browser::Chrome,
        Browser::Firefox,
        Browser::Edge,
        Browser::Brave,
    ]
    .into_iter()
    .map(|browser| BrowserInfo {
        browser,
        name: browser.display_name(),
        installed: app_bundle_name(browser).map_or(true, bundle_installed),
        new_window_guaranteed: browser != Browser::System,
        default_limit: browser.default_active_limit(),
    })
    .collect()
}

#[cfg(target_os = "windows")]
fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

#[cfg(target_os = "windows")]
fn app_path_registry_value(exe_name: &str) -> Option<PathBuf> {
    use winreg::enums::{
        HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_32KEY, KEY_WOW64_64KEY,
    };
    use winreg::RegKey;

    let subkey = format!(r"Software\Microsoft\Windows\CurrentVersion\App Paths\{exe_name}");
    let roots = [
        (HKEY_CURRENT_USER, KEY_READ),
        (HKEY_LOCAL_MACHINE, KEY_READ | KEY_WOW64_64KEY),
        (HKEY_LOCAL_MACHINE, KEY_READ | KEY_WOW64_32KEY),
    ];
    for (root, flags) in roots {
        let Ok(key) = RegKey::predef(root).open_subkey_with_flags(&subkey, flags) else {
            continue;
        };
        let Ok(path) = key.get_value::<String, _>("") else {
            continue;
        };
        let path = path.trim().trim_matches('"');
        if !path.is_empty() {
            return Some(PathBuf::from(path));
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn push_candidate(candidates: &mut Vec<PathBuf>, path: PathBuf) {
    if !candidates.iter().any(|candidate| candidate == &path) {
        candidates.push(path);
    }
}

#[cfg(target_os = "windows")]
fn windows_browser_executable(browser: Browser) -> Option<PathBuf> {
    let (exe_name, relative_path) = match browser {
        Browser::Chrome => (
            "chrome.exe",
            Path::new("Google")
                .join("Chrome")
                .join("Application")
                .join("chrome.exe"),
        ),
        Browser::Edge => (
            "msedge.exe",
            Path::new("Microsoft")
                .join("Edge")
                .join("Application")
                .join("msedge.exe"),
        ),
        _ => return None,
    };

    let mut candidates = Vec::new();
    if let Some(path) = app_path_registry_value(exe_name) {
        push_candidate(&mut candidates, path);
    }
    for env_name in ["PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"] {
        if let Some(base) = env_path(env_name) {
            push_candidate(&mut candidates, base.join(&relative_path));
        }
    }

    candidates.into_iter().find(|path| path.is_file())
}

#[cfg(target_os = "windows")]
pub fn detect_browsers() -> Vec<BrowserInfo> {
    [Browser::System, Browser::Chrome, Browser::Edge]
        .into_iter()
        .map(|browser| BrowserInfo {
            browser,
            name: browser.display_name(),
            installed: browser == Browser::System || windows_browser_executable(browser).is_some(),
            new_window_guaranteed: browser != Browser::System,
            default_limit: browser.default_active_limit(),
        })
        .collect()
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn detect_browsers() -> Vec<BrowserInfo> {
    // Linux support lands with that platform; only System is offered.
    vec![BrowserInfo {
        browser: Browser::System,
        name: Browser::System.display_name(),
        installed: true,
        new_window_guaranteed: false,
        default_limit: Browser::System.default_active_limit(),
    }]
}

/// Open `url` in its own independent browser window. Never tabs, never
/// embedded webviews. The spawned process is detached; we keep no handle.
#[cfg(target_os = "macos")]
pub fn launch_new_window(browser: Browser, url: &str) -> Result<(), String> {
    let spawn_err = |e: std::io::Error| format!("Failed to launch {}: {e}", browser.display_name());
    match browser {
        Browser::System => {
            // `open <url>` honors the user's default browser; usually a tab —
            // the UI flags that new-window behavior is not guaranteed.
            let mut child = Command::new("open").arg(url).spawn().map_err(spawn_err)?;
            std::thread::spawn(move || {
                let _ = child.wait();
            });
        }
        Browser::Firefox => {
            // Direct binary: remotes to a running instance or starts one.
            // Never `open -na Firefox` — that forces a second app instance
            // and trips the profile lock.
            let binary = app_binary_path(browser)
                .ok_or_else(|| format!("{} is not installed.", browser.display_name()))?;
            let mut child = Command::new(binary)
                .args(["--new-window", url])
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .map_err(spawn_err)?;
            std::thread::spawn(move || {
                let _ = child.wait();
            });
        }
        Browser::Chrome | Browser::Edge | Browser::Brave => {
            let binary = app_binary_path(browser)
                .ok_or_else(|| format!("{} is not installed.", browser.display_name()))?;
            let mut child = Command::new(binary)
                .args(["--new-window", url])
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .map_err(spawn_err)?;
            std::thread::spawn(move || {
                let _ = child.wait();
            });
        }
    }
    Ok(())
}

#[cfg(target_os = "windows")]
pub fn launch_new_window(browser: Browser, url: &str) -> Result<(), String> {
    let spawn_err = |e: std::io::Error| format!("Failed to launch {}: {e}", browser.display_name());
    match browser {
        Browser::Chrome | Browser::Edge => {
            let binary = windows_browser_executable(browser)
                .ok_or_else(|| format!("{} is not installed.", browser.display_name()))?;
            let mut child = Command::new(binary)
                .args(["--new-window", url])
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .map_err(spawn_err)?;
            std::thread::spawn(move || {
                let _ = child.wait();
            });
            Ok(())
        }
        Browser::System => Err(
            "Pick Chrome or Edge for Windows beta workspaces; the system default may open a tab."
                .into(),
        ),
        Browser::Firefox | Browser::Brave => Err(
            "Firefox and Brave launching are deferred for the Windows beta. Pick Chrome or Edge."
                .into(),
        ),
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn launch_new_window(_browser: Browser, _url: &str) -> Result<(), String> {
    Err("Window launching is only implemented on macOS and Windows in this version.".into())
}

#[cfg(target_os = "macos")]
fn applescript_string(value: &str) -> String {
    format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
}

#[cfg(target_os = "macos")]
fn focus_match_needle(url: &str) -> Option<String> {
    let target = monitor_target_for_url(url)?;
    target
        .strip_prefix("fb:groups/")
        .map(|group| format!("/groups/{group}"))
        .or(Some(target))
}

#[cfg(target_os = "macos")]
fn chromium_focus_script(app_name: &str, url: &str, needle: &str) -> String {
    format!(
        r#"
	set targetUrl to {target_url}
	set targetNeedle to {target_needle}
	tell application "System Events"
	  if not (exists process {app_name}) then return "not_found"
	end tell
tell application {app_name}
  repeat with candidateWindow in windows
    set tabCount to count of tabs of candidateWindow
    repeat with tabIndex from 1 to tabCount
      set candidateTab to tab tabIndex of candidateWindow
      set candidateUrl to ""
      try
        set candidateUrl to URL of candidateTab
      end try
	      if candidateUrl is targetUrl or candidateUrl contains targetNeedle then
	        set active tab index of candidateWindow to (tabIndex as integer)
	        try
	          set minimized of candidateWindow to false
        end try
        set index of candidateWindow to 1
        activate
        return "ok"
      end if
    end repeat
  end repeat
end tell
return "not_found"
"#,
        app_name = applescript_string(app_name),
        target_url = applescript_string(url),
        target_needle = applescript_string(needle),
    )
}

/// Bring the browser window containing this group's tab to the front.
#[cfg(target_os = "macos")]
pub fn focus_existing_group_window(
    browser: Browser,
    url: &str,
) -> Result<FocusExistingResult, String> {
    let Some(name) = app_bundle_name(browser) else {
        return Ok(FocusExistingResult::Unsupported(
            "Cannot focus the system default browser.".into(),
        ));
    };
    if !matches!(browser, Browser::Chrome | Browser::Edge | Browser::Brave) {
        return Ok(FocusExistingResult::Unsupported(format!(
            "Focusing a specific group window is supported for Chrome, Edge, and Brave. Use Open for {}.",
            browser.display_name()
        )));
    }
    let Some(needle) = focus_match_needle(url) else {
        return Ok(FocusExistingResult::Unsupported(
            "Group URL has no focus target.".into(),
        ));
    };
    let output = Command::new("osascript")
        .arg("-e")
        .arg(chromium_focus_script(name, url, &needle))
        .output()
        .map_err(|e| format!("Failed to focus {name}: {e}"))?;
    if !output.status.success() {
        let error = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if error.is_empty() {
            format!("Failed to focus {name}.")
        } else {
            format!("Failed to focus {name}: {error}")
        });
    }
    let result = String::from_utf8_lossy(&output.stdout);
    if result.trim() == "ok" {
        Ok(FocusExistingResult::Focused)
    } else {
        Ok(FocusExistingResult::NotFound)
    }
}

/// Bring the browser window containing this group's tab to the front.
#[cfg(target_os = "macos")]
pub fn focus_group_window(browser: Browser, url: &str) -> Result<(), String> {
    match focus_existing_group_window(browser, url)? {
        FocusExistingResult::Focused => Ok(()),
        FocusExistingResult::NotFound => {
            Err("This group's browser window was not found. Use Open to launch it.".into())
        }
        FocusExistingResult::Unsupported(error) => Err(error),
    }
}

#[cfg(not(target_os = "macos"))]
pub fn focus_existing_group_window(
    _browser: Browser,
    _url: &str,
) -> Result<FocusExistingResult, String> {
    Ok(FocusExistingResult::Unsupported(
        "Focus is only implemented on macOS in this version.".into(),
    ))
}

#[cfg(not(target_os = "macos"))]
pub fn focus_group_window(_browser: Browser, _url: &str) -> Result<(), String> {
    Err("Focus is only implemented on macOS in this version.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn applescript_string_escapes_quotes_and_backslashes() {
        assert_eq!(
            applescript_string(r#"https://example.com/a"b\c"#),
            r#""https://example.com/a\"b\\c""#
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn focus_match_needle_supports_telegram() {
        assert_eq!(
            focus_match_needle("https://web.telegram.org/k/#@baraholka_tbi").as_deref(),
            Some("#@baraholka_tbi")
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn chromium_focus_script_matches_url_or_focus_needle() {
        let script = chromium_focus_script(
            "Google Chrome",
            "https://web.telegram.org/k/#@baraholka_tbi",
            "#@baraholka_tbi",
        );
        assert!(script.contains("candidateUrl is targetUrl"));
        assert!(script.contains("candidateUrl contains targetNeedle"));
        assert!(
            script.contains("if not (exists process \"Google Chrome\") then return \"not_found\"")
        );
        assert!(script.contains("set candidateTab to tab tabIndex of candidateWindow"));
        assert!(script.contains("set active tab index of candidateWindow to (tabIndex as integer)"));
        assert!(script.contains("set index of candidateWindow to 1"));
    }
}
