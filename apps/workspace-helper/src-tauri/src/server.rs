use crate::config::{self, Browser, GroupSource, SlotAssign};
use crate::events;
use crate::source_history::{SourceHistoryIngestBatch, SourceHistoryManager};
use crate::state::SharedState;
use chrono::{DateTime, Utc};
use serde_json::{json, Map, Value};
use std::io::Read;
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tiny_http::{Header, Method, Response, Server};

const MAX_BODY_BYTES: usize = 64 * 1024;

pub struct ServerHandle {
    server: Arc<Server>,
    thread: Option<JoinHandle<()>>,
}

pub struct ServerStart {
    pub handle: ServerHandle,
    pub port: u16,
}

impl ServerHandle {
    pub fn shutdown(mut self) {
        self.server.unblock();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn header(name: &str, value: &str) -> Header {
    Header::from_bytes(name.as_bytes(), value.as_bytes()).expect("static header")
}

fn extension_origin(origin: Option<&str>) -> Option<String> {
    origin
        .filter(|o| o.starts_with("chrome-extension://") || o.starts_with("moz-extension://"))
        .map(|o| o.to_string())
}

fn website_activation_origin(origin: Option<&str>) -> Option<String> {
    let origin = origin?;
    let allowed = origin == "https://grpsignal.com"
        || origin == "https://www.grpsignal.com"
        || origin.starts_with("http://localhost:")
        || origin.starts_with("http://127.0.0.1:")
        || origin.starts_with("https://localhost:")
        || origin.starts_with("https://127.0.0.1:");
    allowed.then(|| origin.to_string())
}

fn cors_origin(origin: Option<&str>, path: &str) -> Option<String> {
    extension_origin(origin).or_else(|| {
        if path == "/local/v1/activation-ticket" {
            website_activation_origin(origin)
        } else {
            None
        }
    })
}

fn is_pairing_endpoint(url: &str) -> bool {
    url == "/local/v1/pair" || url.starts_with("/local/v1/pair/")
}

fn pairing_requires_extension_origin(method: &Method, url: &str, cors: Option<&str>) -> bool {
    method == &Method::Post && url == "/local/v1/pair" && cors.is_none()
}

fn json_response(
    status: u16,
    body: Value,
    cors: Option<&str>,
) -> Response<std::io::Cursor<Vec<u8>>> {
    let mut response = Response::from_string(body.to_string())
        .with_status_code(status)
        .with_header(header("Content-Type", "application/json"));
    if let Some(origin) = cors {
        response = response
            .with_header(header("Access-Control-Allow-Origin", origin))
            .with_header(header("Access-Control-Allow-Private-Network", "true"));
    }
    response
}

fn sanitize_diagnostics_key(key: &str) -> Option<String> {
    let key = key.trim();
    if key.is_empty() || key.len() > 80 {
        return None;
    }
    let lower = key.to_ascii_lowercase();
    let forbidden = [
        "url",
        "href",
        "text",
        "token",
        "apikey",
        "api_key",
        "secret",
        "payload",
        "raw",
        "screenshot",
        "groupname",
        "group_name",
        "groupurl",
        "group_url",
        "provider",
    ];
    if forbidden.iter().any(|item| lower.contains(item)) {
        return None;
    }
    Some(key.to_string())
}

fn sanitize_diagnostics_string(value: &str) -> Value {
    let text = value.trim();
    let lower = text.to_ascii_lowercase();
    if lower.contains("http://")
        || lower.contains("https://")
        || lower.contains("facebook.com")
        || lower.contains("fbid")
        || lower.contains("bearer ")
    {
        return Value::String("redacted".into());
    }
    Value::String(text.chars().take(180).collect())
}

fn sanitize_diagnostics_value(value: &Value, depth: usize) -> Value {
    if depth > 5 {
        return Value::Null;
    }
    match value {
        Value::Null => Value::Null,
        Value::Bool(_) | Value::Number(_) => value.clone(),
        Value::String(text) => sanitize_diagnostics_string(text),
        Value::Array(items) => Value::Array(
            items
                .iter()
                .take(20)
                .map(|item| sanitize_diagnostics_value(item, depth + 1))
                .filter(|item| !item.is_null())
                .collect(),
        ),
        Value::Object(object) => {
            let mut output = Map::new();
            for (key, raw) in object.iter().take(80) {
                let Some(key) = sanitize_diagnostics_key(key) else {
                    continue;
                };
                let value = sanitize_diagnostics_value(raw, depth + 1);
                if !value.is_null() {
                    output.insert(key, value);
                }
            }
            Value::Object(output)
        }
    }
}

fn sanitize_reader_health_number(value: &Value) -> Option<Value> {
    if let Some(number) = value.as_u64() {
        return Some(json!(number));
    }
    if let Some(number) = value.as_i64().filter(|number| *number >= 0) {
        return Some(json!(number));
    }
    if let Some(number) = value
        .as_f64()
        .filter(|number| number.is_finite() && *number >= 0.0)
    {
        return Some(json!(number));
    }
    value
        .as_str()
        .and_then(|text| text.trim().parse::<u64>().ok())
        .map(|number| json!(number))
}

fn sanitize_reader_health_string(value: &Value) -> Option<Value> {
    value.as_str().map(sanitize_diagnostics_string)
}

fn sanitize_reader_health_selector_summary(value: &Value) -> Value {
    let Some(items) = value.as_array() else {
        return Value::Null;
    };
    let entries = items
        .iter()
        .take(10)
        .filter_map(|item| {
            let object = item.as_object()?;
            let mut output = Map::new();
            if let Some(selector) = object
                .get("selector")
                .and_then(sanitize_reader_health_string)
            {
                output.insert("selector".into(), selector);
            }
            if let Some(count) = object.get("count").and_then(sanitize_reader_health_number) {
                output.insert("count".into(), count);
            }
            if output.is_empty() {
                None
            } else {
                Some(Value::Object(output))
            }
        })
        .collect::<Vec<_>>();
    if entries.is_empty() {
        Value::Null
    } else {
        Value::Array(entries)
    }
}

fn sanitize_reader_health_dom_fingerprint(value: &Value) -> Value {
    let Some(items) = value.as_array() else {
        return Value::Null;
    };
    let entries = items
        .iter()
        .take(5)
        .filter_map(|item| {
            let object = item.as_object()?;
            let mut output = Map::new();
            for key in ["tag", "classHash", "midHash"] {
                if let Some(value) = object.get(key).and_then(sanitize_reader_health_string) {
                    output.insert(key.into(), value);
                }
            }
            for key in ["childCount", "textLength"] {
                if let Some(value) = object.get(key).and_then(sanitize_reader_health_number) {
                    output.insert(key.into(), value);
                }
            }
            for key in ["hasCleanTextNode", "hasMedia"] {
                if let Some(value) = object.get(key).and_then(Value::as_bool) {
                    output.insert(key.into(), Value::Bool(value));
                }
            }
            if output.is_empty() {
                None
            } else {
                Some(Value::Object(output))
            }
        })
        .collect::<Vec<_>>();
    if entries.is_empty() {
        Value::Null
    } else {
        Value::Array(entries)
    }
}

fn sanitize_reader_health(value: &Value) -> Value {
    let Some(object) = value.as_object() else {
        return Value::Null;
    };
    let mut output = Map::new();
    for (key, raw) in object {
        let sanitized = match key.as_str() {
            "sourceKind"
            | "readerStrategy"
            | "readerState"
            | "lastDomMutationAt"
            | "lastReadableMessageAt"
            | "extractorFailureReason"
            | "telegramWebVariant"
            | "extensionVersion"
            | "observedAt" => sanitize_reader_health_string(raw).unwrap_or(Value::Null),
            "readerHealthy" | "connected" | "sameAsLive" => {
                raw.as_bool().map(Value::Bool).unwrap_or(Value::Null)
            }
            "lastReadableTextLength"
            | "messageContainerCount"
            | "readableMessageCount"
            | "messagesSeenCount"
            | "matchesSeenCount"
            | "matchesSentCount"
            | "zeroReadableStreak"
            | "extractionFailureCount" => sanitize_reader_health_number(raw).unwrap_or(Value::Null),
            "selectorSummary" => sanitize_reader_health_selector_summary(raw),
            "domFingerprint" => sanitize_reader_health_dom_fingerprint(raw),
            _ => Value::Null,
        };
        if !sanitized.is_null() {
            output.insert(key.clone(), sanitized);
        }
    }
    if output.is_empty() {
        Value::Null
    } else {
        Value::Object(output)
    }
}

fn reader_health_from_payload(payload: &Value) -> Option<&Value> {
    payload
        .get("readerHealth")
        .or_else(|| payload.get("reader_health"))
        .or_else(|| {
            payload.get("diagnostics").and_then(|diagnostics| {
                diagnostics
                    .get("readerHealth")
                    .or_else(|| diagnostics.get("reader_health"))
            })
        })
}

fn source_diagnostics_from_payload(payload: &Value) -> Value {
    let mut output = Map::new();
    if let Some(session_id) = payload
        .get("diagnosticsSessionId")
        .or_else(|| payload.get("diagnostics_session_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        output.insert(
            "diagnosticsSessionId".into(),
            sanitize_diagnostics_string(session_id),
        );
    }
    if let Some(summary) = payload
        .get("diagnosticsSummary")
        .or_else(|| payload.get("diagnostics_summary"))
    {
        let value = sanitize_diagnostics_value(summary, 0);
        if !value.is_null() {
            output.insert("diagnosticsSummary".into(), value);
        }
    }
    if let Some(events) = payload
        .get("recentEvents")
        .or_else(|| payload.get("recent_events"))
    {
        let value = sanitize_diagnostics_value(events, 0);
        if !value.is_null() {
            output.insert("recentEvents".into(), value);
        }
    }
    if let Some(reader_health) = reader_health_from_payload(payload) {
        let value = sanitize_reader_health(reader_health);
        if !value.is_null() {
            output.insert("readerHealth".into(), value);
        }
    }
    if output.is_empty() {
        Value::Null
    } else {
        Value::Object(output)
    }
}

fn path_only(url: &str) -> &str {
    url.split('?').next().unwrap_or(url)
}

fn query_value(url: &str, key: &str) -> Option<String> {
    let query = url.split_once('?')?.1;
    query.split('&').find_map(|part| {
        let (name, value) = part.split_once('=').unwrap_or((part, ""));
        if name == key {
            Some(value.replace("%23", "#").replace("%40", "@"))
        } else {
            None
        }
    })
}

fn read_limited_body(request: &mut tiny_http::Request) -> Result<String, ()> {
    let mut body = String::new();
    let read = request
        .as_reader()
        .take(MAX_BODY_BYTES as u64 + 1)
        .read_to_string(&mut body);
    if read.is_err() || body.len() > MAX_BODY_BYTES {
        Err(())
    } else {
        Ok(body)
    }
}

fn ticket_from_activation_url(value: &str) -> Option<String> {
    let after_scheme = value
        .trim()
        .strip_prefix("grpsignal://activate")
        .or_else(|| value.trim().strip_prefix("grpsignal:activate"))?;
    let query = after_scheme.split_once('?')?.1;
    query.split('&').find_map(|part| {
        let (name, raw_value) = part.split_once('=').unwrap_or((part, ""));
        if name == "ticket" {
            Some(
                raw_value
                    .replace("%5F", "_")
                    .replace("%5f", "_")
                    .replace("%2D", "-")
                    .replace("%2d", "-"),
            )
        } else {
            None
        }
    })
}

fn ticket_from_activation_payload(payload: &Value) -> Option<String> {
    for key in ["ticket", "activationTicket"] {
        if let Some(ticket) = payload.get(key).and_then(Value::as_str) {
            if crate::deep_link::activation_url_from_ticket(ticket).is_some() {
                return Some(ticket.trim().to_string());
            }
        }
    }
    for key in ["activationUrl", "url"] {
        if let Some(ticket) = payload
            .get(key)
            .and_then(Value::as_str)
            .and_then(ticket_from_activation_url)
        {
            if crate::deep_link::activation_url_from_ticket(&ticket).is_some() {
                return Some(ticket);
            }
        }
    }
    None
}

fn parse_browser_name(value: &str) -> Option<Browser> {
    serde_json::from_value::<Browser>(Value::String(value.trim().to_ascii_lowercase())).ok()
}

fn browser_from_query(url: &str) -> Option<Browser> {
    query_value(url, "browser").and_then(|browser| parse_browser_name(&browser))
}

fn browser_from_text(value: &str) -> Option<Browser> {
    let value = value.to_ascii_lowercase();
    if value.contains("microsoft edge") || value.contains("edg/") {
        return Some(Browser::Edge);
    }
    if value.contains("firefox") {
        return Some(Browser::Firefox);
    }
    if value.contains("chrome") || value.contains("chromium") {
        return Some(Browser::Chrome);
    }
    None
}

fn browser_from_payload(payload: &Value) -> Option<Browser> {
    payload
        .get("browser")
        .and_then(Value::as_str)
        .and_then(parse_browser_name)
        .or_else(|| {
            payload
                .get("browserBrands")
                .and_then(Value::as_array)
                .and_then(|brands| {
                    let text = brands
                        .iter()
                        .filter_map(|brand| {
                            brand.as_str().map(str::to_string).or_else(|| {
                                brand
                                    .get("brand")
                                    .and_then(Value::as_str)
                                    .map(str::to_string)
                            })
                        })
                        .collect::<Vec<_>>()
                        .join(" ");
                    browser_from_text(&text)
                })
        })
        .or_else(|| {
            payload
                .get("browserUserAgent")
                .and_then(Value::as_str)
                .and_then(browser_from_text)
        })
}

fn handle_pairing(
    app: &AppHandle,
    shared: &SharedState,
    request: &mut tiny_http::Request,
    method: &Method,
    url: &str,
    cors: Option<&str>,
) -> Response<std::io::Cursor<Vec<u8>>> {
    match (method.clone(), url) {
        (Method::Post, "/local/v1/pair") => {
            let mut body = String::new();
            let _ = request.as_reader().take(4096).read_to_string(&mut body);
            let name = serde_json::from_str::<Value>(&body)
                .ok()
                .and_then(|v| v.get("name").and_then(Value::as_str).map(|s| s.to_string()))
                .unwrap_or_default();
            let id = shared
                .0
                .lock()
                .ok()
                .map(|mut state| state.start_pairing(&name, cors.unwrap_or("")));
            match id {
                Some(id) => {
                    events::emit_runtime_status(app, shared);
                    json_response(
                        200,
                        json!({"ok": true, "pairingId": id, "status": "pending"}),
                        cors,
                    )
                }
                None => json_response(500, json!({"error": "state unavailable"}), cors),
            }
        }
        (Method::Get, path) if path.starts_with("/local/v1/pair/") => {
            let id = &path["/local/v1/pair/".len()..];
            let poll = shared.0.lock().ok().map(|mut state| state.poll_pairing(id));
            match poll {
                Some(crate::state::PairingPoll::Pending) => {
                    json_response(200, json!({"status": "pending"}), cors)
                }
                Some(crate::state::PairingPoll::Approved(token)) => {
                    events::emit_runtime_status(app, shared);
                    json_response(200, json!({"status": "approved", "token": token}), cors)
                }
                Some(crate::state::PairingPoll::Gone) => {
                    json_response(404, json!({"status": "gone"}), cors)
                }
                None => json_response(500, json!({"error": "state unavailable"}), cors),
            }
        }
        _ => json_response(404, json!({"error": "not found"}), cors),
    }
}

fn handle_source_status(
    app: &AppHandle,
    shared: &SharedState,
    source_history: &SourceHistoryManager,
    body: &str,
    auto_add: bool,
    cors: Option<&str>,
) -> Response<std::io::Cursor<Vec<u8>>> {
    let payload = match serde_json::from_str::<Value>(body) {
        Ok(payload) => payload,
        Err(_) => return json_response(400, json!({"error": "invalid json"}), cors),
    };
    let slot = payload.get("slot").and_then(Value::as_u64).map(|s| s as u8);
    let group_url = payload
        .get("groupUrl")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let group_name = payload
        .get("groupName")
        .and_then(Value::as_str)
        .map(|s| s.to_string());
    let source = payload
        .get("source")
        .and_then(Value::as_str)
        .unwrap_or("telegram")
        .to_string();
    let Some(source_kind) = GroupSource::from_source_text(&source) else {
        return json_response(400, json!({"error": "unknown source"}), cors);
    };
    if !source_kind.is_public_active() {
        return json_response(
            200,
            json!({"ok": true, "unsupportedSource": true, "matchedSlot": null, "commands": []}),
            cors,
        );
    }
    let browser = browser_from_payload(&payload);
    let extension_instance_id = payload
        .get("extensionInstanceId")
        .or_else(|| payload.get("extension_instance_id"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let browser_label = payload
        .get("browserLabel")
        .or_else(|| payload.get("browser_label"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let browser_user_agent = payload
        .get("browserUserAgent")
        .and_then(Value::as_str)
        .map(str::to_string);
    let tab_id = payload
        .get("tabId")
        .or_else(|| payload.get("tab_id"))
        .and_then(Value::as_u64);
    let window_id = payload
        .get("windowId")
        .or_else(|| payload.get("window_id"))
        .and_then(Value::as_u64);
    let allow_removed_target = allow_removed_target_from_payload(&payload);
    let status = payload
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("active")
        .to_string();
    let message = payload
        .get("message")
        .and_then(Value::as_str)
        .map(|s| s.to_string());
    let string_list = |key: &str| -> Vec<String> {
        payload
            .get(key)
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .map(|s| s.to_string())
                    .collect()
            })
            .unwrap_or_default()
    };
    let detail = {
        let keywords = string_list("keywords");
        let negative_keywords = string_list("negativeKeywords");
        let match_mode = payload
            .get("matchMode")
            .or_else(|| payload.get("match_mode"))
            .and_then(Value::as_str)
            .unwrap_or("any")
            .to_string();
        let price_text = |camel: &str, snake: &str| -> String {
            payload
                .get(camel)
                .or_else(|| payload.get(snake))
                .and_then(|value| {
                    value
                        .as_str()
                        .map(str::to_string)
                        .or_else(|| value.as_u64().map(|number| number.to_string()))
                })
                .unwrap_or_default()
        };
        let lookback_ms = payload
            .get("lookbackMs")
            .or_else(|| payload.get("lookback_ms"))
            .and_then(|value| value.as_u64().or_else(|| value.as_str()?.parse().ok()));
        let signal_bot = payload.get("signalBot").cloned().unwrap_or(Value::Null);
        let metrics = payload.get("metrics").cloned().unwrap_or(Value::Null);
        let diagnostics = source_diagnostics_from_payload(&payload);
        let recent_matches = payload.get("recentMatches").cloned().unwrap_or(Value::Null);
        if keywords.is_empty()
            && negative_keywords.is_empty()
            && match_mode == "any"
            && price_text("priceMin", "price_min").is_empty()
            && price_text("priceMax", "price_max").is_empty()
            && lookback_ms.is_none()
            && signal_bot.is_null()
            && metrics.is_null()
            && diagnostics.is_null()
            && recent_matches.is_null()
        {
            None
        } else {
            Some(crate::state::SourceDetail {
                keywords,
                negative_keywords,
                match_mode,
                price_min: price_text("priceMin", "price_min"),
                price_max: price_text("priceMax", "price_max"),
                lookback_ms,
                signal_bot,
                metrics,
                diagnostics,
                recent_matches,
            })
        }
    };
    let detail_for_history = detail.clone();

    // Empty groupUrl = a "hello" ping: the extension checking in purely to
    // collect queued commands. Nothing is recorded.
    let hello = group_url.is_empty();
    let helper_access = helper_access_status(shared);
    if !helper_access_active(&helper_access) {
        return json_response(
            200,
            json!({
                "ok": true,
                "matchedSlot": null,
                "commands": [],
                "licenseRequired": true,
                "appLicenseRequired": true,
                "helperAccess": helper_access
            }),
            cors,
        );
    }
    let (
        matched,
        commands,
        config_changed,
        save_error,
        source_history_batch,
        candidate_review_candidates,
    ) = shared
        .0
        .lock()
        .ok()
        .map(|mut state| {
            let mut config_changed = false;
            let mut candidate_review_candidates = Vec::new();
            state.record_extension_instance(
                &source,
                extension_instance_id.as_deref(),
                browser,
                browser_label.clone(),
                browser_user_agent.clone(),
                payload.get("signalBot").cloned().unwrap_or(Value::Null),
                payload.get("billing").cloned().unwrap_or(Value::Null),
                payload
                    .get("deliverySettings")
                    .or_else(|| payload.get("delivery_settings"))
                    .cloned()
                    .unwrap_or(Value::Null),
                payload.get("relay").cloned().unwrap_or(Value::Null),
                payload
                    .get("telegramConnection")
                    .or_else(|| payload.get("telegram_connection"))
                    .cloned()
                    .unwrap_or(Value::Null),
            );
            let matched = if hello {
                None
            } else if auto_add {
                let outcome = state.record_source_status_with_scope(
                    slot,
                    &group_url,
                    group_name,
                    browser,
                    allow_removed_target,
                    source.clone(),
                    status,
                    message,
                    detail,
                    tab_id,
                    window_id,
                );
                config_changed = outcome.config_changed;
                candidate_review_candidates = outcome.candidate_review_candidates;
                outcome.matched_slot
            } else {
                state.record_heartbeat_with_scope(
                    slot,
                    &group_url,
                    group_name,
                    source.clone(),
                    status,
                    message,
                    detail,
                    tab_id,
                    window_id,
                )
            };
            if let Some(slot) = matched {
                state.remember_slot_instance(slot, extension_instance_id.as_deref());
            }
            let source_history_batch = source_history_batch_for_matched_detail(
                &source,
                &group_url,
                matched,
                &state.config.slots,
                detail_for_history.as_ref(),
                hello,
            );
            let save_error = if config_changed {
                crate::config::save(&state.config_path, &state.config).err()
            } else {
                None
            };
            let commands = state.claim_commands_for_route(
                &source,
                extension_instance_id.as_deref(),
                browser,
                10,
            );
            (
                matched,
                commands,
                config_changed,
                save_error,
                source_history_batch,
                candidate_review_candidates,
            )
        })
        .unwrap_or((
            None,
            Vec::new(),
            false,
            Some("state unavailable".into()),
            None,
            Vec::new(),
        ));

    let queued_candidate_reviews = if candidate_review_candidates.is_empty() {
        0
    } else {
        shared
            .0
            .lock()
            .ok()
            .map(|mut state| state.submit_candidate_review_queue_items(candidate_review_candidates))
            .unwrap_or(0)
    };

    if let Some(batch) = source_history_batch {
        let _ = source_history.submit_ingest(batch);
    }

    if let Some(error) = save_error {
        return json_response(500, json!({"error": error}), cors);
    }
    if config_changed {
        events::emit_config_changed(app, shared);
    }
    if !hello || !commands.is_empty() || config_changed || queued_candidate_reviews > 0 {
        events::emit_runtime_status(app, shared);
    }
    json_response(
        200,
        json!({
            "ok": true,
            "matchedSlot": matched,
            "commands": commands,
            "licenseRequired": false,
            "appLicenseRequired": false,
            "helperAccess": helper_access
        }),
        cors,
    )
}

fn allow_removed_target_from_payload(payload: &Value) -> bool {
    let force_add = payload
        .get("forceAdd")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let helper_reconnect = payload
        .get("helperReconnect")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    force_add && !helper_reconnect
}

fn source_history_batch_for_matched_detail(
    source: &str,
    group_url: &str,
    matched: Option<u8>,
    slots: &[SlotAssign],
    detail: Option<&crate::state::SourceDetail>,
    hello: bool,
) -> Option<SourceHistoryIngestBatch> {
    if hello {
        return None;
    }
    let matched_slot = matched?;
    let detail = detail?;
    let raw_group_id = slots
        .iter()
        .find(|assign| assign.slot == matched_slot)
        .map(|assign| assign.group_id.as_str())
        .unwrap_or(group_url);
    SourceHistoryIngestBatch::from_recent_matches(
        source,
        raw_group_id,
        Some(matched_slot),
        &detail.recent_matches,
    )
}

fn handle_command_poll(
    app: &AppHandle,
    shared: &SharedState,
    url: &str,
    cors: Option<&str>,
) -> Response<std::io::Cursor<Vec<u8>>> {
    let source = query_value(url, "source").unwrap_or_else(|| "telegram".into());
    let Some(source_kind) = GroupSource::from_source_text(&source) else {
        return json_response(400, json!({"error": "unknown source"}), cors);
    };
    if !source_kind.is_public_active() {
        return json_response(200, json!({"ok": true, "commands": []}), cors);
    }
    let helper_access = helper_access_status(shared);
    if !helper_access_active(&helper_access) {
        return json_response(
            200,
            json!({
                "ok": true,
                "commands": [],
                "licenseRequired": true,
                "appLicenseRequired": true,
                "helperAccess": helper_access
            }),
            cors,
        );
    }
    let instance_id =
        query_value(url, "instanceId").or_else(|| query_value(url, "extensionInstanceId"));
    let browser = browser_from_query(url);
    let wait_ms = query_value(url, "waitMs")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(25_000)
        .min(25_000);
    let started = Instant::now();
    let deadline = Duration::from_millis(wait_ms);
    loop {
        let commands = shared
            .0
            .lock()
            .ok()
            .map(|mut state| {
                state.claim_commands_for_route(&source, instance_id.as_deref(), browser, 10)
            })
            .unwrap_or_default();
        if !commands.is_empty() {
            events::emit_runtime_status(app, shared);
            return json_response(200, json!({"ok": true, "commands": commands}), cors);
        }
        if started.elapsed() >= deadline {
            return json_response(200, json!({"ok": true, "commands": []}), cors);
        }
        thread::sleep(Duration::from_millis(250));
    }
}

fn handle_command_result(
    app: &AppHandle,
    shared: &SharedState,
    body: &str,
    cors: Option<&str>,
) -> Response<std::io::Cursor<Vec<u8>>> {
    let payload = match serde_json::from_str::<Value>(body) {
        Ok(payload) => payload,
        Err(_) => return json_response(400, json!({"error": "invalid json"}), cors),
    };
    let source = payload
        .get("source")
        .and_then(Value::as_str)
        .unwrap_or("telegram");
    let Some(source_kind) = GroupSource::from_source_text(source) else {
        return json_response(400, json!({"error": "unknown source"}), cors);
    };
    if !source_kind.is_public_active() {
        return json_response(200, json!({"ok": true, "unsupportedSource": true}), cors);
    }
    let id = payload
        .get("id")
        .or_else(|| payload.get("commandId"))
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let status = payload
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    if id.is_empty() || status.is_empty() {
        return json_response(400, json!({"error": "id and status are required"}), cors);
    }
    let target = payload
        .get("target")
        .and_then(Value::as_str)
        .map(str::to_string);
    let extension_instance_id = payload
        .get("extensionInstanceId")
        .or_else(|| payload.get("extension_instance_id"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let browser = browser_from_payload(&payload);
    let message = payload
        .get("message")
        .and_then(Value::as_str)
        .map(|s| s.chars().take(240).collect::<String>());
    let matched = shared
        .0
        .lock()
        .ok()
        .map(|mut state| {
            state.record_command_result_for_source(
                source,
                &id,
                target.as_deref(),
                &status,
                message,
                extension_instance_id.as_deref(),
                browser,
            )
        })
        .unwrap_or(false);
    if matched {
        events::emit_runtime_status(app, shared);
    }
    json_response(200, json!({"ok": true, "matched": matched}), cors)
}

fn handle_license_status(
    shared: &SharedState,
    cors: Option<&str>,
) -> Response<std::io::Cursor<Vec<u8>>> {
    let license = shared
        .0
        .lock()
        .ok()
        .and_then(|state| state.config.license.clone());
    let Some(license) = license else {
        return json_response(
            200,
            json!({
                "ok": true,
                "configured": false,
                "active": false,
                "entitlement": {
                    "active": false,
                    "state": "not_activated",
                    "accessPath": "free"
                },
                "license": null,
                "signedEntitlement": null
            }),
            cors,
        );
    };
    let signed_entitlement = license.signed_entitlement.clone();
    let mut entitlement = signed_entitlement
        .get("payload")
        .cloned()
        .unwrap_or(Value::Null);
    let active = entitlement_is_currently_active(&entitlement);
    if let Value::Object(entitlement_object) = &mut entitlement {
        entitlement_object.insert("active".into(), Value::Bool(active));
        if !active {
            entitlement_object.insert("status".into(), Value::String("license_inactive".into()));
        }
    }
    json_response(
        200,
        json!({
            "ok": true,
            "configured": true,
            "active": active,
            "entitlement": entitlement,
            "license": license,
            "signedEntitlement": signed_entitlement
        }),
        cors,
    )
}

fn handle_activation_ticket(
    app: &AppHandle,
    body: &str,
    cors: Option<&str>,
) -> Response<std::io::Cursor<Vec<u8>>> {
    let payload: Value = match serde_json::from_str(body) {
        Ok(value) => value,
        Err(_) => return json_response(400, json!({"ok": false, "error": "invalid json"}), cors),
    };
    let Some(ticket) = ticket_from_activation_payload(&payload) else {
        return json_response(
            400,
            json!({"ok": false, "error": "activation ticket is missing or invalid"}),
            cors,
        );
    };
    let Some(url) = crate::deep_link::activation_url_from_ticket(&ticket) else {
        return json_response(
            400,
            json!({"ok": false, "error": "activation ticket is missing or invalid"}),
            cors,
        );
    };
    let urls = vec![url];
    crate::deep_link::push_pending(&urls);
    let _ = app.emit("grpsignal-deep-link", urls);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    json_response(200, json!({"ok": true, "queued": true}), cors)
}

fn helper_access_status(shared: &SharedState) -> Value {
    let license = shared
        .0
        .lock()
        .ok()
        .and_then(|state| state.config.license.clone());
    helper_access_status_from_license(license.as_ref())
}

fn helper_access_status_from_license(license: Option<&config::LicenseConfig>) -> Value {
    let Some(license) = license else {
        return json!({
            "active": false,
            "monitoringAllowed": false,
            "state": "not_activated",
            "accessPath": "free",
            "reason": "missing_entitlement",
            "message": "Open grpsignal account to activate your free pilot or license."
        });
    };

    let entitlement = license
        .signed_entitlement
        .get("payload")
        .cloned()
        .unwrap_or(Value::Null);
    let active = entitlement_is_currently_active(&entitlement);
    let state = entitlement
        .get("state")
        .and_then(Value::as_str)
        .unwrap_or(license.state.as_str());
    let access_path = entitlement
        .get("accessPath")
        .and_then(Value::as_str)
        .unwrap_or(license.access_path.as_str());
    let pilot_ends_at = entitlement
        .get("pilotEndsAt")
        .and_then(Value::as_str)
        .or_else(|| entitlement.get("expiresAt").and_then(Value::as_str))
        .or(license.pilot_ends_at.as_deref());
    let offline_until = entitlement
        .get("offlineUntil")
        .and_then(Value::as_str)
        .or(license.offline_until.as_deref());
    let display_state = if active && state == "free_sandbox" && pilot_is_expiring(pilot_ends_at) {
        "free_sandbox_expiring"
    } else {
        state
    };
    let reason = if active {
        "none"
    } else if matches!(state, "free_sandbox" | "upgrade_required") {
        "pilot_expired"
    } else if state == "pending_payment" {
        "pending_payment"
    } else if matches!(state, "locked" | "revoked") {
        "locked"
    } else if state == "canceled" {
        "canceled"
    } else {
        "entitlement_inactive"
    };
    let message = if active {
        if display_state == "free_sandbox_expiring" {
            "Your free pilot ends soon. Upgrade anytime to keep monitoring."
        } else if state == "free_sandbox" {
            "Free pilot active."
        } else {
            "grpsignal access active."
        }
    } else if reason == "pilot_expired" {
        "Free pilot ended. Monitoring is paused. Your saved local reports remain available."
    } else {
        "grpsignal access is required for monitoring. Open your account to activate or upgrade."
    };

    json!({
        "active": active,
        "monitoringAllowed": active,
        "state": display_state,
        "accessPath": access_path,
        "reason": reason,
        "message": message,
        "pilotEndsAt": pilot_ends_at,
        "offlineUntil": offline_until,
        "capabilities": {
            "telegram_monitoring": active,
            "reports": true,
            "exports": true,
            "ai_review": entitlement
                .pointer("/limits/ai_review")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            "local_ai_connection": entitlement
                .pointer("/limits/local_ai_connection")
                .and_then(Value::as_bool)
                .unwrap_or(active),
            "signal_bot": entitlement
                .pointer("/limits/signal_bot")
                .and_then(Value::as_bool)
                .unwrap_or(active),
            "max_devices": entitlement
                .get("maxDevices")
                .and_then(Value::as_u64)
                .unwrap_or(2),
            "max_sources": entitlement
                .pointer("/limits/max_sources")
                .or_else(|| entitlement.pointer("/limits/sources"))
                .and_then(Value::as_u64)
                .unwrap_or(1),
            "max_matches": entitlement
                .pointer("/limits/max_matches")
                .and_then(Value::as_u64)
                .unwrap_or(0)
        }
    })
}

fn helper_access_active(helper_access: &Value) -> bool {
    helper_access
        .get("monitoringAllowed")
        .and_then(Value::as_bool)
        == Some(true)
}

fn pilot_is_expiring(pilot_ends_at: Option<&str>) -> bool {
    let Some(pilot_ends_at) = pilot_ends_at else {
        return false;
    };
    DateTime::parse_from_rfc3339(pilot_ends_at)
        .map(|expires| {
            let remaining = expires.with_timezone(&Utc) - Utc::now();
            remaining.num_seconds() > 0 && remaining.num_days() <= 7
        })
        .unwrap_or(false)
}

fn entitlement_is_currently_active(entitlement: &Value) -> bool {
    if entitlement.get("active").and_then(Value::as_bool) != Some(true) {
        return false;
    }
    entitlement_offline_window_is_current(entitlement)
}

fn entitlement_offline_window_is_current(entitlement: &Value) -> bool {
    let Some(offline_until) = entitlement.get("offlineUntil").and_then(Value::as_str) else {
        return false;
    };
    DateTime::parse_from_rfc3339(offline_until)
        .map(|expires| expires.with_timezone(&Utc) > Utc::now())
        .unwrap_or(false)
}

fn handle_request(
    app: AppHandle,
    shared: SharedState,
    source_history: SourceHistoryManager,
    mut request: tiny_http::Request,
) {
    let origin = request
        .headers()
        .iter()
        .find(|h| h.field.equiv("Origin"))
        .map(|h| h.value.as_str().to_string());
    let url = request.url().to_string();
    let path = path_only(&url).to_string();
    let method = request.method().clone();
    let cors = cors_origin(origin.as_deref(), &path);

    if *request.method() == Method::Options {
        let mut response = Response::empty(204);
        if let Some(origin) = &cors {
            response = response
                .with_header(header("Access-Control-Allow-Origin", origin))
                .with_header(header(
                    "Access-Control-Allow-Headers",
                    "Content-Type, X-GroupSignal-Token, Authorization",
                ))
                .with_header(header("Access-Control-Allow-Methods", "GET, POST, OPTIONS"))
                .with_header(header("Access-Control-Allow-Private-Network", "true"));
        }
        let _ = request.respond(response);
        return;
    }

    if path == "/local/v1/activation-ticket" {
        if website_activation_origin(origin.as_deref()).is_none() {
            let _ = request.respond(json_response(
                403,
                json!({"ok": false, "error": "activation handoff requires grpsignal origin"}),
                None,
            ));
            return;
        }
        let response = match method {
            Method::Post => match read_limited_body(&mut request) {
                Ok(body) => handle_activation_ticket(&app, &body, cors.as_deref()),
                Err(_) => json_response(
                    400,
                    json!({"ok": false, "error": "body too large or unreadable"}),
                    cors.as_deref(),
                ),
            },
            _ => json_response(
                404,
                json!({"ok": false, "error": "not found"}),
                cors.as_deref(),
            ),
        };
        let _ = request.respond(response);
        return;
    }

    let expected = shared
        .0
        .lock()
        .map(|s| s.config.pairing_token.clone())
        .unwrap_or_default();
    let provided = request
        .headers()
        .iter()
        .find(|h| h.field.equiv("X-GroupSignal-Token"))
        .map(|h| h.value.as_str().to_string())
        .or_else(|| {
            request
                .headers()
                .iter()
                .find(|h| h.field.equiv("Authorization"))
                .and_then(|h| h.value.as_str().strip_prefix("Bearer "))
                .map(|t| t.to_string())
        });

    // Pairing endpoints are the one tokenless surface. Starting a handshake
    // (POST) requires a genuine extension Origin — web pages cannot fake it.
    // Polling (GET) is gated by the unguessable pairing id instead: extension
    // GETs may legally omit Origin. Nothing is released without Allow, and the
    // token is handed out exactly once.
    if is_pairing_endpoint(&path) {
        // TODO(remove after live confirmation): legacy broken gate kept here on
        // purpose for review before deletion.
        //
        // Old behavior:
        // if url.starts_with("/local/v1/pair") && cors.is_none() {
        //     reject with 403
        // }
        //
        // That rejected Chrome extension GET polls because those requests may
        // omit Origin. The new gate below requires Origin only for the initial
        // POST knock; the pairing id gates polls.
        if pairing_requires_extension_origin(&method, &path, cors.as_deref()) {
            let _ = request.respond(json_response(
                403,
                json!({"error": "pairing requires a browser extension origin"}),
                None,
            ));
            return;
        }
        let response = handle_pairing(&app, &shared, &mut request, &method, &path, cors.as_deref());
        let _ = request.respond(response);
        return;
    }

    if expected.is_empty() || provided.as_deref() != Some(expected.as_str()) {
        let _ = request.respond(json_response(
            401,
            json!({"error": "unauthorized"}),
            cors.as_deref(),
        ));
        return;
    }

    let response = match (method, path.as_str()) {
        (Method::Get, "/local/v1/health") => {
            let port = shared
                .0
                .lock()
                .map(|s| s.runtime.api_server.port)
                .unwrap_or(0);
            json_response(
                200,
                json!({"ok": true, "app": "workspace-helper", "version": "0.1.0", "port": port}),
                cors.as_deref(),
            )
        }
        (Method::Get, "/local/v1/commands") => {
            handle_command_poll(&app, &shared, &url, cors.as_deref())
        }
        (Method::Get, "/local/v1/license/status") | (Method::Post, "/local/v1/license/status") => {
            handle_license_status(&shared, cors.as_deref())
        }
        (Method::Post, "/local/v1/command-results") => match read_limited_body(&mut request) {
            Ok(body) => handle_command_result(&app, &shared, &body, cors.as_deref()),
            Err(_) => json_response(
                400,
                json!({"error": "body too large or unreadable"}),
                cors.as_deref(),
            ),
        },
        (Method::Post, "/local/v1/source-status")
        | (Method::Post, "/local/v1/window-heartbeat") => match read_limited_body(&mut request) {
            Ok(body) => {
                let auto_add = path == "/local/v1/source-status";
                handle_source_status(
                    &app,
                    &shared,
                    &source_history,
                    &body,
                    auto_add,
                    cors.as_deref(),
                )
            }
            Err(_) => json_response(
                400,
                json!({"error": "body too large or unreadable"}),
                cors.as_deref(),
            ),
        },
        _ => json_response(404, json!({"error": "not found"}), cors.as_deref()),
    };
    let _ = request.respond(response);
}

/// Start the localhost-only API. Binds 127.0.0.1 exclusively — never a
/// public interface. Extension control requests carry the pairing token. The
/// website activation handoff is tokenless, but origin-limited and accepts only
/// short-lived ticket-shaped values.
pub fn start(
    app: AppHandle,
    shared: SharedState,
    source_history: SourceHistoryManager,
    port: u16,
) -> Result<ServerHandle, String> {
    let server = Server::http(("127.0.0.1", port)).map_err(|e| {
        let detail = e.to_string();
        format_bind_error(port, &detail)
    })?;
    let server = Arc::new(server);
    let loop_server = Arc::clone(&server);

    let thread = thread::spawn(move || {
        for request in loop_server.incoming_requests() {
            let app = app.clone();
            let shared = shared.clone();
            let source_history = source_history.clone();
            thread::spawn(move || handle_request(app, shared, source_history, request));
        }
    });

    Ok(ServerHandle {
        server,
        thread: Some(thread),
    })
}

pub fn start_with_fallback(
    app: AppHandle,
    shared: SharedState,
    source_history: SourceHistoryManager,
    preferred_port: u16,
) -> Result<ServerStart, String> {
    let ports = config::api_port_candidates(preferred_port);
    let mut errors = Vec::new();
    for port in ports.iter().copied() {
        match start(app.clone(), shared.clone(), source_history.clone(), port) {
            Ok(handle) => return Ok(ServerStart { handle, port }),
            Err(error) => errors.push(format!("{port}: {error}")),
        }
    }
    Err(format!(
        "Could not start the local Helper API on ports {}. {}",
        ports
            .into_iter()
            .map(|port| port.to_string())
            .collect::<Vec<_>>()
            .join(", "),
        errors.join(" | ")
    ))
}

fn format_bind_error(port: u16, detail: &str) -> String {
    let lower = detail.to_ascii_lowercase();
    if lower.contains("address already in use") || lower.contains("os error 48") {
        return format!("Port {port} is already in use by another local process.");
    }
    format!("Could not bind 127.0.0.1:{port}: {detail}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bind_error_explains_duplicate_helper_port() {
        let message = format_bind_error(17872, "Address already in use (os error 48)");
        assert!(message.contains("Port 17872 is already in use"));
        assert!(message.contains("another local process"));
        assert!(!message.contains("Could not bind"));
    }

    #[test]
    fn browser_payload_prefers_edge_over_chrome() {
        assert_eq!(
            browser_from_payload(&json!({
                "browserUserAgent": "Mozilla/5.0 Chrome/126.0 Safari/537.36 Edg/126.0"
            })),
            Some(Browser::Edge)
        );
        assert_eq!(
            browser_from_payload(&json!({
                "browserBrands": [
                    {"brand": "Chromium", "version": "126"},
                    {"brand": "Microsoft Edge", "version": "126"}
                ],
                "browserUserAgent": "Mozilla/5.0 Chrome/126.0 Safari/537.36"
            })),
            Some(Browser::Edge)
        );
        assert_eq!(
            browser_from_payload(&json!({"browser": "firefox"})),
            Some(Browser::Firefox)
        );
    }

    #[test]
    fn pairing_poll_is_allowed_without_origin() {
        assert!(is_pairing_endpoint("/local/v1/pair"));
        assert!(is_pairing_endpoint("/local/v1/pair/pr_abc"));
        assert!(!is_pairing_endpoint("/local/v1/pairing"));
        assert!(pairing_requires_extension_origin(
            &Method::Post,
            "/local/v1/pair",
            None
        ));
        assert!(!pairing_requires_extension_origin(
            &Method::Post,
            "/local/v1/pair",
            Some("chrome-extension://abc")
        ));
        assert!(!pairing_requires_extension_origin(
            &Method::Get,
            "/local/v1/pair/pr_abc",
            None
        ));
        assert!(!pairing_requires_extension_origin(
            &Method::Post,
            "/local/v1/source-status",
            None
        ));
    }

    fn test_license(
        state: &str,
        access_path: &str,
        active: bool,
        offline_until: &str,
        pilot_ends_at: Option<&str>,
    ) -> config::LicenseConfig {
        config::LicenseConfig {
            activation_token: "gsa_test_activation_token_123456".into(),
            device_id: "gsd_test_device".into(),
            state: state.into(),
            access_path: access_path.into(),
            limits: json!({
                "telegram_monitoring": active,
                "reports": true,
                "exports": true,
                "ai_review": false,
                "local_ai_connection": active,
                "signal_bot": active,
                "max_devices": 2,
                "max_sources": if access_path == "free" { 1 } else { 8 },
                "max_matches": if access_path == "free" { 5000 } else { 50000 }
            }),
            current_period_end: None,
            grace_ends_at: None,
            pilot_ends_at: pilot_ends_at.map(str::to_string),
            support_until: None,
            checked_at: None,
            refresh_after: None,
            offline_until: Some(offline_until.into()),
            signed_entitlement: json!({
                "payload": {
                    "schemaVersion": 1,
                    "licenseId": "lic_test",
                    "activationId": "act_test",
                    "deviceId": "gsd_test_device",
                    "accessPath": access_path,
                    "state": state,
                    "active": active,
                    "limits": {
                        "telegram_monitoring": active,
                        "reports": true,
                        "exports": true,
                        "ai_review": false,
                        "local_ai_connection": active,
                        "signal_bot": active,
                        "max_sources": if access_path == "free" { 1 } else { 8 },
                        "max_matches": if access_path == "free" { 5000 } else { 50000 }
                    },
                    "maxDevices": 2,
                    "issuedAt": Utc::now().to_rfc3339(),
                    "refreshAfter": (Utc::now() + chrono::Duration::days(1)).to_rfc3339(),
                    "offlineUntil": offline_until,
                    "pilotEndsAt": pilot_ends_at
                }
            }),
            last_error: None,
        }
    }

    #[test]
    fn helper_access_allows_active_free_pilot() {
        let future = (Utc::now() + chrono::Duration::days(14)).to_rfc3339();
        let license = test_license("free_sandbox", "free", true, &future, Some(&future));
        let access = helper_access_status_from_license(Some(&license));
        assert_eq!(
            access.get("monitoringAllowed").and_then(Value::as_bool),
            Some(true)
        );
        assert_eq!(
            access.get("state").and_then(Value::as_str),
            Some("free_sandbox")
        );
        assert_eq!(
            access
                .pointer("/capabilities/ai_review")
                .and_then(Value::as_bool),
            Some(false)
        );
    }

    #[test]
    fn helper_access_marks_free_pilot_expiring() {
        let soon = (Utc::now() + chrono::Duration::days(2)).to_rfc3339();
        let license = test_license("free_sandbox", "free", true, &soon, Some(&soon));
        let access = helper_access_status_from_license(Some(&license));
        assert_eq!(
            access.get("monitoringAllowed").and_then(Value::as_bool),
            Some(true)
        );
        assert_eq!(
            access.get("state").and_then(Value::as_str),
            Some("free_sandbox_expiring")
        );
    }

    #[test]
    fn helper_access_blocks_expired_free_pilot_but_keeps_reports_available() {
        let past = (Utc::now() - chrono::Duration::days(1)).to_rfc3339();
        let license = test_license("upgrade_required", "free", false, &past, Some(&past));
        let access = helper_access_status_from_license(Some(&license));
        assert_eq!(
            access.get("monitoringAllowed").and_then(Value::as_bool),
            Some(false)
        );
        assert_eq!(
            access.get("reason").and_then(Value::as_str),
            Some("pilot_expired")
        );
        assert_eq!(
            access
                .pointer("/capabilities/reports")
                .and_then(Value::as_bool),
            Some(true)
        );
        assert_eq!(
            access
                .pointer("/capabilities/exports")
                .and_then(Value::as_bool),
            Some(true)
        );
    }

    #[test]
    fn helper_access_allows_paid_and_lifetime_entitlements() {
        let future = (Utc::now() + chrono::Duration::days(7)).to_rfc3339();
        let paid = test_license("active_paid", "monthly", true, &future, None);
        let lifetime = test_license("active_paid", "lifetime", true, &future, None);
        assert_eq!(
            helper_access_status_from_license(Some(&paid))
                .get("monitoringAllowed")
                .and_then(Value::as_bool),
            Some(true)
        );
        assert_eq!(
            helper_access_status_from_license(Some(&lifetime))
                .get("monitoringAllowed")
                .and_then(Value::as_bool),
            Some(true)
        );
    }

    #[test]
    fn helper_access_respects_offline_grace_window() {
        let future = (Utc::now() + chrono::Duration::days(2)).to_rfc3339();
        let past = (Utc::now() - chrono::Duration::minutes(1)).to_rfc3339();
        let current = test_license("active_paid", "monthly", true, &future, None);
        let expired_offline = test_license("active_paid", "monthly", true, &past, None);
        assert_eq!(
            helper_access_status_from_license(Some(&current))
                .get("monitoringAllowed")
                .and_then(Value::as_bool),
            Some(true)
        );
        assert_eq!(
            helper_access_status_from_license(Some(&expired_offline))
                .get("monitoringAllowed")
                .and_then(Value::as_bool),
            Some(false)
        );
    }

    #[test]
    fn helper_reconnect_does_not_override_removed_target_suppression() {
        assert!(!allow_removed_target_from_payload(&json!({})));
        assert!(allow_removed_target_from_payload(
            &json!({"forceAdd": true})
        ));
        assert!(!allow_removed_target_from_payload(
            &json!({"helperReconnect": true})
        ));
        assert!(!allow_removed_target_from_payload(&json!({
            "forceAdd": true,
            "helperReconnect": true
        })));
    }

    #[test]
    fn source_diagnostics_payload_is_sanitized_runtime_only() {
        let diagnostics = source_diagnostics_from_payload(&json!({
            "diagnosticsSessionId": "diag_session_123",
            "diagnosticsSummary": {
                "schemaVersion": "sourceDiagnostics.v1",
                "sourceType": "telegram",
                "connectorId": "telegram-monitor",
                "groupUrl": "https://t.me/private_group",
                "postText": "private message body",
                "providerData": "provider secret",
                "sourceSpecific": {
                    "telegram": {
                        "sync": { "match_total": 1 },
                        "keywordAttribution": { "multi_keyword_match_count": 1 }
                    }
                }
            },
            "recentEvents": [
                {
                    "atMs": 123,
                    "kind": "lifecycle",
                    "category": "monitor_start",
                    "url": "https://t.me/private_group/1",
                    "counts": { "match_total": 1 }
                }
            ]
        }));

        assert_eq!(
            diagnostics
                .get("diagnosticsSessionId")
                .and_then(serde_json::Value::as_str),
            Some("diag_session_123")
        );
        assert_eq!(
            diagnostics
                .pointer("/diagnosticsSummary/sourceSpecific/telegram/sync/match_total")
                .and_then(serde_json::Value::as_i64),
            Some(1)
        );
        let serialized = diagnostics.to_string();
        assert!(!serialized.contains("t.me"));
        assert!(!serialized.contains("private post body"));
        assert!(!serialized.contains("provider secret"));
        assert!(!serialized.contains("groupUrl"));
        assert!(!serialized.contains("postText"));
    }

    #[test]
    fn source_diagnostics_reader_health_is_allow_listed() {
        let diagnostics = source_diagnostics_from_payload(&json!({
            "readerHealth": {
                "sourceKind": "telegram",
                "readerStrategy": "telegram_web_dom_v1",
                "readerHealthy": false,
                "readerState": "degraded",
                "lastDomMutationAt": "2026-06-24T10:00:00.000Z",
                "lastReadableMessageAt": "2026-06-24T09:59:30.000Z",
                "lastReadableTextLength": 5,
                "messageContainerCount": 2,
                "readableMessageCount": 0,
                "messagesSeenCount": 4,
                "matchesSeenCount": 1,
                "matchesSentCount": 1,
                "zeroReadableStreak": 3,
                "extractionFailureCount": 3,
                "extractorFailureReason": "containers_without_readable_text",
                "telegramWebVariant": "webk",
                "extensionVersion": "v63-hydration-recheck",
                "selectorSummary": [
                    { "selector": ".message .translatable-message", "count": 2 }
                ],
                "domFingerprint": [
                    {
                        "tag": "div",
                        "classHash": "abc123",
                        "childCount": 3,
                        "textLength": 0,
                        "hasCleanTextNode": false,
                        "hasMedia": false,
                        "midHash": "mid123",
                        "rawDom": "<div>private</div>"
                    }
                ],
                "rawText": "private Telegram message",
                "messageText": "another private message",
                "groupUrl": "https://t.me/private_group"
            }
        }));

        assert_eq!(
            diagnostics
                .pointer("/readerHealth/readerStrategy")
                .and_then(serde_json::Value::as_str),
            Some("telegram_web_dom_v1")
        );
        assert_eq!(
            diagnostics
                .pointer("/readerHealth/lastReadableTextLength")
                .and_then(serde_json::Value::as_i64),
            Some(5)
        );
        assert_eq!(
            diagnostics
                .pointer("/readerHealth/domFingerprint/0/textLength")
                .and_then(serde_json::Value::as_i64),
            Some(0)
        );
        let serialized = diagnostics.to_string();
        assert!(!serialized.contains("private Telegram message"));
        assert!(!serialized.contains("another private message"));
        assert!(!serialized.contains("rawDom"));
        assert!(!serialized.contains("groupUrl"));
        assert!(!serialized.contains("t.me"));
    }

    #[test]
    fn matched_heartbeat_recent_matches_build_source_history_batch() {
        let slots = vec![SlotAssign {
            slot: 1,
            group_id: "g1".into(),
            standby: false,
        }];
        let detail = crate::state::SourceDetail {
            diagnostics: serde_json::Value::Null,
            recent_matches: json!([
                {
                    "id": "post_1",
                    "keyword": "apartment",
                    "text": "Apartment available",
                    "link": "https://example.test/post_1"
                }
            ]),
            ..crate::state::SourceDetail::default()
        };

        assert!(source_history_batch_for_matched_detail(
            "telegram",
            "https://web.telegram.org/k/#@nycroom",
            Some(1),
            &slots,
            Some(&detail),
            false,
        )
        .is_some());
        assert!(source_history_batch_for_matched_detail(
            "telegram",
            "https://web.telegram.org/k/#@nycroom",
            Some(1),
            &slots,
            Some(&detail),
            true,
        )
        .is_none());
        assert!(source_history_batch_for_matched_detail(
            "telegram",
            "https://web.telegram.org/k/#@nycroom",
            None,
            &slots,
            Some(&detail),
            false,
        )
        .is_none());
    }
}
