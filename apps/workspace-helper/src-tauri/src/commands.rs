use crate::ai::{
    self, AiApplyResult, AiGroupSelectionDraft, AiProviderConfig, AiProviderHealth, AiSearchDraft,
    ApplyAiSearchDraftInput, DraftAiSearchInput, SaveAiProviderInput, SuggestAiGroupsInput,
};
use crate::ai_control::{AiAssistantJobModes, AiLearningSettings};
use crate::ai_learning::{
    self, AiLearningSourceKind, AiLearningSummary, ClearAiLearningResult,
    NewAiFilterDraftAppliedEvent, NewAiLearningFilterSnapshot, NewAiLearningSelectedSource,
};
use crate::config::{
    self, monitor_target_for_url, now_ms, source_for_url, validate_group_url, AiProfileState,
    Browser, CandidateReviewProfileSettings, CandidateReviewSlotSettings, Config, Group,
    GroupSource, LicenseConfig, SlotAssign,
};
use crate::events;
use crate::launcher::{self, BrowserInfo, FocusExistingResult};
use crate::server::{self, ServerHandle};
use crate::source_history::{
    SourceHistoryCandidateReviewIntentFilter, SourceHistoryCandidateReviewIntentRecord,
    SourceHistoryCandidateReviewIntentUpsert, SourceHistoryDeleteResult, SourceHistoryManager,
    SourceHistoryReportAiFilter, SourceHistoryReportFilter, SourceHistoryReportResult,
    SourceHistoryReportRow, SourceHistoryReportSummary,
};
use crate::state::{LaunchRecord, RuntimeSnapshot, SharedState, SlotStatus};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc, Mutex,
};
use std::time::Duration;
use sysinfo::{ProcessRefreshKind, System, UpdateKind};
use tauri::{AppHandle, Manager, State};

const WORKSPACE_LAUNCH_DELAY_MS: u64 = 2_000;
const SYSTEM_LOAD_SAMPLE_MS: u64 = 5_000;
const SYSTEM_LOAD_ACTIVE_WINDOW_MS: u64 = 20_000;

pub struct ServerSlot(pub Mutex<Option<ServerHandle>>);

pub struct SystemLoadSlot {
    snapshot: Arc<Mutex<Option<SystemLoadSnapshot>>>,
    last_requested_ms: Arc<AtomicU64>,
}

impl SystemLoadSlot {
    pub fn new() -> Self {
        Self {
            snapshot: Arc::new(Mutex::new(None)),
            last_requested_ms: Arc::new(AtomicU64::new(now_ms())),
        }
    }

    pub fn start_sampler(&self) {
        start_system_load_sampler(self.snapshot.clone(), self.last_requested_ms.clone());
    }

    fn mark_requested(&self) {
        self.last_requested_ms.store(now_ms(), Ordering::Relaxed);
    }
}

struct WorkspaceOpenGuard {
    shared: SharedState,
}

