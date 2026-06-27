#![allow(dead_code)]

use crate::ai_control::{AiRecipeRef, AiRunModelMetadata};
use chrono::{DateTime, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub const AI_LEARNING_STORE_SCHEMA_VERSION: u32 = 1;
pub const AI_LEARNING_EVENT_SCHEMA_VERSION: u32 = 1;
pub const AI_LEARNING_MAX_EVENTS: usize = 5_000;
const AI_LEARNING_MAX_EVENT_BYTES: usize = 4 * 1024;
const FILTER_APPLIED_SOURCE: &str = "ai_assistance";
const FILTER_APPLIED_MAX_INTENT_CHARS: usize = 500;
const FILTER_APPLIED_MAX_TERMS: usize = 32;
const FILTER_APPLIED_MAX_TERM_CHARS: usize = 80;
const FILTER_APPLIED_MAX_GROUPS: usize = 100;

const REASON_TAG_ALLOWLIST: &[&str] = &[
    "wrong_location",
    "too_expensive",
    "agency",
    "spam",
    "duplicate",
    "useful",
    "not_relevant",
    "good_source",
    "bad_source",
    "too_noisy",
    "wrong_category",
    "better_than_expected",
    "worse_than_expected",
];

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum AiLearningJob {
    GroupSelection,
    FilterDrafting,
    CandidateReview,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum AiLearningAction {
    Accepted,
    Rejected,
    Edited,
    Saved,
    Dismissed,
    ManuallyEnabled,
    ManuallyDisabled,
    MarkedGood,
    MarkedBad,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum AiLearningEventOrigin {
    UserAction,
    ProviderOutput,
    AiSuggestion,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum AiLearningSourceKind {
    Telegram,
    #[serde(other)]
    Unknown,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum AiLearningRelevance {
    High,
    Medium,
    Low,
    Irrelevant,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum AiLearningTier {
    Strong,
    Good,
    Weak,
    Reject,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum AiLearningJobModeAtAction {
    Manual,
    Auto,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct AiLearningExtractedFacts {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub price: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub currency: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_trust_delta: Option<i32>,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum AiLearningEventType {
    FilterDraftApplied,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum AiLearningSignalStrength {
    Medium,
    Strong,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiLearningFilterSnapshot {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub keywords: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub negative_keywords: Vec<String>,
    pub match_mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub price_min: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub price_max: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lookback_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confidence: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiLearningFilterEditDelta {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub added_keywords: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub removed_keywords: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub added_negative_keywords: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub removed_negative_keywords: Vec<String>,
    pub match_mode_changed: bool,
    pub price_min_changed: bool,
    pub price_max_changed: bool,
    pub lookback_changed: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiLearningSelectedSource {
    pub group_id: String,
    pub source_kind: AiLearningSourceKind,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiFilterDraftAppliedEvent {
    pub id: String,
    pub schema_version: u32,
    pub event_type: AiLearningEventType,
    pub origin: AiLearningEventOrigin,
    pub profile_id: String,
    pub created_at: String,
    pub source: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub intent_text: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub selected_group_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub selected_sources: Vec<AiLearningSelectedSource>,
    pub ai_draft: AiLearningFilterSnapshot,
    pub applied_filter: AiLearningFilterSnapshot,
    pub edit_delta: AiLearningFilterEditDelta,
    pub signal_strength: AiLearningSignalStrength,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AiLearningEvent {
    pub id: String,
    pub schema_version: u32,
    pub job: AiLearningJob,
    pub action: AiLearningAction,
    pub event_origin: AiLearningEventOrigin,
    pub created_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub intent_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub search_profile_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_kind: Option<AiLearningSourceKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_score: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_relevance: Option<AiLearningRelevance>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_tier: Option<AiLearningTier>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_reason_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recipe_ref: Option<AiRecipeRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_metadata: Option<AiRunModelMetadata>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reason_tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub job_mode_at_action: Option<AiLearningJobModeAtAction>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extracted: Option<AiLearningExtractedFacts>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(untagged)]
pub enum AiLearningStoredEvent {
    FilterDraftApplied(AiFilterDraftAppliedEvent),
    Legacy(AiLearningEvent),
}

impl AiLearningStoredEvent {
    fn created_at(&self) -> &str {
        match self {
            AiLearningStoredEvent::FilterDraftApplied(event) => &event.created_at,
            AiLearningStoredEvent::Legacy(event) => &event.created_at,
        }
    }

    fn profile_id(&self) -> Option<&str> {
        match self {
            AiLearningStoredEvent::FilterDraftApplied(event) => Some(&event.profile_id),
            AiLearningStoredEvent::Legacy(event) => event.search_profile_id.as_deref(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct NewAiLearningEvent {
    pub job: AiLearningJob,
    pub action: AiLearningAction,
    pub event_origin: AiLearningEventOrigin,
    pub intent_hash: Option<String>,
    pub search_profile_id: Option<String>,
    pub group_id: Option<String>,
    pub source_kind: Option<AiLearningSourceKind>,
    pub ai_score: Option<u8>,
    pub ai_relevance: Option<AiLearningRelevance>,
    pub ai_tier: Option<AiLearningTier>,
    pub ai_reason_hash: Option<String>,
    pub recipe_ref: Option<AiRecipeRef>,
    pub model_metadata: Option<AiRunModelMetadata>,
    pub reason_tags: Vec<String>,
    pub job_mode_at_action: Option<AiLearningJobModeAtAction>,
    pub extracted: Option<AiLearningExtractedFacts>,
}

#[derive(Clone, Debug)]
pub struct NewAiLearningFilterSnapshot {
    pub keywords: Vec<String>,
    pub negative_keywords: Vec<String>,
    pub match_mode: String,
    pub price_min: String,
    pub price_max: String,
    pub lookback_ms: Option<u64>,
    pub confidence: Option<String>,
}

#[derive(Clone, Debug)]
pub struct NewAiLearningSelectedSource {
    pub group_id: String,
    pub source_kind: AiLearningSourceKind,
}

#[derive(Clone, Debug)]
pub struct NewAiFilterDraftAppliedEvent {
    pub profile_id: String,
    pub draft_id: String,
    pub draft_intent_text: String,
    pub selected_group_ids: Vec<String>,
    pub selected_sources: Vec<NewAiLearningSelectedSource>,
    pub ai_draft: NewAiLearningFilterSnapshot,
    pub applied_filter: NewAiLearningFilterSnapshot,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AiLearningStore {
    pub schema_version: u32,
    pub events: Vec<AiLearningStoredEvent>,
}

impl Default for AiLearningStore {
    fn default() -> Self {
        Self {
            schema_version: AI_LEARNING_STORE_SCHEMA_VERSION,
            events: Vec::new(),
        }
    }
}

#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum AiLearningStatus {
    Off,
    New,
    Learning,
    Personalized,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AiLearningSummary {
    pub enabled: bool,
    pub event_count: usize,
    pub status: AiLearningStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_updated_at: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ClearAiLearningResult {
    pub existed: bool,
    pub removed: bool,
}

#[derive(Clone, Debug)]
pub struct RecordAiLearningResult {
    pub recorded: bool,
}

pub fn record_explicit_ai_user_learning_event(
    learning_enabled: bool,
    learning_path: &Path,
    learning_lock: &Mutex<()>,
    event: NewAiLearningEvent,
) -> Result<RecordAiLearningResult, String> {
    if event.event_origin != AiLearningEventOrigin::UserAction {
        return Err("AI learning only records explicit user actions.".into());
    }
    if !learning_enabled {
        return Ok(RecordAiLearningResult { recorded: false });
    }

    let stored = AiLearningEvent {
        id: format!("ai_learn_{}", uuid::Uuid::new_v4().simple()),
        schema_version: AI_LEARNING_EVENT_SCHEMA_VERSION,
        job: event.job,
        action: event.action,
        event_origin: AiLearningEventOrigin::UserAction,
        created_at: now_iso_utc(),
        intent_hash: event.intent_hash,
        search_profile_id: event.search_profile_id,
        group_id: event.group_id,
        source_kind: event.source_kind,
        ai_score: event.ai_score,
        ai_relevance: event.ai_relevance,
        ai_tier: event.ai_tier,
        ai_reason_hash: event.ai_reason_hash,
        recipe_ref: event.recipe_ref,
        model_metadata: event.model_metadata,
        reason_tags: event.reason_tags,
        job_mode_at_action: event.job_mode_at_action,
        extracted: event.extracted,
    };
    validate_event(&stored)?;

    let _guard = learning_lock.lock().map_err(|e| e.to_string())?;
    let mut store = read_store_unlocked(learning_path)?;
    store.events.push(AiLearningStoredEvent::Legacy(stored));
    trim_store(&mut store);
    write_store_unlocked(learning_path, &store)?;
    Ok(RecordAiLearningResult { recorded: true })
}

pub fn record_filter_draft_applied_event(
    learning_enabled: bool,
    learning_path: &Path,
    learning_lock: &Mutex<()>,
    event: NewAiFilterDraftAppliedEvent,
) -> Result<RecordAiLearningResult, String> {
    if !learning_enabled {
        return Ok(RecordAiLearningResult { recorded: false });
    }
    let Some(stored) = build_filter_draft_applied_event(event)? else {
        return Ok(RecordAiLearningResult { recorded: false });
    };
    validate_filter_draft_applied_event(&stored)?;

    let _guard = learning_lock.lock().map_err(|e| e.to_string())?;
    let mut store = read_store_unlocked(learning_path)?;
    if store.events.iter().any(|event| {
        matches!(
            event,
            AiLearningStoredEvent::FilterDraftApplied(existing) if existing.id == stored.id
        )
    }) {
        return Ok(RecordAiLearningResult { recorded: false });
    }
    store
        .events
        .push(AiLearningStoredEvent::FilterDraftApplied(stored));
    trim_store(&mut store);
    write_store_unlocked(learning_path, &store)?;
    Ok(RecordAiLearningResult { recorded: true })
}

pub fn purge_profile_learning_events(
    profile_id: &str,
    learning_path: &Path,
    learning_lock: &Mutex<()>,
) -> Result<usize, String> {
    validate_internal_id(profile_id, "AI profile id")?;
    let _guard = learning_lock.lock().map_err(|e| e.to_string())?;
    if !learning_path.exists() {
        return Ok(0);
    }
    let mut store = read_store_for_mutation_unlocked(learning_path)?;
    let before = store.events.len();
    store
        .events
        .retain(|event| event.profile_id() != Some(profile_id));
    let removed = before - store.events.len();
    if removed > 0 {
        write_store_unlocked(learning_path, &store)?;
    }
    Ok(removed)
}

pub fn learning_summary(
    learning_enabled: bool,
    learning_path: &Path,
    learning_lock: &Mutex<()>,
) -> Result<AiLearningSummary, String> {
    let _guard = learning_lock.lock().map_err(|e| e.to_string())?;
    let store = read_store_unlocked(learning_path)?;
    let event_count = store.events.len();
    let status = if !learning_enabled {
        AiLearningStatus::Off
    } else if event_count == 0 {
        AiLearningStatus::New
    } else if event_count < 50 {
        AiLearningStatus::Learning
    } else {
        AiLearningStatus::Personalized
    };
    Ok(AiLearningSummary {
        enabled: learning_enabled,
        event_count,
        status,
        last_updated_at: newest_created_at(&store.events),
    })
}

pub fn clear_learning(
    learning_path: &Path,
    learning_lock: &Mutex<()>,
) -> Result<ClearAiLearningResult, String> {
    let _guard = learning_lock.lock().map_err(|e| e.to_string())?;
    let existed = learning_path.exists();
    if !existed {
        return Ok(ClearAiLearningResult {
            existed: false,
            removed: false,
        });
    }
    fs::remove_file(learning_path).map_err(|e| e.to_string())?;
    Ok(ClearAiLearningResult {
        existed: true,
        removed: true,
    })
}

fn read_store_unlocked(path: &Path) -> Result<AiLearningStore, String> {
    if !path.exists() {
        return Ok(AiLearningStore::default());
    }
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(_) => {
            let _ = move_store_aside(path);
            return Ok(AiLearningStore::default());
        }
    };
    let store: AiLearningStore = match serde_json::from_str(&text) {
        Ok(store) => store,
        Err(_) => {
            let _ = move_store_aside(path);
            return Ok(AiLearningStore::default());
        }
    };
    if store.schema_version != AI_LEARNING_STORE_SCHEMA_VERSION {
        let _ = move_store_aside(path);
        return Ok(AiLearningStore::default());
    }
    Ok(store)
}

fn read_store_for_mutation_unlocked(path: &Path) -> Result<AiLearningStore, String> {
    if !path.exists() {
        return Ok(AiLearningStore::default());
    }
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) => return Err(error.to_string()),
    };
    if text.trim().is_empty() {
        return Ok(AiLearningStore::default());
    }
    let store: AiLearningStore = match serde_json::from_str(&text) {
        Ok(store) => store,
        Err(_) => return Err("AI learning store is corrupt.".into()),
    };
    if store.schema_version != AI_LEARNING_STORE_SCHEMA_VERSION {
        return Err("AI learning store schema is unsupported.".into());
    }
    Ok(store)
}

fn write_store_unlocked(path: &Path, store: &AiLearningStore) -> Result<(), String> {
    let json = serde_json::to_string_pretty(store).map_err(|e| e.to_string())?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    write_user_only_file(&tmp, &json)?;
    best_effort_user_only_permissions(&tmp);
    match fs::rename(&tmp, path) {
        Ok(()) => {}
        Err(first_error) => {
            if path.exists() {
                fs::remove_file(path).map_err(|e| e.to_string())?;
                fs::rename(&tmp, path).map_err(|e| format!("{first_error}; retry failed: {e}"))?;
            } else {
                return Err(first_error.to_string());
            }
        }
    }
    best_effort_user_only_permissions(path);
    Ok(())
}

fn write_user_only_file(path: &Path, contents: &str) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(path)
            .map_err(|e| e.to_string())?;
        file.write_all(contents.as_bytes())
            .map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        Ok(())
    }

    #[cfg(not(unix))]
    {
        fs::write(path, contents).map_err(|e| e.to_string())
    }
}

fn move_store_aside(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Ok(());
    }
    let backup = corrupt_backup_path(path);
    fs::rename(path, backup).map_err(|e| e.to_string())
}

fn corrupt_backup_path(path: &Path) -> PathBuf {
    let timestamp = Utc::now().format("%Y%m%dT%H%M%S%.3fZ");
    path.with_file_name(format!(
        "ai-learning.corrupt.{timestamp}.{}.json",
        uuid::Uuid::new_v4().simple()
    ))
}

fn trim_store(store: &mut AiLearningStore) {
    if store.events.len() > AI_LEARNING_MAX_EVENTS {
        let drop_count = store.events.len() - AI_LEARNING_MAX_EVENTS;
        store.events.drain(..drop_count);
    }
}

fn newest_created_at(events: &[AiLearningStoredEvent]) -> Option<String> {
    events
        .iter()
        .filter_map(|event| {
            DateTime::parse_from_rfc3339(event.created_at())
                .ok()
                .map(|parsed| (parsed.with_timezone(&Utc), event.created_at()))
        })
        .max_by_key(|(parsed, _)| *parsed)
        .map(|(_, value)| value.to_string())
}

fn now_iso_utc() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn build_filter_draft_applied_event(
    event: NewAiFilterDraftAppliedEvent,
) -> Result<Option<AiFilterDraftAppliedEvent>, String> {
    let profile_id = event.profile_id.trim().to_string();
    validate_internal_id(&profile_id, "AI profile id")?;
    let Some(draft_id) = sanitize_learning_identifier(&event.draft_id) else {
        return Ok(None);
    };
    let ai_draft = sanitize_filter_snapshot(event.ai_draft);
    let applied_filter = sanitize_filter_snapshot(event.applied_filter);
    if !has_useful_filter_signal(&applied_filter) {
        return Ok(None);
    }

    let edit_delta = filter_edit_delta(&ai_draft, &applied_filter);
    let signal_strength = if edit_delta.has_changes() {
        AiLearningSignalStrength::Strong
    } else {
        AiLearningSignalStrength::Medium
    };
    let safe_group_ids = sanitize_group_ids(&event.selected_group_ids);
    let selected_sources = sanitize_selected_sources(&event.selected_sources, &safe_group_ids);
    let id = filter_draft_applied_event_id(
        &profile_id,
        &draft_id,
        &safe_group_ids,
        &selected_sources,
        &ai_draft,
        &applied_filter,
    );
    let stored = AiFilterDraftAppliedEvent {
        id,
        schema_version: AI_LEARNING_EVENT_SCHEMA_VERSION,
        event_type: AiLearningEventType::FilterDraftApplied,
        origin: AiLearningEventOrigin::UserAction,
        profile_id,
        created_at: now_iso_utc(),
        source: FILTER_APPLIED_SOURCE.into(),
        intent_text: String::new(),
        selected_group_ids: safe_group_ids,
        selected_sources,
        ai_draft,
        applied_filter,
        edit_delta,
        signal_strength,
    };
    Ok(Some(stored))
}

fn filter_draft_applied_event_id(
    profile_id: &str,
    draft_id: &str,
    selected_group_ids: &[String],
    selected_sources: &[AiLearningSelectedSource],
    ai_draft: &AiLearningFilterSnapshot,
    applied_filter: &AiLearningFilterSnapshot,
) -> String {
    let selected_group_ids_json =
        serde_json::to_string(selected_group_ids).expect("selected group ids serialize");
    let selected_sources_json =
        serde_json::to_string(selected_sources).expect("selected sources serialize");
    let ai_draft_json = serde_json::to_string(ai_draft).expect("AI draft snapshot serializes");
    let applied_filter_json =
        serde_json::to_string(applied_filter).expect("applied filter snapshot serializes");
    let parts = [
        b"filterDraftApplied".as_slice(),
        profile_id.as_bytes(),
        draft_id.as_bytes(),
        selected_group_ids_json.as_bytes(),
        selected_sources_json.as_bytes(),
        ai_draft_json.as_bytes(),
        applied_filter_json.as_bytes(),
    ];
    let high = stable_learning_context_hash(0x68d5_fa71_2642_9c2d, &parts);
    let low = stable_learning_context_hash(0x9e37_79b9_7f4a_7c15, &parts);
    format!("ai_learn_{high:016x}{low:016x}")
}

fn stable_learning_context_hash(seed: u64, parts: &[&[u8]]) -> u64 {
    const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
    const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;
    let mut hash = FNV_OFFSET ^ seed;
    for part in parts {
        for byte in *part {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(FNV_PRIME);
        }
        hash ^= 0xff;
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    hash
}

impl AiLearningFilterEditDelta {
    fn has_changes(&self) -> bool {
        !self.added_keywords.is_empty()
            || !self.removed_keywords.is_empty()
            || !self.added_negative_keywords.is_empty()
            || !self.removed_negative_keywords.is_empty()
            || self.match_mode_changed
            || self.price_min_changed
            || self.price_max_changed
            || self.lookback_changed
    }
}

fn sanitize_filter_snapshot(input: NewAiLearningFilterSnapshot) -> AiLearningFilterSnapshot {
    AiLearningFilterSnapshot {
        keywords: sanitize_terms(&input.keywords),
        negative_keywords: sanitize_terms(&input.negative_keywords),
        match_mode: if input.match_mode.trim().eq_ignore_ascii_case("all") {
            "all".into()
        } else {
            "any".into()
        },
        price_min: meaningful_price_bound(&input.price_min),
        price_max: meaningful_price_bound(&input.price_max),
        lookback_ms: input.lookback_ms.filter(|value| *value > 0),
        confidence: sanitize_learning_text(input.confidence.as_deref().unwrap_or_default(), 24)
            .filter(|value| matches!(value.as_str(), "low" | "medium" | "high")),
    }
}

fn has_useful_filter_signal(snapshot: &AiLearningFilterSnapshot) -> bool {
    !snapshot.keywords.is_empty()
        || !snapshot.negative_keywords.is_empty()
        || snapshot.price_min.is_some()
        || snapshot.price_max.is_some()
        || snapshot.lookback_ms.is_some()
}

fn sanitize_group_ids(ids: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut safe = Vec::new();
    for id in ids {
        let Some(id) = sanitize_learning_identifier(id) else {
            continue;
        };
        if seen.insert(id.to_ascii_lowercase()) {
            safe.push(id);
        }
        if safe.len() >= FILTER_APPLIED_MAX_GROUPS {
            break;
        }
    }
    safe
}

fn sanitize_selected_sources(
    sources: &[NewAiLearningSelectedSource],
    safe_group_ids: &[String],
) -> Vec<AiLearningSelectedSource> {
    let safe_ids: HashSet<&str> = safe_group_ids.iter().map(String::as_str).collect();
    let mut seen = HashSet::new();
    let mut safe = Vec::new();
    for source in sources {
        let Some(group_id) = sanitize_learning_identifier(&source.group_id) else {
            continue;
        };
        if !safe_ids.contains(group_id.as_str()) || !seen.insert(group_id.clone()) {
            continue;
        }
        safe.push(AiLearningSelectedSource {
            group_id,
            source_kind: source.source_kind,
        });
    }
    safe
}

fn filter_edit_delta(
    original: &AiLearningFilterSnapshot,
    applied: &AiLearningFilterSnapshot,
) -> AiLearningFilterEditDelta {
    AiLearningFilterEditDelta {
        added_keywords: term_delta_added(&original.keywords, &applied.keywords),
        removed_keywords: term_delta_added(&applied.keywords, &original.keywords),
        added_negative_keywords: term_delta_added(
            &original.negative_keywords,
            &applied.negative_keywords,
        ),
        removed_negative_keywords: term_delta_added(
            &applied.negative_keywords,
            &original.negative_keywords,
        ),
        match_mode_changed: original.match_mode != applied.match_mode,
        price_min_changed: original.price_min != applied.price_min,
        price_max_changed: original.price_max != applied.price_max,
        lookback_changed: original.lookback_ms != applied.lookback_ms,
    }
}

fn term_delta_added(before: &[String], after: &[String]) -> Vec<String> {
    let before_keys: HashSet<String> = before.iter().map(|term| term_key(term)).collect();
    after
        .iter()
        .filter(|term| !before_keys.contains(&term_key(term)))
        .cloned()
        .collect()
}

fn sanitize_terms(terms: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut safe = Vec::new();
    for term in terms {
        let Some(term) = sanitize_learning_text(term, FILTER_APPLIED_MAX_TERM_CHARS) else {
            continue;
        };
        if seen.insert(term_key(&term)) {
            safe.push(term);
        }
        if safe.len() >= FILTER_APPLIED_MAX_TERMS {
            break;
        }
    }
    safe
}

fn meaningful_price_bound(value: &str) -> Option<u64> {
    let trimmed = value.trim();
    if trimmed.is_empty()
        || trimmed.len() > 24
        || contains_forbidden_marker(trimmed)
        || has_control_character(trimmed)
        || trimmed.bytes().any(|byte| !byte.is_ascii_digit())
    {
        return None;
    }
    trimmed.parse::<u64>().ok().filter(|value| *value > 0)
}

fn sanitize_learning_identifier(value: &str) -> Option<String> {
    let trimmed = compact_whitespace(value);
    if trimmed.is_empty()
        || trimmed.len() > 128
        || contains_forbidden_marker(&trimmed)
        || has_control_character(&trimmed)
        || trimmed.bytes().any(|byte| byte.is_ascii_whitespace())
        || trimmed
            .bytes()
            .any(|byte| !(byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.')))
    {
        None
    } else {
        Some(trimmed)
    }
}

fn sanitize_learning_text(value: &str, max_chars: usize) -> Option<String> {
    if contains_forbidden_string(value) || has_control_character(value) {
        return None;
    }
    let compact = compact_whitespace(value);
    if compact.is_empty() {
        None
    } else {
        Some(compact.chars().take(max_chars).collect())
    }
}

fn compact_whitespace(value: &str) -> String {
    value.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn has_control_character(value: &str) -> bool {
    value
        .chars()
        .any(|ch| ch.is_control() && ch != '\n' && ch != '\r' && ch != '\t')
}

fn term_key(value: &str) -> String {
    compact_whitespace(value).to_ascii_lowercase()
}

fn validate_filter_draft_applied_event(event: &AiFilterDraftAppliedEvent) -> Result<(), String> {
    if event.schema_version != AI_LEARNING_EVENT_SCHEMA_VERSION {
        return Err("Unsupported AI learning event schema.".into());
    }
    if event.origin != AiLearningEventOrigin::UserAction {
        return Err("AI learning only records explicit user actions.".into());
    }
    if !is_valid_event_id(&event.id) {
        return Err("Invalid AI learning event id.".into());
    }
    if event.event_type != AiLearningEventType::FilterDraftApplied {
        return Err("Invalid AI learning event type.".into());
    }
    validate_internal_id(&event.profile_id, "AI profile id")?;
    validate_learning_timestamp(&event.created_at)?;
    if event.source != FILTER_APPLIED_SOURCE {
        return Err("Invalid AI learning event source.".into());
    }
    if !event.intent_text.is_empty() {
        validate_short_safe_string(
            &event.intent_text,
            FILTER_APPLIED_MAX_INTENT_CHARS,
            "intent text",
        )?;
    }
    validate_filter_snapshot(&event.ai_draft)?;
    validate_filter_snapshot(&event.applied_filter)?;
    if !has_useful_filter_signal(&event.applied_filter) {
        return Err("AI learning filter event has no useful filter signal.".into());
    }
    for group_id in &event.selected_group_ids {
        validate_learning_safe_group_id(group_id)?;
    }
    let group_ids: HashSet<&str> = event
        .selected_group_ids
        .iter()
        .map(String::as_str)
        .collect();
    for source in &event.selected_sources {
        validate_learning_safe_group_id(&source.group_id)?;
        if !group_ids.contains(source.group_id.as_str()) {
            return Err("AI learning source group id is not selected.".into());
        }
    }
    let size = serde_json::to_vec(event).map_err(|e| e.to_string())?.len();
    if size > AI_LEARNING_MAX_EVENT_BYTES {
        return Err("AI learning event is too large.".into());
    }
    Ok(())
}

fn validate_filter_snapshot(snapshot: &AiLearningFilterSnapshot) -> Result<(), String> {
    validate_learning_snapshot_terms(&snapshot.keywords, "search")?;
    validate_learning_snapshot_terms(&snapshot.negative_keywords, "excluded")?;
    if snapshot.match_mode != "any" && snapshot.match_mode != "all" {
        return Err("AI learning filter match mode is invalid.".into());
    }
    if snapshot
        .price_min
        .zip(snapshot.price_max)
        .map_or(false, |(min, max)| min > max)
    {
        return Err("AI learning filter price bounds are invalid.".into());
    }
    if snapshot.lookback_ms.unwrap_or(0) > 24 * 60 * 60 * 1_000 {
        return Err("AI learning filter lookback is out of range.".into());
    }
    if let Some(confidence) = &snapshot.confidence {
        if !matches!(confidence.as_str(), "low" | "medium" | "high") {
            return Err("AI learning confidence is invalid.".into());
        }
    }
    Ok(())
}

fn validate_learning_snapshot_terms(terms: &[String], label: &str) -> Result<(), String> {
    if terms.len() > FILTER_APPLIED_MAX_TERMS {
        return Err(format!("AI learning {label} terms are limited."));
    }
    for term in terms {
        validate_short_safe_string(term, FILTER_APPLIED_MAX_TERM_CHARS, label)?;
    }
    Ok(())
}

fn validate_learning_timestamp(value: &str) -> Result<(), String> {
    if DateTime::parse_from_rfc3339(value).is_err() || !value.ends_with('Z') {
        return Err("AI learning event timestamp must be UTC ISO.".into());
    }
    Ok(())
}

fn validate_learning_safe_group_id(value: &str) -> Result<(), String> {
    validate_internal_id(value, "group id")?;
    if value.contains(':') {
        return Err("Invalid AI learning group id.".into());
    }
    Ok(())
}

fn validate_event(event: &AiLearningEvent) -> Result<(), String> {
    if event.schema_version != AI_LEARNING_EVENT_SCHEMA_VERSION {
        return Err("Unsupported AI learning event schema.".into());
    }
    if event.event_origin != AiLearningEventOrigin::UserAction {
        return Err("AI learning only records explicit user actions.".into());
    }
    if !is_valid_event_id(&event.id) {
        return Err("Invalid AI learning event id.".into());
    }
    validate_learning_timestamp(&event.created_at)?;
    if let Some(value) = &event.intent_hash {
        validate_hash_like(value, "intent hash")?;
    }
    if let Some(value) = &event.ai_reason_hash {
        validate_hash_like(value, "AI reason hash")?;
    }
    if let Some(recipe_ref) = &event.recipe_ref {
        recipe_ref.validate()?;
    }
    if let Some(value) = &event.group_id {
        validate_internal_id(value, "group id")?;
    }
    if let Some(value) = &event.search_profile_id {
        validate_internal_id(value, "search profile id")?;
    }
    if let Some(score) = event.ai_score {
        if score > 100 {
            return Err("AI score must be between 0 and 100.".into());
        }
    }
    validate_reason_tags(&event.reason_tags)?;
    if let Some(extracted) = &event.extracted {
        validate_extracted(extracted)?;
    }
    let size = serde_json::to_vec(event).map_err(|e| e.to_string())?.len();
    if size > AI_LEARNING_MAX_EVENT_BYTES {
        return Err("AI learning event is too large.".into());
    }
    Ok(())
}

fn validate_reason_tags(tags: &[String]) -> Result<(), String> {
    if tags.len() > 8 {
        return Err("AI learning reason tags are limited to 8.".into());
    }
    for tag in tags {
        if tag.len() > 48 || !REASON_TAG_ALLOWLIST.contains(&tag.as_str()) {
            return Err("AI learning reason tag is not allowed.".into());
        }
    }
    Ok(())
}

fn validate_extracted(extracted: &AiLearningExtractedFacts) -> Result<(), String> {
    if let Some(price) = extracted.price {
        if price > 1_000_000_000 {
            return Err("AI learning extracted price is out of range.".into());
        }
    }
    if let Some(value) = &extracted.currency {
        validate_short_safe_string(value, 12, "currency")?;
    }
    if let Some(value) = &extracted.location {
        validate_short_safe_string(value, 80, "location")?;
    }
    if let Some(value) = &extracted.category {
        validate_short_safe_string(value, 80, "category")?;
    }
    if let Some(delta) = extracted.source_trust_delta {
        if !(-100..=100).contains(&delta) {
            return Err("AI learning source trust delta is out of range.".into());
        }
    }
    Ok(())
}

fn validate_short_safe_string(value: &str, max_len: usize, label: &str) -> Result<(), String> {
    let trimmed = value.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > max_len
        || contains_forbidden_string(trimmed)
        || has_control_character(trimmed)
    {
        return Err(format!("Invalid AI learning {label}."));
    }
    Ok(())
}

fn validate_hash_like(value: &str, label: &str) -> Result<(), String> {
    let trimmed = value.trim();
    if trimmed.is_empty()
        || trimmed.len() > 128
        || trimmed
            .bytes()
            .any(|b| !(b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b':')))
        || trimmed.bytes().any(|b| b.is_ascii_whitespace())
        || contains_forbidden_marker(trimmed)
    {
        return Err(format!("Invalid AI learning {label}."));
    }
    Ok(())
}

fn validate_internal_id(value: &str, label: &str) -> Result<(), String> {
    let trimmed = value.trim();
    if trimmed.is_empty()
        || trimmed.len() > 128
        || contains_forbidden_marker(trimmed)
        || trimmed.bytes().any(|b| b.is_ascii_whitespace())
        || trimmed
            .bytes()
            .any(|b| !(b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b':' | b'.')))
    {
        return Err(format!("Invalid AI learning {label}."));
    }
    Ok(())
}

fn is_valid_event_id(value: &str) -> bool {
    value
        .strip_prefix("ai_learn_")
        .map(|id| id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()))
        .unwrap_or(false)
}

fn has_platform_handle(value: &str) -> bool {
    let bytes = value.as_bytes();
    let mut index = 0usize;
    while index < bytes.len() {
        if bytes[index] != b'@' {
            index += 1;
            continue;
        }
        let mut count = 0usize;
        let mut cursor = index + 1;
        while cursor < bytes.len()
            && (bytes[cursor].is_ascii_alphanumeric() || bytes[cursor] == b'_')
        {
            count += 1;
            cursor += 1;
        }
        if count >= 3 {
            return true;
        }
        index = cursor.max(index + 1);
    }
    false
}

fn has_invite_like_plus_token(value: &str) -> bool {
    let bytes = value.as_bytes();
    let mut index = 0usize;
    while index < bytes.len() {
        if bytes[index] != b'+' {
            index += 1;
            continue;
        }
        let mut count = 0usize;
        let mut cursor = index + 1;
        while cursor < bytes.len() && bytes[cursor].is_ascii_alphanumeric() {
            count += 1;
            cursor += 1;
        }
        if count >= 4 {
            return true;
        }
        index = cursor.max(index + 1);
    }
    false
}

fn has_long_digit_run(value: &str, min_run: usize) -> bool {
    let mut run = 0usize;
    for byte in value.bytes() {
        if byte.is_ascii_digit() {
            run += 1;
            if run >= min_run {
                return true;
            }
        } else {
            run = 0;
        }
    }
    false
}

fn is_base64url_segment(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn is_jwt_token_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.')
}

fn looks_like_jwt(value: &str) -> bool {
    let parts = value.split('.').collect::<Vec<_>>();
    parts.len() == 3
        && value.len() >= 32
        && parts.iter().all(|part| part.len() >= 8)
        && parts.iter().all(|part| is_base64url_segment(part))
}

fn has_jwt_like_string(value: &str) -> bool {
    value.split_whitespace().any(|part| {
        let token = part.trim_matches(|ch: char| !is_jwt_token_char(ch));
        looks_like_jwt(token)
    })
}

fn contains_forbidden_marker(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    let compact: String = lower
        .chars()
        .filter(|ch| !ch.is_whitespace() && *ch != '-' && *ch != '_')
        .collect();
    let exact_markers = [
        "http://",
        "https://",
        "www.",
        "t.me",
        "telegram.me",
        "web.telegram.org",
        "tg://",
        "#@",
        "#-",
        "joinchat",
        "invite/",
        "/+",
        "+/",
        "api_key",
        "api key",
        "apikey",
        "access_token",
        "refresh_token",
        "id_token",
        "authorization:",
        "authorization=",
        "bearer ",
        "bearer:",
        "sk-",
        "service_role",
        "anon_key",
        "anon key",
        "license_key",
        "activation_token",
        "payment_token",
        "stripe_",
        "supabase",
        "telemetry",
        "base_url",
        "base url",
    ];
    exact_markers.iter().any(|marker| lower.contains(marker))
        || [
            "apikey",
            "accesstoken",
            "refreshtoken",
            "idtoken",
            "authorization",
            "bearer",
            "servicerole",
            "anonkey",
            "licensekey",
            "activationtoken",
            "paymenttoken",
            "baseurl",
        ]
        .iter()
        .any(|marker| compact.contains(marker))
}

fn contains_forbidden_string(value: &str) -> bool {
    contains_forbidden_marker(value)
        || has_platform_handle(value)
        || has_invite_like_plus_token(value)
        || has_long_digit_run(value, 7)
        || has_jwt_like_string(value)
}

#[cfg(unix)]
fn best_effort_user_only_permissions(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
fn best_effort_user_only_permissions(_path: &Path) {}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    fn temp_learning_path(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "grpsignal-ai-learning-test-{}-{}",
            name,
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir.join("ai-learning.json")
    }

    fn valid_new_event() -> NewAiLearningEvent {
        NewAiLearningEvent {
            job: AiLearningJob::FilterDrafting,
            action: AiLearningAction::Accepted,
            event_origin: AiLearningEventOrigin::UserAction,
            intent_hash: Some("sha256:abc123".into()),
            search_profile_id: Some("profile_1".into()),
            group_id: Some("g_123".into()),
            source_kind: Some(AiLearningSourceKind::Telegram),
            ai_score: Some(88),
            ai_relevance: Some(AiLearningRelevance::High),
            ai_tier: Some(AiLearningTier::Strong),
            ai_reason_hash: Some("sha256:def456".into()),
            recipe_ref: Some(crate::ai_control::builtin_filter_drafting_recipe_ref()),
            model_metadata: Some(crate::ai_control::AiRunModelMetadata {
                provider_kind: crate::ai_control::AiProviderKindMetadata::OpenAi,
                model_family: crate::ai_control::AiModelFamily::Gpt,
            }),
            reason_tags: vec!["useful".into()],
            job_mode_at_action: Some(AiLearningJobModeAtAction::Manual),
            extracted: Some(AiLearningExtractedFacts {
                price: Some(1200),
                currency: Some("USD".into()),
                location: Some("Brooklyn".into()),
                category: Some("apartment".into()),
                source_trust_delta: Some(5),
            }),
        }
    }

    fn legacy_event_with_index(index: usize, created_at: &str) -> AiLearningEvent {
        AiLearningEvent {
            id: format!("ai_learn_{:032x}", index),
            schema_version: AI_LEARNING_EVENT_SCHEMA_VERSION,
            job: AiLearningJob::FilterDrafting,
            action: AiLearningAction::Accepted,
            event_origin: AiLearningEventOrigin::UserAction,
            created_at: created_at.into(),
            intent_hash: None,
            search_profile_id: None,
            group_id: None,
            source_kind: None,
            ai_score: None,
            ai_relevance: None,
            ai_tier: None,
            ai_reason_hash: None,
            recipe_ref: None,
            model_metadata: None,
            reason_tags: Vec::new(),
            job_mode_at_action: None,
            extracted: None,
        }
    }

    fn stored_event_id(event: &AiLearningStoredEvent) -> &str {
        match event {
            AiLearningStoredEvent::FilterDraftApplied(event) => &event.id,
            AiLearningStoredEvent::Legacy(event) => &event.id,
        }
    }

    fn expect_legacy_event(event: &AiLearningStoredEvent) -> &AiLearningEvent {
        match event {
            AiLearningStoredEvent::Legacy(event) => event,
            AiLearningStoredEvent::FilterDraftApplied(_) => panic!("expected legacy event"),
        }
    }

    fn expect_filter_event(event: &AiLearningStoredEvent) -> &AiFilterDraftAppliedEvent {
        match event {
            AiLearningStoredEvent::FilterDraftApplied(event) => event,
            AiLearningStoredEvent::Legacy(_) => panic!("expected filterDraftApplied event"),
        }
    }

    fn filter_snapshot(
        keywords: &[&str],
        negative_keywords: &[&str],
    ) -> NewAiLearningFilterSnapshot {
        NewAiLearningFilterSnapshot {
            keywords: keywords.iter().map(|term| (*term).into()).collect(),
            negative_keywords: negative_keywords
                .iter()
                .map(|term| (*term).into())
                .collect(),
            match_mode: "any".into(),
            price_min: String::new(),
            price_max: String::new(),
            lookback_ms: None,
            confidence: Some("high".into()),
        }
    }

    fn valid_filter_apply_event(profile_id: &str) -> NewAiFilterDraftAppliedEvent {
        NewAiFilterDraftAppliedEvent {
            profile_id: profile_id.into(),
            draft_id: "draft_1".into(),
            draft_intent_text: "Find compact kettlebells under eighty dollars".into(),
            selected_group_ids: vec!["g_123".into()],
            selected_sources: vec![NewAiLearningSelectedSource {
                group_id: "g_123".into(),
                source_kind: AiLearningSourceKind::Telegram,
            }],
            ai_draft: filter_snapshot(&["kettlebell", "weights"], &["rust"]),
            applied_filter: filter_snapshot(&["kettlebell", "weights"], &["rust"]),
        }
    }

    #[test]
    fn missing_learning_file_starts_empty_and_summary_does_not_create_file() {
        let path = temp_learning_path("missing");
        fs::remove_file(&path).ok();
        let lock = Mutex::new(());
        let summary = learning_summary(true, &path, &lock).unwrap();
        assert_eq!(summary.event_count, 0);
        assert_eq!(summary.status, AiLearningStatus::New);
        assert!(!path.exists());
    }

    #[test]
    fn learning_off_records_no_event_and_creates_no_file() {
        let path = temp_learning_path("off");
        fs::remove_file(&path).ok();
        let lock = Mutex::new(());
        let result =
            record_explicit_ai_user_learning_event(false, &path, &lock, valid_new_event()).unwrap();
        assert!(!result.recorded);
        assert!(!path.exists());
    }

    #[test]
    fn learning_on_records_valid_user_action_event() {
        let path = temp_learning_path("on");
        let lock = Mutex::new(());
        let result =
            record_explicit_ai_user_learning_event(true, &path, &lock, valid_new_event()).unwrap();
        assert!(result.recorded);
        let store = read_store_unlocked(&path).unwrap();
        assert_eq!(store.schema_version, AI_LEARNING_STORE_SCHEMA_VERSION);
        assert_eq!(store.events.len(), 1);
        let event = expect_legacy_event(&store.events[0]);
        assert!(is_valid_event_id(&event.id));
        assert_eq!(event.event_origin, AiLearningEventOrigin::UserAction);
    }

    #[test]
    fn non_user_action_event_is_rejected() {
        let path = temp_learning_path("origin");
        let lock = Mutex::new(());
        let mut event = valid_new_event();
        event.event_origin = AiLearningEventOrigin::ProviderOutput;
        assert!(record_explicit_ai_user_learning_event(true, &path, &lock, event).is_err());
        assert!(!path.exists());
    }

    #[test]
    fn invalid_hashes_and_url_like_ids_are_rejected() {
        let path = temp_learning_path("invalid");
        let lock = Mutex::new(());
        let mut event = valid_new_event();
        event.intent_hash = Some("raw intent with spaces".into());
        assert!(record_explicit_ai_user_learning_event(true, &path, &lock, event).is_err());

        let mut event = valid_new_event();
        event.group_id = Some("https://web.telegram.org/k/#@private".into());
        assert!(record_explicit_ai_user_learning_event(true, &path, &lock, event).is_err());

        let mut event = valid_new_event();
        event.search_profile_id = Some("https://example.test/private".into());
        assert!(record_explicit_ai_user_learning_event(true, &path, &lock, event).is_err());
    }

    #[test]
    fn reason_tags_use_allowlist_only() {
        let path = temp_learning_path("tags");
        let lock = Mutex::new(());
        let mut event = valid_new_event();
        event.reason_tags = vec!["invented_tag".into()];
        assert!(record_explicit_ai_user_learning_event(true, &path, &lock, event).is_err());

        let mut event = valid_new_event();
        event.reason_tags = vec!["spam".into(); 9];
        assert!(record_explicit_ai_user_learning_event(true, &path, &lock, event).is_err());
    }

    #[test]
    fn extracted_field_bounds_are_enforced() {
        let path = temp_learning_path("bounds");
        let lock = Mutex::new(());
        let mut event = valid_new_event();
        event.extracted = Some(AiLearningExtractedFacts {
            price: Some(1_000_000_001),
            ..AiLearningExtractedFacts::default()
        });
        assert!(record_explicit_ai_user_learning_event(true, &path, &lock, event).is_err());

        let mut event = valid_new_event();
        event.extracted = Some(AiLearningExtractedFacts {
            source_trust_delta: Some(101),
            ..AiLearningExtractedFacts::default()
        });
        assert!(record_explicit_ai_user_learning_event(true, &path, &lock, event).is_err());

        let mut event = valid_new_event();
        event.extracted = Some(AiLearningExtractedFacts {
            location: Some("https://example.com".into()),
            ..AiLearningExtractedFacts::default()
        });
        assert!(record_explicit_ai_user_learning_event(true, &path, &lock, event).is_err());
    }

    #[test]
    fn oversized_event_is_rejected() {
        let path = temp_learning_path("oversized");
        let lock = Mutex::new(());
        let mut event = valid_new_event();
        event.extracted = Some(AiLearningExtractedFacts {
            category: Some("x".repeat(81)),
            ..AiLearningExtractedFacts::default()
        });
        assert!(record_explicit_ai_user_learning_event(true, &path, &lock, event).is_err());
    }

    #[test]
    fn store_is_bounded_and_drops_oldest_events() {
        let path = temp_learning_path("bounded");
        let lock = Mutex::new(());
        let mut store = AiLearningStore::default();
        for index in 0..(AI_LEARNING_MAX_EVENTS + 2) {
            store
                .events
                .push(AiLearningStoredEvent::Legacy(legacy_event_with_index(
                    index,
                    "2026-06-17T00:00:00.000Z",
                )));
        }
        write_store_unlocked(&path, &store).unwrap();
        record_explicit_ai_user_learning_event(true, &path, &lock, valid_new_event()).unwrap();
        let store = read_store_unlocked(&path).unwrap();
        assert_eq!(store.events.len(), AI_LEARNING_MAX_EVENTS);
        assert_ne!(
            stored_event_id(&store.events[0]),
            "ai_learn_00000000000000000000000000000000"
        );
    }

    #[test]
    fn corrupt_or_future_schema_file_is_moved_aside() {
        let path = temp_learning_path("corrupt");
        fs::write(&path, "{not valid").unwrap();
        let lock = Mutex::new(());
        let summary = learning_summary(true, &path, &lock).unwrap();
        assert_eq!(summary.event_count, 0);
        assert!(!path.exists());
        assert!(path.parent().unwrap().read_dir().unwrap().any(|entry| entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with("ai-learning.corrupt.")));

        fs::write(&path, r#"{"schemaVersion":999,"events":[]}"#).unwrap();
        let summary = learning_summary(true, &path, &lock).unwrap();
        assert_eq!(summary.event_count, 0);
        assert!(!path.exists());
    }

    #[test]
    fn clear_learning_noops_when_missing_and_preserves_setting_semantics() {
        let path = temp_learning_path("clear");
        fs::remove_file(&path).ok();
        let lock = Mutex::new(());
        let result = clear_learning(&path, &lock).unwrap();
        assert!(!result.existed);
        assert!(!result.removed);

        record_explicit_ai_user_learning_event(true, &path, &lock, valid_new_event()).unwrap();
        record_filter_draft_applied_event(
            true,
            &path,
            &lock,
            valid_filter_apply_event("profile_1"),
        )
        .unwrap();
        let result = clear_learning(&path, &lock).unwrap();
        assert!(result.existed);
        assert!(result.removed);
        let summary = learning_summary(true, &path, &lock).unwrap();
        assert_eq!(summary.status, AiLearningStatus::New);
    }

    #[test]
    fn filter_draft_applied_event_serializes_with_schema_origin_and_legacy_events() {
        let path = temp_learning_path("filter-serialize");
        let lock = Mutex::new(());
        record_explicit_ai_user_learning_event(true, &path, &lock, valid_new_event()).unwrap();
        let result = record_filter_draft_applied_event(
            true,
            &path,
            &lock,
            valid_filter_apply_event("profile_1"),
        )
        .unwrap();
        assert!(result.recorded);

        let store = read_store_unlocked(&path).unwrap();
        assert_eq!(store.events.len(), 2);
        let legacy = expect_legacy_event(&store.events[0]);
        assert_eq!(legacy.event_origin, AiLearningEventOrigin::UserAction);
        let filter = expect_filter_event(&store.events[1]);
        assert!(is_valid_event_id(&filter.id));
        assert_eq!(filter.schema_version, 1);
        assert_eq!(filter.event_type, AiLearningEventType::FilterDraftApplied);
        assert_eq!(filter.origin, AiLearningEventOrigin::UserAction);
        assert_eq!(filter.source, "ai_assistance");
        assert_eq!(filter.profile_id, "profile_1");
        assert!(filter.intent_text.is_empty());
        assert_eq!(filter.signal_strength, AiLearningSignalStrength::Medium);

        let raw: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(
            raw["events"][1]["eventType"].as_str(),
            Some("filterDraftApplied")
        );
        assert_eq!(raw["events"][1]["origin"].as_str(), Some("user_action"));
        assert_eq!(raw["events"][1]["schemaVersion"].as_u64(), Some(1));
        assert!(raw["events"][1].get("intentText").is_none());
    }

    #[test]
    fn legacy_filter_draft_applied_intent_text_remains_readable() {
        let path = temp_learning_path("filter-legacy-intent");
        let lock = Mutex::new(());
        record_filter_draft_applied_event(
            true,
            &path,
            &lock,
            valid_filter_apply_event("profile_1"),
        )
        .unwrap();
        let mut raw: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        raw["events"][0]["intentText"] = serde_json::json!("Legacy free-form goal");
        fs::write(&path, serde_json::to_string_pretty(&raw).unwrap()).unwrap();

        let store = read_store_unlocked(&path).unwrap();
        let filter = expect_filter_event(&store.events[0]);
        assert_eq!(filter.intent_text, "Legacy free-form goal");
    }

    #[test]
    fn filter_draft_applied_dedupes_same_apply_context_only() {
        let path = temp_learning_path("filter-dedupe");
        let lock = Mutex::new(());
        let event = valid_filter_apply_event("profile_1");

        let first = record_filter_draft_applied_event(true, &path, &lock, event.clone()).unwrap();
        let second = record_filter_draft_applied_event(true, &path, &lock, event).unwrap();
        assert!(first.recorded);
        assert!(!second.recorded);

        let mut new_draft = valid_filter_apply_event("profile_1");
        new_draft.draft_id = "draft_2".into();
        let third = record_filter_draft_applied_event(true, &path, &lock, new_draft).unwrap();
        assert!(third.recorded);

        let store = read_store_unlocked(&path).unwrap();
        assert_eq!(store.events.len(), 2);
        let first_id = &expect_filter_event(&store.events[0]).id;
        let second_id = &expect_filter_event(&store.events[1]).id;
        assert_ne!(first_id, second_id);
    }

    #[test]
    fn filter_draft_applied_learning_off_records_no_event_and_creates_no_file() {
        let path = temp_learning_path("filter-off");
        fs::remove_file(&path).ok();
        let lock = Mutex::new(());
        let result = record_filter_draft_applied_event(
            false,
            &path,
            &lock,
            valid_filter_apply_event("profile_1"),
        )
        .unwrap();
        assert!(!result.recorded);
        assert!(!path.exists());
    }

    #[test]
    fn filter_draft_applied_sanitizes_caps_and_computes_safe_delta() {
        let path = temp_learning_path("filter-sanitize");
        let lock = Mutex::new(());
        let mut event = valid_filter_apply_event("profile_1");
        event.draft_intent_text = "Need kettlebell #@source with sk-secret".into();
        event.selected_group_ids = vec![
            "g_safe".into(),
            "https://web.telegram.org/k/#@unsafe".into(),
            "g_safe".into(),
        ];
        event.selected_sources = vec![
            NewAiLearningSelectedSource {
                group_id: "g_safe".into(),
                source_kind: AiLearningSourceKind::Telegram,
            },
            NewAiLearningSelectedSource {
                group_id: "https://web.telegram.org/k/#@unsafe".into(),
                source_kind: AiLearningSourceKind::Unknown,
            },
        ];
        event.ai_draft = filter_snapshot(
            &[
                "kettlebell",
                "tg://source",
                "www.example",
                "@privatehandle",
                "+InviteToken",
                "id1234567",
                "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signatureABC123456",
            ],
            &["spam", "service_role", "anon_key"],
        );
        event.applied_filter = filter_snapshot(
            &[
                "kettlebell",
                "new term",
                "tg://resolve",
                "stripe_secret",
                "authorization=secret",
                "bearer:secret",
            ],
            &["spam", "scam", "payment_token", "license_key"],
        );

        let result = record_filter_draft_applied_event(true, &path, &lock, event).unwrap();
        assert!(result.recorded);
        let store = read_store_unlocked(&path).unwrap();
        let filter = expect_filter_event(&store.events[0]);
        assert!(filter.intent_text.is_empty());
        assert_eq!(filter.selected_group_ids, vec!["g_safe"]);
        assert_eq!(filter.selected_sources.len(), 1);
        assert_eq!(filter.selected_sources[0].group_id, "g_safe");
        assert_eq!(filter.ai_draft.keywords, vec!["kettlebell"]);
        assert_eq!(
            filter.applied_filter.keywords,
            vec!["kettlebell", "new term"]
        );
        assert_eq!(
            filter.applied_filter.negative_keywords,
            vec!["spam", "scam"]
        );
        assert_eq!(filter.edit_delta.added_keywords, vec!["new term"]);
        assert!(filter.edit_delta.removed_keywords.is_empty());
        assert_eq!(filter.edit_delta.added_negative_keywords, vec!["scam"]);
        assert_eq!(filter.signal_strength, AiLearningSignalStrength::Strong);
        let json = serde_json::to_string(filter).unwrap();
        for forbidden in [
            "fb:groups/",
            "www.",
            "@privatehandle",
            "+InviteToken",
            "id1234567",
            "eyJhbGci",
            "tg://",
            "stripe_",
            "authorization=",
            "bearer:",
            "service_role",
            "anon_key",
            "payment_token",
            "license_key",
            "Need kettlebell",
        ] {
            assert!(
                !json.contains(forbidden),
                "learning event leaked forbidden marker: {forbidden}"
            );
        }
    }

    #[test]
    fn filter_draft_applied_enforces_term_caps() {
        let path = temp_learning_path("filter-caps");
        let lock = Mutex::new(());
        let mut event = valid_filter_apply_event("profile_1");
        event.ai_draft = filter_snapshot(&[], &[]);
        event.applied_filter.keywords = (0..(FILTER_APPLIED_MAX_TERMS + 8))
            .map(|index| format!("term{index}"))
            .collect();
        event.applied_filter.negative_keywords = vec![format!(
            "{} tail",
            "x".repeat(FILTER_APPLIED_MAX_TERM_CHARS + 20)
        )];

        let result = record_filter_draft_applied_event(true, &path, &lock, event).unwrap();
        assert!(result.recorded);
        let store = read_store_unlocked(&path).unwrap();
        let filter = expect_filter_event(&store.events[0]);
        assert_eq!(
            filter.applied_filter.keywords.len(),
            FILTER_APPLIED_MAX_TERMS
        );
        assert_eq!(
            filter.applied_filter.negative_keywords[0].chars().count(),
            FILTER_APPLIED_MAX_TERM_CHARS
        );
    }

    #[test]
    fn filter_draft_applied_skips_when_no_useful_filter_signal_remains() {
        let path = temp_learning_path("filter-empty");
        fs::remove_file(&path).ok();
        let lock = Mutex::new(());
        let mut event = valid_filter_apply_event("profile_1");
        event.ai_draft = filter_snapshot(&[], &[]);
        event.ai_draft.match_mode = "any".into();
        event.applied_filter =
            filter_snapshot(&["https://example.com/token"], &["authorization: secret"]);
        event.applied_filter.match_mode = "all".into();
        event.applied_filter.price_min = String::new();
        event.applied_filter.price_max = "0".into();
        event.applied_filter.lookback_ms = None;
        event.selected_group_ids = vec!["g_safe".into()];

        let result = record_filter_draft_applied_event(true, &path, &lock, event).unwrap();
        assert!(!result.recorded);
        assert!(!path.exists());
    }

    #[test]
    fn meaningful_price_and_lookback_count_as_filter_signal() {
        let path = temp_learning_path("filter-constraints");
        let lock = Mutex::new(());
        let mut event = valid_filter_apply_event("profile_1");
        event.ai_draft = filter_snapshot(&[], &[]);
        event.applied_filter = filter_snapshot(&[], &[]);
        event.applied_filter.price_min = "100".into();
        event.applied_filter.lookback_ms = Some(3_600_000);

        let result = record_filter_draft_applied_event(true, &path, &lock, event).unwrap();
        assert!(result.recorded);
        let store = read_store_unlocked(&path).unwrap();
        let filter = expect_filter_event(&store.events[0]);
        assert_eq!(filter.applied_filter.price_min, Some(100));
        assert_eq!(filter.applied_filter.lookback_ms, Some(3_600_000));
        assert_eq!(filter.signal_strength, AiLearningSignalStrength::Strong);
    }

    #[test]
    fn purge_profile_learning_events_removes_only_matching_profile_events() {
        let path = temp_learning_path("purge-profile");
        let lock = Mutex::new(());
        record_explicit_ai_user_learning_event(true, &path, &lock, valid_new_event()).unwrap();
        let mut matching_legacy = valid_new_event();
        matching_legacy.search_profile_id = Some("profile_delete".into());
        record_explicit_ai_user_learning_event(true, &path, &lock, matching_legacy).unwrap();
        record_filter_draft_applied_event(
            true,
            &path,
            &lock,
            valid_filter_apply_event("profile_delete"),
        )
        .unwrap();
        record_filter_draft_applied_event(
            true,
            &path,
            &lock,
            valid_filter_apply_event("profile_keep"),
        )
        .unwrap();

        let removed = purge_profile_learning_events("profile_delete", &path, &lock).unwrap();
        assert_eq!(removed, 2);
        let store = read_store_unlocked(&path).unwrap();
        assert_eq!(store.events.len(), 2);
        assert!(matches!(store.events[0], AiLearningStoredEvent::Legacy(_)));
        assert_eq!(
            expect_filter_event(&store.events[1]).profile_id,
            "profile_keep"
        );
    }

    #[test]
    fn purge_profile_learning_events_missing_and_empty_are_noops() {
        let missing = temp_learning_path("purge-missing");
        fs::remove_file(&missing).ok();
        let lock = Mutex::new(());
        assert_eq!(
            purge_profile_learning_events("profile_1", &missing, &lock).unwrap(),
            0
        );

        let empty = temp_learning_path("purge-empty");
        fs::write(&empty, "").unwrap();
        assert_eq!(
            purge_profile_learning_events("profile_1", &empty, &lock).unwrap(),
            0
        );
        assert!(empty.exists());
    }

    #[test]
    fn purge_profile_learning_events_corrupt_or_future_schema_fails_without_backup() {
        let lock = Mutex::new(());
        let corrupt = temp_learning_path("purge-corrupt");
        fs::write(&corrupt, "{not valid").unwrap();
        assert!(purge_profile_learning_events("profile_1", &corrupt, &lock).is_err());
        assert!(corrupt.exists());
        assert!(!corrupt
            .parent()
            .unwrap()
            .read_dir()
            .unwrap()
            .any(|entry| entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with("ai-learning.corrupt.")));

        let future = temp_learning_path("purge-future");
        fs::write(&future, r#"{"schemaVersion":999,"events":[]}"#).unwrap();
        assert!(purge_profile_learning_events("profile_1", &future, &lock).is_err());
        assert!(future.exists());
    }

    #[cfg(unix)]
    #[test]
    fn learning_store_writes_user_only_permissions() {
        use std::os::unix::fs::PermissionsExt;

        let path = temp_learning_path("permissions");
        let mut store = AiLearningStore::default();
        store
            .events
            .push(AiLearningStoredEvent::Legacy(legacy_event_with_index(
                1,
                "2026-06-17T00:00:00.000Z",
            )));
        write_store_unlocked(&path, &store).unwrap();
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );

        let tmp = path.with_extension("direct.tmp");
        write_user_only_file(&tmp, "{}").unwrap();
        assert_eq!(
            fs::metadata(&tmp).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    #[test]
    fn summary_reports_off_even_with_events_and_personalized_at_fifty() {
        let path = temp_learning_path("summary");
        let lock = Mutex::new(());
        let mut store = AiLearningStore::default();
        for index in 0..50 {
            store
                .events
                .push(AiLearningStoredEvent::Legacy(legacy_event_with_index(
                    index,
                    &format!("2026-06-17T00:00:{:02}.000Z", index.min(59)),
                )));
        }
        write_store_unlocked(&path, &store).unwrap();
        let off = learning_summary(false, &path, &lock).unwrap();
        assert_eq!(off.status, AiLearningStatus::Off);
        assert_eq!(off.event_count, 50);
        let on = learning_summary(true, &path, &lock).unwrap();
        assert_eq!(on.status, AiLearningStatus::Personalized);
        assert_eq!(
            on.last_updated_at.as_deref(),
            Some("2026-06-17T00:00:49.000Z")
        );
    }
}
