use crate::ai::{
    AiCandidateReviewResult, AiFilterProfile, AiProviderConfig, CANDIDATE_REVIEW_PROMPT_VERSION,
};
use crate::config::{
    monitor_target_for_url, normalize_monitor_target, now_ms, source_for_monitor_target,
    source_for_url, validate_group_url, Browser, Config, Group, GroupSource, SlotAssign,
    DEFAULT_AI_PROFILE_ID,
};
use crate::source_history::source_history_local_source_item_id_for_recent_match;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

/// Mirrors the extension's DEFAULT_SILENT_AFTER_MS: a heartbeat older than
/// this no longer proves monitoring is active.
pub const HEARTBEAT_STALE_MS: u64 = 90_000;
pub const COMMAND_LEASE_MS: u64 = 15_000;
pub const COMMAND_MAX_ATTEMPTS: u8 = 3;
pub const COMMAND_ACCEPTED_TIMEOUT_MS: u64 = 45_000;
pub const COMMAND_TERMINAL_KEEP_MS: u64 = 60_000;
pub const REMOVED_TARGET_SUPPRESS_MS: u64 = 5 * 60_000;
pub const LAUNCH_RETRY_GRACE_MS: u64 = 2 * 60_000;
#[allow(dead_code)]
const MAX_AI_REVIEW_RUNTIME_CACHE_PER_GROUP: usize = 200;
#[allow(dead_code)]
const MAX_AI_REVIEW_REASON_CHARS: usize = 500;
const MAX_AI_REVIEW_CANDIDATE_TEXT_CHARS: usize = 12_000;
const MAX_AI_REVIEW_LINK_CHARS: usize = 2_048;
const MAX_AI_REVIEW_KEY_TEXT_CHARS: usize = 12_000;
const MAX_AI_REVIEW_KEY_COMPONENT_CHARS: usize = 240;
const MIN_AI_REVIEW_INTENT_CHARS: usize = 3;
const MAX_AI_REVIEW_QUEUE_GLOBAL: usize = 12;
const MAX_AI_REVIEW_QUEUE_PER_GROUP: usize = 3;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchRecord {
    pub at_ms: u64,
    pub browser: Browser,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeartbeatRecord {
    pub at_ms: u64,
    pub status: String,
    pub source: String,
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window_id: Option<u64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UntrackedHeartbeat {
    pub at_ms: u64,
    pub group_url: String,
    pub group_name: Option<String>,
    pub source: String,
    pub status: String,
    pub message: Option<String>,
}

#[derive(Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ApiServerStatus {
    pub running: bool,
    pub port: u16,
    pub error: Option<String>,
}

/// Rich per-slot detail from the extension. Kept in memory ONLY — matched
/// message text is never written to disk by the helper.
#[derive(Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SourceDetail {
    pub keywords: Vec<String>,
    pub negative_keywords: Vec<String>,
    pub match_mode: String,
    pub price_min: String,
    pub price_max: String,
    pub lookback_ms: Option<u64>,
    pub signal_bot: serde_json::Value,
    pub metrics: serde_json::Value,
    pub diagnostics: serde_json::Value,
    pub recent_matches: serde_json::Value,
}

#[derive(Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionInstance {
    pub instance_id: String,
    pub source: String,
    pub browser: Option<Browser>,
    pub browser_label: Option<String>,
    pub browser_user_agent: Option<String>,
    pub last_seen_at_ms: u64,
    pub signal_bot: serde_json::Value,
    pub billing: serde_json::Value,
    pub delivery_settings: serde_json::Value,
    pub relay: serde_json::Value,
    pub telegram_connection: serde_json::Value,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Debug)]
#[serde(rename_all = "snake_case")]
pub enum HelperCommandStatus {
    Queued,
    Sent,
    Accepted,
    Acked,
    Failed,
    Expired,
}

/// Command queued for the extension; delivered by the long-poll command
/// channel and, for old extension builds, as a source-status fallback. Term
/// edits may target one monitor hash, while monitoring start/stop always
/// carries a target monitor hash.
#[derive(Clone, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct HelperCommand {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub value: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instance_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_browser: Option<Browser>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window_id: Option<u64>,
    pub status: HelperCommandStatus,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
    pub attempts: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lease_until_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Clone, Debug)]
pub(crate) struct PreparedHelperCommand {
    pub kind: String,
    pub value: String,
    pub group_id: String,
    pub target: String,
    pub instance_id: Option<String>,
    pub target_browser: Option<Browser>,
    pub tab_id: Option<u64>,
    pub window_id: Option<u64>,
}

#[derive(Clone, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SlotControl {
    pub state: HelperCommandStatus,
    pub command_id: String,
    pub kind: String,
    pub label: String,
    pub message: Option<String>,
    pub updated_at_ms: u64,
}

pub struct SourceStatusOutcome {
    pub matched_slot: Option<u8>,
    pub config_changed: bool,
    pub candidate_review_candidates: Vec<CandidateReviewQueueItem>,
}

#[allow(dead_code)]
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Debug)]
#[serde(rename_all = "snake_case")]
pub enum CandidateReviewStatus {
    Unscored,
    Queued,
    Reviewing,
    Reviewed,
    Failed,
}

impl CandidateReviewStatus {
    fn as_str(self) -> &'static str {
        match self {
            CandidateReviewStatus::Unscored => "unscored",
            CandidateReviewStatus::Queued => "queued",
            CandidateReviewStatus::Reviewing => "reviewing",
            CandidateReviewStatus::Reviewed => "reviewed",
            CandidateReviewStatus::Failed => "failed",
        }
    }
}

#[allow(dead_code)]
#[derive(Clone, Debug)]
pub struct CandidateReviewRuntimeEntry {
    pub status: CandidateReviewStatus,
    pub score: Option<u8>,
    pub decision: Option<String>,
    pub reason: Option<String>,
    pub reviewed_at_ms: Option<u64>,
    pub updated_at_ms: u64,
    pub generation_key: Option<String>,
}

#[allow(dead_code)]
impl CandidateReviewRuntimeEntry {
    pub fn reviewed(score: u8, decision: &str, reason: Option<&str>, reviewed_at_ms: u64) -> Self {
        Self {
            status: CandidateReviewStatus::Reviewed,
            score: Some(score.min(100)),
            decision: normalize_candidate_review_decision(Some(decision)),
            reason: reason.map(cap_ai_review_reason),
            reviewed_at_ms: Some(reviewed_at_ms),
            updated_at_ms: reviewed_at_ms,
            generation_key: None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CandidateReviewQueueItem {
    pub key: String,
    pub group_id: String,
    pub source_kind: GroupSource,
    pub local_source_item_id: Option<String>,
    pub candidate_alias: String,
    pub intent_text: String,
    pub candidate_text: String,
    pub matched_keyword: Option<String>,
    pub card_label: Option<String>,
    pub link: Option<String>,
    pub provider: AiProviderConfig,
    pub provider_id: String,
    pub model_id: String,
    pub profile_id: String,
    pub intent_hash: String,
    pub prompt_version: String,
    pub generation_key: String,
    pub strictness: Option<String>,
    pub review_preset_id: Option<String>,
    pub queued_at_ms: u64,
}

#[derive(Clone, Debug)]
struct CandidateReviewGeneration {
    generation_key: String,
    intent_hash: String,
    provider: AiProviderConfig,
    intent_text: String,
    profile_id: String,
    strictness: Option<String>,
    review_preset_id: Option<String>,
}

/// One in-flight pairing handshake: the extension knocks, the user clicks
/// Allow in the app, the token is released exactly once to the next poll.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingPairing {
    pub id: String,
    pub name: String,
    pub origin: String,
    pub created_at_ms: u64,
    pub approved: bool,
}

pub const PAIRING_TTL_MS: u64 = 120_000;

#[derive(Default)]
pub struct RuntimeState {
    pub launches: HashMap<u8, LaunchRecord>,
    pub heartbeats: HashMap<u8, HeartbeatRecord>,
    pub details: HashMap<u8, SourceDetail>,
    pub slot_instances: HashMap<u8, String>,
    pub extension_instances: HashMap<String, ExtensionInstance>,
    pub pending_commands: Vec<HelperCommand>,
    pub pending_pairing: Option<PendingPairing>,
    pub untracked: Vec<UntrackedHeartbeat>,
    pub api_server: ApiServerStatus,
    pub removed_targets: HashMap<String, u64>,
    pub candidate_reviews: HashMap<String, CandidateReviewRuntimeEntry>,
    pub candidate_review_queue: VecDeque<CandidateReviewQueueItem>,
    pub workspace_open_in_progress: bool,
}

pub enum PairingPoll {
    Pending,
    Approved(String),
    Gone,
}

pub struct AppState {
    pub config_path: PathBuf,
    pub learning_path: PathBuf,
    pub learning_lock: Arc<Mutex<()>>,
    pub config: Config,
    pub runtime: RuntimeState,
}

#[derive(Clone)]
pub struct SharedState(pub Arc<Mutex<AppState>>);

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Debug)]
#[serde(rename_all = "snake_case")]
pub enum SlotStatus {
    Standby,
    NeverOpened,
    Opened,
    Active,
}

/// Only a heartbeat that actually reports healthy monitoring confirms Active —
/// the extension may report silent/red/wrong_chat, which must not show green.
pub fn heartbeat_confirms(status: &str) -> bool {
    matches!(
        status.to_ascii_lowercase().as_str(),
        "active" | "alive" | "green" | "ok" | "monitoring"
    )
}

pub fn heartbeat_reports_closed(status: &str) -> bool {
    matches!(status.to_ascii_lowercase().as_str(), "window_closed")
}

fn workspace_browser(browser: Option<Browser>) -> Option<Browser> {
    browser.filter(Browser::supports_workspace_windows)
}

fn parse_source_terms(value: &str) -> Vec<String> {
    value
        .split([',', '\n', ';'])
        .map(str::trim)
        .filter(|term| !term.is_empty())
        .filter(|term| {
            let lower = term.to_ascii_lowercase();
            lower != "undefined" && lower != "null"
        })
        .take(200)
        .map(|term| term.chars().take(80).collect())
        .collect()
}

fn hex_lower(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        output.push(HEX[(byte >> 4) as usize] as char);
        output.push(HEX[(byte & 0x0f) as usize] as char);
    }
    output
}

fn stable_hash(value: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(value.as_bytes());
    hex_lower(&hasher.finalize())
}

fn ai_review_key_component(value: &str) -> String {
    value
        .trim()
        .chars()
        .take(MAX_AI_REVIEW_KEY_COMPONENT_CHARS)
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-' | '.') {
                ch
            } else {
                '_'
            }
        })
        .collect()
}

fn candidate_review_key_prefix(source_kind: GroupSource, group_id: &str) -> String {
    format!(
        "{}:{}:",
        source_kind.as_str(),
        ai_review_key_component(group_id)
    )
}

fn candidate_review_key_prefixes_for_group(group_id: &str) -> Vec<String> {
    vec![candidate_review_key_prefix(GroupSource::Telegram, group_id)]
}

fn normalized_ai_review_text(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(MAX_AI_REVIEW_KEY_TEXT_CHARS)
        .collect()
}

fn match_item_string(value: &serde_json::Value, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|key| {
        let field = value.get(*key)?;
        if let Some(text) = field.as_str() {
            let text = text.trim();
            if !text.is_empty() {
                return Some(text.to_string());
            }
        }
        if field.is_number() || field.is_boolean() {
            return Some(field.to_string());
        }
        None
    })
}

fn candidate_review_key_for_match(
    group_id: &str,
    source_kind: GroupSource,
    item: &serde_json::Value,
) -> Option<String> {
    let prefix = candidate_review_key_prefix(source_kind, group_id);
    if let Some(id) = match_item_string(
        item,
        &[
            "id",
            "itemId",
            "item_id",
            "feedDedupeKey",
            "feed_dedupe_key",
            "notificationAlertKey",
            "notification_alert_key",
        ],
    ) {
        return Some(format!("{prefix}id:{}", ai_review_key_component(&id)));
    }
    let text = match_item_string(
        item,
        &[
            "text",
            "messageText",
            "message_text",
            "previewText",
            "preview_text",
        ],
    )?;
    let text = normalized_ai_review_text(&text);
    if text.is_empty() {
        None
    } else {
        Some(format!("{prefix}text:{}", stable_hash(&text)))
    }
}

fn candidate_review_candidate_text(item: &serde_json::Value) -> Option<String> {
    let text = match_item_string(
        item,
        &[
            "text",
            "messageText",
            "message_text",
            "previewText",
            "preview_text",
        ],
    )?;
    let text = text
        .trim()
        .chars()
        .take(MAX_AI_REVIEW_CANDIDATE_TEXT_CHARS)
        .collect::<String>();
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

fn candidate_review_link_for_match(item: &serde_json::Value) -> Option<String> {
    let link = match_item_string(item, &["link", "url", "postUrl", "post_url"])?;
    let link = link
        .trim()
        .chars()
        .take(MAX_AI_REVIEW_LINK_CHARS)
        .collect::<String>();
    if link.is_empty() {
        None
    } else {
        Some(link)
    }
}

fn candidate_review_generation_key(
    intent_text: &str,
    provider: &AiProviderConfig,
    profile_id: &str,
    strictness: Option<&str>,
    review_preset_id: Option<&str>,
) -> (String, String) {
    let intent_text = normalized_ai_review_text(intent_text);
    let intent_hash = stable_hash(&intent_text);
    let strictness = strictness
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("default");
    let preset = review_preset_id
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("default");
    let generation_key = stable_hash(&format!(
        "{}\n{}\n{}\n{}\n{}\n{}\n{}",
        CANDIDATE_REVIEW_PROMPT_VERSION,
        profile_id,
        provider.id,
        provider.model,
        strictness,
        preset,
        intent_hash
    ));
    (generation_key, intent_hash)
}

#[allow(dead_code)]
fn normalize_candidate_review_decision(value: Option<&str>) -> Option<String> {
    match value.map(str::trim).filter(|value| !value.is_empty()) {
        Some(value) if value.eq_ignore_ascii_case("strong") => Some("strong".into()),
        Some(value) if value.eq_ignore_ascii_case("maybe") => Some("maybe".into()),
        Some(value) if value.eq_ignore_ascii_case("weak") => Some("weak".into()),
        Some(value) if value.eq_ignore_ascii_case("reject") => Some("reject".into()),
        _ => None,
    }
}

#[allow(dead_code)]
fn cap_ai_review_reason(value: &str) -> String {
    value
        .trim()
        .chars()
        .take(MAX_AI_REVIEW_REASON_CHARS)
        .collect()
}

/// v0.1 status: no OS window detection. Launched ⇒ Opened (unconfirmed)
/// until a fresh, healthy extension heartbeat upgrades it to Active. A fresh
/// unhealthy heartbeat proves a window exists unless it explicitly reports
/// the window closed.
pub fn slot_status(
    standby: bool,
    launch: Option<&LaunchRecord>,
    heartbeat: Option<&HeartbeatRecord>,
    now: u64,
) -> SlotStatus {
    if standby {
        return SlotStatus::Standby;
    }
    let fresh = heartbeat.map_or(false, |hb| {
        now.saturating_sub(hb.at_ms) <= HEARTBEAT_STALE_MS
    });
    if fresh && heartbeat.map_or(false, |hb| heartbeat_reports_closed(&hb.status)) {
        return SlotStatus::NeverOpened;
    }
    if fresh && heartbeat.map_or(false, |hb| heartbeat_confirms(&hb.status)) {
        return SlotStatus::Active;
    }
    if launch.is_some() || fresh {
        return SlotStatus::Opened;
    }
    SlotStatus::NeverOpened
}

fn remap_runtime_slots<T>(items: &mut HashMap<u8, T>, slot_map: &HashMap<u8, u8>) {
    let old_items = std::mem::take(items);
    for (old_slot, item) in old_items {
        if let Some(new_slot) = slot_map.get(&old_slot) {
            items.insert(*new_slot, item);
        }
    }
}

fn normalize_instance_id(value: &str) -> Option<String> {
    let value = value.trim();
    if !(8..=128).contains(&value.len()) {
        return None;
    }
    if value
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b':' | b'.' | b'@'))
    {
        Some(value.to_string())
    } else {
        None
    }
}

fn valid_term_list(value: &str, max_bytes: usize) -> bool {
    value.len() <= max_bytes && parse_source_terms(value).len() <= 200
}

fn source_detail_string(value: &serde_json::Value, keys: &[&str]) -> String {
    keys.iter()
        .find_map(|key| value.get(*key).and_then(serde_json::Value::as_str))
        .unwrap_or_default()
        .trim()
        .chars()
        .take(500)
        .collect()
}

fn source_detail_terms(value: &serde_json::Value, keys: &[&str]) -> Option<Vec<String>> {
    for key in keys {
        let Some(field) = value.get(*key) else {
            continue;
        };
        if let Some(text) = field.as_str() {
            return Some(parse_source_terms(text));
        }
        if let Some(items) = field.as_array() {
            return Some(
                items
                    .iter()
                    .filter_map(serde_json::Value::as_str)
                    .flat_map(parse_source_terms)
                    .take(200)
                    .collect(),
            );
        }
    }
    None
}

fn source_detail_price(value: &serde_json::Value, keys: &[&str]) -> String {
    keys.iter()
        .find_map(|key| value.get(*key))
        .and_then(|field| {
            if let Some(text) = field.as_str() {
                Some(text.trim().to_string())
            } else if field.is_number() {
                Some(field.to_string())
            } else {
                None
            }
        })
        .unwrap_or_default()
        .chars()
        .take(32)
        .collect()
}

fn source_detail_lookback_ms(value: &serde_json::Value, keys: &[&str]) -> Option<u64> {
    keys.iter().find_map(|key| {
        value
            .get(*key)
            .and_then(|field| field.as_u64().or_else(|| field.as_str()?.parse().ok()))
    })
}

fn reader_health_detail(detail: Option<&SourceDetail>) -> Option<String> {
    let health = detail?.diagnostics.get("readerHealth")?;
    let state = health
        .get("readerState")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default();
    let reason = health
        .get("extractorFailureReason")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("unknown");
    match state {
        "reading" => Some("Reading Telegram messages.".into()),
        "waiting" => Some("Telegram Web connected, waiting for messages.".into()),
        "degraded" => Some(match reason {
            "containers_without_readable_text" => {
                "Reader degraded: message containers found but no readable text.".into()
            }
            "dom_mutating_but_no_text" => {
                "Reader degraded: Telegram DOM is changing but no readable text is extracted."
                    .into()
            }
            _ => format!("Reader degraded: {}.", reason.replace('_', " ")),
        }),
        "broken" => Some(match reason {
            "no_message_containers" => {
                "Reader broken: Telegram DOM changed or no message containers found.".into()
            }
            "no_telegram_web" => "Reader broken: Telegram Web is not detected.".into(),
            _ => format!("Reader broken: {}.", reason.replace('_', " ")),
        }),
        "stale" => Some("Stale: no readable messages recently.".into()),
        _ => None,
    }
}

fn parse_price_bound(value: &str) -> Result<Option<u64>, String> {
    let value = value.trim();
    if value.is_empty() {
        return Ok(None);
    }
    let number = value
        .parse::<u64>()
        .map_err(|_| "Price filter must be a whole number.".to_string())?;
    Ok(Some(number))
}

pub(crate) fn validate_filter_profile_value(value: &str) -> Result<(), String> {
    if value.len() > 2_000 {
        return Err("Filter profile is too large.".into());
    }
    let json: serde_json::Value = serde_json::from_str(value)
        .map_err(|_| "Filter profile must be valid JSON.".to_string())?;
    let Some(object) = json.as_object() else {
        return Err("Filter profile must be an object.".into());
    };
    let keywords = object
        .get("keywords")
        .or_else(|| object.get("words"))
        .map(|value| {
            if let Some(text) = value.as_str() {
                parse_source_terms(text)
            } else if let Some(items) = value.as_array() {
                items
                    .iter()
                    .filter_map(serde_json::Value::as_str)
                    .flat_map(parse_source_terms)
                    .take(201)
                    .collect()
            } else {
                Vec::new()
            }
        })
        .unwrap_or_default();
    if keywords.len() > 200 {
        return Err("Use 200 search terms or fewer.".into());
    }
    let negative = object
        .get("negativeKeywords")
        .or_else(|| object.get("negative_keywords"))
        .or_else(|| object.get("excludedWords"))
        .map(|value| {
            if let Some(text) = value.as_str() {
                parse_source_terms(text)
            } else if let Some(items) = value.as_array() {
                items
                    .iter()
                    .filter_map(serde_json::Value::as_str)
                    .flat_map(parse_source_terms)
                    .take(201)
                    .collect()
            } else {
                Vec::new()
            }
        })
        .unwrap_or_default();
    if negative.len() > 200 {
        return Err("Use 200 excluded words or fewer.".into());
    }
    let match_mode = object
        .get("matchMode")
        .or_else(|| object.get("match_mode"))
        .and_then(serde_json::Value::as_str)
        .unwrap_or("any");
    if match_mode != "any" && match_mode != "all" {
        return Err("Match mode must be any or all.".into());
    }
    let min = source_detail_price(&json, &["priceMin", "price_min"]);
    let max = source_detail_price(&json, &["priceMax", "price_max"]);
    let min = parse_price_bound(&min)?;
    let max = parse_price_bound(&max)?;
    if min.zip(max).map_or(false, |(min, max)| min > max) {
        return Err("Min price cannot be greater than max price.".into());
    }
    let lookback_ms = source_detail_lookback_ms(&json, &["lookbackMs", "lookback_ms"]).unwrap_or(0);
    if lookback_ms > 24 * 60 * 60 * 1_000 {
        return Err("History lookback must be 24 hours or less.".into());
    }
    Ok(())
}