impl Drop for WorkspaceOpenGuard {
    fn drop(&mut self) {
        if let Ok(mut state) = self.shared.0.lock() {
            state.runtime.workspace_open_in_progress = false;
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveResult {
    pub config: Config,
    pub moved_to_standby: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceReport {
    pub launched: Vec<u8>,
    pub focused_existing: Vec<u8>,
    pub skipped_active: Vec<u8>,
    pub errors: Vec<SlotError>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SlotError {
    pub slot: u8,
    pub error: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveReportExportInput {
    pub file_name: String,
    pub bytes: Vec<u8>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveReportExportResult {
    pub path: String,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct QueryReportMatchesInput {
    #[serde(default)]
    pub ai_filter: Option<String>,
    #[serde(default)]
    pub profile_id: Option<String>,
    #[serde(default)]
    pub source_kind: Option<String>,
    #[serde(default)]
    pub group_id: Option<String>,
    #[serde(default)]
    pub keyword: Option<String>,
    #[serde(default)]
    pub from_ms: Option<u64>,
    #[serde(default)]
    pub to_ms: Option<u64>,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default)]
    pub offset: Option<usize>,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct DeleteReportMatchesInput {
    #[serde(default)]
    pub source_item_ids: Vec<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeleteReportMatchesResult {
    pub deleted_count: u64,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReportMatchesResult {
    pub summary: ReportMatchesSummary,
    pub rows: Vec<ReportMatchRow>,
    pub has_more: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReportMatchesSummary {
    pub all: u64,
    pub reviewed: u64,
    pub strong: u64,
    pub maybe: u64,
    pub weak: u64,
    pub reject: u64,
    pub unreviewed: u64,
    pub failed: u64,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReportMatchRow {
    pub source_item_id: String,
    pub source_kind: String,
    pub group_id: String,
    pub group_name: Option<String>,
    pub slot: Option<u8>,
    pub text: Option<String>,
    pub link: Option<String>,
    pub matched_keyword: Option<String>,
    pub first_seen_ms: u64,
    pub last_seen_ms: u64,
    pub seen_count: u64,
    pub ai_review_id: Option<String>,
    pub ai_status: Option<String>,
    pub ai_decision: Option<String>,
    pub ai_score: Option<u8>,
    pub ai_confidence: Option<String>,
    pub ai_reason: Option<String>,
    pub ai_profile_id: Option<String>,
    pub ai_provider_id: Option<String>,
    pub ai_model_id: Option<String>,
    pub ai_prompt_version: Option<String>,
    pub ai_reviewed_at_ms: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiLearningControlResult {
    pub settings: AiLearningSettings,
    pub summary: AiLearningSummary,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiLocalProfileNameInput {
    pub name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiLocalProfileRenameInput {
    pub profile_id: String,
    pub name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiLocalProfileIdInput {
    pub profile_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveCandidateReviewProfileInput {
    pub profile_id: Option<String>,
    pub intent_text: String,
    pub provider_id: Option<String>,
    pub strictness: Option<String>,
    pub review_preset_id: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ListCandidateReviewIntentsInput {
    pub profile_id: Option<String>,
    pub limit: Option<usize>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CandidateReviewIntentRecord {
    pub intent_id: String,
    pub intent_hash: String,
    pub profile_id: String,
    pub intent_text: String,
    pub provider_id: Option<String>,
    pub model_id: Option<String>,
    pub prompt_version: String,
    pub strictness: Option<String>,
    pub review_preset_id: Option<String>,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
    pub use_count: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetCandidateReviewSlotInput {
    pub group_id: String,
    pub enabled: bool,
    pub profile_id: Option<String>,
    pub sort_mode: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SystemPressure {
    Low,
    Moderate,
    High,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemLoadSnapshot {
    pub cpu_percent: f64,
    pub load_percent: f64,
    pub memory_used_bytes: u64,
    pub memory_total_bytes: u64,
    pub memory_app_bytes: u64,
    pub memory_wired_bytes: u64,
    pub memory_compressed_bytes: u64,
    pub memory_reclaimable_bytes: u64,
    pub memory_free_bytes: u64,
    pub memory_status_level: Option<u8>,
    pub swap_used_bytes: u64,
    pub swap_total_bytes: u64,
    pub helper_memory_bytes: u64,
    pub top_cpu_consumers: Vec<CpuConsumer>,
    pub top_memory_consumers: Vec<MemoryConsumer>,
    pub pressure: SystemPressure,
    pub generated_at: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CpuConsumer {
    pub label: String,
    pub cpu_percent: f64,
    pub process_count: usize,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryConsumer {
    pub label: String,
    pub memory_bytes: u64,
    pub process_count: usize,
}

#[derive(Clone, Copy, Debug, Default)]
struct MemoryBreakdown {
    used_bytes: u64,
    app_bytes: u64,
    wired_bytes: u64,
    compressed_bytes: u64,
    reclaimable_bytes: u64,
    free_bytes: u64,
    status_level: Option<u8>,
}

fn persist(state: &crate::state::AppState) -> Result<(), String> {
    config::save(&state.config_path, &state.config)
}

fn list_ai_local_profiles_inner(shared: &SharedState) -> Result<(AiProfileState, bool), String> {
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    let (profile_state, repaired) = state.config.repaired_ai_profile_state();
    if repaired {
        persist(&state)?;
    }
    Ok((profile_state, repaired))
}

fn mutate_ai_local_profiles<F>(shared: &SharedState, apply: F) -> Result<AiProfileState, String>
where
    F: FnOnce(&mut Config) -> Result<(), String>,
{
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    if state.config.ensure_ai_local_profiles() {
        persist(&state)?;
    }
    apply(&mut state.config)?;
    let (profile_state, _) = state.config.repaired_ai_profile_state();
    persist(&state)?;
    Ok(profile_state)
}

fn delete_ai_local_profile_inner(
    shared: &SharedState,
    profile_id: &str,
) -> Result<AiProfileState, String> {
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    if state.config.ensure_ai_local_profiles() {
        persist(&state)?;
    }
    let profile_id = profile_id.trim().to_string();
    state.config.validate_delete_ai_local_profile(&profile_id)?;
    ai_learning::purge_profile_learning_events(
        &profile_id,
        &state.learning_path,
        &state.learning_lock,
    )?;
    state.config.delete_ai_local_profile(&profile_id)?;
    state
        .config
        .repair_candidate_review_settings_for_current_groups();
    let (profile_state, _) = state.config.repaired_ai_profile_state();
    persist(&state)?;
    Ok(profile_state)
}

fn candidate_review_profile_id(
    config: &Config,
    profile_id: Option<&str>,
) -> Result<String, String> {
    let profile_id = profile_id
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(config::DEFAULT_AI_PROFILE_ID);
    if config.ai_local_profile_is_available(profile_id) {
        Ok(profile_id.to_string())
    } else {
        Err("AI profile is not available.".into())
    }
}

fn candidate_review_slot_profile_id(
    config: &Config,
    profile_id: Option<&str>,
) -> Result<Option<String>, String> {
    let Some(profile_id) = profile_id.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    if config.ai_local_profile_is_available(profile_id) {
        Ok(Some(profile_id.to_string()))
    } else {
        Err("AI profile is not available.".into())
    }
}

fn candidate_review_slot_sort_mode(sort_mode: Option<&str>) -> Result<Option<String>, String> {
    let Some(sort_mode) = sort_mode.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    match sort_mode {
        "time" | "ai" => Ok(Some(sort_mode.to_string())),
        _ => Err("Candidate Review sort mode is invalid.".into()),
    }
}

fn candidate_review_provider_id_for_config(
    config: &Config,
    provider_id: Option<&str>,
) -> Result<Option<String>, String> {
    let Some(provider_id) = provider_id.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    if !ai::valid_provider_id(provider_id) {
        return Err("AI provider id is invalid.".into());
    }
    if !config
        .ai_providers
        .iter()
        .any(|provider| provider.id == provider_id)
    {
        return Err("AI provider not found.".into());
    }
    Ok(Some(provider_id.to_string()))
}

fn save_candidate_review_profile_inner(
    shared: &SharedState,
    input: SaveCandidateReviewProfileInput,
) -> Result<Config, String> {
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    state.config.ensure_ai_local_profiles();
    let profile_id = candidate_review_profile_id(&state.config, input.profile_id.as_deref())?;
    let provider_id =
        candidate_review_provider_id_for_config(&state.config, input.provider_id.as_deref())?;
    state.config.ai_candidate_review_profiles.insert(
        profile_id,
        CandidateReviewProfileSettings {
            intent_text: input.intent_text,
            updated_at_ms: Some(now_ms()),
            provider_id,
            strictness: input.strictness,
            review_preset_id: input.review_preset_id,
        },
    );
    state
        .config
        .repair_candidate_review_settings_for_current_groups();
    state.clear_all_candidate_reviews();
    persist(&state)?;
    Ok(state.config.clone())
}

fn candidate_review_intent_upsert_from_config(
    config: &Config,
    profile_id: &str,
) -> Option<SourceHistoryCandidateReviewIntentUpsert> {
    let profile = config.ai_candidate_review_profiles.get(profile_id)?;
    let intent_text = profile.intent_text.trim();
    if intent_text.is_empty() {
        return None;
    }
    let explicit_provider_id = profile
        .provider_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let provider = if let Some(provider_id) = explicit_provider_id {
        config
            .ai_providers
            .iter()
            .find(|provider| provider.enabled && provider.id == provider_id)
    } else {
        config
            .ai_providers
            .iter()
            .find(|provider| provider.enabled && provider.is_default)
            .or_else(|| config.ai_providers.iter().find(|provider| provider.enabled))
    };
    Some(SourceHistoryCandidateReviewIntentUpsert {
        profile_id: profile_id.to_string(),
        intent_text: intent_text.to_string(),
        provider_id: provider.map(|provider| provider.id.clone()),
        model_id: provider.map(|provider| provider.model.clone()),
        prompt_version: ai::CANDIDATE_REVIEW_PROMPT_VERSION.into(),
        strictness: profile.strictness.clone(),
        review_preset_id: profile.review_preset_id.clone(),
        now_ms: now_ms(),
    })
}

fn candidate_review_intent_record_to_dto(
    record: SourceHistoryCandidateReviewIntentRecord,
) -> CandidateReviewIntentRecord {
    CandidateReviewIntentRecord {
        intent_id: record.intent_id,
        intent_hash: record.intent_hash,
        profile_id: record.profile_id,
        intent_text: record.intent_text,
        provider_id: record.provider_id,
        model_id: record.model_id,
        prompt_version: record.prompt_version,
        strictness: record.strictness,
        review_preset_id: record.review_preset_id,
        created_at_ms: record.created_at_ms,
        updated_at_ms: record.updated_at_ms,
        use_count: record.use_count,
    }
}

fn list_candidate_review_intents_inner(
    source_history: &SourceHistoryManager,
    input: ListCandidateReviewIntentsInput,
) -> Result<Vec<CandidateReviewIntentRecord>, String> {
    let records = source_history
        .list_candidate_review_intents(SourceHistoryCandidateReviewIntentFilter {
            profile_id: input.profile_id,
            limit: input.limit.unwrap_or(0),
        })?
        .into_iter()
        .map(candidate_review_intent_record_to_dto)
        .collect::<Vec<_>>();
    Ok(records)
}

fn set_candidate_review_slot_inner(
    shared: &SharedState,
    input: SetCandidateReviewSlotInput,
) -> Result<Config, String> {
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    let group_id = input.group_id.trim().to_string();
    if group_id.is_empty() || state.config.group_by_id(&group_id).is_none() {
        return Err("Group not found.".into());
    }
    state.config.ensure_ai_local_profiles();
    let profile_id = candidate_review_slot_profile_id(&state.config, input.profile_id.as_deref())?;
    let existing_sort_mode = state
        .config
        .ai_candidate_review_slots
        .get(&group_id)
        .and_then(|settings| settings.sort_mode.clone());
    let sort_mode =
        candidate_review_slot_sort_mode(input.sort_mode.as_deref())?.or(existing_sort_mode);
    if !input.enabled && profile_id.is_none() && sort_mode.is_none() {
        state.config.ai_candidate_review_slots.remove(&group_id);
    } else {
        state.config.ai_candidate_review_slots.insert(
            group_id.clone(),
            CandidateReviewSlotSettings {
                enabled: input.enabled,
                profile_id,
                sort_mode,
            },
        );
    }
    state
        .config
        .repair_candidate_review_settings_for_current_groups();
    if !input.enabled {
        state.drop_pending_candidate_reviews_for_group(&group_id);
    }
    persist(&state)?;
    Ok(state.config.clone())
}

fn source_kind_for_learning(source: Option<GroupSource>) -> AiLearningSourceKind {
    match source {
        Some(GroupSource::Telegram) => AiLearningSourceKind::Telegram,
        Some(GroupSource::Facebook) | Some(GroupSource::Unsupported(_)) => {
            AiLearningSourceKind::Unknown
        }
        None => AiLearningSourceKind::Unknown,
    }
}

fn filter_profile_learning_snapshot(
    profile: &ai::AiFilterProfile,
    confidence: Option<String>,
) -> NewAiLearningFilterSnapshot {
    NewAiLearningFilterSnapshot {
        keywords: profile.keywords.clone(),
        negative_keywords: profile.negative_keywords.clone(),
        match_mode: profile.match_mode.clone(),
        price_min: profile.price_min.clone(),
        price_max: profile.price_max.clone(),
        lookback_ms: profile.lookback_ms,
        confidence,
    }
}

fn filter_draft_applied_learning_event(
    config: &Config,
    result: &AiApplyResult,
    draft_instance_id: Option<&str>,
    learning_context: Option<&ai::AiApplyLearningContext>,
    draft_confidence: &str,
) -> Option<NewAiFilterDraftAppliedEvent> {
    let context = learning_context?;
    let draft_instance_id = draft_instance_id?;
    if context.draft_id != draft_instance_id
        || context.draft_profile_id != config.active_ai_profile_id
        || !config
            .ai_local_profiles
            .iter()
            .any(|profile| profile.id == context.draft_profile_id && profile.archived_at.is_none())
    {
        return None;
    }
    let applied_filter = result.applied_filter_profile.as_ref()?;
    let mut selected_sources = Vec::new();
    for group_id in &result.applied_group_ids {
        if let Some(group) = config.group_by_id(group_id) {
            selected_sources.push(NewAiLearningSelectedSource {
                group_id: group_id.clone(),
                source_kind: source_kind_for_learning(
                    group.source.clone().or_else(|| source_for_url(&group.url)),
                ),
            });
        }
    }
    Some(NewAiFilterDraftAppliedEvent {
        profile_id: config.active_ai_profile_id.clone(),
        draft_id: draft_instance_id.to_string(),
        draft_intent_text: context.draft_intent_text.clone(),
        selected_group_ids: result.applied_group_ids.clone(),
        selected_sources,
        ai_draft: filter_profile_learning_snapshot(
            &context.original_filter_profile,
            Some(draft_confidence.to_string()),
        ),
        applied_filter: filter_profile_learning_snapshot(applied_filter, None),
    })
}

fn apply_ai_search_draft_inner(
    shared: &SharedState,
    input: ApplyAiSearchDraftInput,
) -> Result<AiApplyResult, String> {
    let draft_instance_id = input.draft_instance_id.clone();
    let learning_context = input.learning_context.clone();
    let draft_confidence = input.draft.confidence.clone();
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    let result = ai::apply_search_draft(&mut state, input.draft)?;
    let mut learning_event = None;
    if result.success {
        persist(&state)?;
        learning_event = filter_draft_applied_learning_event(
            &state.config,
            &result,
            draft_instance_id.as_deref(),
            learning_context.as_ref(),
            &draft_confidence,
        );
    }
    if let Some(event) = learning_event {
        let _ = ai_learning::record_filter_draft_applied_event(
            state.config.ai_learning.enabled,
            &state.learning_path,
            &state.learning_lock,
            event,
        );
    }
    Ok(result)
}

fn begin_workspace_open(shared: &SharedState) -> Result<WorkspaceOpenGuard, String> {
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    if state.runtime.workspace_open_in_progress {
        return Err("Workspace restore is already running.".into());
    }
    state.runtime.workspace_open_in_progress = true;
    Ok(WorkspaceOpenGuard {
        shared: shared.clone(),
    })
}

fn shared_memory_breakdown(
    memory_total_bytes: u64,
    memory_used_bytes: u64,
    free_bytes: u64,
    available_bytes: u64,
) -> MemoryBreakdown {
    let free_or_available = available_bytes.max(free_bytes);
    MemoryBreakdown {
        used_bytes: memory_used_bytes.min(memory_total_bytes),
        app_bytes: memory_used_bytes.min(memory_total_bytes),
        wired_bytes: 0,
        compressed_bytes: 0,
        reclaimable_bytes: free_or_available.saturating_sub(free_bytes),
        free_bytes: free_or_available,
        status_level: None,
    }
}

// ---------------------------------------------------------------------------
// OS-specific system details. Keep native reads here; the rest of the system
// health feature should stay shared across macOS, Windows, and Linux.
// ---------------------------------------------------------------------------

#[cfg(target_os = "macos")]
mod platform_system_load {
    use super::{shared_memory_breakdown, MemoryBreakdown};
    use std::process::Command;

    #[derive(Default)]
    struct VmStatMemory {
        page_size: u64,
        anonymous_pages: u64,
        wired_pages: u64,
        compressor_pages: u64,
        file_backed_pages: u64,
        purgeable_pages: u64,
        free_pages: u64,
        speculative_pages: u64,
    }

    fn pages_to_bytes(pages: u64, page_size: u64) -> u64 {
        pages.saturating_mul(page_size)
    }

    fn parse_vm_stat_page_size(line: &str) -> Option<u64> {
        line.split("page size of ")
            .nth(1)
            .and_then(|tail| tail.split_whitespace().next())
            .and_then(|value| value.parse::<u64>().ok())
    }

    fn parse_vm_stat_pages(text: &str, label: &str) -> Option<u64> {
        text.lines().find_map(|line| {
            let (name, value) = line.split_once(':')?;
            if name.trim() != label {
                return None;
            }
            value
                .trim()
                .trim_end_matches('.')
                .replace(' ', "")
                .parse::<u64>()
                .ok()
        })
    }

    fn vm_stat_memory_from_text(text: &str) -> Option<VmStatMemory> {
        let page_size = text.lines().find_map(parse_vm_stat_page_size)?;
        Some(VmStatMemory {
            page_size,
            anonymous_pages: parse_vm_stat_pages(text, "Anonymous pages")?,
            wired_pages: parse_vm_stat_pages(text, "Pages wired down")?,
            compressor_pages: parse_vm_stat_pages(text, "Pages occupied by compressor")?,
            file_backed_pages: parse_vm_stat_pages(text, "File-backed pages").unwrap_or(0),
            purgeable_pages: parse_vm_stat_pages(text, "Pages purgeable").unwrap_or(0),
            free_pages: parse_vm_stat_pages(text, "Pages free").unwrap_or(0),
            speculative_pages: parse_vm_stat_pages(text, "Pages speculative").unwrap_or(0),
        })
    }

    fn vm_stat_memory() -> Option<VmStatMemory> {
        let output = Command::new("vm_stat").output().ok()?;
        if !output.status.success() {
            return None;
        }
        let text = String::from_utf8(output.stdout).ok()?;
        vm_stat_memory_from_text(&text)
    }

    fn native_memory_status_level() -> Option<u8> {
        let output = Command::new("sysctl")
            .args(["-n", "kern.memorystatus_vm_pressure_level"])
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        String::from_utf8(output.stdout)
            .ok()?
            .trim()
            .parse::<u8>()
            .ok()
    }

    pub fn memory_breakdown(
        memory_total_bytes: u64,
        memory_used_bytes: u64,
        free_bytes: u64,
        available_bytes: u64,
    ) -> MemoryBreakdown {
        let Some(memory) = vm_stat_memory() else {
            return shared_memory_breakdown(
                memory_total_bytes,
                memory_used_bytes,
                free_bytes,
                available_bytes,
            );
        };
        let used_bytes = pages_to_bytes(
            memory
                .anonymous_pages
                .saturating_add(memory.wired_pages)
                .saturating_add(memory.compressor_pages),
            memory.page_size,
        )
        .min(memory_total_bytes);
        MemoryBreakdown {
            used_bytes,
            app_bytes: pages_to_bytes(memory.anonymous_pages, memory.page_size),
            wired_bytes: pages_to_bytes(memory.wired_pages, memory.page_size),
            compressed_bytes: pages_to_bytes(memory.compressor_pages, memory.page_size),
            reclaimable_bytes: pages_to_bytes(
                memory
                    .file_backed_pages
                    .saturating_add(memory.purgeable_pages),
                memory.page_size,
            ),
            free_bytes: pages_to_bytes(
                memory.free_pages.saturating_add(memory.speculative_pages),
                memory.page_size,
            ),
            status_level: native_memory_status_level(),
        }
    }

    #[cfg(test)]
    pub fn memory_breakdown_from_vm_stat_text(text: &str) -> Option<MemoryBreakdown> {
        let memory = vm_stat_memory_from_text(text)?;
        let used_bytes = pages_to_bytes(
            memory
                .anonymous_pages
                .saturating_add(memory.wired_pages)
                .saturating_add(memory.compressor_pages),
            memory.page_size,
        );
        Some(MemoryBreakdown {
            used_bytes,
            app_bytes: pages_to_bytes(memory.anonymous_pages, memory.page_size),
            wired_bytes: pages_to_bytes(memory.wired_pages, memory.page_size),
            compressed_bytes: pages_to_bytes(memory.compressor_pages, memory.page_size),
            reclaimable_bytes: pages_to_bytes(
                memory
                    .file_backed_pages
                    .saturating_add(memory.purgeable_pages),
                memory.page_size,
            ),
            free_bytes: pages_to_bytes(
                memory.free_pages.saturating_add(memory.speculative_pages),
                memory.page_size,
            ),
            status_level: None,
        })
    }
}

#[cfg(not(target_os = "macos"))]
mod platform_system_load {
    use super::{shared_memory_breakdown, MemoryBreakdown};

    pub fn memory_breakdown(
        memory_total_bytes: u64,
        memory_used_bytes: u64,
        free_bytes: u64,
        available_bytes: u64,
    ) -> MemoryBreakdown {
        shared_memory_breakdown(
            memory_total_bytes,
            memory_used_bytes,
            free_bytes,
            available_bytes,
        )
    }
}

fn memory_consumer_label(process_name: &str, command: &str) -> String {
    let combined = format!("{process_name} {command}");
    let lower = combined.to_ascii_lowercase();
    if lower.contains("firefox.app")
        || lower.contains("firefoxcp")
        || lower.contains("plugin-container")
        || lower.contains("firefox")
    {
        "Firefox".to_string()
    } else if lower.contains("google chrome.app")
        || lower.contains("chrome helper")
        || lower.contains("chrome.exe")
        || lower.contains("google chrome")
    {
        "Chrome".to_string()
    } else if lower.contains("microsoft edge.app")
        || lower.contains("edge helper")
        || lower.contains("msedge.exe")
        || lower.contains("microsoft edge")
        || lower.contains("edgeupdater")
    {
        "Edge".to_string()
    } else if lower.contains("codex.app") || lower.contains("/codex") || lower.contains("codex ") {
        "Codex".to_string()
    } else if lower.contains("claude.app") || lower.contains("/claude") || lower.contains("claude ")
    {
        "Claude".to_string()
    } else if lower.contains("workspace-helper") || lower.contains("groupsignal workspace helper") {
        "Workspace Helper".to_string()
    } else if lower.contains("node") || lower.contains("next-server") || lower.contains("vite") {
        "Node/dev servers".to_string()
    } else if lower.contains("telegram.app") {
        "Telegram".to_string()
    } else if lower.contains("notion.app") {
        "Notion".to_string()
    } else if lower.contains("spotify.app") {
        "Spotify".to_string()
    } else {
        let cleaned = process_name.trim();
        if cleaned.is_empty() {
            "Other apps/system".to_string()
        } else {
            cleaned.to_string()
        }
    }
}

fn process_command_or_exe(process: &sysinfo::Process) -> String {
    let command = process
        .cmd()
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>()
        .join(" ");
    let exe = process
        .exe()
        .map(|path| path.to_string_lossy().into_owned())
        .unwrap_or_default();
    if command.trim().is_empty() {
        exe
    } else {
        format!("{command} {exe}")
    }
}

fn top_cpu_consumers(system: &System) -> Vec<CpuConsumer> {
    use std::collections::BTreeMap;

    let mut groups: BTreeMap<String, (f64, usize)> = BTreeMap::new();
    for process in system.processes().values() {
        let cpu_percent = process.cpu_usage() as f64;
        if cpu_percent <= 0.1 {
            continue;
        }
        let command_or_exe = process_command_or_exe(process);
        let label = memory_consumer_label(process.name(), &command_or_exe);
        let entry = groups.entry(label).or_insert((0.0, 0));
        entry.0 += cpu_percent;
        entry.1 += 1;
    }
    let mut consumers: Vec<CpuConsumer> = groups
        .into_iter()
        .map(|(label, (cpu_percent, process_count))| CpuConsumer {
            label,
            cpu_percent,
            process_count,
        })
        .filter(|consumer| consumer.cpu_percent >= 5.0)
        .collect();
    consumers.sort_by(|a, b| b.cpu_percent.total_cmp(&a.cpu_percent));
    consumers.truncate(6);
    consumers
}

fn top_memory_consumers(system: &System) -> Vec<MemoryConsumer> {
    use std::collections::BTreeMap;

    let mut groups: BTreeMap<String, (u64, usize)> = BTreeMap::new();
    for process in system.processes().values() {
        let memory_bytes = process.memory();
        if memory_bytes == 0 {
            continue;
        }
        let command_or_exe = process_command_or_exe(process);
        let label = memory_consumer_label(process.name(), &command_or_exe);
        let entry = groups.entry(label).or_insert((0, 0));
        entry.0 = entry.0.saturating_add(memory_bytes);
        entry.1 += 1;
    }
    let mut consumers: Vec<MemoryConsumer> = groups
        .into_iter()
        .map(|(label, (memory_bytes, process_count))| MemoryConsumer {
            label,
            memory_bytes,
            process_count,
        })
        .filter(|consumer| consumer.memory_bytes >= 50 * 1024 * 1024)
        .collect();
    consumers.sort_by(|a, b| b.memory_bytes.cmp(&a.memory_bytes));
    consumers.truncate(6);
    consumers
}

fn system_pressure(
    cpu_percent: f64,
    memory_ratio: f64,
    swap_used_bytes: u64,
    memory_status_level: Option<u8>,
) -> SystemPressure {
    let swap_gb = 1024_u64 * 1024 * 1024;
    if memory_status_level.map_or(false, |level| level >= 3)
        || cpu_percent >= 85.0
        || memory_ratio >= 0.85
        || swap_used_bytes >= 4 * swap_gb
    {
        SystemPressure::High
    } else if memory_status_level.map_or(false, |level| level >= 2)
        || cpu_percent >= 60.0
        || memory_ratio >= 0.60
        || swap_used_bytes >= swap_gb
    {
        SystemPressure::Moderate
    } else {
        SystemPressure::Low
    }
}

fn system_load_percent(
    cpu_percent: f64,
    memory_ratio: f64,
    swap_used_bytes: u64,
    memory_status_level: Option<u8>,
) -> f64 {
    let swap_gb = 1024_u64 * 1024 * 1024;
    let memory_percent = (memory_ratio * 100.0).clamp(0.0, 100.0);
    let swap_floor = if swap_used_bytes >= 4 * swap_gb {
        85.0
    } else if swap_used_bytes >= swap_gb {
        60.0
    } else {
        0.0
    };
    let pressure_floor = match memory_status_level {
        Some(level) if level >= 3 => 95.0,
        Some(level) if level >= 2 => 75.0,
        _ => 0.0,
    };
    cpu_percent
        .max(memory_percent)
        .max(swap_floor)
        .max(pressure_floor)
        .clamp(0.0, 100.0)
}

enum LaunchOutcome {
    LaunchedNew,
    FocusedExisting,
}

fn ensure_installed_workspace_browser(browser: Browser) -> Result<Browser, String> {
    if !browser.supports_workspace_windows() {
        return Err("Pick Chrome, Edge, or Firefox for this group.".into());
    }
    let installed = launcher::detect_browsers()
        .into_iter()
        .find(|b| b.browser == browser)
        .map_or(false, |b| b.installed);
    if !installed {
        return Err(format!("{} is not installed.", browser.display_name()));
    }
    Ok(browser)
}

fn launch_and_record(
    state: &mut crate::state::AppState,
    slot: u8,
) -> Result<LaunchOutcome, String> {
    let assign = state
        .config
        .slots
        .iter()
        .find(|a| a.slot == slot)
        .ok_or_else(|| format!("No group assigned to window {slot}."))?;
    if assign.standby {
        return Err(format!("Window {slot} is on standby — activate it first."));
    }
    let group = state
        .config
        .group_by_id(&assign.group_id)
        .ok_or("Group not found.")?;
    let browser = state.config.browser_for_group(&assign.group_id);
    let outcome = match launcher::focus_existing_group_window(browser, &group.url) {
        Ok(FocusExistingResult::Focused) => LaunchOutcome::FocusedExisting,
        Ok(FocusExistingResult::NotFound) | Ok(FocusExistingResult::Unsupported(_)) | Err(_) => {
            launcher::launch_new_window(browser, &group.url)?;
            LaunchOutcome::LaunchedNew
        }
    };
    state.runtime.launches.insert(
        slot,
        LaunchRecord {
            at_ms: now_ms(),
            browser,
        },
    );
    Ok(outcome)
}

#[tauri::command]
pub fn get_config(shared: State<SharedState>) -> Result<Config, String> {
    let mut config = shared.0.lock().map_err(|e| e.to_string())?.config.clone();
    ai::refresh_provider_secret_flags(&mut config);
    Ok(config)
}

fn validate_license_config(record: &LicenseConfig) -> Result<(), String> {
    if !record.activation_token.starts_with("gsa_") || record.activation_token.len() < 24 {
        return Err("Activation token is invalid.".into());
    }
    if !record.device_id.starts_with("gsd_") || record.device_id.len() < 8 {
        return Err("Device id is invalid.".into());
    }
    if record.access_path.trim().is_empty() || record.state.trim().is_empty() {
        return Err("License status is incomplete.".into());
    }
    if !record.signed_entitlement.is_object() {
        return Err("Signed entitlement is required.".into());
    }
    Ok(())
}

#[tauri::command]
pub fn save_license_activation(
    app: AppHandle,
    shared: State<SharedState>,
    record: LicenseConfig,
) -> Result<Config, String> {
    validate_license_config(&record)?;
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    state.config.license = Some(record);
    persist(&state)?;
    let config = state.config.clone();
    drop(state);
    events::emit_config_changed(&app, &shared);
    events::emit_runtime_status(&app, &shared);
    Ok(config)
}

#[tauri::command]
pub fn clear_license_activation(
    app: AppHandle,
    shared: State<SharedState>,
) -> Result<Config, String> {
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    state.config.license = None;
    persist(&state)?;
    let config = state.config.clone();
    drop(state);
    events::emit_config_changed(&app, &shared);
    events::emit_runtime_status(&app, &shared);
    Ok(config)
}

#[tauri::command]
pub fn get_startup_deep_links() -> Vec<String> {
    crate::deep_link::urls_from_args(std::env::args())
}

#[tauri::command]
pub fn take_pending_deep_links() -> Vec<String> {
    crate::deep_link::take_pending()
}

#[tauri::command]
pub fn get_runtime_status(shared: State<SharedState>) -> Result<RuntimeSnapshot, String> {
    Ok(shared.0.lock().map_err(|e| e.to_string())?.snapshot())
}

#[tauri::command]
pub fn get_browser_availability() -> Vec<BrowserInfo> {
    launcher::detect_browsers()
}

fn build_system_load_snapshot(system: &System) -> SystemLoadSnapshot {
    let cpus = system.cpus();
    let cpu_percent = if cpus.is_empty() {
        0.0
    } else {
        cpus.iter().map(|cpu| cpu.cpu_usage() as f64).sum::<f64>() / cpus.len() as f64
    }
    .clamp(0.0, 100.0);

    let memory_total_bytes = system.total_memory();
    let sysinfo_memory_used_bytes = system.used_memory().min(memory_total_bytes);
    let memory_free_bytes = system.free_memory().min(memory_total_bytes);
    let memory_available_bytes = system.available_memory().min(memory_total_bytes);
    let memory_breakdown = platform_system_load::memory_breakdown(
        memory_total_bytes,
        sysinfo_memory_used_bytes,
        memory_free_bytes,
        memory_available_bytes,
    );
    let memory_used_bytes = memory_breakdown.used_bytes.min(memory_total_bytes);
    let swap_total_bytes = system.total_swap();
    let swap_used_bytes = system.used_swap();
    let helper_memory_bytes = sysinfo::get_current_pid()
        .ok()
        .and_then(|pid| system.process(pid).map(|process| process.memory()))
        .unwrap_or(0);
    let memory_ratio = if memory_total_bytes > 0 {
        memory_used_bytes as f64 / memory_total_bytes as f64
    } else {
        0.0
    };
    let pressure = system_pressure(
        cpu_percent,
        memory_ratio,
        swap_used_bytes,
        memory_breakdown.status_level,
    );

    SystemLoadSnapshot {
        cpu_percent,
        load_percent: system_load_percent(
            cpu_percent,
            memory_ratio,
            swap_used_bytes,
            memory_breakdown.status_level,
        ),
        memory_used_bytes,
        memory_total_bytes,
        memory_app_bytes: memory_breakdown.app_bytes,
        memory_wired_bytes: memory_breakdown.wired_bytes,
        memory_compressed_bytes: memory_breakdown.compressed_bytes,
        memory_reclaimable_bytes: memory_breakdown.reclaimable_bytes,
        memory_free_bytes: memory_breakdown.free_bytes,
        memory_status_level: memory_breakdown.status_level,
        swap_used_bytes,
        swap_total_bytes,
        helper_memory_bytes,
        top_cpu_consumers: top_cpu_consumers(system),
        top_memory_consumers: top_memory_consumers(system),
        pressure,
        generated_at: now_ms(),
    }
}

fn refresh_system_load(system: &mut System, tick: u64) -> SystemLoadSnapshot {
    system.refresh_cpu();
    system.refresh_memory();
    let process_refresh = if tick % 3 == 0 {
        ProcessRefreshKind::new()
            .with_cpu()
            .with_memory()
            .with_cmd(UpdateKind::OnlyIfNotSet)
            .with_exe(UpdateKind::OnlyIfNotSet)
    } else {
        ProcessRefreshKind::new().with_cpu().with_memory()
    };
    system.refresh_processes_specifics(process_refresh);
    build_system_load_snapshot(system)
}

fn start_system_load_sampler(
    snapshot: Arc<Mutex<Option<SystemLoadSnapshot>>>,
    last_requested_ms: Arc<AtomicU64>,
) {
    let _ = std::thread::Builder::new()
        .name("groupsignal-system-load".into())
        .spawn(move || {
            let mut system = System::new();
            system.refresh_cpu();
            let mut tick = 0_u64;
            loop {
                std::thread::sleep(Duration::from_millis(SYSTEM_LOAD_SAMPLE_MS));
                let has_snapshot = snapshot.lock().map_or(false, |cached| cached.is_some());
                let recently_requested = now_ms()
                    .saturating_sub(last_requested_ms.load(Ordering::Relaxed))
                    <= SYSTEM_LOAD_ACTIVE_WINDOW_MS;
                if has_snapshot && !recently_requested {
                    continue;
                }
                let next = refresh_system_load(&mut system, tick);
                if let Ok(mut cached) = snapshot.lock() {
                    *cached = Some(next);
                }
                tick = tick.wrapping_add(1);
            }
        });
}

#[tauri::command]
pub fn get_system_load(system_load: State<SystemLoadSlot>) -> Result<SystemLoadSnapshot, String> {
    system_load.mark_requested();
    system_load
        .snapshot
        .lock()
        .map_err(|e| e.to_string())?
        .clone()
        .ok_or_else(|| "System load is warming up.".into())
}

#[tauri::command]
pub fn list_ai_providers(shared: State<SharedState>) -> Result<Vec<AiProviderConfig>, String> {
    let mut config = shared.0.lock().map_err(|e| e.to_string())?.config.clone();
    ai::refresh_provider_secret_flags(&mut config);
    Ok(config.ai_providers)
}

fn normalize_ai_provider_defaults(providers: &mut [AiProviderConfig]) {
    let default_count = providers
        .iter()
        .filter(|provider| provider.enabled && provider.is_default)
        .count();
    if default_count == 1 {
        return;
    }
    let first_enabled = providers.iter().position(|provider| provider.enabled);
    for provider in providers.iter_mut() {
        provider.is_default = false;
    }
    if let Some(index) = first_enabled {
        providers[index].is_default = true;
    }
}

async fn run_ai_blocking<T, F>(label: &'static str, task: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|e| format!("{label} failed: {e}"))?
}

#[tauri::command]
pub fn save_ai_provider(
    app: AppHandle,
    shared: State<SharedState>,
    input: SaveAiProviderInput,
) -> Result<Vec<AiProviderConfig>, String> {
    let api_key = input.api_key.clone().unwrap_or_default();
    let api_key_provided = !api_key.trim().is_empty();
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    let existing_index = input.id.as_deref().and_then(|id| {
        state
            .config
            .ai_providers
            .iter()
            .position(|provider| provider.id == id)
    });
    let existing = existing_index.and_then(|index| state.config.ai_providers.get(index));
    let existing_has_secret = existing.map_or(false, |provider| {
        ai::load_provider_secret(&provider.id).is_some()
    });
    let has_secret = api_key_provided || existing_has_secret;
    let mut provider = ai::build_provider_config(existing, input, has_secret)?;
    let route_changed = ai::provider_credential_route_changed(existing, &provider);
    if ai::provider_kind_requires_secret(provider.kind)
        && !api_key_provided
        && (!existing_has_secret || route_changed)
    {
        return Err("This provider needs an API key saved in secure storage.".into());
    }
    provider.has_secret =
        ai::reconcile_provider_secret(&provider.id, existing_has_secret, route_changed, &api_key)?;
    if state.config.ai_providers.is_empty() {
        provider.is_default = true;
    }
    if provider.is_default {
        for other in &mut state.config.ai_providers {
            other.is_default = false;
        }
    }
    match existing_index {
        Some(index) => state.config.ai_providers[index] = provider,
        None => state.config.ai_providers.push(provider),
    }
    normalize_ai_provider_defaults(&mut state.config.ai_providers);
    state.clear_all_candidate_reviews();
    persist(&state)?;
    let providers = state.config.ai_providers.clone();
    drop(state);
    events::emit_config_changed(&app, &shared);
    Ok(providers)
}

#[tauri::command]
pub fn delete_ai_provider(
    app: AppHandle,
    shared: State<SharedState>,
    id: String,
) -> Result<Vec<AiProviderConfig>, String> {
    let id = id.trim().to_string();
    if !ai::valid_provider_id(&id) {
        return Err("Unknown AI provider.".into());
    }
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    let before = state.config.ai_providers.len();
    state
        .config
        .ai_providers
        .retain(|provider| provider.id != id);
    if state.config.ai_providers.len() == before {
        return Err("AI provider not found.".into());
    }
    ai::delete_provider_secret(&id);
    normalize_ai_provider_defaults(&mut state.config.ai_providers);
    state.clear_all_candidate_reviews();
    persist(&state)?;
    let providers = state.config.ai_providers.clone();
    drop(state);
    events::emit_config_changed(&app, &shared);
    Ok(providers)
}

#[tauri::command]
pub async fn test_ai_provider(
    shared: State<'_, SharedState>,
    provider_id: String,
) -> Result<AiProviderHealth, String> {
    let provider = {
        let state = shared.0.lock().map_err(|e| e.to_string())?;
        state
            .config
            .ai_providers
            .iter()
            .find(|provider| provider.id == provider_id)
            .cloned()
            .ok_or_else(|| "AI provider not found.".to_string())?
    };
    run_ai_blocking("AI provider test", move || Ok(ai::test_provider(&provider))).await
}

#[tauri::command]
pub async fn draft_ai_search_profile(
    shared: State<'_, SharedState>,
    input: DraftAiSearchInput,
) -> Result<AiSearchDraft, String> {
    let config = shared.0.lock().map_err(|e| e.to_string())?.config.clone();
    run_ai_blocking("AI draft task", move || {
        ai::draft_search_profile(
            &config,
            input.provider_id.as_deref(),
            &input.group_ids,
            &input.goal,
        )
    })
    .await
}

#[tauri::command]
pub async fn suggest_ai_groups(
    shared: State<'_, SharedState>,
    input: SuggestAiGroupsInput,
) -> Result<AiGroupSelectionDraft, String> {
    let request = {
        let state = shared.0.lock().map_err(|e| e.to_string())?;
        ai::prepare_group_selection_request(
            &state.config,
            &state.runtime,
            input.provider_id.as_deref(),
            &input.goal,
            input.max_suggestions,
        )?
    };
    run_ai_blocking("AI group suggestion task", move || {
        ai::suggest_groups_with_request(request)
    })
    .await
}

#[tauri::command]
pub fn apply_ai_search_draft(
    app: AppHandle,
    shared: State<SharedState>,
    input: ApplyAiSearchDraftInput,
) -> Result<AiApplyResult, String> {
    let result = apply_ai_search_draft_inner(&shared, input)?;
    events::emit_config_changed(&app, &shared);
    events::emit_runtime_status(&app, &shared);
    Ok(result)
}

#[tauri::command]
pub fn set_ai_assistant_job_modes(
    app: AppHandle,
    shared: State<SharedState>,
    modes: AiAssistantJobModes,
) -> Result<AiAssistantJobModes, String> {
    modes.validate()?;
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    state.config.ai_assistant_job_modes = modes.clone();
    persist(&state)?;
    drop(state);
    events::emit_config_changed(&app, &shared);
    Ok(modes)
}

#[tauri::command]
pub fn set_ai_learning_enabled(
    app: AppHandle,
    shared: State<SharedState>,
    enabled: bool,
) -> Result<AiLearningControlResult, String> {
    let (settings, learning_path, learning_lock) = {
        let mut state = shared.0.lock().map_err(|e| e.to_string())?;
        state.config.ai_learning.enabled = enabled;
        persist(&state)?;
        (
            state.config.ai_learning.clone(),
            state.learning_path.clone(),
            state.learning_lock.clone(),
        )
    };
    let summary = ai_learning::learning_summary(settings.enabled, &learning_path, &learning_lock)?;
    events::emit_config_changed(&app, &shared);
    Ok(AiLearningControlResult { settings, summary })
}

#[tauri::command]
pub fn get_ai_learning_summary(shared: State<SharedState>) -> Result<AiLearningSummary, String> {
    let (enabled, learning_path, learning_lock) = {
        let state = shared.0.lock().map_err(|e| e.to_string())?;
        (
            state.config.ai_learning.enabled,
            state.learning_path.clone(),
            state.learning_lock.clone(),
        )
    };
    ai_learning::learning_summary(enabled, &learning_path, &learning_lock)
}

#[tauri::command]
pub fn clear_ai_learning(shared: State<SharedState>) -> Result<ClearAiLearningResult, String> {
    let (learning_path, learning_lock) = {
        let state = shared.0.lock().map_err(|e| e.to_string())?;
        (state.learning_path.clone(), state.learning_lock.clone())
    };
    ai_learning::clear_learning(&learning_path, &learning_lock)
}

#[tauri::command]
pub fn list_ai_local_profiles(
    app: AppHandle,
    shared: State<SharedState>,
) -> Result<AiProfileState, String> {
    let (profile_state, repaired) = list_ai_local_profiles_inner(&shared)?;
    if repaired {
        events::emit_config_changed(&app, &shared);
    }
    Ok(profile_state)
}

#[tauri::command]
pub fn create_ai_local_profile(
    app: AppHandle,
    shared: State<SharedState>,
    input: AiLocalProfileNameInput,
) -> Result<AiProfileState, String> {
    let profile_state = mutate_ai_local_profiles(&shared, |config| {
        config.create_ai_local_profile(&input.name)
    })?;
    events::emit_config_changed(&app, &shared);
    Ok(profile_state)
}

#[tauri::command]
pub fn rename_ai_local_profile(
    app: AppHandle,
    shared: State<SharedState>,
    input: AiLocalProfileRenameInput,
) -> Result<AiProfileState, String> {
    let profile_state = mutate_ai_local_profiles(&shared, |config| {
        config.rename_ai_local_profile(&input.profile_id, &input.name)
    })?;
    events::emit_config_changed(&app, &shared);
    Ok(profile_state)
}

#[tauri::command]
pub fn select_ai_local_profile(
    app: AppHandle,
    shared: State<SharedState>,
    input: AiLocalProfileIdInput,
) -> Result<AiProfileState, String> {
    let profile_state = mutate_ai_local_profiles(&shared, |config| {
        config.select_ai_local_profile(&input.profile_id)
    })?;
    events::emit_config_changed(&app, &shared);
    Ok(profile_state)
}

#[tauri::command]
pub fn delete_ai_local_profile(
    app: AppHandle,
    shared: State<SharedState>,
    input: AiLocalProfileIdInput,
) -> Result<AiProfileState, String> {
    let profile_state = delete_ai_local_profile_inner(&shared, &input.profile_id)?;
    events::emit_config_changed(&app, &shared);
    Ok(profile_state)
}

#[tauri::command]
pub fn save_candidate_review_profile(
    app: AppHandle,
    shared: State<SharedState>,
    source_history: State<SourceHistoryManager>,
    input: SaveCandidateReviewProfileInput,
) -> Result<Config, String> {
    let requested_profile_id = input.profile_id.clone();
    let config = save_candidate_review_profile_inner(&shared, input)?;
    let profile_id = candidate_review_profile_id(&config, requested_profile_id.as_deref())?;
    if let Some(intent) = candidate_review_intent_upsert_from_config(&config, &profile_id) {
        let _ = source_history.save_candidate_review_intent(intent);
    }
    if let Ok(mut state) = shared.0.lock() {
        state.enqueue_candidate_reviews_for_enabled_runtime_feeds();
    }
    events::emit_config_changed(&app, &shared);
    events::emit_runtime_status(&app, &shared);
    Ok(config)
}

#[tauri::command]
pub fn list_candidate_review_intents(
    source_history: State<SourceHistoryManager>,
    input: Option<ListCandidateReviewIntentsInput>,
) -> Result<Vec<CandidateReviewIntentRecord>, String> {
    list_candidate_review_intents_inner(source_history.inner(), input.unwrap_or_default())
}

#[tauri::command]
pub fn set_candidate_review_slot(
    app: AppHandle,
    shared: State<SharedState>,
    input: SetCandidateReviewSlotInput,
) -> Result<Config, String> {
    let group_id = input.group_id.trim().to_string();
    let enabled = input.enabled;
    let config = set_candidate_review_slot_inner(&shared, input)?;
    if enabled {
        if let Ok(mut state) = shared.0.lock() {
            state.enqueue_candidate_reviews_for_group_from_runtime(&group_id);
        }
    }
    events::emit_config_changed(&app, &shared);
    events::emit_runtime_status(&app, &shared);
    Ok(config)
}

#[tauri::command]
pub fn save_group(
    app: AppHandle,
    shared: State<SharedState>,
    id: Option<String>,
    name: String,
    url: String,
    browser: Option<Browser>,
) -> Result<SaveResult, String> {
    let url = validate_group_url(&url)?;
    let source = source_for_url(&url).ok_or("Public v1 supports Telegram Web groups only.")?;
    if source != GroupSource::Telegram {
        return Err("Public v1 supports Telegram Web groups only.".into());
    }
    let name = {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            monitor_target_for_url(&url).unwrap_or_else(|| "Group".into())
        } else {
            trimmed.to_string()
        }
    };
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    let browser = browser
        .map(ensure_installed_workspace_browser)
        .transpose()?
        .or_else(|| {
            id.as_deref()
                .and_then(|id| state.config.group_by_id(id))
                .and_then(|group| group.browser)
        })
        .unwrap_or(Browser::Chrome);
    let moved = match id {
        Some(id) => {
            let group = state
                .config
                .groups
                .iter_mut()
                .find(|g| g.id == id)
                .ok_or("Group not found.")?;
            let clear_candidate_reviews =
                group.url != url || group.source.as_ref() != Some(&source);
            group.name = name;
            group.url = url;
            group.source = Some(source.clone());
            group.browser = Some(browser);
            if clear_candidate_reviews {
                state.clear_candidate_reviews_for_group(&id);
            }
            Vec::new()
        }
        None => {
            let group_id = format!("g_{}", &uuid::Uuid::new_v4().simple().to_string()[..8]);
            state.config.groups.push(Group {
                id: group_id.clone(),
                name,
                url,
                source: Some(source),
                browser: Some(browser),
                created_at: now_ms(),
            });
            let slot = state.config.next_free_slot();
            state.config.slots.push(SlotAssign {
                slot,
                group_id,
                standby: false,
            });
            let moved = state.config.enforce_limit();
            // If the extension already reports this group (link pasted from a
            // running session), adopt it — no new window needed.
            state.adopt_untracked_for_slot(slot);
            moved
        }
    };
    persist(&state)?;
    let result = SaveResult {
        config: state.config.clone(),
        moved_to_standby: moved,
    };
    drop(state);
    events::emit_config_changed(&app, &shared);
    events::emit_runtime_status(&app, &shared);
    Ok(result)
}

#[tauri::command]
pub fn remove_group(
    app: AppHandle,
    shared: State<SharedState>,
    id: String,
) -> Result<Config, String> {
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    state.remove_group_and_queue_disconnect(&id)?;
    persist(&state)?;
    let config = state.config.clone();
    drop(state);
    events::emit_config_changed(&app, &shared);
    events::emit_runtime_status(&app, &shared);
    Ok(config)
}

#[tauri::command]
pub fn set_browser(
    app: AppHandle,
    shared: State<SharedState>,
    browser: Browser,
) -> Result<SaveResult, String> {
    let installed = launcher::detect_browsers()
        .into_iter()
        .find(|b| b.browser == browser)
        .map_or(false, |b| b.installed);
    if !installed {
        return Err(format!("{} is not installed.", browser.display_name()));
    }
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    state.config.browser = browser;
    let moved = state.config.enforce_limit();
    persist(&state)?;
    let result = SaveResult {
        config: state.config.clone(),
        moved_to_standby: moved,
    };
    drop(state);
    events::emit_config_changed(&app, &shared);
    events::emit_runtime_status(&app, &shared);
    Ok(result)
}

#[tauri::command]
pub fn set_active_limit_override(
    app: AppHandle,
    shared: State<SharedState>,
    limit: Option<u8>,
) -> Result<SaveResult, String> {
    if let Some(limit) = limit {
        if limit == 0 || limit > 18 {
            return Err("Limit must be between 1 and 18.".into());
        }
    }
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    state.config.active_limit_override = limit;
    let moved = state.config.enforce_limit();
    persist(&state)?;
    let result = SaveResult {
        config: state.config.clone(),
        moved_to_standby: moved,
    };
    drop(state);
    events::emit_config_changed(&app, &shared);
    events::emit_runtime_status(&app, &shared);
    Ok(result)
}

#[tauri::command]
pub fn set_standby(
    app: AppHandle,
    shared: State<SharedState>,
    group_id: String,
    standby: bool,
) -> Result<SaveResult, String> {
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    if !standby {
        let limit = state.config.effective_limit() as usize;
        let already_active = state
            .config
            .slot_for_group(&group_id)
            .map_or(false, |a| !a.standby);
        if !already_active && state.config.active_count() >= limit {
            return Err(format!(
                "Active window limit reached ({limit}). Move another group to standby first."
            ));
        }
    }
    let assign = state
        .config
        .slots
        .iter_mut()
        .find(|a| a.group_id == group_id)
        .ok_or("Group not found.")?;
    assign.standby = standby;
    persist(&state)?;
    let result = SaveResult {
        config: state.config.clone(),
        moved_to_standby: Vec::new(),
    };
    drop(state);
    events::emit_config_changed(&app, &shared);
    events::emit_runtime_status(&app, &shared);
    Ok(result)
}

#[tauri::command]
pub fn reorder_workspace_slots(
    app: AppHandle,
    shared: State<SharedState>,
    group_ids: Vec<String>,
) -> Result<Config, String> {
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    let mut next_config = state.config.clone();
    next_config.reorder_slots_by_group_ids(&group_ids)?;
    config::save(&state.config_path, &next_config)?;
    state.apply_reordered_config(next_config);
    let config = state.config.clone();
    drop(state);
    events::emit_config_changed(&app, &shared);
    events::emit_runtime_status(&app, &shared);
    Ok(config)
}

#[tauri::command]
pub fn set_theme(
    app: AppHandle,
    shared: State<SharedState>,
    theme: String,
) -> Result<Config, String> {
    if theme != "night" && theme != "day" {
        return Err("Unknown theme.".into());
    }
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    state.config.theme = theme;
    persist(&state)?;
    let config = state.config.clone();
    drop(state);
    events::emit_config_changed(&app, &shared);
    Ok(config)
}

#[tauri::command]
pub fn launch_slot(
    app: AppHandle,
    shared: State<SharedState>,
    slot: u8,
) -> Result<RuntimeSnapshot, String> {
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    launch_and_record(&mut state, slot)?;
    let snapshot = state.snapshot();
    drop(state);
    events::emit_runtime_status(&app, &shared);
    Ok(snapshot)
}

#[tauri::command]
pub fn focus_slot(
    app: AppHandle,
    shared: State<SharedState>,
    slot: u8,
) -> Result<RuntimeSnapshot, String> {
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    let (group_url, browser) = state
        .config
        .slots
        .iter()
        .find(|a| a.slot == slot)
        .and_then(|assign| {
            state.config.group_by_id(&assign.group_id).map(|group| {
                (
                    group.url.clone(),
                    state.config.browser_for_group(&assign.group_id),
                )
            })
        })
        .ok_or_else(|| format!("No group assigned to window {slot}."))?;

    if browser == Browser::Firefox {
        let target = monitor_target_for_url(&group_url)
            .ok_or_else(|| "Group URL has no monitor target to focus.".to_string())?;
        state.queue_command("focus_window", "", Some(&target))?;
        let snapshot = state.snapshot();
        drop(state);
        events::emit_runtime_status(&app, &shared);
        return Ok(snapshot);
    }

    drop(state);
    launcher::focus_group_window(browser, &group_url)?;
    let state = shared.0.lock().map_err(|e| e.to_string())?;
    Ok(state.snapshot())
}

/// Launch all non-standby slots that aren't confirmed running. A slot with a
/// fresh healthy heartbeat already has a live session (possibly one the user
/// opened by hand) — launching it again would duplicate the window.
fn open_slots(app: &AppHandle, shared: &SharedState) -> Result<WorkspaceReport, String> {
    let _guard = begin_workspace_open(shared)?;
    let mut report = WorkspaceReport {
        launched: Vec::new(),
        focused_existing: Vec::new(),
        skipped_active: Vec::new(),
        errors: Vec::new(),
    };
    let targets: Vec<u8> = {
        let state = shared.0.lock().map_err(|e| e.to_string())?;
        let snapshot = state.snapshot();
        for view in snapshot
            .slots
            .iter()
            .filter(|s| !s.standby && s.source_kind == GroupSource::Telegram)
        {
            if view.status == SlotStatus::Active {
                report.skipped_active.push(view.slot);
            }
        }
        snapshot
            .slots
            .iter()
            .filter(|s| {
                !s.standby
                    && s.source_kind == GroupSource::Telegram
                    && s.status == SlotStatus::NeverOpened
            })
            .map(|s| s.slot)
            .collect()
    };
    for (index, slot) in targets.iter().enumerate() {
        if index > 0 {
            // Telegram Web is heavy; let each window start before opening the next.
            std::thread::sleep(Duration::from_millis(WORKSPACE_LAUNCH_DELAY_MS));
        }
        let mut state = shared.0.lock().map_err(|e| e.to_string())?;
        if state.current_slot_status(*slot) != Some(SlotStatus::NeverOpened) {
            continue;
        }
        match launch_and_record(&mut state, *slot) {
            Ok(LaunchOutcome::LaunchedNew) => report.launched.push(*slot),
            Ok(LaunchOutcome::FocusedExisting) => report.focused_existing.push(*slot),
            Err(error) => report.errors.push(SlotError { slot: *slot, error }),
        }
    }
    events::emit_runtime_status(app, shared);
    Ok(report)
}

#[tauri::command]
pub fn open_workspace(
    app: AppHandle,
    shared: State<SharedState>,
) -> Result<WorkspaceReport, String> {
    open_slots(&app, &shared)
}

#[tauri::command]
pub fn restore_workspace(
    app: AppHandle,
    shared: State<SharedState>,
) -> Result<WorkspaceReport, String> {
    open_slots(&app, &shared)
}

#[tauri::command]
pub fn simulate_heartbeat(
    app: AppHandle,
    shared: State<SharedState>,
    slot: u8,
) -> Result<RuntimeSnapshot, String> {
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    let url = state
        .config
        .slots
        .iter()
        .find(|a| a.slot == slot)
        .and_then(|a| state.config.group_by_id(&a.group_id))
        .map(|g| g.url.clone())
        .ok_or_else(|| format!("No group assigned to window {slot}."))?;
    state.record_heartbeat(
        Some(slot),
        &url,
        None,
        "simulated".into(),
        "active".into(),
        Some("Simulated heartbeat (dev).".into()),
        None,
    );
    let snapshot = state.snapshot();
    drop(state);
    events::emit_runtime_status(&app, &shared);
    Ok(snapshot)
}

#[tauri::command]
pub fn queue_term_command(
    app: AppHandle,
    shared: State<SharedState>,
    kind: String,
    value: String,
    target: Option<String>,
) -> Result<RuntimeSnapshot, String> {
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    if kind == "start_monitoring" {
        let target_hash = target
            .as_deref()
            .ok_or_else(|| "Target group is required.".to_string())?;
        if let Some(slot) = state.slot_for_target(target_hash) {
            match state.current_slot_status(slot) {
                Some(SlotStatus::Standby) => {
                    return Err(format!("Window {slot} is on standby — activate it first."));
                }
                Some(SlotStatus::Active) => {}
                _ => {}
            }
            if !state.slot_has_fresh_heartbeat(slot) && !state.slot_has_recent_launch(slot) {
                launch_and_record(&mut state, slot)?;
            }
        }
    }
    state.queue_command(&kind, &value, target.as_deref())?;
    let snapshot = state.snapshot();
    drop(state);
    events::emit_runtime_status(&app, &shared);
    Ok(snapshot)
}

#[tauri::command]
pub fn queue_extension_command(
    app: AppHandle,
    shared: State<SharedState>,
    instance_id: String,
    kind: String,
    value: String,
) -> Result<RuntimeSnapshot, String> {
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    state.queue_instance_command(&instance_id, &kind, &value)?;
    let snapshot = state.snapshot();
    drop(state);
    events::emit_runtime_status(&app, &shared);
    Ok(snapshot)
}

/// Open a link from the match feed in the user's default browser. Only
/// plain https URLs — the feed is the sole caller.
#[tauri::command]
pub fn open_external(url: String) -> Result<(), String> {
    let url = url.trim();
    if !url.starts_with("https://") {
        return Err("Only https links can be opened.".into());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(url)
            .spawn()
            .map_err(|e| format!("Failed to open link: {e}"))?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("Opening links is only implemented on macOS in this version.".into())
    }
}

#[tauri::command]
pub fn query_report_matches(
    shared: State<SharedState>,
    source_history: State<SourceHistoryManager>,
    input: QueryReportMatchesInput,
) -> Result<ReportMatchesResult, String> {
    query_report_matches_inner(&shared, source_history.inner(), input)
}

#[tauri::command]
pub fn delete_report_matches(
    source_history: State<SourceHistoryManager>,
    input: DeleteReportMatchesInput,
) -> Result<DeleteReportMatchesResult, String> {
    delete_report_matches_inner(source_history.inner(), input)
}

fn query_report_matches_inner(
    shared: &SharedState,
    source_history: &SourceHistoryManager,
    input: QueryReportMatchesInput,
) -> Result<ReportMatchesResult, String> {
    let filter = report_filter_from_input(input)?;
    let report = source_history.query_report_matches(filter)?;
    let group_names = shared
        .0
        .lock()
        .map_err(|e| e.to_string())?
        .config
        .groups
        .iter()
        .map(|group| (group.id.clone(), group.name.clone()))
        .collect::<HashMap<_, _>>();
    Ok(report_result_for_command(report, &group_names))
}

fn delete_report_matches_inner(
    source_history: &SourceHistoryManager,
    input: DeleteReportMatchesInput,
) -> Result<DeleteReportMatchesResult, String> {
    Ok(delete_report_matches_result_for_command(
        source_history.delete_report_matches(input.source_item_ids)?,
    ))
}

fn report_filter_from_input(
    input: QueryReportMatchesInput,
) -> Result<SourceHistoryReportFilter, String> {
    if matches!((input.from_ms, input.to_ms), (Some(from), Some(to)) if from > to) {
        return Err("Report date range is invalid.".into());
    }
    let mut filter = SourceHistoryReportFilter::default();
    filter.ai_filter = report_ai_filter_from_input(input.ai_filter.as_deref())?;
    filter.profile_id = clean_optional_report_string(input.profile_id);
    filter.source_kind = clean_optional_report_source_kind(input.source_kind)?;
    filter.group_id = clean_optional_report_string(input.group_id);
    filter.keyword = clean_optional_report_string(input.keyword);
    filter.from_ms = input.from_ms;
    filter.to_ms = input.to_ms;
    if let Some(limit) = input.limit {
        filter.limit = limit;
    }
    if let Some(offset) = input.offset {
        filter.offset = offset;
    }
    Ok(filter)
}

fn report_ai_filter_from_input(value: Option<&str>) -> Result<SourceHistoryReportAiFilter, String> {
    let value = value.map(str::trim).unwrap_or_default();
    if value.is_empty() || value.eq_ignore_ascii_case("all") {
        return Ok(SourceHistoryReportAiFilter::All);
    }
    match value {
        value if value.eq_ignore_ascii_case("reviewed") => {
            Ok(SourceHistoryReportAiFilter::Reviewed)
        }
        value if value.eq_ignore_ascii_case("strong") => Ok(SourceHistoryReportAiFilter::Strong),
        value if value.eq_ignore_ascii_case("maybe") => Ok(SourceHistoryReportAiFilter::Maybe),
        value
            if value.eq_ignore_ascii_case("strongMaybe")
                || value.eq_ignore_ascii_case("strong_maybe")
                || value.eq_ignore_ascii_case("strong+maybe") =>
        {
            Ok(SourceHistoryReportAiFilter::StrongMaybe)
        }
        value if value.eq_ignore_ascii_case("weak") => Ok(SourceHistoryReportAiFilter::Weak),
        value if value.eq_ignore_ascii_case("reject") => Ok(SourceHistoryReportAiFilter::Reject),
        value if value.eq_ignore_ascii_case("unreviewed") => {
            Ok(SourceHistoryReportAiFilter::Unreviewed)
        }
        value if value.eq_ignore_ascii_case("failed") => Ok(SourceHistoryReportAiFilter::Failed),
        _ => Err("Report AI filter is invalid.".into()),
    }
}

fn clean_optional_report_string(value: Option<String>) -> Option<String> {
    value
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn clean_optional_report_source_kind(value: Option<String>) -> Result<Option<String>, String> {
    let Some(value) = clean_optional_report_string(value) else {
        return Ok(None);
    };
    let Some(source_kind) = GroupSource::from_source_text(&value) else {
        return Err("Report source kind is invalid.".into());
    };
    if !source_kind.is_public_active() {
        return Err("Report source kind is unsupported.".into());
    }
    Ok(Some(value.to_ascii_lowercase()))
}

fn report_result_for_command(
    report: SourceHistoryReportResult,
    group_names: &HashMap<String, String>,
) -> ReportMatchesResult {
    ReportMatchesResult {
        summary: report_summary_for_command(report.summary),
        rows: report
            .rows
            .into_iter()
            .map(|row| report_row_for_command(row, group_names))
            .collect(),
        has_more: report.has_more,
    }
}

fn report_summary_for_command(summary: SourceHistoryReportSummary) -> ReportMatchesSummary {
    ReportMatchesSummary {
        all: summary.all,
        reviewed: summary.reviewed,
        strong: summary.strong,
        maybe: summary.maybe,
        weak: summary.weak,
        reject: summary.reject,
        unreviewed: summary.unreviewed,
        failed: summary.failed,
    }
}

fn delete_report_matches_result_for_command(
    result: SourceHistoryDeleteResult,
) -> DeleteReportMatchesResult {
    DeleteReportMatchesResult {
        deleted_count: result.deleted_count,
    }
}

fn report_row_for_command(
    row: SourceHistoryReportRow,
    group_names: &HashMap<String, String>,
) -> ReportMatchRow {
    let group_name = group_names.get(&row.group_id).cloned();
    ReportMatchRow {
        source_item_id: row.source_item_id,
        source_kind: row.source_kind,
        group_id: row.group_id,
        group_name,
        slot: row.slot,
        text: row.text,
        link: row.link,
        matched_keyword: row.matched_keyword,
        first_seen_ms: row.first_seen_ms,
        last_seen_ms: row.last_seen_ms,
        seen_count: row.seen_count,
        ai_review_id: row.ai_review_id,
        ai_status: row.ai_status,
        ai_decision: row.ai_decision,
        ai_score: row.ai_score,
        ai_confidence: row.ai_confidence,
        ai_reason: row.ai_reason,
        ai_profile_id: row.ai_profile_id,
        ai_provider_id: row.ai_provider_id,
        ai_model_id: row.ai_model_id,
        ai_prompt_version: row.ai_prompt_version,
        ai_reviewed_at_ms: row.ai_reviewed_at_ms,
    }
}

#[tauri::command]
pub fn save_report_export(
    app: AppHandle,
    input: SaveReportExportInput,
) -> Result<SaveReportExportResult, String> {
    let file_name = sanitize_export_file_name(&input.file_name)?;
    let downloads = app
        .path()
        .download_dir()
        .or_else(|_| app.path().app_data_dir())
        .map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&downloads).map_err(|e| e.to_string())?;
    let path = unique_export_path(&downloads, &file_name);
    std::fs::write(&path, input.bytes).map_err(|e| e.to_string())?;
    Ok(SaveReportExportResult {
        path: path.to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub fn approve_pairing(
    app: AppHandle,
    shared: State<SharedState>,
    id: String,
) -> Result<RuntimeSnapshot, String> {
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    state.approve_pairing(&id)?;
    let snapshot = state.snapshot();
    drop(state);
    events::emit_runtime_status(&app, &shared);
    Ok(snapshot)
}

#[tauri::command]
pub fn deny_pairing(
    app: AppHandle,
    shared: State<SharedState>,
    id: String,
) -> Result<RuntimeSnapshot, String> {
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    state.deny_pairing(&id);
    let snapshot = state.snapshot();
    drop(state);
    events::emit_runtime_status(&app, &shared);
    Ok(snapshot)
}

#[tauri::command]
pub fn regenerate_token(app: AppHandle, shared: State<SharedState>) -> Result<Config, String> {
    let mut state = shared.0.lock().map_err(|e| e.to_string())?;
    state.config.pairing_token = uuid::Uuid::new_v4().simple().to_string();
    state.config.token_created_at = now_ms();
    persist(&state)?;
    let config = state.config.clone();
    drop(state);
    events::emit_config_changed(&app, &shared);
    Ok(config)
}

#[tauri::command]
pub fn set_api_port(
    app: AppHandle,
    shared: State<SharedState>,
    server_slot: State<ServerSlot>,
    source_history: State<SourceHistoryManager>,
    port: u16,
) -> Result<Config, String> {
    if port < 1024 {
        return Err("Pick a port of 1024 or higher.".into());
    }
    // Stop the old server before binding the new port.
    if let Some(handle) = server_slot.0.lock().map_err(|e| e.to_string())?.take() {
        handle.shutdown();
    }
    let outcome = server::start_with_fallback(
        app.clone(),
        shared.inner().clone(),
        source_history.inner().clone(),
        port,
    );
    {
        let mut state = shared.0.lock().map_err(|e| e.to_string())?;
        match outcome {
            Ok(started) => {
                *server_slot.0.lock().map_err(|e| e.to_string())? = Some(started.handle);
                state.config.api_port = started.port;
                persist(&state)?;
                state.runtime.api_server = crate::state::ApiServerStatus {
                    running: true,
                    port: started.port,
                    error: None,
                };
            }
            Err(error) => {
                state.runtime.api_server = crate::state::ApiServerStatus {
                    running: false,
                    port,
                    error: Some(error),
                };
            }
        }
    }
    events::emit_api_server_status(&app, &shared);
    events::emit_config_changed(&app, &shared);
    let config = shared.0.lock().map_err(|e| e.to_string())?.config.clone();
    Ok(config)
}

#[tauri::command]
pub fn restart_api_server(
    app: AppHandle,
    shared: State<SharedState>,
    server_slot: State<ServerSlot>,
    source_history: State<SourceHistoryManager>,
) -> Result<(), String> {
    let port = shared.0.lock().map_err(|e| e.to_string())?.config.api_port;
    if let Some(handle) = server_slot.0.lock().map_err(|e| e.to_string())?.take() {
        handle.shutdown();
    }
    let outcome = server::start_with_fallback(
        app.clone(),
        shared.inner().clone(),
        source_history.inner().clone(),
        port,
    );
    {
        let mut state = shared.0.lock().map_err(|e| e.to_string())?;
        match outcome {
            Ok(started) => {
                *server_slot.0.lock().map_err(|e| e.to_string())? = Some(started.handle);
                if state.config.api_port != started.port {
                    state.config.api_port = started.port;
                    persist(&state)?;
                }
                state.runtime.api_server = crate::state::ApiServerStatus {
                    running: true,
                    port: started.port,
                    error: None,
                };
            }
            Err(error) => {
                state.runtime.api_server = crate::state::ApiServerStatus {
                    running: false,
                    port,
                    error: Some(error),
                };
            }
        }
    }
    events::emit_api_server_status(&app, &shared);
    Ok(())
}

fn sanitize_export_file_name(value: &str) -> Result<String, String> {
    let raw = value.rsplit(['/', '\\']).next().unwrap_or("").trim();
    let clean: String = raw
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_') {
                ch
            } else {
                '_'
            }
        })
        .collect();
    let lower = clean.to_ascii_lowercase();
    if clean.is_empty() || !(lower.ends_with(".csv") || lower.ends_with(".pdf")) {
        return Err("Report exports must be CSV or PDF files.".into());
    }
    Ok(clean)
}

fn unique_export_path(dir: &Path, file_name: &str) -> PathBuf {
    let path = Path::new(file_name);
    let stem = path
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("groupsignal-report");
    let ext = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("");

    for index in 0..1000 {
        let name = if index == 0 {
            file_name.to_string()
        } else if ext.is_empty() {
            format!("{stem}-{index}")
        } else {
            format!("{stem}-{index}.{ext}")
        };
        let candidate = dir.join(name);
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(file_name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai_learning;
    use crate::config::{
        AiLocalProfile, AiLocalProfileKind, CandidateReviewProfileSettings, DEFAULT_AI_PROFILE_ID,
    };
    use crate::state::{AppState, CandidateReviewRuntimeEntry, RuntimeState, SourceDetail};
    use std::fs;

    const PROFILE_A_ID: &str = "profile_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const PROFILE_B_ID: &str = "profile_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const PROFILE_C_ID: &str = "profile_cccccccccccccccccccccccccccccccc";

    fn temp_command_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "grpsignal-command-test-{name}-{}",
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn profile(id: &str, name: &str, kind: AiLocalProfileKind) -> AiLocalProfile {
        AiLocalProfile {
            id: id.into(),
            name: name.into(),
            kind,
            created_at: 1,
            updated_at: 1,
            archived_at: None,
        }
    }

    fn command_filter_snapshot() -> NewAiLearningFilterSnapshot {
        NewAiLearningFilterSnapshot {
            keywords: vec!["kettlebell".into()],
            negative_keywords: Vec::new(),
            match_mode: "any".into(),
            price_min: String::new(),
            price_max: String::new(),
            lookback_ms: None,
            confidence: Some("high".into()),
        }
    }

    fn command_filter_event(profile_id: &str) -> NewAiFilterDraftAppliedEvent {
        NewAiFilterDraftAppliedEvent {
            profile_id: profile_id.into(),
            draft_id: "draft_1".into(),
            draft_intent_text: "Find kettlebells".into(),
            selected_group_ids: vec!["g1".into()],
            selected_sources: vec![NewAiLearningSelectedSource {
                group_id: "g1".into(),
                source_kind: AiLearningSourceKind::Telegram,
            }],
            ai_draft: command_filter_snapshot(),
            applied_filter: command_filter_snapshot(),
        }
    }

    fn command_ai_filter_profile() -> ai::AiFilterProfile {
        ai::AiFilterProfile {
            keywords: vec!["kettlebell".into()],
            negative_keywords: Vec::new(),
            match_mode: "any".into(),
            price_min: String::new(),
            price_max: "80".into(),
            lookback_ms: None,
        }
    }

    fn command_apply_result() -> AiApplyResult {
        AiApplyResult {
            success: true,
            mode: "manual".into(),
            validated_groups: 1,
            saved_groups: 1,
            queued_commands: 1,
            pending_delivery_groups: 0,
            rejected_reason: None,
            audit_record_id: Some("ai_apply_test".into()),
            applied_filter_profile: Some(command_ai_filter_profile()),
            applied_group_ids: vec!["g1".into()],
        }
    }

    fn command_apply_history_record(
        profile_id: Option<&str>,
        draft_goal: &str,
    ) -> ai::AiApplyHistoryRecord {
        ai::AiApplyHistoryRecord {
            schema_version: 1,
            policy_version: Some(ai::AI_APPLY_POLICY_VERSION.into()),
            profile_id: profile_id.map(str::to_string),
            id: format!("ai_apply_{}", uuid::Uuid::new_v4().simple()),
            timestamp: "1".into(),
            mode: "manual".into(),
            provider_id: "ai_test".into(),
            draft_id: Some("draft_1".into()),
            draft_title: Some("Draft".into()),
            draft_goal: Some(draft_goal.into()),
            selected_group_ids: vec!["g1".into()],
            previous_profile_known: false,
            previous_profiles: None,
            next_profile: serde_json::Value::Null,
            queued_command_ids: Vec::new(),
            pending_delivery_group_ids: Vec::new(),
            result: ai::AiApplyAuditResult {
                success: true,
                rejected_reason: None,
            },
        }
    }

    fn command_learning_context(
        draft_id: &str,
        draft_profile_id: &str,
    ) -> ai::AiApplyLearningContext {
        ai::AiApplyLearningContext {
            draft_id: draft_id.into(),
            draft_profile_id: draft_profile_id.into(),
            draft_intent_text: "Original draft goal".into(),
            original_filter_profile: command_ai_filter_profile(),
        }
    }

    fn command_ai_search_draft() -> AiSearchDraft {
        AiSearchDraft {
            id: "draft_1".into(),
            provider_id: "ai_test".into(),
            goal: "current draft goal".into(),
            title: "Kettlebell search".into(),
            group_ids: vec!["g1".into()],
            filter_profile: command_ai_filter_profile(),
            confidence: "high".into(),
            explanation: "Looks for kettlebells under budget.".into(),
            warnings: Vec::new(),
            recipe_ref: None,
            model_metadata: None,
        }
    }

    fn command_apply_input(with_context: bool) -> ApplyAiSearchDraftInput {
        let draft = command_ai_search_draft();
        ApplyAiSearchDraftInput {
            draft,
            draft_instance_id: if with_context {
                Some("draft_1".into())
            } else {
                None
            },
            learning_context: if with_context {
                Some(command_learning_context("draft_1", PROFILE_A_ID))
            } else {
                None
            },
        }
    }

    fn command_apply_test_state(
        config_path: PathBuf,
        learning_path: PathBuf,
        learning_enabled: bool,
    ) -> SharedState {
        let mut config = Config::default();
        config.ai_learning.enabled = learning_enabled;
        config.active_ai_profile_id = PROFILE_A_ID.into();
        config.ai_local_profiles = vec![
            profile(
                DEFAULT_AI_PROFILE_ID,
                "Default",
                AiLocalProfileKind::Default,
            ),
            profile(PROFILE_A_ID, "Learning", AiLocalProfileKind::Custom),
        ];
        config.groups = vec![Group {
            id: "g1".into(),
            name: "NYC Apartments".into(),
            url: "https://web.telegram.org/k/#@nyc_apartments".into(),
            source: Some(GroupSource::Telegram),
            browser: Some(Browser::Chrome),
            created_at: 1,
        }];
        config.slots = vec![SlotAssign {
            slot: 1,
            group_id: "g1".into(),
            standby: true,
        }];
        SharedState(Arc::new(Mutex::new(AppState {
            config_path,
            learning_path,
            learning_lock: Arc::new(Mutex::new(())),
            config,
            runtime: RuntimeState::default(),
        })))
    }

    fn profile_delete_test_state(config_path: PathBuf, learning_path: PathBuf) -> SharedState {
        let mut config = Config::default();
        config.ai_learning.enabled = false;
        config.active_ai_profile_id = PROFILE_A_ID.into();
        config.ai_local_profiles = vec![
            profile(
                DEFAULT_AI_PROFILE_ID,
                "Default",
                AiLocalProfileKind::Default,
            ),
            profile(PROFILE_A_ID, "Delete", AiLocalProfileKind::Custom),
            profile(PROFILE_B_ID, "Keep", AiLocalProfileKind::Custom),
        ];
        SharedState(Arc::new(Mutex::new(AppState {
            config_path,
            learning_path,
            learning_lock: Arc::new(Mutex::new(())),
            config,
            runtime: RuntimeState::default(),
        })))
    }

    fn candidate_review_command_state(config_path: PathBuf, learning_path: PathBuf) -> SharedState {
        let mut config = Config::default();
        config.groups = vec![Group {
            id: "g1".into(),
            name: "NYC Apartments".into(),
            url: "https://web.telegram.org/k/#@nyc_apartments".into(),
            source: Some(GroupSource::Telegram),
            browser: Some(Browser::Chrome),
            created_at: 1,
        }];
        config.slots = vec![SlotAssign {
            slot: 1,
            group_id: "g1".into(),
            standby: false,
        }];
        config.ai_providers.push(AiProviderConfig {
            id: "ai_provider".into(),
            kind: ai::AiProviderKind::OpenAi,
            label: "Provider".into(),
            model: "gpt-test".into(),
            base_url: None,
            enabled: true,
            is_default: true,
            has_secret: false,
            created_at: 1,
            updated_at: 1,
        });
        SharedState(Arc::new(Mutex::new(AppState {
            config_path,
            learning_path,
            learning_lock: Arc::new(Mutex::new(())),
            config,
            runtime: RuntimeState::default(),
        })))
    }

    fn wait_report_source_history_ready(manager: &SourceHistoryManager) {
        for _ in 0..100 {
            if manager
                .query_report_matches(SourceHistoryReportFilter::default())
                .is_ok()
            {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        panic!("source history did not become ready");
    }

    #[test]
    fn system_pressure_uses_cpu_memory_and_swap() {
        assert_eq!(system_pressure(18.0, 0.20, 0, None), SystemPressure::Low);
        assert_eq!(system_pressure(18.0, 0.59, 0, None), SystemPressure::Low);
        assert_eq!(
            system_pressure(18.0, 0.60, 0, None),
            SystemPressure::Moderate
        );
        assert_eq!(
            system_pressure(18.0, 0.84, 0, None),
            SystemPressure::Moderate
        );
        assert_eq!(system_pressure(18.0, 0.85, 0, None), SystemPressure::High);
        assert_eq!(
            system_pressure(60.0, 0.40, 0, None),
            SystemPressure::Moderate
        );
        assert_eq!(system_pressure(85.0, 0.40, 0, None), SystemPressure::High);
        assert_eq!(
            system_pressure(18.0, 0.40, 1024 * 1024 * 1024, None),
            SystemPressure::Moderate
        );
        assert_eq!(
            system_pressure(18.0, 0.40, 4 * 1024 * 1024 * 1024, None),
            SystemPressure::High
        );
        assert_eq!(
            system_pressure(18.0, 0.40, 0, Some(2)),
            SystemPressure::Moderate
        );
        assert_eq!(
            system_pressure(18.0, 0.40, 0, Some(3)),
            SystemPressure::High
        );
    }

    #[test]
    fn system_load_percent_uses_absolute_swap_and_os_pressure() {
        assert_eq!(system_load_percent(18.0, 0.20, 0, None), 20.0);
        assert_eq!(
            system_load_percent(18.0, 0.20, 1024 * 1024 * 1024, None),
            60.0
        );
        assert_eq!(system_load_percent(18.0, 0.20, 0, Some(2)), 75.0);
        assert_eq!(system_load_percent(18.0, 0.20, 0, Some(3)), 95.0);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn activity_monitor_memory_used_parses_vm_stat() {
        let text = r#"Mach Virtual Memory Statistics: (page size of 4096 bytes)
Pages free:                               72125.
Pages active:                           3084049.
Pages speculative:                        12000.
Pages purgeable:                         140000.
File-backed pages:                      1500000.
Pages wired down:                       1380033.
Anonymous pages:                        4529529.
Pages occupied by compressor:            761118.
"#;
        let expected_pages = 4_529_529_u64 + 1_380_033 + 761_118;
        let parsed =
            platform_system_load::memory_breakdown_from_vm_stat_text(text).expect("vm_stat parses");
        assert_eq!(parsed.used_bytes, expected_pages * 4096);
        assert_eq!(parsed.free_bytes, (72_125 + 12_000) * 4096);
        assert_eq!(parsed.reclaimable_bytes, (1_500_000 + 140_000) * 4096);
    }

    #[test]
    fn memory_consumer_label_groups_browser_helpers() {
        assert_eq!(
            memory_consumer_label(
                "plugin-container",
                "/Applications/Firefox.app/Contents/MacOS/plugin-container.app/Contents/MacOS/plugin-container"
            ),
            "Firefox"
        );
        assert_eq!(
            memory_consumer_label(
                "Microsoft Edge Helper",
                "/Applications/Microsoft Edge.app/Contents/Frameworks/Microsoft Edge Framework.framework/Versions/149/Helpers/Microsoft Edge Helper"
            ),
            "Edge"
        );
        assert_eq!(
            memory_consumer_label(
                "Google Chrome Helper",
                "/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Versions/149/Helpers/Google Chrome Helper"
            ),
            "Chrome"
        );
        assert_eq!(
            memory_consumer_label("next-server (v15.3.3)", ""),
            "Node/dev servers"
        );
    }

    #[test]
    fn list_ai_local_profiles_persists_repaired_config() {
        let dir = temp_command_dir("profile-list");
        let config_path = dir.join("config.json");
        let learning_path = dir.join("ai-learning.json");
        let mut config = Config::default();
        config.active_ai_profile_id = "missing".into();
        config.ai_local_profiles = vec![AiLocalProfile {
            id: DEFAULT_AI_PROFILE_ID.into(),
            name: "".into(),
            kind: AiLocalProfileKind::Custom,
            created_at: 0,
            updated_at: 0,
            archived_at: Some(5),
        }];
        let shared = SharedState(Arc::new(Mutex::new(AppState {
            config_path: config_path.clone(),
            learning_path,
            learning_lock: Arc::new(Mutex::new(())),
            config,
            runtime: RuntimeState::default(),
        })));

        let (profile_state, repaired) = list_ai_local_profiles_inner(&shared).unwrap();
        let saved = fs::read_to_string(&config_path).unwrap();
        let saved_value: serde_json::Value = serde_json::from_str(&saved).unwrap();

        assert!(repaired);
        assert_eq!(profile_state.active_profile_id, DEFAULT_AI_PROFILE_ID);
        assert_eq!(profile_state.profiles.len(), 1);
        assert_eq!(
            saved_value["activeAiProfileId"].as_str(),
            Some(DEFAULT_AI_PROFILE_ID)
        );
        assert_eq!(saved_value["aiLocalProfiles"].as_array().unwrap().len(), 1);
        assert_eq!(
            saved_value["aiLocalProfiles"][0]["id"].as_str(),
            Some(DEFAULT_AI_PROFILE_ID)
        );
        assert_eq!(
            saved_value["aiLocalProfiles"][0]["kind"].as_str(),
            Some("default")
        );
        assert!(saved_value["aiLocalProfiles"][0]
            .get("archivedAt")
            .is_none());
    }

    #[test]
    fn candidate_review_command_saves_default_profile_settings() {
        let dir = temp_command_dir("candidate-review-save-profile");
        let config_path = dir.join("config.json");
        let shared =
            candidate_review_command_state(config_path.clone(), dir.join("ai-learning.json"));

        let config = save_candidate_review_profile_inner(
            &shared,
            SaveCandidateReviewProfileInput {
                profile_id: None,
                intent_text: "  owner no-fee apartment near subway  ".into(),
                provider_id: Some(" ai_provider ".into()),
                strictness: Some(" STRICT ".into()),
                review_preset_id: Some(" rental.v1 ".into()),
            },
        )
        .unwrap();
        let settings = config
            .ai_candidate_review_profiles
            .get(DEFAULT_AI_PROFILE_ID)
            .unwrap();
        let saved: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(config_path).unwrap()).unwrap();

        assert_eq!(
            settings.intent_text,
            "owner no-fee apartment near subway".to_string()
        );
        assert!(settings.updated_at_ms.unwrap_or(0) > 0);
        assert_eq!(settings.provider_id.as_deref(), Some("ai_provider"));
        assert_eq!(settings.strictness.as_deref(), Some("strict"));
        assert_eq!(settings.review_preset_id.as_deref(), Some("rental.v1"));
        assert_eq!(
            saved["aiCandidateReviewProfiles"]["profile_default"]["providerId"].as_str(),
            Some("ai_provider")
        );
    }

    #[test]
    fn candidate_review_intent_metadata_fails_closed_for_explicit_disabled_provider() {
        let mut config = Config::default();
        config.ai_providers.push(AiProviderConfig {
            id: "ai_provider".into(),
            kind: ai::AiProviderKind::OpenAi,
            label: "Provider".into(),
            model: "gpt-test".into(),
            base_url: None,
            enabled: true,
            is_default: true,
            has_secret: false,
            created_at: 1,
            updated_at: 1,
        });
        config.ai_providers.push(AiProviderConfig {
            id: "ai_disabled".into(),
            kind: ai::AiProviderKind::OpenAi,
            label: "Disabled".into(),
            model: "gpt-disabled".into(),
            base_url: None,
            enabled: false,
            is_default: false,
            has_secret: false,
            created_at: 1,
            updated_at: 1,
        });
        config.ai_candidate_review_profiles.insert(
            DEFAULT_AI_PROFILE_ID.into(),
            CandidateReviewProfileSettings {
                intent_text: "find rentals".into(),
                updated_at_ms: Some(1),
                provider_id: Some("ai_disabled".into()),
                strictness: None,
                review_preset_id: None,
            },
        );

        let disabled =
            candidate_review_intent_upsert_from_config(&config, DEFAULT_AI_PROFILE_ID).unwrap();
        assert_eq!(disabled.provider_id, None);
        assert_eq!(disabled.model_id, None);

        config
            .ai_candidate_review_profiles
            .get_mut(DEFAULT_AI_PROFILE_ID)
            .unwrap()
            .provider_id = None;
        let fallback =
            candidate_review_intent_upsert_from_config(&config, DEFAULT_AI_PROFILE_ID).unwrap();
        assert_eq!(fallback.provider_id.as_deref(), Some("ai_provider"));
        assert_eq!(fallback.model_id.as_deref(), Some("gpt-test"));
    }

    #[test]
    fn candidate_review_command_saves_custom_profile_settings() {
        let dir = temp_command_dir("candidate-review-save-custom-profile");
        let config_path = dir.join("config.json");
        let shared =
            candidate_review_command_state(config_path.clone(), dir.join("ai-learning.json"));
        {
            let mut state = shared.0.lock().unwrap();
            state.config.ai_local_profiles.push(profile(
                PROFILE_A_ID,
                "Apartment",
                AiLocalProfileKind::Custom,
            ));
        }

        let config = save_candidate_review_profile_inner(
            &shared,
            SaveCandidateReviewProfileInput {
                profile_id: Some(PROFILE_A_ID.into()),
                intent_text: "  whole apartment under 5000 in NYC  ".into(),
                provider_id: Some(" ai_provider ".into()),
                strictness: None,
                review_preset_id: None,
            },
        )
        .unwrap();
        let settings = config
            .ai_candidate_review_profiles
            .get(PROFILE_A_ID)
            .unwrap();
        let saved: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(config_path).unwrap()).unwrap();

        assert_eq!(settings.intent_text, "whole apartment under 5000 in NYC");
        assert_eq!(
            saved["aiCandidateReviewProfiles"][PROFILE_A_ID]["providerId"].as_str(),
            Some("ai_provider")
        );
        assert!(saved["aiCandidateReviewProfiles"]["profile_default"]
            .as_object()
            .is_some());
    }

    #[test]
    fn candidate_review_command_rejects_missing_profile_and_provider_ids() {
        let dir = temp_command_dir("candidate-review-reject-profile");
        let shared =
            candidate_review_command_state(dir.join("config.json"), dir.join("ai-learning.json"));

        let profile_error = save_candidate_review_profile_inner(
            &shared,
            SaveCandidateReviewProfileInput {
                profile_id: Some(PROFILE_A_ID.into()),
                intent_text: "find rentals".into(),
                provider_id: None,
                strictness: None,
                review_preset_id: None,
            },
        )
        .unwrap_err();
        let provider_error = save_candidate_review_profile_inner(
            &shared,
            SaveCandidateReviewProfileInput {
                profile_id: Some(DEFAULT_AI_PROFILE_ID.into()),
                intent_text: "find rentals".into(),
                provider_id: Some("ai_missing".into()),
                strictness: None,
                review_preset_id: None,
            },
        )
        .unwrap_err();

        assert_eq!(profile_error, "AI profile is not available.");
        assert_eq!(provider_error, "AI provider not found.");
    }

    #[test]
    fn candidate_review_command_saves_slot_settings_by_group_id() {
        let dir = temp_command_dir("candidate-review-slot");
        let config_path = dir.join("config.json");
        let shared =
            candidate_review_command_state(config_path.clone(), dir.join("ai-learning.json"));
        {
            let mut state = shared.0.lock().unwrap();
            state.config.ai_local_profiles.push(profile(
                PROFILE_A_ID,
                "NYC rentals",
                AiLocalProfileKind::Custom,
            ));
        }

        let config = set_candidate_review_slot_inner(
            &shared,
            SetCandidateReviewSlotInput {
                group_id: " g1 ".into(),
                enabled: true,
                profile_id: Some(PROFILE_A_ID.into()),
                sort_mode: Some("ai".into()),
            },
        )
        .unwrap();
        let settings = config.ai_candidate_review_slots.get("g1").unwrap();
        let saved: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(config_path).unwrap()).unwrap();

        assert!(settings.enabled);
        assert_eq!(settings.profile_id.as_deref(), Some(PROFILE_A_ID));
        assert!(saved["aiCandidateReviewSlots"]["g1"]["enabled"]
            .as_bool()
            .unwrap());
        assert_eq!(
            saved["aiCandidateReviewSlots"]["g1"]["profileId"].as_str(),
            Some(PROFILE_A_ID)
        );
        assert_eq!(
            saved["aiCandidateReviewSlots"]["g1"]["sortMode"].as_str(),
            Some("ai")
        );
    }

    #[test]
    fn candidate_review_command_rejects_missing_group_and_invalid_slot_profile() {
        let dir = temp_command_dir("candidate-review-slot-reject");
        let shared =
            candidate_review_command_state(dir.join("config.json"), dir.join("ai-learning.json"));

        let group_error = set_candidate_review_slot_inner(
            &shared,
            SetCandidateReviewSlotInput {
                group_id: "missing".into(),
                enabled: true,
                profile_id: Some(DEFAULT_AI_PROFILE_ID.into()),
                sort_mode: Some("ai".into()),
            },
        )
        .unwrap_err();
        let profile_error = set_candidate_review_slot_inner(
            &shared,
            SetCandidateReviewSlotInput {
                group_id: "g1".into(),
                enabled: true,
                profile_id: Some(PROFILE_A_ID.into()),
                sort_mode: Some("ai".into()),
            },
        )
        .unwrap_err();

        assert_eq!(group_error, "Group not found.");
        assert_eq!(profile_error, "AI profile is not available.");
    }

    #[test]
    fn candidate_review_command_remove_group_cleans_slot_settings() {
        let dir = temp_command_dir("candidate-review-remove-group");
        let shared =
            candidate_review_command_state(dir.join("config.json"), dir.join("ai-learning.json"));
        set_candidate_review_slot_inner(
            &shared,
            SetCandidateReviewSlotInput {
                group_id: "g1".into(),
                enabled: true,
                profile_id: Some(DEFAULT_AI_PROFILE_ID.into()),
                sort_mode: Some("ai".into()),
            },
        )
        .unwrap();

        {
            let mut state = shared.0.lock().unwrap();
            state.remove_group_and_queue_disconnect("g1").unwrap();
            assert!(!state.config.ai_candidate_review_slots.contains_key("g1"));
        }
    }

    fn seed_candidate_review_command_queue(shared: &SharedState) {
        let mut state = shared.0.lock().unwrap();
        let outcome = state.record_source_status(
            Some(1),
            "https://web.telegram.org/k/#@nyc_apartments",
            Some("NYC Apartments".into()),
            Some(Browser::Chrome),
            false,
            "telegram".into(),
            "active".into(),
            None,
            Some(crate::state::SourceDetail {
                diagnostics: serde_json::Value::Null,
                recent_matches: serde_json::json!([
                    { "id": "post_1", "text": "No fee apartment near subway" }
                ]),
                ..crate::state::SourceDetail::default()
            }),
        );
        assert_eq!(outcome.candidate_review_candidates.len(), 1);
        assert_eq!(
            state.submit_candidate_review_queue_items(outcome.candidate_review_candidates),
            1
        );
        assert_eq!(state.runtime.candidate_reviews.len(), 1);
        assert_eq!(state.runtime.candidate_review_queue.len(), 1);
    }

    #[test]
    fn candidate_review_command_changes_clear_runtime_queue_and_cache() {
        let dir = temp_command_dir("candidate-review-command-clear-runtime");
        let shared =
            candidate_review_command_state(dir.join("config.json"), dir.join("ai-learning.json"));
        save_candidate_review_profile_inner(
            &shared,
            SaveCandidateReviewProfileInput {
                profile_id: None,
                intent_text: "find no-fee rentals".into(),
                provider_id: None,
                strictness: None,
                review_preset_id: None,
            },
        )
        .unwrap();
        set_candidate_review_slot_inner(
            &shared,
            SetCandidateReviewSlotInput {
                group_id: "g1".into(),
                enabled: true,
                profile_id: Some(DEFAULT_AI_PROFILE_ID.into()),
                sort_mode: Some("ai".into()),
            },
        )
        .unwrap();

        seed_candidate_review_command_queue(&shared);
        save_candidate_review_profile_inner(
            &shared,
            SaveCandidateReviewProfileInput {
                profile_id: None,
                intent_text: "find furnished no-fee rentals".into(),
                provider_id: None,
                strictness: None,
                review_preset_id: None,
            },
        )
        .unwrap();
        {
            let state = shared.0.lock().unwrap();
            assert!(state.runtime.candidate_reviews.is_empty());
            assert!(state.runtime.candidate_review_queue.is_empty());
        }

        seed_candidate_review_command_queue(&shared);
        set_candidate_review_slot_inner(
            &shared,
            SetCandidateReviewSlotInput {
                group_id: "g1".into(),
                enabled: false,
                profile_id: None,
                sort_mode: None,
            },
        )
        .unwrap();
        let state = shared.0.lock().unwrap();
        assert!(state.runtime.candidate_reviews.is_empty());
        assert!(state.runtime.candidate_review_queue.is_empty());
    }

    #[test]
    fn candidate_review_command_disable_drops_pending_but_keeps_reviewed_cache() {
        let dir = temp_command_dir("candidate-review-disable-preserve-reviewed");
        let shared =
            candidate_review_command_state(dir.join("config.json"), dir.join("ai-learning.json"));
        save_candidate_review_profile_inner(
            &shared,
            SaveCandidateReviewProfileInput {
                profile_id: None,
                intent_text: "find no-fee rentals".into(),
                provider_id: None,
                strictness: None,
                review_preset_id: None,
            },
        )
        .unwrap();
        set_candidate_review_slot_inner(
            &shared,
            SetCandidateReviewSlotInput {
                group_id: "g1".into(),
                enabled: true,
                profile_id: Some(DEFAULT_AI_PROFILE_ID.into()),
                sort_mode: Some("ai".into()),
            },
        )
        .unwrap();

        {
            let mut state = shared.0.lock().unwrap();
            let reviewed_match = serde_json::json!({
                "id": "post_1",
                "text": "No fee apartment near subway"
            });
            let outcome = state.record_source_status(
                Some(1),
                "https://web.telegram.org/k/#@nyc_apartments",
                Some("NYC Apartments".into()),
                Some(Browser::Chrome),
                false,
                "telegram".into(),
                "active".into(),
                None,
                Some(SourceDetail {
                    diagnostics: serde_json::Value::Null,
                    recent_matches: serde_json::json!([
                        reviewed_match,
                        { "id": "post_2", "text": "Sunny apartment with fee" }
                    ]),
                    ..SourceDetail::default()
                }),
            );
            assert_eq!(outcome.candidate_review_candidates.len(), 2);
            assert_eq!(
                state.submit_candidate_review_queue_items(outcome.candidate_review_candidates),
                2
            );
            state
                .set_candidate_review_for_match(
                    "g1",
                    &serde_json::json!({
                        "id": "post_1",
                        "text": "No fee apartment near subway"
                    }),
                    CandidateReviewRuntimeEntry::reviewed(
                        91,
                        "strong",
                        Some("Already reviewed."),
                        1234,
                    ),
                )
                .unwrap();
            assert_eq!(state.runtime.candidate_review_queue.len(), 2);
        }

        set_candidate_review_slot_inner(
            &shared,
            SetCandidateReviewSlotInput {
                group_id: "g1".into(),
                enabled: false,
                profile_id: None,
                sort_mode: None,
            },
        )
        .unwrap();

        let state = shared.0.lock().unwrap();
        let settings = state.config.ai_candidate_review_slots.get("g1").unwrap();
        let reviewed_entries = state
            .runtime
            .candidate_reviews
            .values()
            .filter(|entry| entry.status == crate::state::CandidateReviewStatus::Reviewed)
            .count();
        let snapshot = state.snapshot();
        let matches = &snapshot.slots[0].source.as_ref().unwrap().recent_matches;

        assert!(state.runtime.candidate_review_queue.is_empty());
        assert!(!settings.enabled);
        assert_eq!(settings.sort_mode.as_deref(), Some("ai"));
        assert_eq!(reviewed_entries, 1);
        assert_eq!(matches[0]["id"].as_str(), Some("post_1"));
        assert_eq!(matches[0]["aiReviewStatus"].as_str(), Some("reviewed"));
        assert_eq!(matches[0]["aiScore"].as_u64(), Some(91));
        assert_eq!(matches[0]["aiReason"].as_str(), Some("Already reviewed."));
        assert_eq!(matches[1]["id"].as_str(), Some("post_2"));
        assert!(matches[1].get("aiReviewStatus").is_none());
    }

    #[test]
    fn query_report_matches_command_returns_local_sql_rows_with_ai_summary() {
        let dir = temp_command_dir("report-query-command");
        let shared =
            candidate_review_command_state(dir.join("config.json"), dir.join("ai-learning.json"));
        let source_history = SourceHistoryManager::start(dir.join("source-history.sqlite"));
        wait_report_source_history_ready(&source_history);

        let reviewed_match = serde_json::json!({
            "id": "post_1",
            "text": "No fee apartment near subway",
            "keyword": "apartment",
            "link": "https://example.test/post_1",
            "at": 1000
        });
        let local_source_item_id =
            crate::source_history::source_history_local_source_item_id_for_recent_match(
                "telegram",
                "g1",
                &reviewed_match,
            )
            .unwrap();
        let recent_matches = serde_json::json!([
            reviewed_match,
            {
                "id": "post_2",
                "text": "Roommate wanted",
                "keyword": "apartment",
                "link": "https://example.test/post_2",
                "at": 1200
            }
        ]);
        let batch = crate::source_history::SourceHistoryIngestBatch::from_recent_matches(
            "telegram",
            "g1",
            Some(1),
            &recent_matches,
        )
        .unwrap();
        assert!(source_history.submit_ingest(batch));
        assert!(source_history.submit_ai_review_result(
            crate::source_history::SourceHistoryAiReviewUpsert {
                candidate_key: "telegram:g1:post_1".into(),
                local_source_item_id: Some(local_source_item_id),
                source_kind: "telegram".into(),
                group_id: "g1".into(),
                profile_id: DEFAULT_AI_PROFILE_ID.into(),
                intent_hash: "intent_hash".into(),
                provider_id: "ai_provider".into(),
                model_id: "gpt-test".into(),
                prompt_version: "candidateReview.v1".into(),
                generation_key: "generation_key".into(),
                strictness: None,
                review_preset_id: None,
                status: "reviewed".into(),
                decision: Some("strong".into()),
                score: Some(91),
                confidence: Some("high".into()),
                reason: Some("Matches the rental intent.".into()),
                matched_facts: serde_json::json!([]),
                missing_info: serde_json::json!([]),
                risk_flags: serde_json::json!([]),
                vertical_fields: serde_json::json!({}),
                reviewed_at_ms: Some(1300),
                now_ms: 1400,
            }
        ));

        let result = query_report_matches_inner(
            &shared,
            &source_history,
            QueryReportMatchesInput {
                ai_filter: Some("strong".into()),
                source_kind: Some("TELEGRAM".into()),
                group_id: Some(" g1 ".into()),
                keyword: Some(" apartment ".into()),
                limit: Some(50),
                ..QueryReportMatchesInput::default()
            },
        )
        .unwrap();

        assert_eq!(result.summary.all, 2);
        assert_eq!(result.summary.reviewed, 1);
        assert_eq!(result.summary.strong, 1);
        assert_eq!(result.summary.unreviewed, 1);
        assert_eq!(result.rows.len(), 1);
        assert_eq!(result.rows[0].source_kind, "telegram");
        assert_eq!(result.rows[0].group_id, "g1");
        assert_eq!(result.rows[0].group_name.as_deref(), Some("NYC Apartments"));
        assert_eq!(
            result.rows[0].text.as_deref(),
            Some("No fee apartment near subway")
        );
        assert_eq!(
            result.rows[0].link.as_deref(),
            Some("https://example.test/post_1")
        );
        assert_eq!(result.rows[0].matched_keyword.as_deref(), Some("apartment"));
        assert_eq!(result.rows[0].ai_decision.as_deref(), Some("strong"));
        assert_eq!(result.rows[0].ai_score, Some(91));
        assert_eq!(
            result.rows[0].ai_reason.as_deref(),
            Some("Matches the rental intent.")
        );
    }

    #[test]
    fn query_report_matches_command_validates_filter_input() {
        let dir = temp_command_dir("report-query-validation");
        let shared =
            candidate_review_command_state(dir.join("config.json"), dir.join("ai-learning.json"));
        let source_history = SourceHistoryManager::start(dir.join("source-history.sqlite"));
        wait_report_source_history_ready(&source_history);

        let invalid_filter = query_report_matches_inner(
            &shared,
            &source_history,
            QueryReportMatchesInput {
                ai_filter: Some("top-shelf".into()),
                ..QueryReportMatchesInput::default()
            },
        )
        .unwrap_err();
        let invalid_source = query_report_matches_inner(
            &shared,
            &source_history,
            QueryReportMatchesInput {
                source_kind: Some("email".into()),
                ..QueryReportMatchesInput::default()
            },
        )
        .unwrap_err();
        let invalid_dates = query_report_matches_inner(
            &shared,
            &source_history,
            QueryReportMatchesInput {
                from_ms: Some(20),
                to_ms: Some(10),
                ..QueryReportMatchesInput::default()
            },
        )
        .unwrap_err();

        assert_eq!(invalid_filter, "Report AI filter is invalid.");
        assert_eq!(invalid_source, "Report source kind is invalid.");
        assert_eq!(invalid_dates, "Report date range is invalid.");
    }

    #[test]
    fn filter_draft_learning_event_requires_matching_local_context() {
        let mut config = Config::default();
        config.active_ai_profile_id = PROFILE_A_ID.into();
        config.ai_local_profiles.push(profile(
            PROFILE_A_ID,
            "Learning",
            AiLocalProfileKind::Custom,
        ));
        config.groups.push(Group {
            id: "g1".into(),
            name: "Group".into(),
            url: "https://web.telegram.org/k/#@group".into(),
            source: Some(GroupSource::Telegram),
            browser: None,
            created_at: 1,
        });
        let result = command_apply_result();
        let context = command_learning_context("draft_1", PROFILE_A_ID);

        assert!(filter_draft_applied_learning_event(
            &config,
            &result,
            None,
            Some(&context),
            "high"
        )
        .is_none());
        assert!(filter_draft_applied_learning_event(
            &config,
            &result,
            Some("draft_1"),
            None,
            "high"
        )
        .is_none());
        assert!(filter_draft_applied_learning_event(
            &config,
            &result,
            Some("other_draft"),
            Some(&context),
            "high"
        )
        .is_none());
        let wrong_profile_context = command_learning_context("draft_1", PROFILE_C_ID);
        assert!(filter_draft_applied_learning_event(
            &config,
            &result,
            Some("draft_1"),
            Some(&wrong_profile_context),
            "high"
        )
        .is_none());
        let mut inactive_profile_config = config.clone();
        inactive_profile_config.active_ai_profile_id = DEFAULT_AI_PROFILE_ID.into();
        assert!(filter_draft_applied_learning_event(
            &inactive_profile_config,
            &result,
            Some("draft_1"),
            Some(&context),
            "high"
        )
        .is_none());
        let mut missing_profile_config = config.clone();
        missing_profile_config
            .ai_local_profiles
            .retain(|profile| profile.id != PROFILE_A_ID);
        assert!(filter_draft_applied_learning_event(
            &missing_profile_config,
            &result,
            Some("draft_1"),
            Some(&context),
            "high"
        )
        .is_none());

        let event = filter_draft_applied_learning_event(
            &config,
            &result,
            Some("draft_1"),
            Some(&context),
            "high",
        )
        .expect("matching context creates learning event candidate");
        assert_eq!(event.profile_id, PROFILE_A_ID);
        assert_eq!(event.draft_intent_text, "Original draft goal");
        assert_eq!(event.selected_group_ids, vec!["g1"]);
        assert_eq!(event.selected_sources.len(), 1);
        assert_eq!(event.selected_sources[0].group_id, "g1");
        assert_eq!(
            event.selected_sources[0].source_kind,
            AiLearningSourceKind::Telegram
        );
        assert_eq!(event.applied_filter.price_max, "80");
    }

    #[test]
    fn apply_ai_search_draft_inner_matching_context_records_learning_event() {
        let dir = temp_command_dir("apply-learning-record");
        let config_path = dir.join("config.json");
        let learning_path = dir.join("ai-learning.json");
        let shared = command_apply_test_state(config_path, learning_path.clone(), true);

        let result = apply_ai_search_draft_inner(&shared, command_apply_input(true))
            .expect("apply succeeds");

        assert!(result.success);
        let state = shared.0.lock().unwrap();
        assert_eq!(
            state.config.ai_desired_profiles["g1"].price_max,
            "80".to_string()
        );
        drop(state);
        let raw: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&learning_path).unwrap()).unwrap();
        let events = raw["events"].as_array().unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["eventType"].as_str(), Some("filterDraftApplied"));
        assert_eq!(events[0]["profileId"].as_str(), Some(PROFILE_A_ID));
        assert!(events[0].get("intentText").is_none());
        assert_eq!(events[0]["appliedFilter"]["priceMax"].as_u64(), Some(80));
    }

    #[test]
    fn apply_ai_search_draft_inner_duplicate_context_records_one_learning_event() {
        let dir = temp_command_dir("apply-learning-dedupe");
        let config_path = dir.join("config.json");
        let learning_path = dir.join("ai-learning.json");
        let shared = command_apply_test_state(config_path, learning_path.clone(), true);

        let first = apply_ai_search_draft_inner(&shared, command_apply_input(true))
            .expect("first apply succeeds");
        let second = apply_ai_search_draft_inner(&shared, command_apply_input(true))
            .expect("duplicate apply succeeds");
        assert!(first.success);
        assert!(second.success);

        let raw: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&learning_path).unwrap()).unwrap();
        let events = raw["events"].as_array().unwrap();
        assert_eq!(events.len(), 1);
        let first_event_id = events[0]["id"].as_str().unwrap().to_string();

        let mut new_draft = command_apply_input(true);
        new_draft.draft.id = "draft_2".into();
        new_draft.draft_instance_id = Some("draft_2".into());
        new_draft.learning_context = Some(command_learning_context("draft_2", PROFILE_A_ID));
        let third =
            apply_ai_search_draft_inner(&shared, new_draft).expect("new draft apply succeeds");
        assert!(third.success);

        let raw: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&learning_path).unwrap()).unwrap();
        let events = raw["events"].as_array().unwrap();
        assert_eq!(events.len(), 2);
        assert_ne!(events[1]["id"].as_str(), Some(first_event_id.as_str()));
    }

    #[test]
    fn apply_ai_search_draft_inner_missing_context_or_learning_disabled_records_no_event() {
        let no_context_dir = temp_command_dir("apply-learning-no-context");
        let no_context_learning = no_context_dir.join("ai-learning.json");
        let no_context_shared = command_apply_test_state(
            no_context_dir.join("config.json"),
            no_context_learning.clone(),
            true,
        );
        let result = apply_ai_search_draft_inner(&no_context_shared, command_apply_input(false))
            .expect("apply succeeds without learning context");
        assert!(result.success);
        assert!(!no_context_learning.exists());

        let inactive_dir = temp_command_dir("apply-learning-inactive-profile");
        let inactive_learning = inactive_dir.join("ai-learning.json");
        let inactive_shared = command_apply_test_state(
            inactive_dir.join("config.json"),
            inactive_learning.clone(),
            true,
        );
        {
            let mut state = inactive_shared.0.lock().unwrap();
            state.config.active_ai_profile_id = DEFAULT_AI_PROFILE_ID.into();
        }
        let result = apply_ai_search_draft_inner(&inactive_shared, command_apply_input(true))
            .expect("apply succeeds when draft profile is no longer active");
        assert!(result.success);
        assert!(!inactive_learning.exists());

        let missing_dir = temp_command_dir("apply-learning-missing-profile");
        let missing_learning = missing_dir.join("ai-learning.json");
        let missing_shared = command_apply_test_state(
            missing_dir.join("config.json"),
            missing_learning.clone(),
            true,
        );
        {
            let mut state = missing_shared.0.lock().unwrap();
            state
                .config
                .ai_local_profiles
                .retain(|profile| profile.id != PROFILE_A_ID);
        }
        let result = apply_ai_search_draft_inner(&missing_shared, command_apply_input(true))
            .expect("apply succeeds when draft profile was deleted");
        assert!(result.success);
        assert!(!missing_learning.exists());

        let disabled_dir = temp_command_dir("apply-learning-disabled");
        let disabled_learning = disabled_dir.join("ai-learning.json");
        let disabled_shared = command_apply_test_state(
            disabled_dir.join("config.json"),
            disabled_learning.clone(),
            false,
        );
        let result = apply_ai_search_draft_inner(&disabled_shared, command_apply_input(true))
            .expect("apply succeeds with learning disabled");
        assert!(result.success);
        assert!(!disabled_learning.exists());
    }

    #[test]
    fn apply_ai_search_draft_inner_validation_or_persist_failure_records_no_event() {
        let validation_dir = temp_command_dir("apply-learning-validation-fail");
        let validation_learning = validation_dir.join("ai-learning.json");
        let validation_shared = command_apply_test_state(
            validation_dir.join("config.json"),
            validation_learning.clone(),
            true,
        );
        let mut invalid = command_apply_input(true);
        invalid.draft.group_ids = vec!["missing".into()];
        let result = apply_ai_search_draft_inner(&validation_shared, invalid)
            .expect("validation rejection returns apply result");
        assert!(!result.success);
        assert!(!validation_learning.exists());

        let persist_dir = temp_command_dir("apply-learning-persist-fail");
        let persist_config_path = persist_dir.join("config-as-directory");
        fs::create_dir_all(&persist_config_path).unwrap();
        let persist_learning = persist_dir.join("ai-learning.json");
        let persist_shared =
            command_apply_test_state(persist_config_path, persist_learning.clone(), true);
        let result = apply_ai_search_draft_inner(&persist_shared, command_apply_input(true));
        assert!(result.is_err());
        assert!(!persist_learning.exists());
    }

    #[test]
    fn apply_ai_search_draft_inner_learning_write_failure_keeps_apply_successful() {
        let dir = temp_command_dir("apply-learning-write-fail");
        let config_path = dir.join("config.json");
        let learning_path = dir.join("ai-learning-as-directory");
        fs::create_dir_all(&learning_path).unwrap();
        let shared = command_apply_test_state(config_path, learning_path, true);

        let result = apply_ai_search_draft_inner(&shared, command_apply_input(true))
            .expect("apply succeeds");

        assert!(result.success);
        let state = shared.0.lock().unwrap();
        assert_eq!(
            state.config.ai_desired_profiles["g1"].keywords,
            vec!["kettlebell"]
        );
    }

    #[test]
    fn delete_ai_local_profile_purges_only_matching_learning_events() {
        let dir = temp_command_dir("profile-delete-purge");
        let config_path = dir.join("config.json");
        let learning_path = dir.join("ai-learning.json");
        let shared = profile_delete_test_state(config_path.clone(), learning_path.clone());
        let learning_lock = {
            let state = shared.0.lock().unwrap();
            state.learning_lock.clone()
        };
        ai_learning::record_filter_draft_applied_event(
            true,
            &learning_path,
            &learning_lock,
            command_filter_event(PROFILE_A_ID),
        )
        .unwrap();
        ai_learning::record_filter_draft_applied_event(
            true,
            &learning_path,
            &learning_lock,
            command_filter_event(PROFILE_B_ID),
        )
        .unwrap();
        {
            let mut state = shared.0.lock().unwrap();
            state.config.ai_apply_history = vec![
                command_apply_history_record(Some(PROFILE_A_ID), "deleted profile draft goal"),
                command_apply_history_record(None, "legacy unscoped draft goal"),
                command_apply_history_record(Some(PROFILE_B_ID), "kept profile draft goal"),
            ];
        }

        let profile_state =
            delete_ai_local_profile_inner(&shared, PROFILE_A_ID).expect("profile deleted");

        assert_eq!(profile_state.active_profile_id, DEFAULT_AI_PROFILE_ID);
        assert!(!profile_state
            .profiles
            .iter()
            .any(|profile| profile.id == PROFILE_A_ID));
        assert!(profile_state
            .profiles
            .iter()
            .any(|profile| profile.id == PROFILE_B_ID));
        let raw: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&learning_path).unwrap()).unwrap();
        let events = raw["events"].as_array().unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["profileId"].as_str(), Some(PROFILE_B_ID));
        let saved: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&config_path).unwrap()).unwrap();
        assert_eq!(
            saved["activeAiProfileId"].as_str(),
            Some(DEFAULT_AI_PROFILE_ID)
        );
        let history = saved["aiApplyHistory"]
            .as_array()
            .expect("history serializes");
        assert_eq!(history.len(), 1);
        assert_eq!(history[0]["profileId"].as_str(), Some(PROFILE_B_ID));
        let history_text = saved["aiApplyHistory"].to_string();
        assert!(!history_text.contains(PROFILE_A_ID));
        assert!(!history_text.contains("deleted profile draft goal"));
        assert!(!history_text.contains("legacy unscoped draft goal"));
        assert!(history_text.contains("kept profile draft goal"));
    }

    #[test]
    fn delete_ai_local_profile_purge_failure_prevents_metadata_delete() {
        let dir = temp_command_dir("profile-delete-purge-fail");
        let config_path = dir.join("config.json");
        let learning_path = dir.join("ai-learning.json");
        fs::create_dir_all(&learning_path).unwrap();
        let shared = profile_delete_test_state(config_path, learning_path);

        let result = delete_ai_local_profile_inner(&shared, PROFILE_A_ID);

        assert!(result.is_err());
        let state = shared.0.lock().unwrap();
        assert!(state
            .config
            .ai_local_profiles
            .iter()
            .any(|profile| profile.id == PROFILE_A_ID));
    }

    #[test]
    fn delete_ai_local_profile_corrupt_learning_prevents_metadata_delete() {
        let dir = temp_command_dir("profile-delete-corrupt-learning");
        let config_path = dir.join("config.json");
        let learning_path = dir.join("ai-learning.json");
        fs::write(&learning_path, "{not valid").unwrap();
        let shared = profile_delete_test_state(config_path, learning_path.clone());

        let result = delete_ai_local_profile_inner(&shared, PROFILE_A_ID);

        assert!(result.is_err());
        assert!(learning_path.exists());
        assert!(!learning_path
            .parent()
            .unwrap()
            .read_dir()
            .unwrap()
            .any(|entry| entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with("ai-learning.corrupt.")));
        let state = shared.0.lock().unwrap();
        assert!(state
            .config
            .ai_local_profiles
            .iter()
            .any(|profile| profile.id == PROFILE_A_ID));
        assert_eq!(state.config.active_ai_profile_id, PROFILE_A_ID);
    }

    #[test]
    fn delete_ai_local_profile_missing_or_empty_learning_continues() {
        let missing_dir = temp_command_dir("profile-delete-missing-learning");
        let missing_learning_path = missing_dir.join("ai-learning.json");
        let missing_shared =
            profile_delete_test_state(missing_dir.join("config.json"), missing_learning_path);
        let missing_state =
            delete_ai_local_profile_inner(&missing_shared, PROFILE_A_ID).expect("missing noops");
        assert!(!missing_state
            .profiles
            .iter()
            .any(|profile| profile.id == PROFILE_A_ID));
        assert_eq!(missing_state.active_profile_id, DEFAULT_AI_PROFILE_ID);

        let empty_dir = temp_command_dir("profile-delete-empty-learning");
        let empty_learning_path = empty_dir.join("ai-learning.json");
        fs::write(&empty_learning_path, "").unwrap();
        let empty_shared =
            profile_delete_test_state(empty_dir.join("config.json"), empty_learning_path);
        let empty_state =
            delete_ai_local_profile_inner(&empty_shared, PROFILE_A_ID).expect("empty noops");
        assert!(!empty_state
            .profiles
            .iter()
            .any(|profile| profile.id == PROFILE_A_ID));
        assert_eq!(empty_state.active_profile_id, DEFAULT_AI_PROFILE_ID);
    }

    #[test]
    fn delete_ai_local_profile_does_not_rollback_purge_when_config_save_fails() {
        let dir = temp_command_dir("profile-delete-save-fail");
        let config_path = dir.join("config-as-directory");
        fs::create_dir_all(&config_path).unwrap();
        let learning_path = dir.join("ai-learning.json");
        let shared = profile_delete_test_state(config_path, learning_path.clone());
        let learning_lock = {
            let state = shared.0.lock().unwrap();
            state.learning_lock.clone()
        };
        ai_learning::record_filter_draft_applied_event(
            true,
            &learning_path,
            &learning_lock,
            command_filter_event(PROFILE_A_ID),
        )
        .unwrap();

        let result = delete_ai_local_profile_inner(&shared, PROFILE_A_ID);

        assert!(result.is_err());
        let raw: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&learning_path).unwrap()).unwrap();
        assert!(raw["events"].as_array().unwrap().is_empty());
        let state = shared.0.lock().unwrap();
        assert!(!state
            .config
            .ai_local_profiles
            .iter()
            .any(|profile| profile.id == PROFILE_A_ID));
    }
}