fn command_is_terminal(status: HelperCommandStatus) -> bool {
    matches!(
        status,
        HelperCommandStatus::Acked | HelperCommandStatus::Failed | HelperCommandStatus::Expired
    )
}

fn command_control_label(command: &HelperCommand) -> String {
    match (
        command.kind.as_str(),
        command.status,
        command.result.as_deref(),
    ) {
        ("start_monitoring", HelperCommandStatus::Queued, _)
        | ("start_monitoring", HelperCommandStatus::Sent, _)
        | ("start_monitoring", HelperCommandStatus::Accepted, _) => "Starting...".into(),
        ("stop_monitoring", HelperCommandStatus::Queued, _)
        | ("stop_monitoring", HelperCommandStatus::Sent, _)
        | ("stop_monitoring", HelperCommandStatus::Accepted, _) => "Stopping...".into(),
        ("clear_feed", HelperCommandStatus::Queued, _)
        | ("clear_feed", HelperCommandStatus::Sent, _)
        | ("clear_feed", HelperCommandStatus::Accepted, _) => "Clearing feed...".into(),
        ("focus_window", HelperCommandStatus::Queued, _)
        | ("focus_window", HelperCommandStatus::Sent, _)
        | ("focus_window", HelperCommandStatus::Accepted, _) => "Focusing...".into(),
        ("set_filter_profile", HelperCommandStatus::Queued, _)
        | ("set_filter_profile", HelperCommandStatus::Sent, _)
        | ("set_filter_profile", HelperCommandStatus::Accepted, _) => "Saving filters...".into(),
        ("start_monitoring", HelperCommandStatus::Acked, Some("started")) => "Started".into(),
        ("stop_monitoring", HelperCommandStatus::Acked, Some("stopped"))
        | ("stop_monitoring", HelperCommandStatus::Acked, Some("already_stopped")) => {
            "Stopped".into()
        }
        ("clear_feed", HelperCommandStatus::Acked, Some("cleared")) => "Feed cleared".into(),
        ("focus_window", HelperCommandStatus::Acked, Some("focused")) => "Focused".into(),
        ("set_filter_profile", HelperCommandStatus::Acked, Some("saved" | "updated")) => {
            "Filters saved".into()
        }
        (_, HelperCommandStatus::Failed, Some("window_not_found")) => "Window not found".into(),
        (_, HelperCommandStatus::Failed, _) => "Command failed".into(),
        (_, HelperCommandStatus::Expired, _) => "Command timed out".into(),
        _ => "Command updated".into(),
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SlotView {
    pub slot: u8,
    pub group_id: String,
    pub name: String,
    pub url: String,
    pub source_kind: GroupSource,
    pub monitor_target: Option<String>,
    pub browser: Browser,
    pub status: SlotStatus,
    pub detail: String,
    pub standby: bool,
    pub last_opened_at: Option<u64>,
    pub last_heartbeat_at: Option<u64>,
    pub source: Option<SourceDetail>,
    pub control: Option<SlotControl>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeSnapshot {
    pub slots: Vec<SlotView>,
    pub untracked: Vec<UntrackedHeartbeat>,
    pub extension_instances: Vec<ExtensionInstance>,
    pub api_server: ApiServerStatus,
    pub pending_pairing: Option<PendingPairing>,
    pub effective_limit: u8,
    pub active_count: usize,
    pub generated_at: u64,
}

impl AppState {
    fn live_slot_browser(&self, slot: u8) -> Option<Browser> {
        let instance_id = self.runtime.slot_instances.get(&slot)?;
        self.runtime
            .extension_instances
            .get(instance_id)
            .and_then(|instance| instance.browser)
    }

    pub fn snapshot(&self) -> RuntimeSnapshot {
        let now = now_ms();
        let mut slots: Vec<SlotView> = self
            .config
            .slots
            .iter()
            .filter_map(|assign| {
                let group = self.config.group_by_id(&assign.group_id)?;
                let launch = self.runtime.launches.get(&assign.slot);
                let heartbeat = self.runtime.heartbeats.get(&assign.slot);
                let status = slot_status(assign.standby, launch, heartbeat, now);
                let monitor_target = monitor_target_for_url(&group.url);
                let source_kind = group
                    .source
                    .clone()
                    .or_else(|| source_for_url(&group.url))
                    .unwrap_or(GroupSource::Telegram);
                if !source_kind.is_public_active() {
                    return None;
                }
                let control = self.latest_control_for_slot(assign.slot, monitor_target.as_deref(), now);
                let reader_detail = reader_health_detail(self.runtime.details.get(&assign.slot));
                let detail = match status {
                    SlotStatus::Standby => "On standby — not counted against the window limit.".into(),
                    SlotStatus::NeverOpened => "Not opened yet. Use Open to launch its window.".into(),
                    SlotStatus::Opened => {
                        let fresh_unhealthy = heartbeat.filter(|hb| {
                            now.saturating_sub(hb.at_ms) <= HEARTBEAT_STALE_MS
                                && !heartbeat_confirms(&hb.status)
                        });
                        match fresh_unhealthy {
                            Some(hb) => hb
                                .message
                                .clone()
                                .unwrap_or_else(|| format!("Extension reports: {}.", hb.status)),
                            None => reader_detail.clone().unwrap_or_else(|| {
                                "Window opened — monitoring not confirmed until the extension reports in."
                                    .into()
                            }),
                        }
                    }
                    SlotStatus::Active => reader_detail
                        .clone()
                        .or_else(|| heartbeat.and_then(|hb| hb.message.clone()))
                        .unwrap_or_else(|| "Monitoring active.".into()),
                };
                Some(SlotView {
                    slot: assign.slot,
                    group_id: group.id.clone(),
                    name: group.name.clone(),
                    url: group.url.clone(),
                    source_kind,
                    monitor_target,
                    browser: match status {
                        SlotStatus::Active | SlotStatus::Opened => self
                            .live_slot_browser(assign.slot)
                            .unwrap_or_else(|| self.config.browser_for_group(&group.id)),
                        SlotStatus::Standby | SlotStatus::NeverOpened => {
                            self.config.browser_for_group(&group.id)
                        }
                    },
                    status,
                    detail,
                    standby: assign.standby,
                    last_opened_at: launch.map(|l| l.at_ms),
                    last_heartbeat_at: heartbeat.map(|hb| hb.at_ms),
                    source: self.source_detail_for_slot(assign.slot, &group.id, now),
                    control,
                })
            })
            .collect();
        slots.sort_by_key(|s| s.slot);
        // Approved handshakes vanish from the UI immediately — the banner's
        // job ends at the Allow click; delivery finishes in the background.
        let pending_pairing = self
            .runtime
            .pending_pairing
            .clone()
            .filter(|p| !p.approved && now.saturating_sub(p.created_at_ms) <= PAIRING_TTL_MS);
        let mut extension_instances: Vec<ExtensionInstance> =
            self.runtime.extension_instances.values().cloned().collect();
        extension_instances.sort_by(|a, b| {
            (
                a.source.as_str(),
                a.browser
                    .map(|browser| browser.display_name())
                    .unwrap_or(""),
                a.instance_id.as_str(),
            )
                .cmp(&(
                    b.source.as_str(),
                    b.browser
                        .map(|browser| browser.display_name())
                        .unwrap_or(""),
                    b.instance_id.as_str(),
                ))
        });
        RuntimeSnapshot {
            slots,
            untracked: self.runtime.untracked.clone(),
            extension_instances,
            api_server: self.runtime.api_server.clone(),
            pending_pairing,
            effective_limit: self.config.effective_limit(),
            active_count: self.config.active_count(),
            generated_at: now,
        }
    }

    pub fn apply_reordered_config(&mut self, next_config: Config) {
        let old_group_by_slot: HashMap<u8, String> = self
            .config
            .slots
            .iter()
            .map(|slot| (slot.slot, slot.group_id.clone()))
            .collect();
        let new_slot_by_group: HashMap<String, u8> = next_config
            .slots
            .iter()
            .map(|slot| (slot.group_id.clone(), slot.slot))
            .collect();
        let slot_map: HashMap<u8, u8> = old_group_by_slot
            .into_iter()
            .filter_map(|(old_slot, group_id)| {
                new_slot_by_group
                    .get(&group_id)
                    .map(|new_slot| (old_slot, *new_slot))
            })
            .collect();
        self.config = next_config;
        remap_runtime_slots(&mut self.runtime.launches, &slot_map);
        remap_runtime_slots(&mut self.runtime.heartbeats, &slot_map);
        remap_runtime_slots(&mut self.runtime.details, &slot_map);
        remap_runtime_slots(&mut self.runtime.slot_instances, &slot_map);
    }

    #[cfg(test)]
    pub fn reorder_slots_by_group_ids(&mut self, group_ids: &[String]) -> Result<(), String> {
        let mut next_config = self.config.clone();
        next_config.reorder_slots_by_group_ids(group_ids)?;
        self.apply_reordered_config(next_config);
        Ok(())
    }

    /// Queue a command for the extension (tracked, capped, deduped).
    pub fn queue_command(
        &mut self,
        kind: &str,
        value: &str,
        target: Option<&str>,
    ) -> Result<String, String> {
        let normalized_target = match target.map(str::trim).filter(|t| !t.is_empty()) {
            Some(target) => Some(
                normalize_monitor_target(target)
                    .ok_or_else(|| "Target group is invalid.".to_string())?,
            ),
            None => None,
        };
        let target_browser = normalized_target
            .as_deref()
            .and_then(|target| self.browser_for_target(target));
        let instance_id = normalized_target
            .as_deref()
            .and_then(|target| self.instance_for_target(target));
        let (tab_id, window_id) = normalized_target
            .as_deref()
            .and_then(|target| self.command_scope_for_target(kind, target))
            .unwrap_or((None, None));
        self.queue_command_for_route(
            kind,
            value,
            None,
            normalized_target.as_deref(),
            instance_id.as_deref(),
            target_browser,
            tab_id,
            window_id,
        )
    }

    fn queue_command_for_route(
        &mut self,
        kind: &str,
        value: &str,
        group_id: Option<&str>,
        target: Option<&str>,
        instance_id: Option<&str>,
        target_browser: Option<Browser>,
        tab_id: Option<u64>,
        window_id: Option<u64>,
    ) -> Result<String, String> {
        let value = value.trim();
        let target = match target.map(str::trim).filter(|t| !t.is_empty()) {
            Some(target) => Some(
                normalize_monitor_target(target)
                    .ok_or_else(|| "Target group is invalid.".to_string())?,
            ),
            None => None,
        };
        let group_id = match group_id.map(str::trim).filter(|id| !id.is_empty()) {
            Some(group_id) => {
                if self.config.slot_for_group(group_id).is_none() {
                    return Err("Selected group is not in the workspace.".into());
                }
                Some(group_id.to_string())
            }
            None => None,
        };
        let instance_id = instance_id.and_then(normalize_instance_id);
        match kind {
            "add_keyword" | "add_negative" => {
                if value.is_empty() {
                    return Err("Term is required.".into());
                }
                if value.len() > 80 {
                    return Err("Term is too long.".into());
                }
            }
            // Full terms replace from the card editor; empty = clear.
            "set_keywords" | "set_negative_keywords" => {
                if !valid_term_list(value, 500) {
                    return Err("Terms list is too long.".into());
                }
            }
            "set_filter_profile" => {
                if target.is_none() {
                    return Err("Target group is required.".into());
                }
                validate_filter_profile_value(value)?;
            }
            "stop_monitoring" | "start_monitoring" | "clear_feed" | "focus_window" => {
                if target.is_none() {
                    return Err("Target group is required.".into());
                };
            }
            "signal_bot_connect"
            | "signal_bot_refresh"
            | "billing_refresh"
            | "retry_failed_delivery"
            | "clear_extension_dashboard" => {
                if instance_id.is_none() {
                    return Err("Extension instance is required.".into());
                }
                if !value.is_empty() {
                    return Err("This command does not take a value.".into());
                }
            }
            "set_browser_notifications" | "set_relay_enabled" => {
                if instance_id.is_none() {
                    return Err("Extension instance is required.".into());
                }
                if value != "true" && value != "false" {
                    return Err("Value must be true or false.".into());
                }
            }
            "billing_checkout" => {
                if instance_id.is_none() {
                    return Err("Extension instance is required.".into());
                }
                if value != "monthly" && value != "annual" {
                    return Err("Plan must be monthly or annual.".into());
                }
            }
            "set_owner_token" => {
                if instance_id.is_none() {
                    return Err("Extension instance is required.".into());
                }
                if value.len() > 200 {
                    return Err("Legacy owner-code command is too long.".into());
                }
            }
            _ => return Err("Unknown command.".into()),
        }
        let now = now_ms();
        self.prune_commands(now);
        let live_count = self
            .runtime
            .pending_commands
            .iter()
            .filter(|command| !command_is_terminal(command.status))
            .count();
        if live_count >= 20 {
            return Err("Too many queued changes — wait for the extension to pick them up.".into());
        }
        // Unicode-aware dedupe — ASCII folding misses Cyrillic terms.
        let folded = value.to_lowercase();
        if let Some(existing) = self.runtime.pending_commands.iter().find(|c| {
            !command_is_terminal(c.status)
                && c.kind == kind
                && c.value.to_lowercase() == folded
                && c.group_id.as_deref() == group_id.as_deref()
                && c.target.as_deref() == target.as_deref()
                && c.instance_id.as_deref() == instance_id.as_deref()
                && c.target_browser == target_browser
                && c.tab_id == tab_id
                && c.window_id == window_id
        }) {
            return Ok(existing.id.clone());
        }

        // A newer full-list command supersedes only the same group's live edit.
        if matches!(
            kind,
            "set_keywords" | "set_negative_keywords" | "set_filter_profile"
        ) {
            self.runtime.pending_commands.retain(|c| {
                !(c.kind == kind
                    && c.group_id.as_deref() == group_id.as_deref()
                    && c.target.as_deref() == target.as_deref()
                    && c.instance_id.as_deref() == instance_id.as_deref()
                    && c.target_browser == target_browser
                    && c.tab_id == tab_id
                    && c.window_id == window_id
                    && !command_is_terminal(c.status))
            });
        }

        let id = format!("cmd_{}", uuid::Uuid::new_v4().simple());
        let optimistic_target = target.clone();
        self.runtime.pending_commands.push(HelperCommand {
            id: id.clone(),
            kind: kind.into(),
            value: value.into(),
            group_id,
            target,
            instance_id,
            target_browser,
            tab_id,
            window_id,
            status: HelperCommandStatus::Queued,
            created_at_ms: now,
            updated_at_ms: now,
            attempts: 0,
            lease_until_ms: None,
            result: None,
            message: None,
        });
        let optimistic_group_id = self
            .runtime
            .pending_commands
            .last()
            .and_then(|command| command.group_id.clone());
        self.apply_optimistic_command_update(
            kind,
            value,
            optimistic_target.as_deref(),
            optimistic_group_id.as_deref(),
        );
        Ok(id)
    }

    pub fn queue_instance_command(
        &mut self,
        instance_id: &str,
        kind: &str,
        value: &str,
    ) -> Result<String, String> {
        let instance_id = normalize_instance_id(instance_id)
            .ok_or_else(|| "Extension instance is invalid.".to_string())?;
        if !self.runtime.extension_instances.contains_key(&instance_id) {
            return Err("Extension instance is unknown.".into());
        }
        let value = value.trim();
        match kind {
            "signal_bot_connect"
            | "signal_bot_refresh"
            | "billing_refresh"
            | "retry_failed_delivery"
            | "clear_extension_dashboard" => {
                if !value.is_empty() {
                    return Err("This command does not take a value.".into());
                }
            }
            "set_browser_notifications" | "set_relay_enabled" => {
                if value != "true" && value != "false" {
                    return Err("Value must be true or false.".into());
                }
            }
            "billing_checkout" => {
                if value != "monthly" && value != "annual" {
                    return Err("Plan must be monthly or annual.".into());
                }
            }
            "set_owner_token" => {
                if value.len() > 200 {
                    return Err("Legacy owner-code command is too long.".into());
                }
            }
            _ => return Err("Unknown extension command.".into()),
        }
        let browser = self
            .runtime
            .extension_instances
            .get(&instance_id)
            .and_then(|instance| instance.browser);
        self.queue_command_for_route(
            kind,
            value,
            None,
            None,
            Some(&instance_id),
            browser,
            None,
            None,
        )
    }

    fn slot_for_command_scope(&self, group_id: Option<&str>, target: Option<&str>) -> Option<u8> {
        group_id
            .and_then(|group_id| {
                self.config
                    .slot_for_group(group_id)
                    .map(|assign| assign.slot)
            })
            .or_else(|| target.and_then(|target| self.slot_for_target(target)))
    }

    fn apply_optimistic_command_update(
        &mut self,
        kind: &str,
        value: &str,
        target: Option<&str>,
        group_id: Option<&str>,
    ) {
        if kind == "clear_feed" {
            if let Some(slot) = self.slot_for_command_scope(group_id, target) {
                if let Some(group_id) = self
                    .config
                    .slots
                    .iter()
                    .find(|assign| assign.slot == slot)
                    .map(|assign| assign.group_id.clone())
                {
                    self.clear_candidate_reviews_for_group(&group_id);
                }
                if let Some(detail) = self.runtime.details.get_mut(&slot) {
                    detail.recent_matches = serde_json::Value::Array(Vec::new());
                    if let serde_json::Value::Object(metrics) = &mut detail.metrics {
                        metrics.insert("matchCount".into(), serde_json::Value::from(0));
                        metrics.insert("lastMatchAt".into(), serde_json::Value::Null);
                    }
                }
            }
            return;
        }
        if kind == "set_filter_profile" {
            let Some(slot) = self.slot_for_command_scope(group_id, target) else {
                return;
            };
            let Ok(profile) = serde_json::from_str::<serde_json::Value>(value) else {
                return;
            };
            let detail = self.runtime.details.entry(slot).or_default();
            if let Some(terms) = source_detail_terms(&profile, &["keywords", "words"]) {
                detail.keywords = terms;
            }
            if let Some(terms) = source_detail_terms(
                &profile,
                &["negativeKeywords", "negative_keywords", "excludedWords"],
            ) {
                detail.negative_keywords = terms;
            }
            let match_mode = source_detail_string(&profile, &["matchMode", "match_mode"]);
            if match_mode == "any" || match_mode == "all" {
                detail.match_mode = match_mode;
            }
            detail.price_min = source_detail_price(&profile, &["priceMin", "price_min"]);
            detail.price_max = source_detail_price(&profile, &["priceMax", "price_max"]);
            detail.lookback_ms =
                source_detail_lookback_ms(&profile, &["lookbackMs", "lookback_ms"]);
            return;
        }
        if kind != "set_keywords" && kind != "set_negative_keywords" {
            return;
        }
        let Some(slot) = target.and_then(|target| self.slot_for_target(target)) else {
            return;
        };
        let terms = parse_source_terms(value);
        let detail = self.runtime.details.entry(slot).or_default();
        if kind == "set_keywords" {
            detail.keywords = terms;
        } else {
            detail.negative_keywords = terms;
        }
    }

    fn term_command_applies_to_slot(&self, command: &HelperCommand, slot: u8) -> bool {
        if let Some(group_id) = command.group_id.as_deref() {
            return self
                .config
                .slot_for_group(group_id)
                .map_or(false, |assign| assign.slot == slot);
        }
        command
            .target
            .as_deref()
            .map_or(true, |target| self.slot_for_target(target) == Some(slot))
    }

    fn latest_term_override_for_slot(&self, slot: u8, kind: &str, now: u64) -> Option<Vec<String>> {
        self.runtime
            .pending_commands
            .iter()
            .filter(|command| command.kind == kind)
            .filter(|command| self.term_command_applies_to_slot(command, slot))
            .filter(|command| {
                !matches!(
                    command.status,
                    HelperCommandStatus::Failed | HelperCommandStatus::Expired
                ) && (!command_is_terminal(command.status)
                    || now.saturating_sub(command.updated_at_ms) <= COMMAND_TERMINAL_KEEP_MS)
            })
            .max_by_key(|command| command.updated_at_ms)
            .map(|command| parse_source_terms(&command.value))
    }

    fn apply_pending_term_overrides(&self, slot: u8, detail: &mut SourceDetail, now: u64) {
        if let Some(keywords) = self.latest_term_override_for_slot(slot, "set_keywords", now) {
            detail.keywords = keywords;
        }
        if let Some(negative_keywords) =
            self.latest_term_override_for_slot(slot, "set_negative_keywords", now)
        {
            detail.negative_keywords = negative_keywords;
        }
        if let Some(profile) = self.latest_profile_override_for_slot(slot, now) {
            if let Some(keywords) = source_detail_terms(&profile, &["keywords", "words"]) {
                detail.keywords = keywords;
            }
            if let Some(negative_keywords) = source_detail_terms(
                &profile,
                &["negativeKeywords", "negative_keywords", "excludedWords"],
            ) {
                detail.negative_keywords = negative_keywords;
            }
            let match_mode = source_detail_string(&profile, &["matchMode", "match_mode"]);
            if match_mode == "any" || match_mode == "all" {
                detail.match_mode = match_mode;
            }
            detail.price_min = source_detail_price(&profile, &["priceMin", "price_min"]);
            detail.price_max = source_detail_price(&profile, &["priceMax", "price_max"]);
            detail.lookback_ms =
                source_detail_lookback_ms(&profile, &["lookbackMs", "lookback_ms"]);
        }
    }

    fn latest_profile_override_for_slot(&self, slot: u8, now: u64) -> Option<serde_json::Value> {
        self.runtime
            .pending_commands
            .iter()
            .filter(|command| command.kind == "set_filter_profile")
            .filter(|command| self.term_command_applies_to_slot(command, slot))
            .filter(|command| {
                !matches!(
                    command.status,
                    HelperCommandStatus::Failed | HelperCommandStatus::Expired
                ) && (!command_is_terminal(command.status)
                    || now.saturating_sub(command.updated_at_ms) <= COMMAND_TERMINAL_KEEP_MS)
            })
            .max_by_key(|command| command.updated_at_ms)
            .and_then(|command| serde_json::from_str(&command.value).ok())
    }

    fn target_for_slot(&self, slot: u8) -> Option<String> {
        self.config
            .slots
            .iter()
            .find(|assign| assign.slot == slot)
            .and_then(|assign| self.config.group_by_id(&assign.group_id))
            .and_then(|group| monitor_target_for_url(&group.url))
    }

    fn browser_for_target(&self, target: &str) -> Option<Browser> {
        let slot = self.slot_for_target(target)?;
        let assign = self
            .config
            .slots
            .iter()
            .find(|assign| assign.slot == slot)?;
        Some(self.config.browser_for_group(&assign.group_id))
    }

    fn instance_for_target(&self, target: &str) -> Option<String> {
        let slot = self.slot_for_target(target)?;
        self.runtime.slot_instances.get(&slot).cloned()
    }

    fn command_scope_for_target(
        &self,
        kind: &str,
        target: &str,
    ) -> Option<(Option<u64>, Option<u64>)> {
        if !matches!(
            kind,
            "start_monitoring"
                | "stop_monitoring"
                | "set_filter_profile"
                | "clear_feed"
                | "focus_window"
        ) {
            return None;
        }
        let slot = self.slot_for_target(target)?;
        let heartbeat = self.runtime.heartbeats.get(&slot)?;
        Some((heartbeat.tab_id, heartbeat.window_id))
    }

    fn filter_profile_matches_detail(profile: &AiFilterProfile, detail: &SourceDetail) -> bool {
        profile.keywords == detail.keywords
            && profile.negative_keywords == detail.negative_keywords
            && profile.match_mode == detail.match_mode
            && profile.price_min == detail.price_min
            && profile.price_max == detail.price_max
            && profile.lookback_ms == detail.lookback_ms
    }

    pub(crate) fn prepare_group_filter_profile_command(
        &self,
        group_id: &str,
        value: &str,
    ) -> Result<Option<PreparedHelperCommand>, String> {
        validate_filter_profile_value(value)?;
        let group_id = group_id.trim();
        let assign = self
            .config
            .slot_for_group(group_id)
            .ok_or_else(|| "Selected group is not in the workspace.".to_string())?;
        let group = self
            .config
            .group_by_id(group_id)
            .ok_or_else(|| "Selected group was not found.".to_string())?;
        let target = monitor_target_for_url(&group.url)
            .ok_or_else(|| "Selected group has no valid monitor target.".to_string())?;
        let status = slot_status(
            assign.standby,
            self.runtime.launches.get(&assign.slot),
            self.runtime.heartbeats.get(&assign.slot),
            now_ms(),
        );
        if status != SlotStatus::Active {
            return Ok(None);
        }
        let heartbeat = self.runtime.heartbeats.get(&assign.slot);
        Ok(Some(PreparedHelperCommand {
            kind: "set_filter_profile".into(),
            value: value.trim().into(),
            group_id: group_id.into(),
            target,
            instance_id: self.runtime.slot_instances.get(&assign.slot).cloned(),
            target_browser: Some(
                self.live_slot_browser(assign.slot)
                    .unwrap_or_else(|| self.config.browser_for_group(group_id)),
            ),
            tab_id: heartbeat.and_then(|heartbeat| heartbeat.tab_id),
            window_id: heartbeat.and_then(|heartbeat| heartbeat.window_id),
        }))
    }

    pub(crate) fn ensure_command_capacity_for(&mut self, additional: usize) -> Result<(), String> {
        let now = now_ms();
        self.prune_commands(now);
        let live_count = self
            .runtime
            .pending_commands
            .iter()
            .filter(|command| !command_is_terminal(command.status))
            .count();
        if live_count.saturating_add(additional) > 20 {
            return Err("Too many queued changes — wait for the extension to pick them up.".into());
        }
        Ok(())
    }

    pub(crate) fn queue_prepared_command(
        &mut self,
        command: PreparedHelperCommand,
    ) -> Result<String, String> {
        self.queue_command_for_route(
            &command.kind,
            &command.value,
            Some(&command.group_id),
            Some(&command.target),
            command.instance_id.as_deref(),
            command.target_browser,
            command.tab_id,
            command.window_id,
        )
    }

    fn queue_desired_filter_for_slot(&mut self, slot: u8) {
        let Some(group_id) = self
            .config
            .slots
            .iter()
            .find(|assign| assign.slot == slot)
            .map(|assign| assign.group_id.clone())
        else {
            return;
        };
        let Some(profile) = self.config.ai_desired_profiles.get(&group_id).cloned() else {
            return;
        };
        if self.runtime.details.get(&slot).map_or(false, |detail| {
            Self::filter_profile_matches_detail(&profile, detail)
        }) {
            return;
        }
        let Ok(value) = serde_json::to_string(&serde_json::json!({
            "keywords": profile.keywords,
            "negativeKeywords": profile.negative_keywords,
            "matchMode": profile.match_mode,
            "priceMin": profile.price_min,
            "priceMax": profile.price_max,
            "lookbackMs": profile.lookback_ms,
        })) else {
            return;
        };
        let Ok(Some(command)) = self.prepare_group_filter_profile_command(&group_id, &value) else {
            return;
        };
        let _ = self.queue_prepared_command(command);
    }

    fn clear_start_commands_for_slot(&mut self, slot: u8) {
        let Some(target) = self.target_for_slot(slot) else {
            return;
        };
        self.runtime.pending_commands.retain(|command| {
            !(command.kind == "start_monitoring"
                && command.target.as_deref() == Some(target.as_str()))
        });
    }

    /// Claim commands for a source using a short lease.
    #[cfg(test)]
    pub fn claim_commands(&mut self, source: &str, limit: usize) -> Vec<HelperCommand> {
        self.claim_commands_for_route(source, None, None, limit)
    }

    pub fn claim_commands_for_route(
        &mut self,
        source: &str,
        instance_id: Option<&str>,
        browser: Option<Browser>,
        limit: usize,
    ) -> Vec<HelperCommand> {
        let Some(route_source) = GroupSource::from_source_text(source) else {
            return Vec::new();
        };
        let instance_id = instance_id.and_then(normalize_instance_id);
        let now = now_ms();
        self.prune_commands(now);
        let mut claimed = Vec::new();
        for command in &mut self.runtime.pending_commands {
            if claimed.len() >= limit {
                break;
            }
            if let Some(command_instance_id) = command.instance_id.as_deref() {
                if instance_id.as_deref() != Some(command_instance_id) {
                    continue;
                }
            } else if let Some(target_browser) = command.target_browser {
                if Some(target_browser) != browser {
                    continue;
                }
            }
            if let Some(command_target) = command.target.as_deref() {
                if source_for_monitor_target(command_target).as_ref() != Some(&route_source) {
                    continue;
                }
            }
            let claimable = match command.status {
                HelperCommandStatus::Queued => true,
                HelperCommandStatus::Sent => {
                    command
                        .lease_until_ms
                        .map_or(true, |lease_until| now >= lease_until)
                        && command.attempts < COMMAND_MAX_ATTEMPTS
                }
                HelperCommandStatus::Accepted
                | HelperCommandStatus::Acked
                | HelperCommandStatus::Failed
                | HelperCommandStatus::Expired => false,
            };
            if claimable {
                command.status = HelperCommandStatus::Sent;
                command.updated_at_ms = now;
                command.attempts = command.attempts.saturating_add(1);
                command.lease_until_ms = Some(now.saturating_add(COMMAND_LEASE_MS));
                command.result = None;
                command.message = None;
                claimed.push(command.clone());
            }
        }
        claimed
    }

    #[cfg(test)]
    pub fn record_command_result(
        &mut self,
        command_id: &str,
        target: Option<&str>,
        result: &str,
        message: Option<String>,
    ) -> bool {
        self.record_command_result_for_route(command_id, target, result, message, None, None)
    }

    pub fn record_command_result_for_route(
        &mut self,
        command_id: &str,
        target: Option<&str>,
        result: &str,
        message: Option<String>,
        instance_id: Option<&str>,
        browser: Option<Browser>,
    ) -> bool {
        let now = now_ms();
        let command_id = command_id.trim();
        let instance_id = instance_id.and_then(normalize_instance_id);
        let target = match target.map(str::trim).filter(|target| !target.is_empty()) {
            Some(target) => normalize_monitor_target(target),
            None => None,
        };
        let Some(command) = self.runtime.pending_commands.iter_mut().find(|command| {
            if command.id != command_id {
                return false;
            }
            if let Some(command_target) = command.target.as_deref() {
                if target
                    .as_deref()
                    .map_or(false, |target| target != command_target)
                {
                    return false;
                }
            }
            if let Some(command_instance_id) = command.instance_id.as_deref() {
                return instance_id.as_deref() == Some(command_instance_id);
            }
            if let Some(target_browser) = command.target_browser {
                return Some(target_browser) == browser;
            }
            true
        }) else {
            return false;
        };
        command.updated_at_ms = now;
        command.lease_until_ms = None;
        command.result = Some(result.to_string());
        command.message = message;
        command.status = match result {
            "accepted"
                if matches!(
                    command.kind.as_str(),
                    "start_monitoring" | "stop_monitoring"
                ) =>
            {
                HelperCommandStatus::Accepted
            }
            "accepted" => HelperCommandStatus::Acked,
            "started" | "stopped" | "already_stopped" | "cleared" | "focused" | "saved"
            | "updated" | "connected" | "refreshed" | "opened" | "retried" => {
                HelperCommandStatus::Acked
            }
            "window_not_found" | "failed" => HelperCommandStatus::Failed,
            _ => HelperCommandStatus::Failed,
        };
        true
    }

    pub fn record_command_result_for_source(
        &mut self,
        source: &str,
        command_id: &str,
        target: Option<&str>,
        result: &str,
        message: Option<String>,
        instance_id: Option<&str>,
        browser: Option<Browser>,
    ) -> bool {
        let Some(route_source) = GroupSource::from_source_text(source) else {
            return false;
        };
        let target = match target.map(str::trim).filter(|target| !target.is_empty()) {
            Some(target) => match normalize_monitor_target(target) {
                Some(target)
                    if source_for_monitor_target(&target).as_ref() == Some(&route_source) =>
                {
                    Some(target)
                }
                _ => return false,
            },
            None => None,
        };
        let command_source_matches = self
            .runtime
            .pending_commands
            .iter()
            .find(|command| command.id == command_id.trim())
            .map_or(false, |command| {
                command
                    .target
                    .as_deref()
                    .and_then(source_for_monitor_target)
                    .map_or(true, |source| source == route_source)
            });
        if !command_source_matches {
            return false;
        }
        self.record_command_result_for_route(
            command_id,
            target.as_deref(),
            result,
            message,
            instance_id,
            browser,
        )
    }

    pub fn remove_group_and_queue_disconnect(&mut self, group_id: &str) -> Result<(), String> {
        let target = self
            .config
            .group_by_id(group_id)
            .and_then(|group| monitor_target_for_url(&group.url));
        if let Some(target) = target {
            self.queue_command("stop_monitoring", "", Some(&target))?;
            let suppress_until = now_ms().saturating_add(REMOVED_TARGET_SUPPRESS_MS);
            self.runtime
                .removed_targets
                .insert(target.clone(), suppress_until);
            self.runtime.untracked.retain(|entry| {
                monitor_target_for_url(&entry.group_url).as_deref() != Some(target.as_str())
            });
        }

        let slot = self.config.slot_for_group(group_id).map(|a| a.slot);
        self.clear_candidate_reviews_for_group(group_id);
        self.config.groups.retain(|group| group.id != group_id);
        self.config
            .slots
            .retain(|assign| assign.group_id != group_id);
        self.config.ai_desired_profiles.remove(group_id);
        self.config.ai_candidate_review_slots.remove(group_id);
        if let Some(slot) = slot {
            self.runtime.launches.remove(&slot);
            self.runtime.heartbeats.remove(&slot);
            self.runtime.details.remove(&slot);
            self.runtime.slot_instances.remove(&slot);
        }
        Ok(())
    }

    pub fn record_extension_instance(
        &mut self,
        source: &str,
        instance_id: Option<&str>,
        browser: Option<Browser>,
        browser_label: Option<String>,
        browser_user_agent: Option<String>,
        signal_bot: serde_json::Value,
        billing: serde_json::Value,
        delivery_settings: serde_json::Value,
        relay: serde_json::Value,
        telegram_connection: serde_json::Value,
    ) {
        let Some(instance_id) = instance_id.and_then(normalize_instance_id) else {
            return;
        };
        self.runtime.extension_instances.insert(
            instance_id.clone(),
            ExtensionInstance {
                instance_id,
                source: source.to_ascii_lowercase(),
                browser,
                browser_label: browser_label
                    .map(|label| label.trim().chars().take(80).collect::<String>())
                    .filter(|label| !label.is_empty()),
                browser_user_agent: browser_user_agent
                    .map(|ua| ua.chars().take(240).collect::<String>())
                    .filter(|ua| !ua.is_empty()),
                last_seen_at_ms: now_ms(),
                signal_bot,
                billing,
                delivery_settings,
                relay,
                telegram_connection,
            },
        );
    }

    pub fn remember_slot_instance(&mut self, slot: u8, instance_id: Option<&str>) {
        let Some(instance_id) = instance_id.and_then(normalize_instance_id) else {
            return;
        };
        self.runtime.slot_instances.insert(slot, instance_id);
    }

    fn prune_commands(&mut self, now: u64) {
        self.runtime
            .removed_targets
            .retain(|_, suppress_until| now < *suppress_until);
        for command in &mut self.runtime.pending_commands {
            if command.status == HelperCommandStatus::Sent {
                let lease_expired = command
                    .lease_until_ms
                    .map_or(false, |lease_until| now >= lease_until);
                if lease_expired && command.attempts >= COMMAND_MAX_ATTEMPTS {
                    command.status = HelperCommandStatus::Expired;
                    command.updated_at_ms = now;
                    command.lease_until_ms = None;
                    command.result = Some("expired".into());
                    command.message =
                        Some("Command timed out before the extension confirmed it.".into());
                }
            } else if command.status == HelperCommandStatus::Accepted
                && now.saturating_sub(command.updated_at_ms) > COMMAND_ACCEPTED_TIMEOUT_MS
            {
                command.status = HelperCommandStatus::Expired;
                command.updated_at_ms = now;
                command.result = Some("expired".into());
                command.message =
                    Some("The extension accepted the command but did not finish it.".into());
            }
        }
        self.runtime.pending_commands.retain(|command| {
            !command_is_terminal(command.status)
                || now.saturating_sub(command.updated_at_ms) <= COMMAND_TERMINAL_KEEP_MS
        });
    }

    fn command_applies_to_slot(
        &self,
        command: &HelperCommand,
        slot: u8,
        target: Option<&str>,
    ) -> bool {
        if let Some(group_id) = command.group_id.as_deref() {
            return self
                .config
                .slot_for_group(group_id)
                .map_or(false, |assign| assign.slot == slot);
        }
        match (command.target.as_deref(), target) {
            (Some(command_target), Some(target)) => command_target == target,
            (None, _) => false,
            _ => false,
        }
    }

    fn latest_control_for_slot(
        &self,
        slot: u8,
        target: Option<&str>,
        now: u64,
    ) -> Option<SlotControl> {
        let target = target.and_then(normalize_monitor_target);
        let command = self
            .runtime
            .pending_commands
            .iter()
            .filter(|command| {
                matches!(
                    command.kind.as_str(),
                    "start_monitoring"
                        | "stop_monitoring"
                        | "clear_feed"
                        | "focus_window"
                        | "set_filter_profile"
                ) && self.command_applies_to_slot(command, slot, target.as_deref())
            })
            .filter(|command| {
                !command_is_terminal(command.status)
                    || now.saturating_sub(command.updated_at_ms) <= COMMAND_TERMINAL_KEEP_MS
            })
            .max_by_key(|command| command.updated_at_ms)?;
        Some(SlotControl {
            state: command.status,
            command_id: command.id.clone(),
            kind: command.kind.clone(),
            label: command_control_label(command),
            message: command.message.clone(),
            updated_at_ms: command.updated_at_ms,
        })
    }

    fn desired_detail_for_group(&self, group_id: &str) -> Option<SourceDetail> {
        let profile = self.config.ai_desired_profiles.get(group_id)?;
        Some(SourceDetail {
            keywords: profile.keywords.clone(),
            negative_keywords: profile.negative_keywords.clone(),
            match_mode: profile.match_mode.clone(),
            price_min: profile.price_min.clone(),
            price_max: profile.price_max.clone(),
            lookback_ms: profile.lookback_ms,
            signal_bot: serde_json::Value::Null,
            metrics: serde_json::Value::Null,
            diagnostics: serde_json::Value::Null,
            recent_matches: serde_json::Value::Null,
        })
    }

    fn overlay_profile(detail: &mut SourceDetail, profile: &AiFilterProfile) {
        detail.keywords = profile.keywords.clone();
        detail.negative_keywords = profile.negative_keywords.clone();
        detail.match_mode = profile.match_mode.clone();
        detail.price_min = profile.price_min.clone();
        detail.price_max = profile.price_max.clone();
        detail.lookback_ms = profile.lookback_ms;
    }

    fn candidate_review_provider_for_settings(
        &self,
        provider_id: Option<&str>,
    ) -> Option<&AiProviderConfig> {
        if let Some(provider_id) = provider_id.map(str::trim).filter(|value| !value.is_empty()) {
            return self
                .config
                .ai_providers
                .iter()
                .find(|provider| provider.enabled && provider.id == provider_id);
        }
        self.config
            .ai_providers
            .iter()
            .find(|provider| provider.enabled && provider.is_default)
            .or_else(|| {
                self.config
                    .ai_providers
                    .iter()
                    .find(|provider| provider.enabled)
            })
    }

    fn candidate_review_generation_for_group(
        &self,
        group_id: &str,
    ) -> Option<CandidateReviewGeneration> {
        let slot_settings = self.config.ai_candidate_review_slots.get(group_id)?;
        if !slot_settings.enabled {
            return None;
        }
        let profile_id = slot_settings
            .profile_id
            .as_deref()
            .filter(|profile_id| self.config.ai_local_profile_is_available(profile_id))
            .unwrap_or(DEFAULT_AI_PROFILE_ID);
        let (profile_id, profile) = self
            .config
            .ai_candidate_review_profiles
            .get(profile_id)
            .filter(|profile| {
                profile.intent_text.trim().chars().count() >= MIN_AI_REVIEW_INTENT_CHARS
            })
            .map(|profile| (profile_id, profile))?;
        let intent_text = profile.intent_text.trim();
        if intent_text.chars().count() < MIN_AI_REVIEW_INTENT_CHARS {
            return None;
        }
        let provider = self
            .candidate_review_provider_for_settings(profile.provider_id.as_deref())?
            .clone();
        let (generation_key, intent_hash) = candidate_review_generation_key(
            intent_text,
            &provider,
            profile_id,
            profile.strictness.as_deref(),
            profile.review_preset_id.as_deref(),
        );
        Some(CandidateReviewGeneration {
            generation_key,
            intent_hash,
            provider,
            intent_text: intent_text.to_string(),
            profile_id: profile_id.to_string(),
            strictness: profile.strictness.clone(),
            review_preset_id: profile.review_preset_id.clone(),
        })
    }

    pub fn clear_candidate_reviews_for_group(&mut self, group_id: &str) {
        let prefixes = candidate_review_key_prefixes_for_group(group_id);
        self.runtime
            .candidate_reviews
            .retain(|key, _| !prefixes.iter().any(|prefix| key.starts_with(prefix)));
        self.runtime
            .candidate_review_queue
            .retain(|item| item.group_id != group_id);
    }

    pub fn drop_pending_candidate_reviews_for_group(&mut self, group_id: &str) {
        let prefixes = candidate_review_key_prefixes_for_group(group_id);
        self.runtime
            .candidate_review_queue
            .retain(|item| item.group_id != group_id);
        self.runtime.candidate_reviews.retain(|key, entry| {
            !prefixes.iter().any(|prefix| key.starts_with(prefix))
                || matches!(
                    entry.status,
                    CandidateReviewStatus::Reviewed | CandidateReviewStatus::Failed
                )
        });
    }

    pub fn clear_all_candidate_reviews(&mut self) {
        self.runtime.candidate_reviews.clear();
        self.runtime.candidate_review_queue.clear();
    }

    #[allow(dead_code)]
    fn prune_candidate_reviews_for_group(&mut self, group_id: &str) {
        let prefixes = candidate_review_key_prefixes_for_group(group_id);
        let mut keys: Vec<(String, u64)> = self
            .runtime
            .candidate_reviews
            .iter()
            .filter(|(key, _)| prefixes.iter().any(|prefix| key.starts_with(prefix)))
            .map(|(key, entry)| (key.clone(), entry.updated_at_ms))
            .collect();
        if keys.len() <= MAX_AI_REVIEW_RUNTIME_CACHE_PER_GROUP {
            return;
        }
        keys.sort_by_key(|(_, updated_at_ms)| *updated_at_ms);
        let remove_count = keys.len() - MAX_AI_REVIEW_RUNTIME_CACHE_PER_GROUP;
        for (key, _) in keys.into_iter().take(remove_count) {
            self.runtime.candidate_reviews.remove(&key);
        }
    }

    #[allow(dead_code)]
    pub fn set_candidate_review_for_match(
        &mut self,
        group_id: &str,
        item: &serde_json::Value,
        entry: CandidateReviewRuntimeEntry,
    ) -> Option<String> {
        let group = self.config.group_by_id(group_id)?;
        let source_kind = group
            .source
            .clone()
            .or_else(|| source_for_url(&group.url))
            .unwrap_or(GroupSource::Telegram);
        let key = candidate_review_key_for_match(group_id, source_kind, item)?;
        self.runtime.candidate_reviews.insert(key.clone(), entry);
        self.prune_candidate_reviews_for_group(group_id);
        Some(key)
    }

    fn candidate_review_has_generation(&self, key: &str, generation_key: &str) -> bool {
        self.runtime
            .candidate_reviews
            .get(key)
            .and_then(|entry| entry.generation_key.as_deref())
            .map_or(false, |entry_generation_key| {
                entry_generation_key == generation_key
            })
    }

    fn candidate_review_queue_contains(&self, key: &str, generation_key: &str) -> bool {
        self.runtime
            .candidate_review_queue
            .iter()
            .any(|item| item.key == key && item.generation_key == generation_key)
    }

    fn collect_candidate_review_candidates_for_slot(
        &self,
        slot: u8,
        detail: &SourceDetail,
        queued_at_ms: u64,
    ) -> Vec<CandidateReviewQueueItem> {
        let Some(assign) = self.config.slots.iter().find(|assign| assign.slot == slot) else {
            return Vec::new();
        };
        let group_id = assign.group_id.as_str();
        let Some(group) = self.config.group_by_id(group_id) else {
            return Vec::new();
        };
        let Some(generation) = self.candidate_review_generation_for_group(group_id) else {
            return Vec::new();
        };
        let source_kind = group
            .source
            .clone()
            .or_else(|| source_for_url(&group.url))
            .unwrap_or(GroupSource::Telegram);
        let Some(matches) = detail.recent_matches.as_array() else {
            return Vec::new();
        };
        let mut candidates = Vec::new();
        for item in matches {
            if candidates.len() >= MAX_AI_REVIEW_QUEUE_PER_GROUP {
                break;
            }
            let Some(key) = candidate_review_key_for_match(group_id, source_kind.clone(), item)
            else {
                continue;
            };
            let Some(candidate_text) = candidate_review_candidate_text(item) else {
                continue;
            };
            if self.candidate_review_has_generation(&key, &generation.generation_key)
                || self.candidate_review_queue_contains(&key, &generation.generation_key)
                || candidates
                    .iter()
                    .any(|candidate: &CandidateReviewQueueItem| {
                        candidate.key == key
                            && candidate.generation_key == generation.generation_key
                    })
            {
                continue;
            }
            candidates.push(CandidateReviewQueueItem {
                key,
                group_id: group_id.to_string(),
                source_kind: source_kind.clone(),
                local_source_item_id: source_history_local_source_item_id_for_recent_match(
                    source_kind.as_str(),
                    group_id,
                    item,
                ),
                candidate_alias: "candidate_1".into(),
                intent_text: generation.intent_text.clone(),
                candidate_text,
                matched_keyword: match_item_string(
                    item,
                    &["keyword", "matchedKeyword", "matched_keyword"],
                ),
                card_label: Some(group.name.clone()),
                link: candidate_review_link_for_match(item),
                provider: generation.provider.clone(),
                provider_id: generation.provider.id.clone(),
                model_id: generation.provider.model.clone(),
                profile_id: generation.profile_id.clone(),
                intent_hash: generation.intent_hash.clone(),
                prompt_version: CANDIDATE_REVIEW_PROMPT_VERSION.into(),
                generation_key: generation.generation_key.clone(),
                strictness: generation.strictness.clone(),
                review_preset_id: generation.review_preset_id.clone(),
                queued_at_ms,
            });
        }
        candidates
    }

    fn remove_queued_candidate_review_entry_for_item(&mut self, item: &CandidateReviewQueueItem) {
        let should_remove = self
            .runtime
            .candidate_reviews
            .get(&item.key)
            .map_or(false, |entry| {
                entry.status == CandidateReviewStatus::Queued
                    && entry.generation_key.as_deref() == Some(item.generation_key.as_str())
            });
        if should_remove {
            self.runtime.candidate_reviews.remove(&item.key);
        }
    }

    fn enforce_candidate_review_queue_caps(&mut self) {
        let mut counts: HashMap<String, usize> = HashMap::new();
        let mut kept_newest_first = Vec::new();
        let mut removed = Vec::new();
        for item in self.runtime.candidate_review_queue.iter().rev() {
            let count = counts.entry(item.group_id.clone()).or_insert(0);
            if *count < MAX_AI_REVIEW_QUEUE_PER_GROUP {
                *count += 1;
                kept_newest_first.push(item.clone());
            } else {
                removed.push(item.clone());
            }
        }
        let mut kept: VecDeque<CandidateReviewQueueItem> =
            kept_newest_first.into_iter().rev().collect();
        while kept.len() > MAX_AI_REVIEW_QUEUE_GLOBAL {
            if let Some(item) = kept.pop_front() {
                removed.push(item);
            }
        }
        self.runtime.candidate_review_queue = kept;
        for item in removed {
            self.remove_queued_candidate_review_entry_for_item(&item);
        }
    }

    pub fn submit_candidate_review_queue_items(
        &mut self,
        items: Vec<CandidateReviewQueueItem>,
    ) -> usize {
        let mut queued = 0;
        for item in items {
            if self.candidate_review_has_generation(&item.key, &item.generation_key)
                || self.candidate_review_queue_contains(&item.key, &item.generation_key)
            {
                continue;
            }
            self.runtime.candidate_reviews.insert(
                item.key.clone(),
                CandidateReviewRuntimeEntry {
                    status: CandidateReviewStatus::Queued,
                    score: None,
                    decision: None,
                    reason: None,
                    reviewed_at_ms: None,
                    updated_at_ms: item.queued_at_ms,
                    generation_key: Some(item.generation_key.clone()),
                },
            );
            self.runtime.candidate_review_queue.push_back(item);
            queued += 1;
        }
        self.enforce_candidate_review_queue_caps();
        queued
    }

    pub fn enqueue_candidate_reviews_for_group_from_runtime(&mut self, group_id: &str) -> usize {
        let Some(slot) = self
            .config
            .slot_for_group(group_id)
            .map(|assign| assign.slot)
        else {
            return 0;
        };
        let Some(detail) = self.runtime.details.get(&slot).cloned() else {
            return 0;
        };
        let items = self.collect_candidate_review_candidates_for_slot(slot, &detail, now_ms());
        self.submit_candidate_review_queue_items(items)
    }

    pub fn enqueue_candidate_reviews_for_enabled_runtime_feeds(&mut self) -> usize {
        let group_ids = self
            .config
            .ai_candidate_review_slots
            .iter()
            .filter_map(|(group_id, settings)| settings.enabled.then(|| group_id.clone()))
            .collect::<Vec<_>>();
        group_ids
            .iter()
            .map(|group_id| self.enqueue_candidate_reviews_for_group_from_runtime(group_id))
            .sum()
    }

    pub fn claim_next_candidate_review_job(&mut self) -> Option<CandidateReviewQueueItem> {
        while let Some(item) = self.runtime.candidate_review_queue.pop_front() {
            let Some(entry) = self.runtime.candidate_reviews.get_mut(&item.key) else {
                continue;
            };
            if entry.status != CandidateReviewStatus::Queued
                || entry.generation_key.as_deref() != Some(item.generation_key.as_str())
            {
                continue;
            }
            let now = now_ms();
            entry.status = CandidateReviewStatus::Reviewing;
            entry.updated_at_ms = now;
            return Some(item);
        }
        None
    }

    pub fn complete_candidate_review_job(
        &mut self,
        item: &CandidateReviewQueueItem,
        result: Result<AiCandidateReviewResult, String>,
    ) -> bool {
        let entry_generation_matches = self
            .runtime
            .candidate_reviews
            .get(&item.key)
            .and_then(|entry| entry.generation_key.as_deref())
            == Some(item.generation_key.as_str());
        if !entry_generation_matches {
            return false;
        }
        let current_generation = self
            .candidate_review_generation_for_group(&item.group_id)
            .map(|generation| generation.generation_key);
        if current_generation.as_deref() != Some(item.generation_key.as_str()) {
            return false;
        }
        let Some(entry) = self.runtime.candidate_reviews.get_mut(&item.key) else {
            return false;
        };
        let now = now_ms();
        match result {
            Ok(review) => {
                entry.status = CandidateReviewStatus::Reviewed;
                entry.score = Some(review.score.min(100));
                entry.decision = normalize_candidate_review_decision(Some(&review.decision));
                entry.reason = Some(cap_ai_review_reason(&review.reason));
                entry.reviewed_at_ms = Some(now);
                entry.updated_at_ms = now;
            }
            Err(error) => {
                entry.status = CandidateReviewStatus::Failed;
                entry.score = None;
                entry.decision = None;
                entry.reason = Some(cap_ai_review_reason(&error));
                entry.reviewed_at_ms = None;
                entry.updated_at_ms = now;
            }
        }
        self.prune_candidate_reviews_for_group(&item.group_id);
        true
    }

    fn enrich_source_detail_with_candidate_reviews(
        &self,
        group_id: &str,
        detail: &mut SourceDetail,
    ) {
        let slot_enabled = self
            .config
            .ai_candidate_review_slots
            .get(group_id)
            .map_or(false, |settings| settings.enabled);
        let Some(group) = self.config.group_by_id(group_id) else {
            return;
        };
        let source_kind = group
            .source
            .clone()
            .or_else(|| source_for_url(&group.url))
            .unwrap_or(GroupSource::Telegram);
        let Some(matches) = detail.recent_matches.as_array_mut() else {
            return;
        };
        for item in matches {
            let Some(object) = item.as_object_mut() else {
                continue;
            };
            let key = candidate_review_key_for_match(
                group_id,
                source_kind.clone(),
                &serde_json::Value::Object(object.clone()),
            );
            let entry = key
                .as_ref()
                .and_then(|key| self.runtime.candidate_reviews.get(key));
            if entry.is_none() && !slot_enabled {
                continue;
            }
            object.insert(
                "aiReviewStatus".into(),
                serde_json::Value::String(
                    entry
                        .map(|entry| entry.status)
                        .unwrap_or(CandidateReviewStatus::Unscored)
                        .as_str()
                        .into(),
                ),
            );
            if let Some(entry) = entry {
                if let Some(score) = entry.score {
                    object.insert("aiScore".into(), serde_json::Value::from(score));
                }
                if let Some(decision) = entry.decision.as_deref() {
                    object.insert(
                        "aiDecision".into(),
                        serde_json::Value::String(decision.into()),
                    );
                }
                if let Some(reason) = entry.reason.as_deref() {
                    object.insert("aiReason".into(), serde_json::Value::String(reason.into()));
                }
                if let Some(reviewed_at_ms) = entry.reviewed_at_ms {
                    object.insert(
                        "aiReviewedAtMs".into(),
                        serde_json::Value::from(reviewed_at_ms),
                    );
                }
            }
        }
    }

    fn source_detail_for_slot(&self, slot: u8, group_id: &str, now: u64) -> Option<SourceDetail> {
        let live = self.runtime.details.get(&slot).cloned();
        let fresh = self
            .runtime
            .heartbeats
            .get(&slot)
            .map_or(false, |heartbeat| {
                now.saturating_sub(heartbeat.at_ms) <= HEARTBEAT_STALE_MS
            });
        let detail = if fresh {
            live.or_else(|| self.desired_detail_for_group(group_id))
        } else {
            match (live, self.config.ai_desired_profiles.get(group_id)) {
                (Some(mut detail), Some(profile)) => {
                    Self::overlay_profile(&mut detail, profile);
                    Some(detail)
                }
                (Some(detail), None) => Some(detail),
                (None, Some(_)) => self.desired_detail_for_group(group_id),
                (None, None) => None,
            }
        };
        detail.map(|mut detail| {
            self.enrich_source_detail_with_candidate_reviews(group_id, &mut detail);
            detail
        })
    }

    fn prune_expired_pairing(&mut self) {
        let now = now_ms();
        if let Some(pending) = &self.runtime.pending_pairing {
            if now.saturating_sub(pending.created_at_ms) > PAIRING_TTL_MS {
                self.runtime.pending_pairing = None;
            }
        }
    }

    /// A new knock replaces any previous one — there is exactly one
    /// handshake in flight, and it expires after two minutes.
    pub fn start_pairing(&mut self, name: &str, origin: &str) -> String {
        let id = format!("pr_{}", uuid::Uuid::new_v4().simple());
        let name = name.trim();
        self.runtime.pending_pairing = Some(PendingPairing {
            id: id.clone(),
            name: if name.is_empty() {
                "Browser extension".into()
            } else {
                name.chars().take(60).collect()
            },
            origin: origin.chars().take(120).collect(),
            created_at_ms: now_ms(),
            approved: false,
        });
        id
    }

    pub fn approve_pairing(&mut self, id: &str) -> Result<(), String> {
        self.prune_expired_pairing();
        match &mut self.runtime.pending_pairing {
            Some(pending) if pending.id == id => {
                pending.approved = true;
                Ok(())
            }
            _ => Err(
                "This connection request has expired — click Connect in the extension again."
                    .into(),
            ),
        }
    }

    pub fn deny_pairing(&mut self, id: &str) {
        if matches!(&self.runtime.pending_pairing, Some(p) if p.id == id) {
            self.runtime.pending_pairing = None;
        }
    }

    /// One-shot: the first poll after approval receives the token and the
    /// handshake is cleared.
    pub fn poll_pairing(&mut self, id: &str) -> PairingPoll {
        self.prune_expired_pairing();
        match &self.runtime.pending_pairing {
            Some(pending) if pending.id == id => {
                if pending.approved {
                    self.runtime.pending_pairing = None;
                    PairingPoll::Approved(self.config.pairing_token.clone())
                } else {
                    PairingPoll::Pending
                }
            }
            _ => PairingPoll::Gone,
        }
    }

    /// A freshly added group adopts any untracked reports for its URL — the
    /// "paste a link of an already-running session" flow: the slot turns
    /// Active immediately and no duplicate window is ever opened.
    pub fn adopt_untracked_for_slot(&mut self, slot: u8) {
        let Some(target) = self
            .config
            .slots
            .iter()
            .find(|a| a.slot == slot)
            .and_then(|a| self.config.group_by_id(&a.group_id))
            .and_then(|g| monitor_target_for_url(&g.url))
        else {
            return;
        };
        let mut adopted: Option<HeartbeatRecord> = None;
        self.runtime.untracked.retain(|entry| {
            if monitor_target_for_url(&entry.group_url).as_deref() == Some(target.as_str()) {
                let newer = adopted.as_ref().map_or(true, |a| entry.at_ms > a.at_ms);
                if newer {
                    adopted = Some(HeartbeatRecord {
                        at_ms: entry.at_ms,
                        status: entry.status.clone(),
                        source: entry.source.clone(),
                        message: entry.message.clone(),
                        tab_id: None,
                        window_id: None,
                    });
                }
                false
            } else {
                true
            }
        });
        if let Some(heartbeat) = adopted {
            self.runtime.heartbeats.insert(slot, heartbeat);
        }
    }

    pub fn match_slot_by_url(&self, group_url: &str) -> Option<u8> {
        let incoming_target = monitor_target_for_url(group_url);
        for assign in &self.config.slots {
            let Some(group) = self.config.group_by_id(&assign.group_id) else {
                continue;
            };
            if let (Some(a), Some(b)) = (&incoming_target, monitor_target_for_url(&group.url)) {
                if *a == b {
                    return Some(assign.slot);
                }
            }
            if group.url == group_url {
                return Some(assign.slot);
            }
        }
        None
    }

    pub fn slot_for_target(&self, target: &str) -> Option<u8> {
        let target = normalize_monitor_target(target)?;
        self.config.slots.iter().find_map(|assign| {
            let group = self.config.group_by_id(&assign.group_id)?;
            (monitor_target_for_url(&group.url).as_deref() == Some(target.as_str()))
                .then_some(assign.slot)
        })
    }

    pub fn current_slot_status(&self, slot: u8) -> Option<SlotStatus> {
        let assign = self.config.slots.iter().find(|a| a.slot == slot)?;
        Some(slot_status(
            assign.standby,
            self.runtime.launches.get(&slot),
            self.runtime.heartbeats.get(&slot),
            now_ms(),
        ))
    }

    pub fn slot_has_fresh_heartbeat(&self, slot: u8) -> bool {
        let now = now_ms();
        self.runtime
            .heartbeats
            .get(&slot)
            .map_or(false, |heartbeat| {
                now.saturating_sub(heartbeat.at_ms) <= HEARTBEAT_STALE_MS
            })
    }

    pub fn slot_has_recent_launch(&self, slot: u8) -> bool {
        let now = now_ms();
        self.runtime.launches.get(&slot).map_or(false, |launch| {
            now.saturating_sub(launch.at_ms) <= LAUNCH_RETRY_GRACE_MS
        })
    }

    fn remember_slot_browser(&mut self, slot: u8, browser: Option<Browser>) -> bool {
        let Some(browser) = workspace_browser(browser) else {
            return false;
        };
        let Some(group_id) = self
            .config
            .slots
            .iter()
            .find(|assign| assign.slot == slot)
            .map(|assign| assign.group_id.clone())
        else {
            return false;
        };
        let Some(group) = self
            .config
            .groups
            .iter_mut()
            .find(|group| group.id == group_id)
        else {
            return false;
        };
        if group.browser.is_some() {
            return false;
        }
        group.browser = Some(browser);
        true
    }

    fn auto_add_telegram_group(
        &mut self,
        group_url: &str,
        group_name: Option<&str>,
        browser: Option<Browser>,
        allow_removed_target: bool,
    ) -> Option<u8> {
        if source_for_url(group_url) != Some(GroupSource::Telegram) {
            return None;
        }
        let target = monitor_target_for_url(group_url)?;
        if self.removed_target_suppressed(&target) {
            if allow_removed_target {
                self.runtime.removed_targets.remove(&target);
            } else {
                return None;
            }
        }
        if let Some(slot) = self.match_slot_by_url(group_url) {
            self.remember_slot_browser(slot, browser);
            return Some(slot);
        }
        let url = validate_group_url(group_url).ok()?;
        let name = group_name
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .map(|name| name.chars().take(80).collect::<String>())
            .unwrap_or_else(|| target.clone());
        let group_id = format!("g_{}", &uuid::Uuid::new_v4().simple().to_string()[..8]);
        self.config.groups.push(Group {
            id: group_id.clone(),
            name,
            url,
            source: Some(GroupSource::Telegram),
            browser: workspace_browser(browser).or(Some(Browser::Chrome)),
            created_at: now_ms(),
        });
        let slot = self.config.next_free_slot();
        self.config.slots.push(SlotAssign {
            slot,
            group_id,
            standby: false,
        });
        self.runtime.untracked.retain(|entry| {
            monitor_target_for_url(&entry.group_url).as_deref() != Some(target.as_str())
        });
        Some(slot)
    }

    pub fn record_source_status(
        &mut self,
        slot: Option<u8>,
        group_url: &str,
        group_name: Option<String>,
        browser: Option<Browser>,
        allow_removed_target: bool,
        source: String,
        status: String,
        message: Option<String>,
        detail: Option<SourceDetail>,
    ) -> SourceStatusOutcome {
        self.record_source_status_with_scope(
            slot,
            group_url,
            group_name,
            browser,
            allow_removed_target,
            source,
            status,
            message,
            detail,
            None,
            None,
        )
    }

    pub fn record_source_status_with_scope(
        &mut self,
        slot: Option<u8>,
        group_url: &str,
        group_name: Option<String>,
        browser: Option<Browser>,
        allow_removed_target: bool,
        source: String,
        status: String,
        message: Option<String>,
        detail: Option<SourceDetail>,
        tab_id: Option<u64>,
        window_id: Option<u64>,
    ) -> SourceStatusOutcome {
        let reported_source = GroupSource::from_source_text(&source);
        if let (Some(reported), Some(url_source)) = (reported_source, source_for_url(group_url)) {
            if reported != url_source {
                return SourceStatusOutcome {
                    matched_slot: None,
                    config_changed: false,
                    candidate_review_candidates: Vec::new(),
                };
            }
        }
        let mut config_changed = false;
        let mut resolved = slot
            .filter(|s| self.config.slots.iter().any(|a| a.slot == *s))
            .or_else(|| self.match_slot_by_url(group_url));
        if resolved.is_none() {
            let target = monitor_target_for_url(group_url);
            if target
                .as_deref()
                .map_or(false, |target| self.removed_target_suppressed(target))
                && !allow_removed_target
            {
                return SourceStatusOutcome {
                    matched_slot: None,
                    config_changed: false,
                    candidate_review_candidates: Vec::new(),
                };
            }
        }
        let explicit_opened_add = allow_removed_target && status.eq_ignore_ascii_case("opened");
        if resolved.is_none() && (heartbeat_confirms(&status) || explicit_opened_add) {
            if source.eq_ignore_ascii_case(GroupSource::Telegram.as_str()) {
                resolved = self.auto_add_telegram_group(
                    group_url,
                    group_name.as_deref(),
                    browser,
                    allow_removed_target,
                );
                config_changed = resolved.is_some();
            }
        }
        if let Some(slot) = resolved {
            config_changed |= self.remember_slot_browser(slot, browser);
        }
        let had_detail = detail.is_some();
        let matched_slot = self.record_resolved_heartbeat(
            resolved, group_url, group_name, source, status, message, detail, tab_id, window_id,
        );
        let candidate_review_candidates = if had_detail {
            matched_slot
                .and_then(|slot| {
                    self.runtime.details.get(&slot).map(|detail| {
                        self.collect_candidate_review_candidates_for_slot(slot, detail, now_ms())
                    })
                })
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        SourceStatusOutcome {
            matched_slot,
            config_changed,
            candidate_review_candidates,
        }
    }

    pub fn record_heartbeat(
        &mut self,
        slot: Option<u8>,
        group_url: &str,
        group_name: Option<String>,
        source: String,
        status: String,
        message: Option<String>,
        detail: Option<SourceDetail>,
    ) -> Option<u8> {
        self.record_heartbeat_with_scope(
            slot, group_url, group_name, source, status, message, detail, None, None,
        )
    }

    pub fn record_heartbeat_with_scope(
        &mut self,
        slot: Option<u8>,
        group_url: &str,
        group_name: Option<String>,
        source: String,
        status: String,
        message: Option<String>,
        detail: Option<SourceDetail>,
        tab_id: Option<u64>,
        window_id: Option<u64>,
    ) -> Option<u8> {
        let resolved = slot
            .filter(|s| self.config.slots.iter().any(|a| a.slot == *s))
            .or_else(|| self.match_slot_by_url(group_url));
        self.record_resolved_heartbeat(
            resolved, group_url, group_name, source, status, message, detail, tab_id, window_id,
        )
    }

    fn removed_target_suppressed(&mut self, target: &str) -> bool {
        self.prune_commands(now_ms());
        self.runtime.removed_targets.contains_key(target)
    }

    fn record_resolved_heartbeat(
        &mut self,
        resolved: Option<u8>,
        group_url: &str,
        group_name: Option<String>,
        source: String,
        status: String,
        message: Option<String>,
        detail: Option<SourceDetail>,
        tab_id: Option<u64>,
        window_id: Option<u64>,
    ) -> Option<u8> {
        let now = now_ms();
        match resolved {
            Some(slot) => {
                // A closed window invalidates the launch record immediately.
                if heartbeat_reports_closed(&status) {
                    self.runtime.launches.remove(&slot);
                }
                let confirmed = heartbeat_confirms(&status);
                if confirmed {
                    self.clear_start_commands_for_slot(slot);
                }
                self.runtime.heartbeats.insert(
                    slot,
                    HeartbeatRecord {
                        at_ms: now,
                        status,
                        source,
                        message,
                        tab_id,
                        window_id,
                    },
                );
                if let Some(mut detail) = detail {
                    self.apply_pending_term_overrides(slot, &mut detail, now);
                    self.runtime.details.insert(slot, detail);
                }
                if confirmed {
                    self.queue_desired_filter_for_slot(slot);
                }
            }
            None => {
                self.runtime.untracked.push(UntrackedHeartbeat {
                    at_ms: now,
                    group_url: group_url.to_string(),
                    group_name,
                    source,
                    status,
                    message,
                });
                let len = self.runtime.untracked.len();
                if len > 20 {
                    self.runtime.untracked.drain(..len - 20);
                }
            }
        }
        resolved
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn launch() -> LaunchRecord {
        LaunchRecord {
            at_ms: 1_000,
            browser: Browser::Firefox,
        }
    }

    fn heartbeat(at_ms: u64) -> HeartbeatRecord {
        heartbeat_with(at_ms, "active")
    }

    fn heartbeat_with(at_ms: u64, status: &str) -> HeartbeatRecord {
        HeartbeatRecord {
            at_ms,
            status: status.into(),
            source: "telegram".into(),
            message: None,
            tab_id: None,
            window_id: None,
        }
    }

    #[test]
    fn reader_health_detail_surfaces_degraded_state() {
        let detail = SourceDetail {
            diagnostics: serde_json::json!({
                "readerHealth": {
                    "readerState": "degraded",
                    "extractorFailureReason": "containers_without_readable_text"
                }
            }),
            ..SourceDetail::default()
        };

        assert_eq!(
            reader_health_detail(Some(&detail)).as_deref(),
            Some("Reader degraded: message containers found but no readable text.")
        );
    }

    fn state_with_baraholka_slot() -> AppState {
        let mut state = AppState {
            config_path: std::path::PathBuf::new(),
            learning_path: std::path::PathBuf::new(),
            learning_lock: std::sync::Arc::new(std::sync::Mutex::new(())),
            config: crate::config::Config::default(),
            runtime: RuntimeState::default(),
        };
        state.config.groups.push(crate::config::Group {
            id: "g_b".into(),
            name: "Baraholka".into(),
            url: "https://web.telegram.org/k/#@baraholka_tbi".into(),
            source: Some(GroupSource::Telegram),
            browser: Some(Browser::Chrome),
            created_at: 0,
        });
        state.config.slots.push(crate::config::SlotAssign {
            slot: 1,
            group_id: "g_b".into(),
            standby: false,
        });
        state
    }

    fn enable_candidate_review_for_baraholka(state: &mut AppState, intent_text: &str) {
        state.config.ai_providers.push(AiProviderConfig {
            id: "ai_provider".into(),
            kind: crate::ai::AiProviderKind::OpenAi,
            label: "Provider".into(),
            model: "gpt-test".into(),
            base_url: None,
            enabled: true,
            is_default: true,
            has_secret: false,
            created_at: 1,
            updated_at: 1,
        });
        state.config.ai_candidate_review_profiles.insert(
            DEFAULT_AI_PROFILE_ID.into(),
            crate::config::CandidateReviewProfileSettings {
                intent_text: intent_text.into(),
                updated_at_ms: Some(1),
                provider_id: None,
                strictness: None,
                review_preset_id: None,
            },
        );
        state.config.ai_candidate_review_slots.insert(
            "g_b".into(),
            crate::config::CandidateReviewSlotSettings {
                enabled: true,
                profile_id: Some(DEFAULT_AI_PROFILE_ID.into()),
                sort_mode: Some("ai".into()),
            },
        );
    }

    fn reviewed_entry_for_current_generation(
        state: &AppState,
        group_id: &str,
        score: u8,
        decision: &str,
    ) -> CandidateReviewRuntimeEntry {
        let mut entry =
            CandidateReviewRuntimeEntry::reviewed(score, decision, Some("Already reviewed."), 1234);
        entry.generation_key = state
            .candidate_review_generation_for_group(group_id)
            .map(|generation| generation.generation_key);
        entry
    }

    fn state_with_three_slots() -> AppState {
        let mut state = AppState {
            config_path: std::path::PathBuf::new(),
            learning_path: std::path::PathBuf::new(),
            learning_lock: std::sync::Arc::new(std::sync::Mutex::new(())),
            config: crate::config::Config::default(),
            runtime: RuntimeState::default(),
        };
        for i in 1..=3 {
            state.config.groups.push(crate::config::Group {
                id: format!("g{i}"),
                name: format!("Group {i}"),
                url: format!("https://web.telegram.org/k/#@group{i}"),
                source: Some(GroupSource::Telegram),
                browser: Some(Browser::Chrome),
                created_at: 0,
            });
            state.config.slots.push(crate::config::SlotAssign {
                slot: i,
                group_id: format!("g{i}"),
                standby: false,
            });
        }
        state
    }

    #[test]
    fn status_table() {
        let now = 100_000;
        // standby wins over everything
        assert_eq!(
            slot_status(true, Some(&launch()), Some(&heartbeat(now)), now),
            SlotStatus::Standby
        );
        // fresh healthy heartbeat = active, launched or not
        assert_eq!(
            slot_status(false, Some(&launch()), Some(&heartbeat(now - 89_999)), now),
            SlotStatus::Active
        );
        assert_eq!(
            slot_status(false, None, Some(&heartbeat(now)), now),
            SlotStatus::Active
        );
        // stale heartbeat decays to opened (launched) or never_opened
        assert_eq!(
            slot_status(false, Some(&launch()), Some(&heartbeat(now - 90_001)), now),
            SlotStatus::Opened
        );
        assert_eq!(
            slot_status(false, None, Some(&heartbeat(now - 90_001)), now),
            SlotStatus::NeverOpened
        );
        // launched, no heartbeat = opened
        assert_eq!(
            slot_status(false, Some(&launch()), None, now),
            SlotStatus::Opened
        );
        // nothing = never opened
        assert_eq!(slot_status(false, None, None, now), SlotStatus::NeverOpened);
        // Closed-window reports are fresh, but they explicitly mean the source is gone.
        assert_eq!(
            slot_status(
                false,
                Some(&launch()),
                Some(&heartbeat_with(now, "window_closed")),
                now
            ),
            SlotStatus::NeverOpened
        );
    }

    #[test]
    fn reorder_slots_moves_runtime_records_with_groups() {
        let mut state = state_with_three_slots();
        state.runtime.launches.insert(1, launch());
        state.runtime.heartbeats.insert(2, heartbeat(2_000));
        state.runtime.details.insert(
            3,
            SourceDetail {
                keywords: vec!["group3".into()],
                ..SourceDetail::default()
            },
        );

        state
            .reorder_slots_by_group_ids(&["g3".into(), "g1".into(), "g2".into()])
            .unwrap();

        let order: Vec<&str> = state
            .config
            .slots
            .iter()
            .map(|slot| slot.group_id.as_str())
            .collect();
        assert_eq!(order, vec!["g3", "g1", "g2"]);
        assert!(state.runtime.details.contains_key(&1));
        assert!(state.runtime.launches.contains_key(&2));
        assert!(state.runtime.heartbeats.contains_key(&3));
        assert!(!state.runtime.launches.contains_key(&1));
        assert!(!state.runtime.heartbeats.contains_key(&2));
        assert!(!state.runtime.details.contains_key(&3));
    }

    #[test]
    fn command_queue_rules() {
        let mut state = AppState {
            config_path: std::path::PathBuf::new(),
            learning_path: std::path::PathBuf::new(),
            learning_lock: std::sync::Arc::new(std::sync::Mutex::new(())),
            config: crate::config::Config::default(),
            runtime: RuntimeState::default(),
        };
        assert!(state
            .queue_command("add_keyword", "велосипед", None)
            .is_ok());
        assert!(state.queue_command("add_negative", "agency", None).is_ok());
        // duplicate (case-insensitive) is silently ignored, not duplicated
        assert!(state
            .queue_command("add_keyword", "ВЕЛОСИПЕД", None)
            .is_ok());
        assert_eq!(state.runtime.pending_commands.len(), 2);
        // invalid inputs rejected
        assert!(state.queue_command("add_keyword", "  ", None).is_err());
        assert!(state.queue_command("delete_everything", "x", None).is_err());
        assert!(state
            .queue_command("add_keyword", &"x".repeat(81), None)
            .is_err());
        assert!(state
            .queue_command("set_keywords", "x", Some("#__proto__"))
            .is_err());
        // per-group control commands need a target
        assert!(state.queue_command("stop_monitoring", "", None).is_err());
        assert!(state
            .queue_command("stop_monitoring", "", Some("#@baraholka_tbi"))
            .is_ok());
        assert!(state
            .queue_command("start_monitoring", "", Some("#@baraholka_tbi"))
            .is_ok());
        assert!(state.queue_command("clear_feed", "", None).is_err());
        assert!(state
            .queue_command("clear_feed", "", Some("#@baraholka_tbi"))
            .is_ok());
        assert!(state.queue_command("focus_window", "", None).is_err());
        // a newer full-list command supersedes the queued one of the same kind
        assert!(state.queue_command("set_keywords", "a, b", None).is_ok());
        assert!(state.queue_command("set_keywords", "a, b, c", None).is_ok());
        assert!(state
            .queue_command("set_keywords", "iphone", Some("#@group_a"))
            .is_ok());
        assert!(state
            .queue_command("set_keywords", "not iphone", Some("#@group_b"))
            .is_ok());
        assert!(state
            .queue_command("set_keywords", "macbook", Some("#@group_a"))
            .is_ok());
        let kinds: Vec<&str> = state
            .runtime
            .pending_commands
            .iter()
            .filter(|c| c.kind == "set_keywords")
            .map(|c| c.value.as_str())
            .collect();
        assert_eq!(kinds, vec!["a, b, c", "not iphone", "macbook"]);
        // empty set_keywords (= clear) is allowed
        assert!(state.queue_command("set_keywords", "", None).is_ok());
        assert!(state
            .queue_command("set_negative_keywords", "sold, agency", None)
            .is_ok());
        assert!(state
            .queue_command("set_negative_keywords", "sold", None)
            .is_ok());
        let negative_kinds: Vec<&str> = state
            .runtime
            .pending_commands
            .iter()
            .filter(|c| c.kind == "set_negative_keywords")
            .map(|c| c.value.as_str())
            .collect();
        assert_eq!(negative_kinds, vec!["sold"]);
        // claim leases commands without deleting them; a second immediate claim
        // does not duplicate delivery.
        let claimed = state.claim_commands("telegram", 20);
        assert_eq!(claimed.len(), 9);
        assert!(state.claim_commands("telegram", 20).is_empty());
        assert!(state
            .runtime
            .pending_commands
            .iter()
            .all(|command| command.status == HelperCommandStatus::Sent));
    }

    #[test]
    fn pending_term_edits_survive_stale_source_detail() {
        let mut state = state_with_baraholka_slot();
        state.runtime.details.insert(
            1,
            SourceDetail {
                keywords: vec!["куплю".into(), "ищу".into()],
                negative_keywords: vec!["agency".into()],
                ..SourceDetail::default()
            },
        );

        let id = state
            .queue_command("set_keywords", "rent, sublet", Some("#@baraholka_tbi"))
            .unwrap();
        assert_eq!(
            state.runtime.details.get(&1).unwrap().keywords,
            vec!["rent", "sublet"]
        );

        state.record_heartbeat(
            None,
            "https://web.telegram.org/k/#@baraholka_tbi",
            Some("Baraholka".into()),
            "telegram".into(),
            "active".into(),
            None,
            Some(SourceDetail {
                keywords: vec!["куплю".into(), "ищу".into()],
                negative_keywords: vec!["agency".into()],
                ..SourceDetail::default()
            }),
        );
        assert_eq!(
            state.runtime.details.get(&1).unwrap().keywords,
            vec!["rent", "sublet"]
        );

        assert!(state.record_command_result_for_route(
            &id,
            Some("#@baraholka_tbi"),
            "accepted",
            None,
            None,
            Some(Browser::Chrome),
        ));
        state.record_heartbeat(
            None,
            "https://web.telegram.org/k/#@baraholka_tbi",
            Some("Baraholka".into()),
            "telegram".into(),
            "active".into(),
            None,
            Some(SourceDetail {
                keywords: vec!["куплю".into(), "ищу".into()],
                negative_keywords: vec!["agency".into()],
                ..SourceDetail::default()
            }),
        );
        assert_eq!(
            state.runtime.details.get(&1).unwrap().keywords,
            vec!["rent", "sublet"]
        );

        state
            .queue_command("set_keywords", "", Some("#@baraholka_tbi"))
            .unwrap();
        state.record_heartbeat(
            None,
            "https://web.telegram.org/k/#@baraholka_tbi",
            Some("Baraholka".into()),
            "telegram".into(),
            "active".into(),
            None,
            Some(SourceDetail {
                keywords: vec!["куплю".into(), "ищу".into()],
                negative_keywords: vec!["agency".into()],
                ..SourceDetail::default()
            }),
        );
        assert!(state.runtime.details.get(&1).unwrap().keywords.is_empty());

        state
            .queue_command(
                "set_negative_keywords",
                "broker, sold",
                Some("#@baraholka_tbi"),
            )
            .unwrap();
        state.record_heartbeat(
            None,
            "https://web.telegram.org/k/#@baraholka_tbi",
            Some("Baraholka".into()),
            "telegram".into(),
            "active".into(),
            None,
            Some(SourceDetail {
                keywords: vec![],
                negative_keywords: vec!["agency".into()],
                ..SourceDetail::default()
            }),
        );
        assert_eq!(
            state.runtime.details.get(&1).unwrap().negative_keywords,
            vec!["broker", "sold"]
        );
    }

    #[test]
    fn group_scoped_profile_override_does_not_bleed_to_duplicate_target() {
        let mut state = state_with_baraholka_slot();
        state.config.groups.push(crate::config::Group {
            id: "g_dup".into(),
            name: "Duplicate Baraholka".into(),
            url: "https://web.telegram.org/k/#@baraholka_tbi".into(),
            source: Some(GroupSource::Telegram),
            browser: Some(Browser::Firefox),
            created_at: 0,
        });
        state.config.slots.push(crate::config::SlotAssign {
            slot: 2,
            group_id: "g_dup".into(),
            standby: false,
        });
        state.runtime.heartbeats.insert(2, heartbeat(now_ms()));
        let payload = r#"{"keywords":"rent, sublet","negativeKeywords":"sold","matchMode":"all"}"#;
        let command = state
            .prepare_group_filter_profile_command("g_dup", payload)
            .unwrap()
            .unwrap();
        state.queue_prepared_command(command).unwrap();

        let old_detail = SourceDetail {
            keywords: vec!["old".into()],
            negative_keywords: vec!["agency".into()],
            match_mode: "any".into(),
            ..SourceDetail::default()
        };
        state.record_heartbeat(
            Some(1),
            "https://web.telegram.org/k/#@baraholka_tbi",
            None,
            "telegram".into(),
            "active".into(),
            None,
            Some(old_detail.clone()),
        );
        state.record_heartbeat(
            Some(2),
            "https://web.telegram.org/k/#@baraholka_tbi",
            None,
            "telegram".into(),
            "active".into(),
            None,
            Some(old_detail),
        );

        assert_eq!(state.runtime.details.get(&1).unwrap().keywords, vec!["old"]);
        assert_eq!(
            state.runtime.details.get(&2).unwrap().keywords,
            vec!["rent", "sublet"]
        );
        assert_eq!(
            state.runtime.details.get(&2).unwrap().negative_keywords,
            vec!["sold"]
        );
    }

    #[test]
    fn remove_group_queues_disconnect_before_deleting_card() {
        let mut state = AppState {
            config_path: std::path::PathBuf::new(),
            learning_path: std::path::PathBuf::new(),
            learning_lock: std::sync::Arc::new(std::sync::Mutex::new(())),
            config: crate::config::Config::default(),
            runtime: RuntimeState::default(),
        };
        state.config.groups.push(crate::config::Group {
            id: "g_b".into(),
            name: "Baraholka".into(),
            url: "https://web.telegram.org/k/#@baraholka_tbi".into(),
            source: Some(GroupSource::Telegram),
            browser: Some(Browser::Chrome),
            created_at: 0,
        });
        state.config.slots.push(crate::config::SlotAssign {
            slot: 1,
            group_id: "g_b".into(),
            standby: false,
        });
        state.runtime.launches.insert(1, launch());
        state.runtime.heartbeats.insert(1, heartbeat(now_ms()));
        state.runtime.details.insert(
            1,
            SourceDetail {
                keywords: vec!["iphone".into()],
                ..SourceDetail::default()
            },
        );

        state.remove_group_and_queue_disconnect("g_b").unwrap();

        assert!(state.config.groups.is_empty());
        assert!(state.config.slots.is_empty());
        assert!(!state.runtime.launches.contains_key(&1));
        assert!(!state.runtime.heartbeats.contains_key(&1));
        assert!(!state.runtime.details.contains_key(&1));
        assert_eq!(state.runtime.pending_commands.len(), 1);
        let command = &state.runtime.pending_commands[0];
        assert_eq!(command.kind, "stop_monitoring");
        assert_eq!(command.target.as_deref(), Some("#@baraholka_tbi"));
        assert!(state
            .runtime
            .removed_targets
            .contains_key("#@baraholka_tbi"));
    }

    #[test]
    fn removed_group_does_not_auto_add_from_late_active_status() {
        let mut state = AppState {
            config_path: std::path::PathBuf::new(),
            learning_path: std::path::PathBuf::new(),
            learning_lock: std::sync::Arc::new(std::sync::Mutex::new(())),
            config: crate::config::Config::default(),
            runtime: RuntimeState::default(),
        };
        state.config.groups.push(crate::config::Group {
            id: "g_b".into(),
            name: "Baraholka".into(),
            url: "https://web.telegram.org/k/#@baraholka_tbi".into(),
            source: Some(GroupSource::Telegram),
            browser: Some(Browser::Chrome),
            created_at: 0,
        });
        state.config.slots.push(crate::config::SlotAssign {
            slot: 1,
            group_id: "g_b".into(),
            standby: false,
        });

        state.remove_group_and_queue_disconnect("g_b").unwrap();
        let outcome = state.record_source_status(
            None,
            "https://web.telegram.org/a/#@BARAHOLKA_TBI",
            Some("Baraholka".into()),
            None,
            false,
            "telegram".into(),
            "active".into(),
            Some("Late heartbeat.".into()),
            None,
        );

        assert_eq!(outcome.matched_slot, None);
        assert!(!outcome.config_changed);
        assert!(state.config.groups.is_empty());
        assert!(state.config.slots.is_empty());
        assert!(state.runtime.untracked.is_empty());
    }

    #[test]
    fn explicit_reconnect_can_auto_add_removed_group() {
        let mut state = AppState {
            config_path: std::path::PathBuf::new(),
            learning_path: std::path::PathBuf::new(),
            learning_lock: std::sync::Arc::new(std::sync::Mutex::new(())),
            config: crate::config::Config::default(),
            runtime: RuntimeState::default(),
        };
        state.config.groups.push(crate::config::Group {
            id: "g_b".into(),
            name: "Baraholka".into(),
            url: "https://web.telegram.org/k/#@baraholka_tbi".into(),
            source: Some(GroupSource::Telegram),
            browser: Some(Browser::Chrome),
            created_at: 0,
        });
        state.config.slots.push(crate::config::SlotAssign {
            slot: 1,
            group_id: "g_b".into(),
            standby: false,
        });

        state.remove_group_and_queue_disconnect("g_b").unwrap();
        assert!(state
            .runtime
            .removed_targets
            .contains_key("#@baraholka_tbi"));

        let outcome = state.record_source_status(
            None,
            "https://web.telegram.org/k/#@BARAHOLKA_TBI",
            Some("Baraholka".into()),
            Some(Browser::Edge),
            true,
            "telegram".into(),
            "active".into(),
            Some("Reconnect heartbeat.".into()),
            None,
        );

        assert_eq!(outcome.matched_slot, Some(1));
        assert!(outcome.config_changed);
        assert_eq!(state.config.groups.len(), 1);
        assert_eq!(state.config.slots.len(), 1);
        assert_eq!(state.config.groups[0].browser, Some(Browser::Edge));
        assert!(!state
            .runtime
            .removed_targets
            .contains_key("#@baraholka_tbi"));
    }

    #[test]
    fn stopped_source_status_does_not_auto_add_unknown_group() {
        let mut state = AppState {
            config_path: std::path::PathBuf::new(),
            learning_path: std::path::PathBuf::new(),
            learning_lock: std::sync::Arc::new(std::sync::Mutex::new(())),
            config: crate::config::Config::default(),
            runtime: RuntimeState::default(),
        };

        let outcome = state.record_source_status(
            None,
            "https://web.telegram.org/k/#@baraholka_tbi",
            Some("Baraholka".into()),
            None,
            false,
            "telegram".into(),
            "stopped".into(),
            Some("Monitoring stopped.".into()),
            None,
        );

        assert_eq!(outcome.matched_slot, None);
        assert!(!outcome.config_changed);
        assert!(state.config.groups.is_empty());
        assert_eq!(state.runtime.untracked.len(), 1);
    }

    #[test]
    fn auto_adds_trusted_telegram_source_status_once() {
        let mut state = AppState {
            config_path: std::path::PathBuf::new(),
            learning_path: std::path::PathBuf::new(),
            learning_lock: std::sync::Arc::new(std::sync::Mutex::new(())),
            config: crate::config::Config::default(),
            runtime: RuntimeState::default(),
        };
        let first = state.record_source_status(
            None,
            "https://web.telegram.org/k/#@baraholka_tbi",
            Some("Baraholka".into()),
            Some(Browser::Edge),
            false,
            "telegram".into(),
            "active".into(),
            Some("Monitoring active.".into()),
            None,
        );
        assert_eq!(first.matched_slot, Some(1));
        assert!(first.config_changed);
        assert_eq!(state.config.groups.len(), 1);
        assert_eq!(state.config.groups[0].name, "Baraholka");
        assert_eq!(state.config.groups[0].browser, Some(Browser::Edge));
        assert_eq!(state.config.slots.len(), 1);
        assert_eq!(state.snapshot().slots[0].browser, Browser::Edge);
        assert_eq!(state.runtime.heartbeats.get(&1).unwrap().status, "active");

        let second = state.record_source_status(
            None,
            "https://web.telegram.org/a/#@BARAHOLKA_TBI",
            Some("Duplicate".into()),
            Some(Browser::Chrome),
            false,
            "telegram".into(),
            "active".into(),
            None,
            None,
        );
        assert_eq!(second.matched_slot, Some(1));
        assert!(!second.config_changed);
        assert_eq!(state.config.groups.len(), 1);
        assert_eq!(state.config.groups[0].browser, Some(Browser::Edge));
    }

    #[test]
    fn unsupported_facebook_source_status_does_not_auto_add_or_record() {
        let mut state = AppState {
            config_path: std::path::PathBuf::new(),
            learning_path: std::path::PathBuf::new(),
            learning_lock: std::sync::Arc::new(std::sync::Mutex::new(())),
            config: crate::config::Config::default(),
            runtime: RuntimeState::default(),
        };
        let first = state.record_source_status(
            None,
            "https://www.facebook.com/groups/NYC.Marketplace/permalink/123",
            Some("NYC Marketplace".into()),
            Some(Browser::Edge),
            false,
            "facebook".into(),
            "active".into(),
            Some("Monitoring active.".into()),
            None,
        );
        assert_eq!(first.matched_slot, None);
        assert!(!first.config_changed);
        assert!(state.config.groups.is_empty());
        assert!(state.runtime.heartbeats.is_empty());
    }

    #[test]
    fn old_unsupported_source_rows_are_hidden_from_snapshot() {
        let mut state = AppState {
            config_path: std::path::PathBuf::new(),
            learning_path: std::path::PathBuf::new(),
            learning_lock: std::sync::Arc::new(std::sync::Mutex::new(())),
            config: crate::config::Config::default(),
            runtime: RuntimeState::default(),
        };
        state.config.groups.push(crate::config::Group {
            id: "old_facebook".into(),
            name: "Old unsupported source".into(),
            url: "https://www.facebook.com/groups/legacy".into(),
            source: Some(GroupSource::Facebook),
            browser: Some(Browser::Chrome),
            created_at: 0,
        });
        state.config.groups.push(crate::config::Group {
            id: "old_unknown".into(),
            name: "Old unknown source".into(),
            url: "https://example.test/source".into(),
            source: Some(GroupSource::Unsupported("legacy_custom".into())),
            browser: Some(Browser::Chrome),
            created_at: 0,
        });
        state.config.groups.push(crate::config::Group {
            id: "telegram".into(),
            name: "Telegram".into(),
            url: "https://web.telegram.org/k/#@telegram".into(),
            source: Some(GroupSource::Telegram),
            browser: Some(Browser::Chrome),
            created_at: 0,
        });
        state.config.slots.push(crate::config::SlotAssign {
            slot: 1,
            group_id: "old_facebook".into(),
            standby: false,
        });
        state.config.slots.push(crate::config::SlotAssign {
            slot: 2,
            group_id: "old_unknown".into(),
            standby: false,
        });
        state.config.slots.push(crate::config::SlotAssign {
            slot: 3,
            group_id: "telegram".into(),
            standby: false,
        });

        let snapshot = state.snapshot();

        assert_eq!(state.config.groups.len(), 3);
        assert_eq!(snapshot.slots.len(), 1);
        assert_eq!(snapshot.slots[0].group_id, "telegram");
    }

    #[test]
    fn facebook_source_cannot_repaint_telegram_cards() {
        let mut state = state_with_baraholka_slot();
        let outcome = state.record_source_status(
            None,
            "https://web.telegram.org/k/#@baraholka_tbi",
            Some("Wrong source".into()),
            Some(Browser::Chrome),
            false,
            "facebook".into(),
            "active".into(),
            Some("Should not apply.".into()),
            None,
        );
        assert_eq!(outcome.matched_slot, None);
        assert!(!outcome.config_changed);
        assert!(state.runtime.heartbeats.is_empty());
    }

    #[test]
    fn existing_group_browser_is_filled_once_not_repainted() {
        let mut state = state_with_baraholka_slot();
        state.config.browser = Browser::Edge;
        state.config.groups[0].browser = None;
        assert_eq!(state.snapshot().slots[0].browser, Browser::Chrome);

        let first = state.record_source_status(
            None,
            "https://web.telegram.org/k/#@baraholka_tbi",
            Some("Baraholka".into()),
            Some(Browser::Chrome),
            false,
            "telegram".into(),
            "active".into(),
            None,
            None,
        );
        assert_eq!(first.matched_slot, Some(1));
        assert!(first.config_changed);
        assert_eq!(state.config.groups[0].browser, Some(Browser::Chrome));

        let second = state.record_source_status(
            None,
            "https://web.telegram.org/a/#@BARAHOLKA_TBI",
            Some("Baraholka".into()),
            Some(Browser::Edge),
            false,
            "telegram".into(),
            "active".into(),
            None,
            None,
        );
        assert_eq!(second.matched_slot, Some(1));
        assert!(!second.config_changed);
        assert_eq!(state.config.groups[0].browser, Some(Browser::Chrome));
    }

    #[test]
    fn snapshot_prefers_live_extension_browser_for_connected_slot() {
        let mut state = state_with_baraholka_slot();
        state.config.groups[0].browser = Some(Browser::Firefox);
        state.record_extension_instance(
            "telegram",
            Some("gsi_chrome_profile"),
            Some(Browser::Chrome),
            Some("Chrome".into()),
            None,
            serde_json::Value::Null,
            serde_json::Value::Null,
            serde_json::Value::Null,
            serde_json::Value::Null,
            serde_json::Value::Null,
        );
        let outcome = state.record_source_status(
            None,
            "https://web.telegram.org/k/#@baraholka_tbi",
            Some("Baraholka".into()),
            Some(Browser::Chrome),
            false,
            "telegram".into(),
            "active".into(),
            None,
            None,
        );
        assert_eq!(outcome.matched_slot, Some(1));
        state.remember_slot_instance(1, Some("gsi_chrome_profile"));

        let snapshot = state.snapshot();
        assert_eq!(snapshot.slots[0].status, SlotStatus::Active);
        assert_eq!(snapshot.slots[0].browser, Browser::Chrome);
        assert_eq!(state.config.groups[0].browser, Some(Browser::Firefox));
    }

    #[test]
    fn auto_add_rejects_invalid_telegram_scope() {
        let mut state = AppState {
            config_path: std::path::PathBuf::new(),
            learning_path: std::path::PathBuf::new(),
            learning_lock: std::sync::Arc::new(std::sync::Mutex::new(())),
            config: crate::config::Config::default(),
            runtime: RuntimeState::default(),
        };
        for url in [
            "https://web.telegram.org/k/#__proto__",
            "https://web.telegram.org/k/#@ab",
            "https://web.telegram.org/k/#-12",
            "https://example.com/k/#@valid_name",
        ] {
            let outcome = state.record_source_status(
                None,
                url,
                None,
                None,
                false,
                "telegram".into(),
                "active".into(),
                None,
                None,
            );
            assert_eq!(outcome.matched_slot, None, "{url}");
            assert!(!outcome.config_changed, "{url}");
        }
        assert!(state.config.groups.is_empty());
        assert_eq!(state.runtime.untracked.len(), 4);
    }

    #[test]
    fn command_claim_ack_and_retry_state() {
        let mut state = AppState {
            config_path: std::path::PathBuf::new(),
            learning_path: std::path::PathBuf::new(),
            learning_lock: std::sync::Arc::new(std::sync::Mutex::new(())),
            config: crate::config::Config::default(),
            runtime: RuntimeState::default(),
        };
        let id = state
            .queue_command("start_monitoring", "", Some("#@baraholka_tbi"))
            .unwrap();
        let claimed = state.claim_commands("telegram", 10);
        assert_eq!(claimed.len(), 1);
        assert_eq!(claimed[0].id, id);
        assert_eq!(claimed[0].attempts, 1);
        assert!(state.claim_commands("telegram", 10).is_empty());

        let command = state
            .runtime
            .pending_commands
            .iter_mut()
            .find(|command| command.id == id)
            .unwrap();
        command.lease_until_ms = Some(now_ms().saturating_sub(1));
        let retry = state.claim_commands("telegram", 10);
        assert_eq!(retry.len(), 1);
        assert_eq!(retry[0].attempts, 2);

        assert!(!state.record_command_result(
            "cmd_wrong",
            Some("#@baraholka_tbi"),
            "started",
            None
        ));
        assert!(state.record_command_result(&id, Some("#@baraholka_tbi"), "accepted", None));
        let command = state
            .runtime
            .pending_commands
            .iter()
            .find(|command| command.id == id)
            .unwrap();
        assert_eq!(command.status, HelperCommandStatus::Accepted);
        assert!(state.record_command_result(
            &id,
            Some("#@baraholka_tbi"),
            "started",
            Some("ok".into())
        ));
        let command = state
            .runtime
            .pending_commands
            .iter()
            .find(|command| command.id == id)
            .unwrap();
        assert_eq!(command.status, HelperCommandStatus::Acked);
        assert_eq!(command.result.as_deref(), Some("started"));
    }

    #[test]
    fn extension_registry_stores_browser_instances_separately() {
        let mut state = AppState {
            config_path: std::path::PathBuf::new(),
            learning_path: std::path::PathBuf::new(),
            learning_lock: std::sync::Arc::new(std::sync::Mutex::new(())),
            config: crate::config::Config::default(),
            runtime: RuntimeState::default(),
        };
        for (id, browser, label) in [
            ("gsi_chrome_instance", Browser::Chrome, "Chrome"),
            ("gsi_edge_instance", Browser::Edge, "Edge"),
            ("gsi_firefox_instance", Browser::Firefox, "Firefox"),
        ] {
            state.record_extension_instance(
                "telegram",
                Some(id),
                Some(browser),
                Some(label.into()),
                Some(format!("{label} test ua")),
                serde_json::json!({ "connected": browser == Browser::Chrome }),
                serde_json::json!({ "active": true }),
                serde_json::json!({ "browserNotificationsEnabled": false }),
                serde_json::json!({ "enabled": true }),
                serde_json::json!({ "connected": true }),
            );
        }

        let snapshot = state.snapshot();
        assert_eq!(snapshot.extension_instances.len(), 3);
        assert!(snapshot.extension_instances.iter().any(|instance| {
            instance.instance_id == "gsi_chrome_instance"
                && instance.browser == Some(Browser::Chrome)
        }));
        assert!(snapshot.extension_instances.iter().any(|instance| {
            instance.instance_id == "gsi_edge_instance" && instance.browser == Some(Browser::Edge)
        }));
        assert!(snapshot.extension_instances.iter().any(|instance| {
            instance.instance_id == "gsi_firefox_instance"
                && instance.browser == Some(Browser::Firefox)
        }));
    }

    #[test]
    fn group_commands_route_only_to_intended_instance_or_browser() {
        let mut state = state_with_three_slots();
        state.config.groups[1].browser = Some(Browser::Edge);
        state.config.groups[2].browser = Some(Browser::Firefox);
        state.remember_slot_instance(2, Some("gsi_edge_profile"));

        let id = state
            .queue_command("start_monitoring", "", Some("#@group2"))
            .unwrap();
        assert!(state
            .claim_commands_for_route(
                "telegram",
                Some("gsi_chrome_profile"),
                Some(Browser::Chrome),
                10
            )
            .is_empty());
        let claimed = state.claim_commands_for_route(
            "telegram",
            Some("gsi_edge_profile"),
            Some(Browser::Edge),
            10,
        );
        assert_eq!(claimed.len(), 1);
        assert_eq!(claimed[0].id, id);
        assert_eq!(claimed[0].instance_id.as_deref(), Some("gsi_edge_profile"));
        assert!(!state.record_command_result_for_route(
            &id,
            Some("#@group2"),
            "started",
            None,
            Some("gsi_chrome_profile"),
            Some(Browser::Chrome),
        ));
        assert!(state.record_command_result_for_route(
            &id,
            Some("#@group2"),
            "started",
            None,
            Some("gsi_edge_profile"),
            Some(Browser::Edge),
        ));

        let id = state
            .queue_command("focus_window", "", Some("#@group3"))
            .unwrap();
        assert!(state
            .claim_commands_for_route("telegram", None, Some(Browser::Chrome), 10)
            .is_empty());
        let claimed = state.claim_commands_for_route("telegram", None, Some(Browser::Firefox), 10);
        assert_eq!(claimed.len(), 1);
        assert_eq!(claimed[0].id, id);
        assert_eq!(claimed[0].target_browser, Some(Browser::Firefox));
        assert!(!state.record_command_result_for_route(
            &id,
            Some("#@group3"),
            "focused",
            None,
            None,
            Some(Browser::Chrome),
        ));
        assert!(state.record_command_result_for_route(
            &id,
            Some("#@group3"),
            "focused",
            None,
            None,
            Some(Browser::Firefox),
        ));
    }

    #[test]
    fn instance_level_commands_do_not_run_on_wrong_instance() {
        let mut state = AppState {
            config_path: std::path::PathBuf::new(),
            learning_path: std::path::PathBuf::new(),
            learning_lock: std::sync::Arc::new(std::sync::Mutex::new(())),
            config: crate::config::Config::default(),
            runtime: RuntimeState::default(),
        };
        state.record_extension_instance(
            "telegram",
            Some("gsi_chrome_profile"),
            Some(Browser::Chrome),
            Some("Chrome".into()),
            None,
            serde_json::Value::Null,
            serde_json::Value::Null,
            serde_json::Value::Null,
            serde_json::Value::Null,
            serde_json::Value::Null,
        );
        state.record_extension_instance(
            "telegram",
            Some("gsi_edge_profile"),
            Some(Browser::Edge),
            Some("Edge".into()),
            None,
            serde_json::Value::Null,
            serde_json::Value::Null,
            serde_json::Value::Null,
            serde_json::Value::Null,
            serde_json::Value::Null,
        );

        let id = state
            .queue_instance_command("gsi_edge_profile", "set_browser_notifications", "true")
            .unwrap();
        assert!(state
            .claim_commands_for_route(
                "telegram",
                Some("gsi_chrome_profile"),
                Some(Browser::Chrome),
                10
            )
            .is_empty());
        let claimed = state.claim_commands_for_route(
            "telegram",
            Some("gsi_edge_profile"),
            Some(Browser::Edge),
            10,
        );
        assert_eq!(claimed.len(), 1);
        assert_eq!(claimed[0].id, id);
        assert!(!state.record_command_result_for_route(
            &id,
            None,
            "updated",
            None,
            Some("gsi_chrome_profile"),
            Some(Browser::Chrome),
        ));
        assert!(state.record_command_result_for_route(
            &id,
            None,
            "updated",
            None,
            Some("gsi_edge_profile"),
            Some(Browser::Edge),
        ));
        assert!(state
            .queue_instance_command("gsi_missing_profile", "billing_refresh", "")
            .is_err());
    }

    #[test]
    fn set_filter_profile_validates_and_updates_optimistic_state() {
        let mut state = state_with_baraholka_slot();
        state.runtime.details.insert(
            1,
            SourceDetail {
                keywords: vec!["old".into()],
                negative_keywords: vec!["agency".into()],
                match_mode: "any".into(),
                price_min: String::new(),
                price_max: String::new(),
                lookback_ms: None,
                ..SourceDetail::default()
            },
        );

        assert!(state
            .queue_command(
                "set_filter_profile",
                r#"{"keywords":"rent, sublet","negativeKeywords":"sold, broker","matchMode":"all","priceMin":"50","priceMax":"500","lookbackMs":3600000}"#,
                Some("#@baraholka_tbi"),
            )
            .is_ok());
        let detail = state.runtime.details.get(&1).unwrap();
        assert_eq!(detail.keywords, vec!["rent", "sublet"]);
        assert_eq!(detail.negative_keywords, vec!["sold", "broker"]);
        assert_eq!(detail.match_mode, "all");
        assert_eq!(detail.price_min, "50");
        assert_eq!(detail.price_max, "500");
        assert_eq!(detail.lookback_ms, Some(3_600_000));

        assert!(state
            .queue_command(
                "set_filter_profile",
                r#"{"keywords":"rent","matchMode":"either"}"#,
                Some("#@baraholka_tbi"),
            )
            .is_err());
        assert!(state
            .queue_command(
                "set_filter_profile",
                r#"{"keywords":"rent","priceMin":"500","priceMax":"50"}"#,
                Some("#@baraholka_tbi"),
            )
            .is_err());
    }

    #[test]
    fn accepted_term_command_is_terminal() {
        let mut state = AppState {
            config_path: std::path::PathBuf::new(),
            learning_path: std::path::PathBuf::new(),
            learning_lock: std::sync::Arc::new(std::sync::Mutex::new(())),
            config: crate::config::Config::default(),
            runtime: RuntimeState::default(),
        };
        let id = state
            .queue_command("set_keywords", "rent, sublet", Some("#@baraholka_tbi"))
            .unwrap();
        state.claim_commands("telegram", 10);
        assert!(state.record_command_result(&id, Some("#@baraholka_tbi"), "accepted", None));
        let command = state
            .runtime
            .pending_commands
            .iter()
            .find(|command| command.id == id)
            .unwrap();
        assert_eq!(command.status, HelperCommandStatus::Acked);
    }

    #[test]
    fn unacked_command_expires_after_max_attempts() {
        let mut state = AppState {
            config_path: std::path::PathBuf::new(),
            learning_path: std::path::PathBuf::new(),
            learning_lock: std::sync::Arc::new(std::sync::Mutex::new(())),
            config: crate::config::Config::default(),
            runtime: RuntimeState::default(),
        };
        let id = state
            .queue_command("stop_monitoring", "", Some("#@baraholka_tbi"))
            .unwrap();
        {
            let command = state
                .runtime
                .pending_commands
                .iter_mut()
                .find(|command| command.id == id)
                .unwrap();
            command.status = HelperCommandStatus::Sent;
            command.attempts = COMMAND_MAX_ATTEMPTS;
            command.lease_until_ms = Some(now_ms().saturating_sub(1));
        }
        assert!(state.claim_commands("telegram", 10).is_empty());
        let command = state
            .runtime
            .pending_commands
            .iter()
            .find(|command| command.id == id)
            .unwrap();
        assert_eq!(command.status, HelperCommandStatus::Expired);
    }

    #[test]
    fn snapshot_exposes_per_slot_command_control() {
        let mut state = AppState {
            config_path: std::path::PathBuf::new(),
            learning_path: std::path::PathBuf::new(),
            learning_lock: std::sync::Arc::new(std::sync::Mutex::new(())),
            config: crate::config::Config::default(),
            runtime: RuntimeState::default(),
        };
        state.config.groups.push(crate::config::Group {
            id: "g_b".into(),
            name: "Baraholka".into(),
            url: "https://web.telegram.org/k/#@baraholka_tbi".into(),
            source: Some(GroupSource::Telegram),
            browser: Some(Browser::Chrome),
            created_at: 0,
        });
        state.config.slots.push(crate::config::SlotAssign {
            slot: 1,
            group_id: "g_b".into(),
            standby: false,
        });
        let id = state
            .queue_command("start_monitoring", "", Some("#@baraholka_tbi"))
            .unwrap();
        let snapshot = state.snapshot();
        let control = snapshot.slots[0].control.as_ref().unwrap();
        assert_eq!(control.state, HelperCommandStatus::Queued);
        assert_eq!(control.label, "Starting...");

        state.claim_commands_for_route("telegram", None, Some(Browser::Chrome), 10);
        state.record_command_result_for_route(
            &id,
            Some("#@baraholka_tbi"),
            "window_not_found",
            Some("No tab.".into()),
            None,
            Some(Browser::Chrome),
        );
        let snapshot = state.snapshot();
        let control = snapshot.slots[0].control.as_ref().unwrap();
        assert_eq!(control.state, HelperCommandStatus::Failed);
        assert_eq!(control.label, "Window not found");
        assert_eq!(control.message.as_deref(), Some("No tab."));
    }

    #[test]
    fn clear_feed_command_clears_card_feed_and_acks() {
        let mut state = state_with_baraholka_slot();
        state.runtime.details.insert(
            1,
            SourceDetail {
                metrics: serde_json::json!({
                    "matchCount": 2,
                    "lastMatchAt": "2026-06-12T18:00:00.000Z"
                }),
                diagnostics: serde_json::Value::Null,
                recent_matches: serde_json::json!([
                    { "keyword": "лари", "text": "first" },
                    { "keyword": "gel", "text": "second" }
                ]),
                ..SourceDetail::default()
            },
        );

        let id = state
            .queue_command("clear_feed", "", Some("#@baraholka_tbi"))
            .unwrap();
        let detail = state.runtime.details.get(&1).unwrap();
        assert_eq!(detail.metrics["matchCount"].as_i64(), Some(0));
        assert!(detail.metrics["lastMatchAt"].is_null());
        assert!(detail.recent_matches.as_array().unwrap().is_empty());

        let snapshot = state.snapshot();
        let control = snapshot.slots[0].control.as_ref().unwrap();
        assert_eq!(control.kind, "clear_feed");
        assert_eq!(control.label, "Clearing feed...");

        state.claim_commands_for_route("telegram", None, Some(Browser::Chrome), 10);
        assert!(state.record_command_result_for_route(
            &id,
            Some("#@baraholka_tbi"),
            "cleared",
            Some("Feed cleared.".into()),
            None,
            Some(Browser::Chrome),
        ));
        let snapshot = state.snapshot();
        let control = snapshot.slots[0].control.as_ref().unwrap();
        assert_eq!(control.label, "Feed cleared");
        assert_eq!(control.message.as_deref(), Some("Feed cleared."));
    }

    #[test]
    fn candidate_review_snapshot_enriches_enabled_matches_without_mutating_raw_feed() {
        let mut state = state_with_baraholka_slot();
        state.config.ai_candidate_review_slots.insert(
            "g_b".into(),
            crate::config::CandidateReviewSlotSettings {
                enabled: true,
                profile_id: Some(crate::config::DEFAULT_AI_PROFILE_ID.into()),
                sort_mode: Some("ai".into()),
            },
        );
        let match_item = serde_json::json!({
            "id": "post_1",
            "keyword": "rent",
            "text": "Sunny apartment, no fee"
        });
        state.runtime.details.insert(
            1,
            SourceDetail {
                diagnostics: serde_json::Value::Null,
                recent_matches: serde_json::Value::Array(vec![match_item.clone()]),
                ..SourceDetail::default()
            },
        );
        state
            .set_candidate_review_for_match(
                "g_b",
                &match_item,
                CandidateReviewRuntimeEntry::reviewed(
                    85,
                    "strong",
                    Some("Matches the saved intent."),
                    1234,
                ),
            )
            .unwrap();

        let snapshot = state.snapshot();
        let enriched = &snapshot.slots[0].source.as_ref().unwrap().recent_matches[0];
        let raw = &state.runtime.details[&1].recent_matches[0];

        assert_eq!(enriched["aiReviewStatus"].as_str(), Some("reviewed"));
        assert_eq!(enriched["aiScore"].as_u64(), Some(85));
        assert_eq!(enriched["aiDecision"].as_str(), Some("strong"));
        assert_eq!(
            enriched["aiReason"].as_str(),
            Some("Matches the saved intent.")
        );
        assert_eq!(enriched["aiReviewedAtMs"].as_u64(), Some(1234));
        assert!(raw.get("aiReviewStatus").is_none());
        assert!(raw.get("aiScore").is_none());
    }

    #[test]
    fn candidate_review_snapshot_disabled_slot_keeps_reviewed_enrichment() {
        let mut state = state_with_baraholka_slot();
        let match_item = serde_json::json!({
            "id": "post_1",
            "text": "Sunny apartment, no fee"
        });
        state.runtime.details.insert(
            1,
            SourceDetail {
                diagnostics: serde_json::Value::Null,
                recent_matches: serde_json::Value::Array(vec![match_item.clone()]),
                ..SourceDetail::default()
            },
        );
        state
            .set_candidate_review_for_match(
                "g_b",
                &match_item,
                CandidateReviewRuntimeEntry::reviewed(85, "strong", None, 1234),
            )
            .unwrap();

        let snapshot = state.snapshot();
        let item = &snapshot.slots[0].source.as_ref().unwrap().recent_matches[0];
        let raw = &state.runtime.details[&1].recent_matches[0];

        assert_eq!(item["aiReviewStatus"].as_str(), Some("reviewed"));
        assert_eq!(item["aiScore"].as_u64(), Some(85));
        assert_eq!(item["aiDecision"].as_str(), Some("strong"));
        assert_eq!(item["aiReviewedAtMs"].as_u64(), Some(1234));
        assert!(raw.get("aiReviewStatus").is_none());
        assert!(raw.get("aiScore").is_none());
    }

    #[test]
    fn candidate_review_runtime_key_includes_group_context() {
        let mut state = state_with_baraholka_slot();
        state.config.groups.push(crate::config::Group {
            id: "g_second".into(),
            name: "Second Telegram".into(),
            url: "https://web.telegram.org/k/#@second_group".into(),
            source: Some(GroupSource::Telegram),
            browser: Some(Browser::Chrome),
            created_at: 0,
        });
        state.config.slots.push(crate::config::SlotAssign {
            slot: 2,
            group_id: "g_second".into(),
            standby: false,
        });
        let item = serde_json::json!({ "id": "same_post_id", "text": "same text" });

        let telegram_key = state
            .set_candidate_review_for_match(
                "g_b",
                &item,
                CandidateReviewRuntimeEntry::reviewed(80, "strong", None, 10),
            )
            .unwrap();
        let second_key = state
            .set_candidate_review_for_match(
                "g_second",
                &item,
                CandidateReviewRuntimeEntry::reviewed(70, "maybe", None, 11),
            )
            .unwrap();

        assert_ne!(telegram_key, second_key);
        assert!(telegram_key.starts_with("telegram:g_b:id:"));
        assert!(second_key.starts_with("telegram:g_second:id:"));
        assert_eq!(state.runtime.candidate_reviews.len(), 2);
    }

    #[test]
    fn candidate_review_clear_feed_clears_runtime_cache() {
        let mut state = state_with_baraholka_slot();
        let match_item = serde_json::json!({ "id": "post_1", "text": "Sunny apartment" });
        state.runtime.details.insert(
            1,
            SourceDetail {
                diagnostics: serde_json::Value::Null,
                recent_matches: serde_json::Value::Array(vec![match_item.clone()]),
                ..SourceDetail::default()
            },
        );
        state
            .set_candidate_review_for_match(
                "g_b",
                &match_item,
                CandidateReviewRuntimeEntry::reviewed(85, "strong", None, 1234),
            )
            .unwrap();
        assert_eq!(state.runtime.candidate_reviews.len(), 1);

        state
            .queue_command("clear_feed", "", Some("#@baraholka_tbi"))
            .unwrap();

        assert!(state.runtime.candidate_reviews.is_empty());
    }

    #[test]
    fn candidate_review_remove_group_clears_runtime_cache() {
        let mut state = state_with_baraholka_slot();
        let match_item = serde_json::json!({ "id": "post_1", "text": "Sunny apartment" });
        state
            .set_candidate_review_for_match(
                "g_b",
                &match_item,
                CandidateReviewRuntimeEntry::reviewed(85, "strong", None, 1234),
            )
            .unwrap();
        assert_eq!(state.runtime.candidate_reviews.len(), 1);

        state.remove_group_and_queue_disconnect("g_b").unwrap();

        assert!(state.runtime.candidate_reviews.is_empty());
    }

    #[test]
    fn candidate_review_runtime_cache_is_bounded_per_group() {
        let mut state = state_with_baraholka_slot();

        for index in 0..(MAX_AI_REVIEW_RUNTIME_CACHE_PER_GROUP + 5) {
            let item = serde_json::json!({
                "id": format!("post_{index}"),
                "text": format!("Apartment post {index}")
            });
            state
                .set_candidate_review_for_match(
                    "g_b",
                    &item,
                    CandidateReviewRuntimeEntry::reviewed(
                        (index % 100) as u8,
                        "maybe",
                        None,
                        index as u64,
                    ),
                )
                .unwrap();
        }

        assert_eq!(
            state.runtime.candidate_reviews.len(),
            MAX_AI_REVIEW_RUNTIME_CACHE_PER_GROUP
        );
        assert!(!state
            .runtime
            .candidate_reviews
            .contains_key("telegram:g_b:id:post_0"));
    }

    #[test]
    fn candidate_review_source_status_collects_newest_visible_candidates_when_enabled() {
        let mut state = state_with_baraholka_slot();
        enable_candidate_review_for_baraholka(&mut state, "find owner no-fee apartments");
        let matches = (0..5)
            .map(|index| {
                serde_json::json!({
                    "id": format!("post_{index}"),
                    "keyword": "rent",
                    "text": format!("Apartment candidate {index}"),
                    "link": format!("https://example.test/post/{index}?tracking=yes")
                })
            })
            .collect::<Vec<_>>();

        let outcome = state.record_source_status(
            Some(1),
            "https://web.telegram.org/k/#@baraholka_tbi",
            Some("Baraholka".into()),
            Some(Browser::Chrome),
            false,
            "telegram".into(),
            "active".into(),
            None,
            Some(SourceDetail {
                diagnostics: serde_json::Value::Null,
                recent_matches: serde_json::Value::Array(matches),
                ..SourceDetail::default()
            }),
        );

        assert_eq!(outcome.matched_slot, Some(1));
        assert_eq!(
            outcome.candidate_review_candidates.len(),
            MAX_AI_REVIEW_QUEUE_PER_GROUP
        );
        assert!(state.runtime.candidate_review_queue.is_empty());
        assert!(outcome.candidate_review_candidates[0]
            .key
            .ends_with("id:post_0"));
        assert!(outcome.candidate_review_candidates[1]
            .key
            .ends_with("id:post_1"));
        assert_eq!(
            outcome.candidate_review_candidates[0].provider_id,
            "ai_provider"
        );
        assert_eq!(outcome.candidate_review_candidates[0].model_id, "gpt-test");

        let queued = state.submit_candidate_review_queue_items(outcome.candidate_review_candidates);

        assert_eq!(queued, MAX_AI_REVIEW_QUEUE_PER_GROUP);
        assert_eq!(
            state.runtime.candidate_review_queue.len(),
            MAX_AI_REVIEW_QUEUE_PER_GROUP
        );
        assert!(state.runtime.candidate_reviews.values().all(|entry| {
            entry.status == CandidateReviewStatus::Queued && entry.generation_key.is_some()
        }));

        let snapshot = state.snapshot();
        let snapshot_matches = &snapshot.slots[0].source.as_ref().unwrap().recent_matches;
        assert_eq!(
            snapshot_matches[0]["aiReviewStatus"].as_str(),
            Some("queued")
        );
        assert_eq!(
            snapshot_matches[1]["aiReviewStatus"].as_str(),
            Some("queued")
        );
        assert_eq!(
            snapshot_matches[2]["aiReviewStatus"].as_str(),
            Some("queued")
        );
        assert_eq!(
            snapshot_matches[3]["aiReviewStatus"].as_str(),
            Some("unscored")
        );
        assert!(state.runtime.details[&1].recent_matches[0]
            .get("aiReviewStatus")
            .is_none());
    }

    #[test]
    fn candidate_review_source_status_uses_selected_slot_profile_settings() {
        let mut state = state_with_baraholka_slot();
        let custom_profile_id = "profile_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        state.config.ai_providers.push(AiProviderConfig {
            id: "ai_provider".into(),
            kind: crate::ai::AiProviderKind::OpenAi,
            label: "Provider".into(),
            model: "gpt-test".into(),
            base_url: None,
            enabled: true,
            is_default: true,
            has_secret: false,
            created_at: 1,
            updated_at: 1,
        });
        state
            .config
            .ai_local_profiles
            .push(crate::config::AiLocalProfile {
                id: custom_profile_id.into(),
                name: "NYC rentals".into(),
                kind: crate::config::AiLocalProfileKind::Custom,
                created_at: 1,
                updated_at: 2,
                archived_at: None,
            });
        state.config.ai_candidate_review_profiles.insert(
            DEFAULT_AI_PROFILE_ID.into(),
            crate::config::CandidateReviewProfileSettings {
                intent_text: "find default rentals".into(),
                updated_at_ms: Some(1),
                provider_id: None,
                strictness: None,
                review_preset_id: None,
            },
        );
        state.config.ai_candidate_review_profiles.insert(
            custom_profile_id.into(),
            crate::config::CandidateReviewProfileSettings {
                intent_text: "find custom profile rentals".into(),
                updated_at_ms: Some(2),
                provider_id: None,
                strictness: None,
                review_preset_id: None,
            },
        );
        state.config.ai_candidate_review_slots.insert(
            "g_b".into(),
            crate::config::CandidateReviewSlotSettings {
                enabled: true,
                profile_id: Some(custom_profile_id.into()),
                sort_mode: Some("ai".into()),
            },
        );

        let outcome = state.record_source_status(
            Some(1),
            "https://web.telegram.org/k/#@baraholka_tbi",
            Some("Baraholka".into()),
            Some(Browser::Chrome),
            false,
            "telegram".into(),
            "active".into(),
            None,
            Some(SourceDetail {
                diagnostics: serde_json::Value::Null,
                recent_matches: serde_json::json!([{ "id": "post_1", "text": "Apartment" }]),
                ..SourceDetail::default()
            }),
        );

        assert_eq!(outcome.candidate_review_candidates.len(), 1);
        assert_eq!(
            outcome.candidate_review_candidates[0].intent_text,
            "find custom profile rentals"
        );
        assert_eq!(
            outcome.candidate_review_candidates[0].profile_id,
            custom_profile_id
        );
    }

    #[test]
    fn candidate_review_explicit_unavailable_provider_fails_closed() {
        let detail = || SourceDetail {
            diagnostics: serde_json::Value::Null,
            recent_matches: serde_json::json!([{ "id": "post_1", "text": "Apartment" }]),
            ..SourceDetail::default()
        };
        let record = |state: &mut AppState| {
            state.record_source_status(
                Some(1),
                "https://web.telegram.org/k/#@baraholka_tbi",
                Some("Baraholka".into()),
                Some(Browser::Chrome),
                false,
                "telegram".into(),
                "active".into(),
                None,
                Some(detail()),
            )
        };

        let mut disabled_provider = state_with_baraholka_slot();
        enable_candidate_review_for_baraholka(&mut disabled_provider, "find rentals");
        disabled_provider
            .config
            .ai_providers
            .push(AiProviderConfig {
                id: "ai_disabled".into(),
                kind: crate::ai::AiProviderKind::OpenAi,
                label: "Disabled Provider".into(),
                model: "gpt-disabled".into(),
                base_url: None,
                enabled: false,
                is_default: false,
                has_secret: false,
                created_at: 1,
                updated_at: 1,
            });
        disabled_provider
            .config
            .ai_candidate_review_profiles
            .get_mut(DEFAULT_AI_PROFILE_ID)
            .unwrap()
            .provider_id = Some("ai_disabled".into());
        let outcome = record(&mut disabled_provider);
        assert!(outcome.candidate_review_candidates.is_empty());
        assert!(disabled_provider.runtime.candidate_reviews.is_empty());

        let mut missing_provider = state_with_baraholka_slot();
        enable_candidate_review_for_baraholka(&mut missing_provider, "find rentals");
        missing_provider
            .config
            .ai_candidate_review_profiles
            .get_mut(DEFAULT_AI_PROFILE_ID)
            .unwrap()
            .provider_id = Some("ai_missing".into());
        let outcome = record(&mut missing_provider);
        assert!(outcome.candidate_review_candidates.is_empty());
        assert!(missing_provider.runtime.candidate_reviews.is_empty());
    }

    #[test]
    fn candidate_review_generation_key_includes_profile_id() {
        let provider = AiProviderConfig {
            id: "ai_provider".into(),
            kind: crate::ai::AiProviderKind::OpenAi,
            label: "Provider".into(),
            model: "gpt-test".into(),
            base_url: None,
            enabled: true,
            is_default: true,
            has_secret: false,
            created_at: 1,
            updated_at: 1,
        };
        let (default_key, default_intent_hash) = candidate_review_generation_key(
            "find apartment",
            &provider,
            DEFAULT_AI_PROFILE_ID,
            None,
            None,
        );
        let (custom_key, custom_intent_hash) = candidate_review_generation_key(
            "find apartment",
            &provider,
            "profile_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            None,
            None,
        );

        assert_ne!(default_key, custom_key);
        assert_eq!(default_intent_hash, custom_intent_hash);
    }

    #[test]
    fn candidate_review_source_status_does_not_fallback_to_default_for_custom_profile() {
        let mut state = state_with_baraholka_slot();
        let custom_profile_id = "profile_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        enable_candidate_review_for_baraholka(&mut state, "find default rentals");
        state
            .config
            .ai_local_profiles
            .push(crate::config::AiLocalProfile {
                id: custom_profile_id.into(),
                name: "NYC rentals".into(),
                kind: crate::config::AiLocalProfileKind::Custom,
                created_at: 1,
                updated_at: 2,
                archived_at: None,
            });
        state.config.ai_candidate_review_slots.insert(
            "g_b".into(),
            crate::config::CandidateReviewSlotSettings {
                enabled: true,
                profile_id: Some(custom_profile_id.into()),
                sort_mode: Some("ai".into()),
            },
        );

        let outcome = state.record_source_status(
            Some(1),
            "https://web.telegram.org/k/#@baraholka_tbi",
            Some("Baraholka".into()),
            Some(Browser::Chrome),
            false,
            "telegram".into(),
            "active".into(),
            None,
            Some(SourceDetail {
                diagnostics: serde_json::Value::Null,
                recent_matches: serde_json::json!([{ "id": "post_1", "text": "Apartment" }]),
                ..SourceDetail::default()
            }),
        );

        assert!(outcome.candidate_review_candidates.is_empty());
    }

    #[test]
    fn candidate_review_source_status_does_not_collect_when_disabled_unready_or_empty_text() {
        let detail = || SourceDetail {
            diagnostics: serde_json::Value::Null,
            recent_matches: serde_json::json!([{ "id": "post_1", "text": "Apartment" }]),
            ..SourceDetail::default()
        };
        let record = |state: &mut AppState, detail: SourceDetail| {
            state.record_source_status(
                Some(1),
                "https://web.telegram.org/k/#@baraholka_tbi",
                Some("Baraholka".into()),
                Some(Browser::Chrome),
                false,
                "telegram".into(),
                "active".into(),
                None,
                Some(detail),
            )
        };

        let mut disabled = state_with_baraholka_slot();
        let outcome = record(&mut disabled, detail());
        assert!(outcome.candidate_review_candidates.is_empty());

        let mut empty_intent = state_with_baraholka_slot();
        enable_candidate_review_for_baraholka(&mut empty_intent, "  ");
        let outcome = record(&mut empty_intent, detail());
        assert!(outcome.candidate_review_candidates.is_empty());

        let mut no_provider = state_with_baraholka_slot();
        enable_candidate_review_for_baraholka(&mut no_provider, "find rentals");
        no_provider.config.ai_providers.clear();
        let outcome = record(&mut no_provider, detail());
        assert!(outcome.candidate_review_candidates.is_empty());

        let mut empty_text = state_with_baraholka_slot();
        enable_candidate_review_for_baraholka(&mut empty_text, "find rentals");
        let outcome = record(
            &mut empty_text,
            SourceDetail {
                diagnostics: serde_json::Value::Null,
                recent_matches: serde_json::json!([{ "id": "post_1", "text": "  " }]),
                ..SourceDetail::default()
            },
        );
        assert!(outcome.candidate_review_candidates.is_empty());
    }

    #[test]
    fn candidate_review_repeated_source_status_does_not_rescore_same_generation() {
        let mut state = state_with_baraholka_slot();
        enable_candidate_review_for_baraholka(&mut state, "find rentals");
        let detail = || SourceDetail {
            diagnostics: serde_json::Value::Null,
            recent_matches: serde_json::json!([{ "id": "post_1", "text": "Apartment" }]),
            ..SourceDetail::default()
        };

        let first = state.record_source_status(
            Some(1),
            "https://web.telegram.org/k/#@baraholka_tbi",
            Some("Baraholka".into()),
            Some(Browser::Chrome),
            false,
            "telegram".into(),
            "active".into(),
            None,
            Some(detail()),
        );
        assert_eq!(first.candidate_review_candidates.len(), 1);
        state.submit_candidate_review_queue_items(first.candidate_review_candidates);

        let second = state.record_source_status(
            Some(1),
            "https://web.telegram.org/k/#@baraholka_tbi",
            Some("Baraholka".into()),
            Some(Browser::Chrome),
            false,
            "telegram".into(),
            "active".into(),
            None,
            Some(detail()),
        );

        assert!(second.candidate_review_candidates.is_empty());
    }

    #[test]
    fn candidate_review_stable_id_reuses_existing_review_after_heartbeat() {
        let mut state = state_with_baraholka_slot();
        enable_candidate_review_for_baraholka(&mut state, "find rentals");
        let first_match = serde_json::json!({
            "id": "background_alert_same_candidate",
            "keyword": "rent",
            "text": "Apartment for rent in Tel Aviv with balcony and quiet street.",
            "mode": "telegram",
            "at": 1_780_000_000_000_u64
        });
        state.runtime.details.insert(
            1,
            SourceDetail {
                diagnostics: serde_json::Value::Null,
                recent_matches: serde_json::Value::Array(vec![first_match.clone()]),
                ..SourceDetail::default()
            },
        );
        let key = state
            .set_candidate_review_for_match(
                "g_b",
                &first_match,
                reviewed_entry_for_current_generation(&state, "g_b", 91, "strong"),
            )
            .unwrap();

        let outcome = state.record_source_status(
            Some(1),
            "https://web.telegram.org/k/#@baraholka_tbi",
            Some("Baraholka".into()),
            Some(Browser::Chrome),
            false,
            "telegram".into(),
            "active".into(),
            None,
            Some(SourceDetail {
                diagnostics: serde_json::Value::Null,
                recent_matches: serde_json::json!([{
                    "id": "background_alert_same_candidate",
                    "keyword": "rent",
                    "text": "Apartment for rent in Tel Aviv with balcony, quiet street, and flexible entry.",
                    "mode": "telegram",
                    "link": "https://media.example.test/open/context",
                    "at": 1_780_000_010_000_u64
                }]),
                ..SourceDetail::default()
            }),
        );

        assert!(outcome.candidate_review_candidates.is_empty());
        assert!(state.runtime.candidate_review_queue.is_empty());
        assert!(state.runtime.candidate_reviews.contains_key(&key));
        let detail = state.runtime.details.get(&1).unwrap();
        let raw_matches = detail.recent_matches.as_array().unwrap();
        assert_eq!(raw_matches.len(), 1);
        assert_eq!(
            raw_matches[0].get("id").and_then(serde_json::Value::as_str),
            Some("background_alert_same_candidate")
        );
        assert_eq!(
            raw_matches[0]
                .get("link")
                .and_then(serde_json::Value::as_str),
            Some("https://media.example.test/open/context")
        );

        let snapshot = state.snapshot();
        let item = &snapshot.slots[0].source.as_ref().unwrap().recent_matches[0];
        assert_eq!(item["aiReviewStatus"].as_str(), Some("reviewed"));
        assert_eq!(item["aiScore"].as_u64(), Some(91));
        assert_eq!(item["aiDecision"].as_str(), Some("strong"));
    }

    #[test]
    fn candidate_review_reviewing_stable_id_is_not_requeued() {
        let mut state = state_with_baraholka_slot();
        enable_candidate_review_for_baraholka(&mut state, "find rentals");
        let detail = || SourceDetail {
            diagnostics: serde_json::Value::Null,
            recent_matches: serde_json::json!([{
                "id": "background_alert_reviewing_candidate",
                "keyword": "rent",
                "text": "Apartment for rent in Tel Aviv with garden and immediate entry.",
                "mode": "telegram",
                "at": 1_780_000_000_000_u64
            }]),
            ..SourceDetail::default()
        };

        let first = state.record_source_status(
            Some(1),
            "https://web.telegram.org/k/#@baraholka_tbi",
            Some("Baraholka".into()),
            Some(Browser::Chrome),
            false,
            "telegram".into(),
            "active".into(),
            None,
            Some(detail()),
        );
        assert_eq!(first.candidate_review_candidates.len(), 1);
        assert_eq!(
            state.submit_candidate_review_queue_items(first.candidate_review_candidates),
            1
        );
        let claimed = state.claim_next_candidate_review_job().unwrap();
        assert_eq!(
            claimed.key,
            "telegram:g_b:id:background_alert_reviewing_candidate"
        );
        assert!(state.runtime.candidate_review_queue.is_empty());

        let second = state.record_source_status(
            Some(1),
            "https://web.telegram.org/k/#@baraholka_tbi",
            Some("Baraholka".into()),
            Some(Browser::Chrome),
            false,
            "telegram".into(),
            "active".into(),
            None,
            Some(detail()),
        );

        assert!(second.candidate_review_candidates.is_empty());
        assert!(state.runtime.candidate_review_queue.is_empty());
        let entry = state.runtime.candidate_reviews.get(&claimed.key).unwrap();
        assert_eq!(entry.status, CandidateReviewStatus::Reviewing);
    }

    #[test]
    fn candidate_review_failed_candidate_is_not_retried_for_same_generation() {
        let mut state = state_with_baraholka_slot();
        enable_candidate_review_for_baraholka(&mut state, "find rentals");
        let detail = || SourceDetail {
            diagnostics: serde_json::Value::Null,
            recent_matches: serde_json::json!([{ "id": "post_1", "text": "Apartment" }]),
            ..SourceDetail::default()
        };
        let first = state.record_source_status(
            Some(1),
            "https://web.telegram.org/k/#@baraholka_tbi",
            Some("Baraholka".into()),
            Some(Browser::Chrome),
            false,
            "telegram".into(),
            "active".into(),
            None,
            Some(detail()),
        );
        state.submit_candidate_review_queue_items(first.candidate_review_candidates);
        for entry in state.runtime.candidate_reviews.values_mut() {
            entry.status = CandidateReviewStatus::Failed;
        }

        let second = state.record_source_status(
            Some(1),
            "https://web.telegram.org/k/#@baraholka_tbi",
            Some("Baraholka".into()),
            Some(Browser::Chrome),
            false,
            "telegram".into(),
            "active".into(),
            None,
            Some(detail()),
        );

        assert!(second.candidate_review_candidates.is_empty());
    }

    #[test]
    fn candidate_review_generation_change_allows_new_queue_entry() {
        let mut state = state_with_baraholka_slot();
        enable_candidate_review_for_baraholka(&mut state, "find rentals");
        let detail = || SourceDetail {
            diagnostics: serde_json::Value::Null,
            recent_matches: serde_json::json!([{ "id": "post_1", "text": "Apartment" }]),
            ..SourceDetail::default()
        };
        let first = state.record_source_status(
            Some(1),
            "https://web.telegram.org/k/#@baraholka_tbi",
            Some("Baraholka".into()),
            Some(Browser::Chrome),
            false,
            "telegram".into(),
            "active".into(),
            None,
            Some(detail()),
        );
        state.submit_candidate_review_queue_items(first.candidate_review_candidates);

        state
            .config
            .ai_candidate_review_profiles
            .get_mut(DEFAULT_AI_PROFILE_ID)
            .unwrap()
            .intent_text = "find furnished rentals".into();
        let second = state.record_source_status(
            Some(1),
            "https://web.telegram.org/k/#@baraholka_tbi",
            Some("Baraholka".into()),
            Some(Browser::Chrome),
            false,
            "telegram".into(),
            "active".into(),
            None,
            Some(detail()),
        );

        assert_eq!(second.candidate_review_candidates.len(), 1);
        assert_ne!(
            state.runtime.candidate_review_queue[0].generation_key,
            second.candidate_review_candidates[0].generation_key
        );
    }

    #[test]
    fn candidate_review_in_flight_result_after_disable_is_discarded() {
        let mut state = state_with_baraholka_slot();
        enable_candidate_review_for_baraholka(&mut state, "find rentals");
        let outcome = state.record_source_status(
            Some(1),
            "https://web.telegram.org/k/#@baraholka_tbi",
            Some("Baraholka".into()),
            Some(Browser::Chrome),
            false,
            "telegram".into(),
            "active".into(),
            None,
            Some(SourceDetail {
                diagnostics: serde_json::Value::Null,
                recent_matches: serde_json::json!([{ "id": "post_1", "text": "Apartment" }]),
                ..SourceDetail::default()
            }),
        );
        state.submit_candidate_review_queue_items(outcome.candidate_review_candidates);
        let item = state.claim_next_candidate_review_job().unwrap();
        state.config.ai_candidate_review_slots.insert(
            "g_b".into(),
            crate::config::CandidateReviewSlotSettings {
                enabled: false,
                profile_id: None,
                sort_mode: Some("ai".into()),
            },
        );

        assert!(!state.complete_candidate_review_job(
            &item,
            Ok(AiCandidateReviewResult {
                id: "candidate_1".into(),
                decision: "strong".into(),
                score: 88,
                confidence: "high".into(),
                reason: "Matches.".into(),
                matched_facts: Vec::new(),
                missing_info: Vec::new(),
                risk_flags: Vec::new(),
                housing_arrangement: None,
                rent_or_price: None,
                deposit: None,
                agency_fee: None,
                utilities: None,
                cost_risk: None,
            })
        ));
        let entry = state.runtime.candidate_reviews.get(&item.key).unwrap();
        assert_eq!(entry.status, CandidateReviewStatus::Reviewing);
        assert!(entry.score.is_none());
        assert!(entry.decision.is_none());
    }

    #[test]
    fn candidate_review_group_clear_removes_queue_and_cache() {
        let mut state = state_with_baraholka_slot();
        enable_candidate_review_for_baraholka(&mut state, "find rentals");
        let outcome = state.record_source_status(
            Some(1),
            "https://web.telegram.org/k/#@baraholka_tbi",
            Some("Baraholka".into()),
            Some(Browser::Chrome),
            false,
            "telegram".into(),
            "active".into(),
            None,
            Some(SourceDetail {
                diagnostics: serde_json::Value::Null,
                recent_matches: serde_json::json!([{ "id": "post_1", "text": "Apartment" }]),
                ..SourceDetail::default()
            }),
        );
        state.submit_candidate_review_queue_items(outcome.candidate_review_candidates);
        assert_eq!(state.runtime.candidate_reviews.len(), 1);
        assert_eq!(state.runtime.candidate_review_queue.len(), 1);

        state.clear_candidate_reviews_for_group("g_b");

        assert!(state.runtime.candidate_reviews.is_empty());
        assert!(state.runtime.candidate_review_queue.is_empty());
    }

    #[test]
    fn focus_window_command_exposes_control_and_acks() {
        let mut state = state_with_baraholka_slot();
        let id = state
            .queue_command("focus_window", "", Some("#@baraholka_tbi"))
            .unwrap();
        let snapshot = state.snapshot();
        let control = snapshot.slots[0].control.as_ref().unwrap();
        assert_eq!(control.kind, "focus_window");
        assert_eq!(control.label, "Focusing...");

        state.claim_commands_for_route("telegram", None, Some(Browser::Chrome), 10);
        assert!(state.record_command_result_for_route(
            &id,
            Some("#@baraholka_tbi"),
            "focused",
            Some("Window focused.".into()),
            None,
            Some(Browser::Chrome),
        ));
        let snapshot = state.snapshot();
        let control = snapshot.slots[0].control.as_ref().unwrap();
        assert_eq!(control.state, HelperCommandStatus::Acked);
        assert_eq!(control.label, "Focused");
        assert_eq!(control.message.as_deref(), Some("Window focused."));
    }

    #[test]
    fn active_heartbeat_clears_stale_start_failure() {
        let mut state = state_with_baraholka_slot();
        let id = state
            .queue_command("start_monitoring", "", Some("#@baraholka_tbi"))
            .unwrap();
        state.claim_commands_for_route("telegram", None, Some(Browser::Chrome), 10);
        assert!(state.record_command_result_for_route(
            &id,
            Some("#@baraholka_tbi"),
            "window_not_found",
            Some("Telegram window did not report in.".into()),
            None,
            Some(Browser::Chrome),
        ));
        assert_eq!(
            state.snapshot().slots[0].control.as_ref().unwrap().label,
            "Window not found"
        );

        state.record_source_status(
            None,
            "https://web.telegram.org/k/#@baraholka_tbi",
            Some("Baraholka".into()),
            Some(Browser::Firefox),
            false,
            "telegram".into(),
            "active".into(),
            Some("Monitoring active.".into()),
            None,
        );

        let snapshot = state.snapshot();
        assert_eq!(snapshot.slots[0].status, SlotStatus::Active);
        assert!(snapshot.slots[0].control.is_none());
    }

    #[test]
    fn pairing_handshake_is_one_shot() {
        let mut state = AppState {
            config_path: std::path::PathBuf::new(),
            learning_path: std::path::PathBuf::new(),
            learning_lock: std::sync::Arc::new(std::sync::Mutex::new(())),
            config: crate::config::Config {
                pairing_token: "secret".into(),
                ..crate::config::Config::default()
            },
            runtime: RuntimeState::default(),
        };
        let id = state.start_pairing("GroupSignal Telegram Monitor", "chrome-extension://abc");
        assert!(matches!(state.poll_pairing(&id), PairingPoll::Pending));
        // unknown id is gone, not pending
        assert!(matches!(state.poll_pairing("pr_nope"), PairingPoll::Gone));
        // approve, then the token is released exactly once
        state.approve_pairing(&id).unwrap();
        assert!(state.snapshot().pending_pairing.is_none());
        match state.poll_pairing(&id) {
            PairingPoll::Approved(token) => assert_eq!(token, "secret"),
            _ => panic!("expected approval"),
        }
        assert!(matches!(state.poll_pairing(&id), PairingPoll::Gone));
        // a new knock replaces the old one; deny clears it
        let a = state.start_pairing("first", "chrome-extension://a");
        let b = state.start_pairing("second", "chrome-extension://b");
        assert!(state.approve_pairing(&a).is_err());
        state.deny_pairing(&b);
        assert!(matches!(state.poll_pairing(&b), PairingPoll::Gone));
    }

    #[test]
    fn pasted_link_adopts_running_session() {
        let mut state = AppState {
            config_path: std::path::PathBuf::new(),
            learning_path: std::path::PathBuf::new(),
            learning_lock: std::sync::Arc::new(std::sync::Mutex::new(())),
            config: crate::config::Config::default(),
            runtime: RuntimeState::default(),
        };
        // Extension reports a session the helper doesn't know yet → untracked.
        let matched = state.record_heartbeat(
            None,
            "https://web.telegram.org/k/#@baraholka_tbi",
            Some("Baraholka".into()),
            "telegram".into(),
            "active".into(),
            Some("Monitoring active.".into()),
            None,
        );
        assert_eq!(matched, None);
        assert_eq!(state.runtime.untracked.len(), 1);

        // User pastes the link into Add group → slot adopts the session.
        state.config.groups.push(crate::config::Group {
            id: "g_b".into(),
            name: "Baraholka".into(),
            url: "https://web.telegram.org/a/#@BARAHOLKA_TBI".into(), // /a/ + case variant
            source: Some(GroupSource::Telegram),
            browser: Some(Browser::Chrome),
            created_at: 0,
        });
        state.config.slots.push(crate::config::SlotAssign {
            slot: 1,
            group_id: "g_b".into(),
            standby: false,
        });
        state.adopt_untracked_for_slot(1);
        assert!(state.runtime.untracked.is_empty());
        let hb = state.runtime.heartbeats.get(&1).expect("adopted heartbeat");
        assert_eq!(hb.status, "active");
        assert_eq!(hb.message.as_deref(), Some("Monitoring active."));
    }

    #[test]
    fn unhealthy_heartbeat_never_shows_active() {
        let now = 100_000;
        for status in ["silent", "red", "yellow", "wrong_chat"] {
            // fresh but unhealthy: a window exists, monitoring is NOT confirmed
            assert_eq!(
                slot_status(
                    false,
                    Some(&launch()),
                    Some(&heartbeat_with(now, status)),
                    now
                ),
                SlotStatus::Opened,
                "launched + fresh {status}"
            );
            assert_eq!(
                slot_status(false, None, Some(&heartbeat_with(now, status)), now),
                SlotStatus::Opened,
                "unlaunched + fresh {status}"
            );
        }
        // healthy variants all confirm
        for status in ["active", "alive", "green", "ok", "monitoring", "ACTIVE"] {
            assert_eq!(
                slot_status(false, None, Some(&heartbeat_with(now, status)), now),
                SlotStatus::Active,
                "fresh {status}"
            );
        }
    }
}
