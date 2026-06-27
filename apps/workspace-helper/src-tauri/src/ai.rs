use crate::config::{monitor_target_for_url, now_ms, source_for_url, Config, GroupSource};
use crate::state::{
    slot_status, AppState, PreparedHelperCommand, RuntimeState, SlotStatus, SourceDetail,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

#[cfg(not(test))]
const KEYRING_SERVICE: &str = "GroupSignal Workspace Helper AI";
pub const AI_APPLY_HISTORY_MAX: usize = 50;
pub const AI_APPLY_POLICY_VERSION: &str = "ai-filter-profile-v1";
const MAX_AI_TERMS: usize = 200;
const MAX_AI_TERM_CHARS: usize = 80;
const MAX_AI_DRAFT_BYTES: usize = 12_000;
const DEFAULT_GROUP_SUGGESTIONS: usize = 8;
const MAX_GROUP_SUGGESTIONS: usize = 20;
const MAX_AI_GROUP_REASON_CHARS: usize = 220;
const MAX_AI_GROUP_WARNINGS: usize = 10;
const MAX_AI_GROUP_WARNING_CHARS: usize = 180;
const MAX_AI_GROUP_SELECTION_BYTES: usize = 12_000;
#[allow(dead_code)]
const MAX_AI_REVIEW_CANDIDATE_TEXT_CHARS: usize = 12_000;
#[allow(dead_code)]
const MAX_AI_REVIEW_LINK_CHARS: usize = 2048;
#[allow(dead_code)]
const MAX_AI_REVIEW_REASON_CHARS: usize = 500;
#[allow(dead_code)]
const MAX_AI_REVIEW_FACTS: usize = 12;
#[allow(dead_code)]
const MAX_AI_REVIEW_FACT_FIELD_CHARS: usize = 80;
#[allow(dead_code)]
const MAX_AI_REVIEW_FACT_VALUE_CHARS: usize = 160;
#[allow(dead_code)]
const MAX_AI_REVIEW_FACT_EVIDENCE_CHARS: usize = 240;
#[allow(dead_code)]
const MAX_AI_REVIEW_LIST_ITEMS: usize = 12;
#[allow(dead_code)]
const MAX_AI_REVIEW_LIST_ITEM_CHARS: usize = 180;
#[allow(dead_code)]
const MAX_AI_REVIEW_RENTAL_FIELD_CHARS: usize = 120;
const PROVIDER_REQUEST_TIMEOUT_SECS: u64 = 120;
const PROVIDER_MAX_OUTPUT_TOKENS: u32 = 1200;
const PROVIDER_TEST_MAX_OUTPUT_TOKENS: u32 = 64;
pub const OPENROUTER_BASE_URL: &str = "https://openrouter.ai/api/v1";
#[allow(dead_code)]
pub const CANDIDATE_REVIEW_PROMPT_VERSION: &str = "candidateReview.v1.1";

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AiProviderKind {
    OpenAi,
    Anthropic,
    OpenRouter,
    OpenAiCompatible,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderConfig {
    pub id: String,
    pub kind: AiProviderKind,
    pub label: String,
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub is_default: bool,
    #[serde(default)]
    pub has_secret: bool,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SaveAiProviderInput {
    #[serde(default)]
    pub id: Option<String>,
    pub kind: AiProviderKind,
    pub label: String,
    pub model: String,
    #[serde(default)]
    pub base_url: Option<String>,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub is_default: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderHealth {
    pub provider_id: String,
    pub ok: bool,
    pub latency_ms: u64,
    pub selected_model: String,
    pub structured_output: bool,
    pub error: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiFilterProfile {
    #[serde(default)]
    pub keywords: Vec<String>,
    #[serde(default)]
    pub negative_keywords: Vec<String>,
    #[serde(default = "default_match_mode")]
    pub match_mode: String,
    #[serde(default)]
    pub price_min: String,
    #[serde(default)]
    pub price_max: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lookback_ms: Option<u64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AiSearchDraft {
    pub id: String,
    pub provider_id: String,
    pub goal: String,
    pub title: String,
    #[serde(default)]
    pub group_ids: Vec<String>,
    pub filter_profile: AiFilterProfile,
    pub confidence: String,
    pub explanation: String,
    #[serde(default)]
    pub warnings: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recipe_ref: Option<crate::ai_control::AiRecipeRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_metadata: Option<crate::ai_control::AiRunModelMetadata>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AiGroupSuggestion {
    pub group_id: String,
    pub score: u8,
    pub relevance: String,
    pub reason: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AiGroupSelectionDraft {
    pub id: String,
    pub provider_id: String,
    pub goal: String,
    #[serde(default)]
    pub suggestions: Vec<AiGroupSuggestion>,
    #[serde(default)]
    pub warnings: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recipe_ref: Option<crate::ai_control::AiRecipeRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_metadata: Option<crate::ai_control::AiRunModelMetadata>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CandidateReviewPromptInput {
    pub candidate_alias: String,
    pub intent_text: String,
    pub candidate_text: String,
    pub matched_keyword: Option<String>,
    pub source_kind: Option<String>,
    pub card_label: Option<String>,
    pub link: Option<String>,
    pub include_link: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CandidateReviewRequest {
    pub provider: AiProviderConfig,
    pub candidate_alias: String,
    pub intent_text: String,
    pub candidate_text: String,
    pub matched_keyword: Option<String>,
    pub source_kind: Option<String>,
    pub card_label: Option<String>,
    pub link: Option<String>,
    pub include_link: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiCandidateReviewFact {
    pub field: String,
    pub value: String,
    pub evidence: String,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiCandidateReviewResult {
    pub id: String,
    pub decision: String,
    pub score: u8,
    pub confidence: String,
    pub reason: String,
    #[serde(default)]
    pub matched_facts: Vec<AiCandidateReviewFact>,
    #[serde(default)]
    pub missing_info: Vec<String>,
    #[serde(default)]
    pub risk_flags: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub housing_arrangement: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rent_or_price: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deposit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agency_fee: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub utilities: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cost_risk: Option<String>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AssistantCandidateReviewPayload {
    id: String,
    decision: String,
    score: i64,
    confidence: String,
    reason: String,
    matched_facts: Vec<AssistantCandidateReviewFactPayload>,
    missing_info: Vec<String>,
    risk_flags: Vec<String>,
    #[serde(default)]
    housing_arrangement: Option<String>,
    #[serde(default)]
    rent_or_price: Option<String>,
    #[serde(default)]
    deposit: Option<String>,
    #[serde(default)]
    agency_fee: Option<String>,
    #[serde(default)]
    utilities: Option<String>,
    #[serde(default)]
    cost_risk: Option<String>,
}

#[allow(dead_code)]
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AssistantCandidateReviewFactPayload {
    field: String,
    value: String,
    evidence: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SuggestAiGroupsInput {
    #[serde(default)]
    pub provider_id: Option<String>,
    pub goal: String,
    #[serde(default)]
    pub max_suggestions: Option<usize>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AssistantGroupSelectionPayload {
    #[serde(default)]
    suggestions: Vec<AssistantGroupSuggestionPayload>,
    #[serde(default)]
    warnings: Vec<String>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AssistantGroupSuggestionPayload {
    group_id: String,
    score: i64,
    relevance: String,
    reason: String,
}

pub(crate) struct PreparedAiGroupSelectionRequest {
    provider: AiProviderConfig,
    goal: String,
    max_suggestions: usize,
    prompt: String,
    sources: Vec<Value>,
    alias_to_group_id: HashMap<String, String>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AssistantSearchDraftPayload {
    title: String,
    keywords: Vec<String>,
    excluded_words: Vec<String>,
    match_mode: String,
    #[serde(default)]
    min_price: Option<u64>,
    #[serde(default)]
    max_price: Option<u64>,
    #[serde(default)]
    lookback_ms: Option<u64>,
    #[serde(default)]
    notes: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftAiSearchInput {
    #[serde(default)]
    pub provider_id: Option<String>,
    #[serde(default)]
    pub group_ids: Vec<String>,
    pub goal: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyAiSearchDraftInput {
    pub draft: AiSearchDraft,
    #[serde(default)]
    pub draft_instance_id: Option<String>,
    #[serde(default)]
    pub learning_context: Option<AiApplyLearningContext>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AiApplyLearningContext {
    pub draft_id: String,
    pub draft_profile_id: String,
    pub draft_intent_text: String,
    pub original_filter_profile: AiFilterProfile,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiApplyResult {
    pub success: bool,
    pub mode: String,
    pub validated_groups: usize,
    pub saved_groups: usize,
    pub queued_commands: usize,
    pub pending_delivery_groups: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rejected_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub audit_record_id: Option<String>,
    #[serde(skip)]
    pub applied_filter_profile: Option<AiFilterProfile>,
    #[serde(skip)]
    pub applied_group_ids: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiApplyAuditResult {
    pub success: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rejected_reason: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AiApplyHistoryRecord {
    pub schema_version: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub policy_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_id: Option<String>,
    pub id: String,
    pub timestamp: String,
    pub mode: String,
    pub provider_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft_goal: Option<String>,
    pub selected_group_ids: Vec<String>,
    pub previous_profile_known: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_profiles: Option<HashMap<String, Value>>,
    pub next_profile: Value,
    pub queued_command_ids: Vec<String>,
    pub pending_delivery_group_ids: Vec<String>,
    pub result: AiApplyAuditResult,
}

fn default_true() -> bool {
    true
}

fn default_match_mode() -> String {
    "any".into()
}

fn normalize_label(value: &str) -> Result<String, String> {
    let label = value.trim();
    if label.is_empty() {
        return Err("Provider label is required.".into());
    }
    if label.chars().count() > 80 {
        return Err("Provider label is too long.".into());
    }
    Ok(label.to_string())
}

fn normalize_model(value: &str) -> Result<String, String> {
    let model = value.trim();
    if model.is_empty() {
        return Err("Model is required.".into());
    }
    if model.chars().count() > 120 {
        return Err("Model name is too long.".into());
    }
    Ok(model.to_string())
}

fn normalize_base_url(
    kind: AiProviderKind,
    value: Option<String>,
) -> Result<Option<String>, String> {
    if kind != AiProviderKind::OpenAiCompatible {
        return Ok(None);
    }
    let value = value.unwrap_or_default();
    let trimmed = value.trim().trim_end_matches('/').to_string();
    if trimmed.is_empty() {
        return Err("Base URL is required for a custom provider.".into());
    }
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("Base URL must start with http:// or https://.".into());
    }
    Ok(Some(trimmed))
}

pub fn build_provider_config(
    existing: Option<&AiProviderConfig>,
    input: SaveAiProviderInput,
    has_secret: bool,
) -> Result<AiProviderConfig, String> {
    let now = now_ms();
    let id = existing
        .map(|provider| provider.id.clone())
        .or_else(|| input.id.clone())
        .filter(|id| valid_provider_id(id))
        .unwrap_or_else(|| format!("ai_{}", uuid::Uuid::new_v4().simple()));

    Ok(AiProviderConfig {
        id,
        kind: input.kind,
        label: normalize_label(&input.label)?,
        model: normalize_model(&input.model)?,
        base_url: normalize_base_url(input.kind, input.base_url)?,
        enabled: input.enabled,
        is_default: input.is_default,
        has_secret,
        created_at: existing.map_or(now, |provider| provider.created_at),
        updated_at: now,
    })
}

pub fn provider_credential_route_changed(
    existing: Option<&AiProviderConfig>,
    next: &AiProviderConfig,
) -> bool {
    let Some(existing) = existing else {
        return false;
    };
    if existing.kind != next.kind {
        return true;
    }
    matches!(next.kind, AiProviderKind::OpenAiCompatible)
        && existing.base_url.as_deref() != next.base_url.as_deref()
}

pub fn provider_kind_requires_secret(kind: AiProviderKind) -> bool {
    matches!(
        kind,
        AiProviderKind::OpenAi | AiProviderKind::Anthropic | AiProviderKind::OpenRouter
    )
}

pub fn refresh_provider_secret_flags(config: &mut Config) {
    for provider in &mut config.ai_providers {
        provider.has_secret = load_provider_secret(&provider.id).is_some();
    }
}

pub fn valid_provider_id(id: &str) -> bool {
    let id = id.trim();
    !id.is_empty()
        && id.len() <= 80
        && id
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-'))
}

#[cfg(not(test))]
fn keyring_entry(provider_id: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, provider_id)
        .map_err(|e| format!("Secure key storage is unavailable: {e}"))
}

#[cfg(not(test))]
pub fn store_provider_secret(provider_id: &str, secret: &str) -> Result<bool, String> {
    let secret = secret.trim();
    if secret.is_empty() {
        return Ok(load_provider_secret(provider_id).is_some());
    }
    keyring_entry(provider_id)?
        .set_password(secret)
        .map_err(|e| format!("Could not save API key securely: {e}"))?;
    if load_provider_secret(provider_id).is_none() {
        return Err("Could not verify saved API key in secure storage.".into());
    }
    Ok(true)
}

#[cfg(not(test))]
pub fn load_provider_secret(provider_id: &str) -> Option<String> {
    keyring_entry(provider_id)
        .ok()
        .and_then(|entry| entry.get_password().ok())
        .filter(|secret| !secret.trim().is_empty())
}

#[cfg(not(test))]
pub fn delete_provider_secret(provider_id: &str) {
    if let Ok(entry) = keyring_entry(provider_id) {
        let _ = entry.delete_credential();
    }
}

pub fn reconcile_provider_secret(
    provider_id: &str,
    existing_has_secret: bool,
    route_changed: bool,
    api_key: &str,
) -> Result<bool, String> {
    let api_key = api_key.trim();
    if !api_key.is_empty() {
        return store_provider_secret(provider_id, api_key);
    }
    if route_changed {
        delete_provider_secret(provider_id);
        return Ok(false);
    }
    Ok(existing_has_secret)
}

#[cfg(test)]
mod test_secret_store {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};

    static STORE: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

    pub fn set(id: &str, value: &str) {
        STORE
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .unwrap()
            .insert(id.into(), value.into());
    }

    pub fn get(id: &str) -> Option<String> {
        STORE
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .unwrap()
            .get(id)
            .cloned()
    }

    pub fn delete(id: &str) {
        STORE
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .unwrap()
            .remove(id);
    }
}

#[cfg(test)]
pub fn store_provider_secret(provider_id: &str, secret: &str) -> Result<bool, String> {
    let secret = secret.trim();
    if secret.is_empty() {
        return Ok(load_provider_secret(provider_id).is_some());
    }
    test_secret_store::set(provider_id, secret);
    Ok(true)
}

#[cfg(test)]
pub fn load_provider_secret(provider_id: &str) -> Option<String> {
    test_secret_store::get(provider_id)
}

#[cfg(test)]
pub fn delete_provider_secret(provider_id: &str) {
    test_secret_store::delete(provider_id);
}

pub fn select_provider<'a>(
    config: &'a Config,
    provider_id: Option<&str>,
) -> Result<&'a AiProviderConfig, String> {
    let provider = provider_id
        .and_then(|id| {
            config
                .ai_providers
                .iter()
                .find(|provider| provider.id == id)
        })
        .or_else(|| {
            config
                .ai_providers
                .iter()
                .find(|provider| provider.enabled && provider.is_default)
        })
        .or_else(|| config.ai_providers.iter().find(|provider| provider.enabled))
        .ok_or_else(|| "Set up an AI provider first.".to_string())?;
    if !provider.enabled {
        return Err("Selected AI provider is disabled.".into());
    }
    Ok(provider)
}

fn provider_secret(provider: &AiProviderConfig) -> Result<String, String> {
    let secret = load_provider_secret(&provider.id).unwrap_or_default();
    match provider.kind {
        kind if provider_kind_requires_secret(kind) && secret.trim().is_empty() => {
            Err("This provider needs an API key saved in secure storage.".into())
        }
        _ => Ok(secret),
    }
}

fn provider_base_url(provider: &AiProviderConfig) -> Result<String, String> {
    match provider.kind {
        AiProviderKind::OpenAi => Ok("https://api.openai.com/v1".into()),
        AiProviderKind::Anthropic => Ok("https://api.anthropic.com/v1".into()),
        AiProviderKind::OpenRouter => Ok(OPENROUTER_BASE_URL.into()),
        AiProviderKind::OpenAiCompatible => provider
            .base_url
            .clone()
            .ok_or_else(|| "Custom provider base URL is missing.".into()),
    }
}

fn post_json(url: &str, headers: &[(&str, String)], body: Value) -> Result<Value, String> {
    let model = body
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let mut req = ureq::post(url)
        .timeout(Duration::from_secs(PROVIDER_REQUEST_TIMEOUT_SECS))
        .set("Content-Type", "application/json");
    for (key, value) in headers {
        if !value.is_empty() {
            req = req.set(key, value);
        }
    }
    match req.send_json(body) {
        Ok(response) => {
            let text = response.into_string().map_err(|e| {
                if e.kind() == std::io::ErrorKind::TimedOut {
                    "Provider response timed out before completing.".to_string()
                } else {
                    format!("Provider response could not be read: {e}")
                }
            })?;
            serde_json::from_str::<Value>(&text)
                .map_err(|e| format!("Provider returned invalid JSON: {e}"))
        }
        Err(ureq::Error::Status(code, response)) => {
            let retry_after = response.header("Retry-After").map(str::to_string);
            let message = response.into_string().ok().and_then(|text| {
                serde_json::from_str::<Value>(&text).ok().and_then(|value| {
                    value
                        .pointer("/error/message")
                        .and_then(Value::as_str)
                        .or_else(|| value.get("message").and_then(Value::as_str))
                        .or_else(|| value.pointer("/error/metadata/raw").and_then(Value::as_str))
                        .map(str::to_string)
                })
            });
            if code == 429 {
                let mut detail = message
                    .filter(|message| !message.trim().is_empty())
                    .unwrap_or_else(|| "rate limited".into());
                if model.ends_with(":free") && url.contains("openrouter.ai") {
                    detail.push_str(
                        ". OpenRouter free models have low request limits and provider-side throttling; wait before retrying or use the non-free model slug.",
                    );
                }
                if let Some(retry_after) = retry_after.filter(|value| !value.trim().is_empty()) {
                    detail.push_str(&format!(" Retry after {retry_after}s."));
                }
                Err(format!("Provider returned HTTP 429: {detail}"))
            } else {
                match message {
                    Some(message) if !message.trim().is_empty() => {
                        Err(format!("Provider returned HTTP {code}: {message}"))
                    }
                    _ => Err(format!("Provider returned HTTP {code}")),
                }
            }
        }
        Err(ureq::Error::Transport(error)) => Err(format!("Provider connection failed: {error}")),
    }
}

fn assistant_system_prompt() -> &'static str {
    "You convert a user's marketplace monitoring goal into one strict JSON filter draft for grpsignal. \
Use only the approved Workspace source context. Do not add groups, discover sources, or mention outside sources. \
Return JSON only. No markdown. No extra fields. \
Allowed top-level fields are exactly title, keywords, excludedWords, matchMode, minPrice, maxPrice, lookbackMs, and notes. \
Do not include selectedGroups, groupIds, filters, profile, explanations outside JSON, or extra fields. \
Use short reusable keyword terms. Put words that should suppress matches in excludedWords. \
matchMode must be \"any\" or \"all\". minPrice and maxPrice must be whole numbers when present."
}

fn draft_repair_system_prompt() -> &'static str {
    "You repair one malformed grpsignal filter-draft JSON object. \
Return JSON only. No markdown. No extra fields. \
Allowed top-level fields are exactly title, keywords, excludedWords, matchMode, minPrice, maxPrice, lookbackMs, and notes. \
Do not include selectedGroups, groupIds, filters, profile, explanations outside JSON, or extra fields."
}

fn group_selection_system_prompt() -> &'static str {
    "You rank existing local Workspace sources for grpsignal. \
Use only source aliases from workspaceSources. Do not discover, add, open, close, or control sources. \
Return JSON only. No markdown. No extra fields. \
Allowed top-level fields are exactly suggestions and warnings. \
Each suggestion object may contain only groupId, score, relevance, and reason. \
Each suggestion groupId must be one of the supplied aliases. \
Warnings must appear only in the top-level warnings array, never inside suggestion objects. \
score must be 0 to 100. relevance must be \"high\", \"medium\", or \"low\". \
Do not include selectedGroups, groupIds, sources, groups, filters, explanations outside JSON, or extra fields. \
Reasons must be brief and must not include URLs, invite links, platform identifiers, or raw feed content."
}

fn group_selection_repair_system_prompt() -> &'static str {
    "You repair one malformed grpsignal group-selection JSON object. \
Return JSON only. No markdown. No extra fields. \
Allowed top-level fields are exactly suggestions and warnings. \
Each suggestion object may contain only groupId, score, relevance, and reason. \
Warnings must appear only in the top-level warnings array, never inside suggestion objects. \
Each suggestion groupId must be one of the supplied aliases. \
score must be 0 to 100. relevance must be \"high\", \"medium\", or \"low\". \
Do not include selectedGroups, groupIds, sources, groups, filters, explanations outside JSON, or extra fields."
}

pub fn candidate_review_system_prompt() -> &'static str {
    "You review one captured marketplace candidate for grpsignal. \
Use only the current candidate and review intent supplied in the prompt. \
Return JSON only. No markdown. No extra fields. \
Allowed top-level fields are exactly id, decision, score, confidence, reason, matchedFacts, missingInfo, riskFlags, housingArrangement, rentOrPrice, deposit, agencyFee, utilities, and costRisk. \
Base fields are generic. Rental fields are optional vertical fields and may be omitted or set to unknown. \
decision must be strong, maybe, weak, or reject. score must be 0 to 100. confidence must be high, medium, or low. \
Keep score broadly aligned with decision: strong usually 75-100, maybe 50-74, weak 25-49, reject 0-24. \
For rental candidates, housing arrangement outranks price fit. If the intent asks for an apartment, flat, unit, or place, assume a whole apartment/unit unless the intent explicitly allows a room, bedroom, roommate, roommate share, or shared apartment."
}

fn candidate_review_text(value: &str, max_chars: usize) -> String {
    compact_control_whitespace(value)
        .chars()
        .take(max_chars)
        .collect()
}

fn candidate_review_optional_text(value: Option<&str>, max_chars: usize) -> Option<String> {
    value
        .map(|value| candidate_review_text(value, max_chars))
        .filter(|value| !value.trim().is_empty())
}

fn candidate_review_link(value: Option<&str>) -> Option<String> {
    let value = value?.trim();
    if value.is_empty() {
        return None;
    }
    if !(value.starts_with("http://") || value.starts_with("https://")) {
        return None;
    }
    let without_fragment = value.split('#').next().unwrap_or(value);
    let without_query = without_fragment
        .split('?')
        .next()
        .unwrap_or(without_fragment);
    let capped: String = without_query
        .chars()
        .take(MAX_AI_REVIEW_LINK_CHARS)
        .collect();
    if capped.is_empty() {
        None
    } else {
        Some(capped)
    }
}

pub fn candidate_review_user_prompt(input: &CandidateReviewPromptInput) -> Result<String, String> {
    let candidate_alias = input.candidate_alias.trim();
    if candidate_alias.is_empty() {
        return Err("Candidate alias is required.".into());
    }
    let intent = candidate_review_text(&input.intent_text, 1_000);
    if intent.is_empty() {
        return Err("Candidate Review intent is required.".into());
    }
    let candidate_text =
        candidate_review_text(&input.candidate_text, MAX_AI_REVIEW_CANDIDATE_TEXT_CHARS);
    if candidate_text.is_empty() {
        return Err("Candidate text is required.".into());
    }

    let mut candidate = serde_json::Map::new();
    candidate.insert("id".into(), Value::String(candidate_alias.to_string()));
    candidate.insert("text".into(), Value::String(candidate_text));
    if let Some(keyword) =
        candidate_review_optional_text(input.matched_keyword.as_deref(), MAX_AI_TERM_CHARS)
    {
        candidate.insert("matchedKeyword".into(), Value::String(keyword));
    }
    if let Some(source_kind) = candidate_review_optional_text(input.source_kind.as_deref(), 40) {
        candidate.insert("sourceKind".into(), Value::String(source_kind));
    }
    if let Some(card_label) = input
        .card_label
        .as_deref()
        .map(|label| safe_prompt_label(label, 1))
        .filter(|label| !label.trim().is_empty())
    {
        candidate.insert("cardLabel".into(), Value::String(card_label));
    }
    if input.include_link {
        if let Some(link) = candidate_review_link(input.link.as_deref()) {
            candidate.insert("link".into(), Value::String(link));
        }
    }

    Ok(json!({
        "promptVersion": CANDIDATE_REVIEW_PROMPT_VERSION,
        "reviewIntent": intent,
        "candidate": Value::Object(candidate),
        "allowedTopLevelFields": [
            "id",
            "decision",
            "score",
            "confidence",
            "reason",
            "matchedFacts",
            "missingInfo",
            "riskFlags",
            "housingArrangement",
            "rentOrPrice",
            "deposit",
            "agencyFee",
            "utilities",
            "costRisk"
        ],
        "baseSchema": {
            "id": "must equal candidate.id exactly",
            "decision": "strong | maybe | weak | reject",
            "score": "integer 0..100",
            "confidence": "high | medium | low",
            "reason": "brief explanation",
            "matchedFacts": "array of objects { field, value, evidence }",
            "missingInfo": "array of short strings",
            "riskFlags": "array of short strings"
        },
        "optionalRentalFields": {
            "housingArrangement": "entire_apartment | room | roommate_share | sublet | lease_takeover | unclear",
            "rentOrPrice": "string or unknown",
            "deposit": "string or unknown",
            "agencyFee": "string or unknown",
            "utilities": "included | excluded | partial | unknown",
            "costRisk": "low | medium | high | unknown"
        },
        "verticalRubrics": {
            "realEstate": [
                "If reviewIntent asks for an apartment, flat, unit, or place, assume the user wants an entire apartment/unit unless the intent explicitly allows a room, bedroom, roommate, roommate share, or shared apartment.",
                "If the candidate is a room, bedroom, roommate share, shared apartment, or per-room rental, never mark decision strong unless reviewIntent explicitly allows rooms or roommates; usually mark maybe or weak.",
                "If the candidate is not a full apartment/unit, say that clearly in reason and use housingArrangement room or roommate_share when appropriate.",
                "If the candidate is a person looking for housing rather than offering housing, mark weak or reject.",
                "If price is per-room, do not treat it as whole-apartment rent."
            ]
        },
        "scoreGuidance": {
            "strong": "usually 75-100",
            "maybe": "usually 50-74",
            "weak": "usually 25-49",
            "reject": "usually 0-24"
        },
        "promptPayloadPolicy": [
            "use bounded current-candidate data that helps review",
            "do not use unrelated feed rows, history, profile memory, diagnostics, payment/license data, secrets, or raw JSON dumps",
            "do not invent facts not present in the candidate text or intent"
        ],
        "rules": [
            "review exactly one candidate",
            "return exactly one JSON object with only allowedTopLevelFields",
            "id must equal candidate.id exactly",
            "base fields are generic and required",
            "rental fields are optional vertical fields and may be omitted or unknown",
            "apply the realEstate verticalRubric when the candidate is rental or housing related",
            "keep matchedFacts structured as objects with field, value, and evidence",
            "do not include markdown, explanations outside JSON, or extra fields"
        ]
    })
    .to_string())
}

fn normalize_candidate_review_decision(value: &str) -> Option<String> {
    match value.trim().to_ascii_lowercase().as_str() {
        "strong" => Some("strong".into()),
        "maybe" => Some("maybe".into()),
        "weak" => Some("weak".into()),
        "reject" => Some("reject".into()),
        _ => None,
    }
}

fn normalize_candidate_review_confidence(value: &str) -> Option<String> {
    match value.trim().to_ascii_lowercase().as_str() {
        "high" => Some("high".into()),
        "medium" => Some("medium".into()),
        "low" => Some("low".into()),
        _ => None,
    }
}

fn normalize_candidate_review_allowed(value: Option<String>, allowed: &[&str]) -> Option<String> {
    let value = value?.trim().to_ascii_lowercase();
    if allowed.iter().any(|allowed| *allowed == value) {
        Some(value)
    } else {
        None
    }
}

fn normalize_review_string(value: String, max_chars: usize, fallback: Option<&str>) -> String {
    let value = candidate_review_text(&value, max_chars);
    if value.trim().is_empty() {
        fallback.unwrap_or_default().to_string()
    } else {
        value
    }
}

fn normalize_review_string_option(value: Option<String>, max_chars: usize) -> Option<String> {
    let value = value?;
    let normalized = normalize_review_string(value, max_chars, Some("unknown"));
    Some(normalized)
}

fn normalize_candidate_review_facts(
    facts: Vec<AssistantCandidateReviewFactPayload>,
) -> Vec<AiCandidateReviewFact> {
    facts
        .into_iter()
        .take(MAX_AI_REVIEW_FACTS)
        .filter_map(|fact| {
            let field = normalize_review_string(fact.field, MAX_AI_REVIEW_FACT_FIELD_CHARS, None);
            let value = normalize_review_string(fact.value, MAX_AI_REVIEW_FACT_VALUE_CHARS, None);
            let evidence =
                normalize_review_string(fact.evidence, MAX_AI_REVIEW_FACT_EVIDENCE_CHARS, None);
            if field.is_empty() && value.is_empty() && evidence.is_empty() {
                None
            } else {
                Some(AiCandidateReviewFact {
                    field,
                    value,
                    evidence,
                })
            }
        })
        .collect()
}

fn normalize_candidate_review_list(items: Vec<String>) -> Vec<String> {
    items
        .into_iter()
        .take(MAX_AI_REVIEW_LIST_ITEMS)
        .filter_map(|item| {
            let item = normalize_review_string(item, MAX_AI_REVIEW_LIST_ITEM_CHARS, None);
            if item.is_empty() {
                None
            } else {
                Some(item)
            }
        })
        .collect()
}

pub fn parse_candidate_review_response(
    expected_id: &str,
    text: &str,
) -> Result<AiCandidateReviewResult, String> {
    let expected_id = expected_id.trim();
    if expected_id.is_empty() {
        return Err("Candidate alias is required.".into());
    }
    let object = extract_json_object(text)?;
    let payload: AssistantCandidateReviewPayload = serde_json::from_str(object)
        .map_err(|e| format!("Candidate review shape is invalid: {e}"))?;
    if payload.id.trim() != expected_id {
        return Err("Candidate review id did not match the requested candidate.".into());
    }
    let decision = normalize_candidate_review_decision(&payload.decision)
        .ok_or_else(|| "Candidate review decision is invalid.".to_string())?;
    let confidence = normalize_candidate_review_confidence(&payload.confidence)
        .ok_or_else(|| "Candidate review confidence is invalid.".to_string())?;
    let score = u8::try_from(payload.score)
        .ok()
        .filter(|score| *score <= 100)
        .ok_or_else(|| "Candidate review score must be 0..100.".to_string())?;

    Ok(AiCandidateReviewResult {
        id: expected_id.into(),
        decision,
        score,
        confidence,
        reason: normalize_review_string(payload.reason, MAX_AI_REVIEW_REASON_CHARS, Some("")),
        matched_facts: normalize_candidate_review_facts(payload.matched_facts),
        missing_info: normalize_candidate_review_list(payload.missing_info),
        risk_flags: normalize_candidate_review_list(payload.risk_flags),
        housing_arrangement: normalize_candidate_review_allowed(
            payload.housing_arrangement,
            &[
                "entire_apartment",
                "room",
                "roommate_share",
                "sublet",
                "lease_takeover",
                "unclear",
            ],
        ),
        rent_or_price: normalize_review_string_option(
            payload.rent_or_price,
            MAX_AI_REVIEW_RENTAL_FIELD_CHARS,
        ),
        deposit: normalize_review_string_option(payload.deposit, MAX_AI_REVIEW_RENTAL_FIELD_CHARS),
        agency_fee: normalize_review_string_option(
            payload.agency_fee,
            MAX_AI_REVIEW_RENTAL_FIELD_CHARS,
        ),
        utilities: normalize_candidate_review_allowed(
            payload.utilities,
            &["included", "excluded", "partial", "unknown"],
        ),
        cost_risk: normalize_candidate_review_allowed(
            payload.cost_risk,
            &["low", "medium", "high", "unknown"],
        ),
    })
}

pub fn review_candidate_with_provider_call<F>(
    request: CandidateReviewRequest,
    mut call: F,
) -> Result<AiCandidateReviewResult, String>
where
    F: FnMut(&AiProviderConfig, &str, &str) -> Result<String, String>,
{
    let prompt = candidate_review_user_prompt(&CandidateReviewPromptInput {
        candidate_alias: request.candidate_alias.clone(),
        intent_text: request.intent_text,
        candidate_text: request.candidate_text,
        matched_keyword: request.matched_keyword,
        source_kind: request.source_kind,
        card_label: request.card_label,
        link: request.link,
        include_link: request.include_link,
    })?;
    let text = call(&request.provider, candidate_review_system_prompt(), &prompt)?;
    parse_candidate_review_response(&request.candidate_alias, &text)
}

pub fn review_candidate(
    request: CandidateReviewRequest,
) -> Result<AiCandidateReviewResult, String> {
    review_candidate_with_provider_call(request, |provider, system_prompt, prompt| {
        call_provider_with_system_prompt(provider, system_prompt, prompt)
    })
}

fn selected_group_context(config: &Config, group_ids: &[String]) -> Result<Vec<Value>, String> {
    if group_ids.is_empty() {
        return Err("Select at least one group before drafting.".into());
    }
    let mut seen = HashSet::new();
    let mut groups = Vec::new();
    for group_id in group_ids {
        let group_id = group_id.trim();
        if group_id.is_empty() {
            return Err("Selected group is invalid.".into());
        }
        if !seen.insert(group_id.to_string()) {
            return Err("Selected group appears twice.".into());
        }
        let group = config
            .group_by_id(group_id)
            .ok_or_else(|| "Selected group was not found.".to_string())?;
        let slot = config
            .slot_for_group(group_id)
            .ok_or_else(|| "Selected group is not in the workspace.".to_string())?;
        if monitor_target_for_url(&group.url).is_none() {
            return Err("Selected group has no valid monitor target.".into());
        }
        let alias = format!("source_{}", groups.len() + 1);
        groups.push(json!({
                "alias": alias,
                "slot": slot.slot,
                "standby": slot.standby,
                "source": group
                    .source
                    .clone()
                    .or_else(|| source_for_url(&group.url))
                    .map(|source| source.as_str().to_string())
                    .unwrap_or_else(|| "unknown".into()),
                "browser": config.browser_for_group(&group.id).display_name(),
        }));
    }
    Ok(groups)
}

fn draft_user_prompt(goal: &str, selected_groups: Vec<Value>) -> String {
    json!({
        "goal": goal,
        "sourceContext": selected_groups,
        "allowedOutputFields": [
            "title",
            "keywords",
            "excludedWords",
            "matchMode",
            "minPrice",
            "maxPrice",
            "lookbackMs",
            "notes"
        ],
        "fieldRules": {
            "title": "required string",
            "keywords": "required array of short strings",
            "excludedWords": "required array of short strings",
            "matchMode": "required string: any or all",
            "minPrice": "optional whole number or null",
            "maxPrice": "optional whole number or null",
            "lookbackMs": "optional whole number or null",
            "notes": "required array of concise strings"
        },
        "forbiddenOutputFields": ["selectedGroups", "groupIds", "filters", "profile"],
        "rules": [
            "draft filters only for the approved Workspace source context supplied by the user",
            "return exactly one JSON object with only the allowedOutputFields",
            "do not include selectedGroups, groupIds, filters, profile, markdown, or extra fields",
            "omit minPrice or maxPrice when the user did not ask for a price",
            "use notes only for concise setup explanations"
        ]
    })
    .to_string()
}

fn draft_repair_user_prompt(
    goal: &str,
    selected_groups: Vec<Value>,
    validation_error: &str,
) -> String {
    json!({
        "goal": goal,
        "sourceContext": selected_groups,
        "validationError": validation_error.chars().take(500).collect::<String>(),
        "allowedOutputFields": [
            "title",
            "keywords",
            "excludedWords",
            "matchMode",
            "minPrice",
            "maxPrice",
            "lookbackMs",
            "notes"
        ],
        "fieldRules": {
            "title": "required string",
            "keywords": "required array of short strings",
            "excludedWords": "required array of short strings",
            "matchMode": "required string: any or all",
            "minPrice": "optional whole number or null",
            "maxPrice": "optional whole number or null",
            "lookbackMs": "optional whole number or null",
            "notes": "required array of concise strings"
        },
        "forbiddenOutputFields": ["selectedGroups", "groupIds", "filters", "profile"],
        "rules": [
            "repair the malformed draft by returning exactly one JSON object",
            "include only the allowedOutputFields",
            "do not include selectedGroups, groupIds, filters, profile, markdown, explanations outside JSON, or extra fields",
            "do not copy any invalid wrapper object from the previous response"
        ]
    })
    .to_string()
}

fn effective_group_suggestion_limit(value: Option<usize>) -> usize {
    value
        .filter(|limit| *limit > 0)
        .unwrap_or(DEFAULT_GROUP_SUGGESTIONS)
        .min(MAX_GROUP_SUGGESTIONS)
}

fn slot_status_label(status: SlotStatus) -> &'static str {
    match status {
        SlotStatus::Standby => "standby",
        SlotStatus::NeverOpened => "never_opened",
        SlotStatus::Opened => "opened",
        SlotStatus::Active => "active",
    }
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

fn contains_forbidden_prompt_metadata(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    let forbidden = [
        "http://",
        "https://",
        "www.",
        "t.me",
        "telegram.me",
        "web.telegram.org",
        "tg://",
        "joinchat",
        "invite/",
        "/groups/",
        "groupid",
        "group_id",
        "fbid",
        "access_token",
        "activationtoken",
        "license",
        "supabase",
        "service_role",
        "anonkey",
        "sk-",
    ];
    forbidden.iter().any(|needle| lower.contains(needle))
        || has_platform_handle(value)
        || has_invite_like_plus_token(value)
        || has_long_digit_run(value, 7)
}

fn compact_control_whitespace(value: &str) -> String {
    value
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn placeholder_like_ai_text(value: &str) -> bool {
    let normalized = compact_control_whitespace(value)
        .trim_matches(|ch: char| {
            ch.is_ascii_whitespace()
                || matches!(
                    ch,
                    '"' | '\'' | '`' | '<' | '>' | '[' | ']' | '(' | ')' | '{' | '}'
                )
        })
        .to_ascii_lowercase();
    normalized.is_empty()
        || matches!(
            normalized.as_str(),
            "short reason"
                | "short warning"
                | "short note"
                | "reason"
                | "warning"
                | "note"
                | "placeholder"
                | "todo"
                | "tbd"
                | "n/a"
                | "none"
                | "null"
        )
}

fn safe_prompt_label(value: &str, index: usize) -> String {
    let trimmed = value.trim();
    if trimmed.is_empty() || contains_forbidden_prompt_metadata(trimmed) {
        return format!("Workspace source {index}");
    }
    let compact = compact_control_whitespace(trimmed);
    let label = compact.chars().take(80).collect::<String>();
    if label.is_empty() {
        format!("Workspace source {index}")
    } else {
        label
    }
}

fn sanitize_ai_text(value: &str, max_chars: usize, fallback: &str) -> String {
    let trimmed = value.trim();
    if trimmed.is_empty()
        || placeholder_like_ai_text(trimmed)
        || contains_forbidden_prompt_metadata(trimmed)
    {
        return fallback.to_string();
    }
    let compact = compact_control_whitespace(trimmed);
    let text = compact.chars().take(max_chars).collect::<String>();
    if text.is_empty() {
        fallback.to_string()
    } else {
        text
    }
}

fn push_sanitized_warning(warnings: &mut Vec<String>, value: &str) {
    if warnings.len() >= MAX_AI_GROUP_WARNINGS {
        return;
    }
    if placeholder_like_ai_text(value) {
        return;
    }
    let warning = sanitize_ai_text(
        value,
        MAX_AI_GROUP_WARNING_CHARS,
        "AI returned a warning that was hidden because it included private source details.",
    );
    if !warnings.iter().any(|existing| existing == &warning) {
        warnings.push(warning);
    }
}

fn group_selection_prompt_context(
    config: &Config,
    runtime: &RuntimeState,
) -> Result<(Vec<Value>, HashMap<String, String>), String> {
    if config.slots.is_empty() {
        return Err("Add at least one Telegram group before asking AI to suggest groups.".into());
    }
    let now = now_ms();
    let mut sources = Vec::new();
    let mut alias_to_group_id = HashMap::new();
    for (index, assign) in config.slots.iter().enumerate() {
        let Some(group) = config.group_by_id(&assign.group_id) else {
            continue;
        };
        let source = group.source.clone().or_else(|| source_for_url(&group.url));
        if source != Some(GroupSource::Telegram) {
            continue;
        }
        let alias = format!("source_{}", index + 1);
        let launch = runtime.launches.get(&assign.slot);
        let heartbeat = runtime.heartbeats.get(&assign.slot);
        let status = slot_status(assign.standby, launch, heartbeat, now);
        let source_label = source
            .as_ref()
            .map(|source| source.as_str())
            .unwrap_or("telegram");
        alias_to_group_id.insert(alias.clone(), group.id.clone());
        sources.push(json!({
            "groupId": alias,
            "name": safe_prompt_label(&group.name, index + 1),
            "source": source_label,
            "slot": assign.slot,
            "browser": config.browser_for_group(&group.id).display_name(),
            "status": slot_status_label(status),
            "standby": assign.standby,
        }));
    }
    if sources.is_empty() {
        return Err(
            "Add at least one valid Telegram group before asking AI to suggest groups.".into(),
        );
    }
    Ok((sources, alias_to_group_id))
}

fn group_selection_user_prompt(goal: &str, sources: Vec<Value>, max_suggestions: usize) -> String {
    json!({
        "goal": goal,
        "workspaceSources": sources,
        "maxSuggestions": max_suggestions,
        "allowedTopLevelFields": ["suggestions", "warnings"],
        "allowedSuggestionFields": ["groupId", "score", "relevance", "reason"],
        "allowedOutputFields": {
            "suggestions": "array of objects with groupId alias, score number, relevance high/medium/low, and brief reason",
            "warnings": "top-level array of concise warning strings"
        },
        "forbiddenOutputFields": [
            "warnings inside suggestion objects",
            "selectedGroups",
            "groupIds",
            "sources",
            "groups",
            "filters"
        ],
        "rules": [
            "rank only workspaceSources supplied in this prompt",
            "use only the groupId aliases supplied in workspaceSources",
            "put warnings only in the top-level warnings array, never inside suggestion objects",
            "do not add, discover, open, close, or control sources",
            "do not mention URLs, invite links, platform identifiers, raw feed content, auth, payment, license, or secrets",
            "do not include selectedGroups, groupIds, sources, groups, filters, markdown, explanations outside JSON, or extra fields",
            "return at most maxSuggestions suggestions"
        ]
    })
    .to_string()
}

fn group_selection_repair_user_prompt(
    goal: &str,
    sources: Vec<Value>,
    max_suggestions: usize,
    validation_error: &str,
) -> String {
    json!({
        "goal": goal,
        "workspaceSources": sources,
        "maxSuggestions": max_suggestions,
        "validationError": validation_error.chars().take(500).collect::<String>(),
        "allowedTopLevelFields": ["suggestions", "warnings"],
        "allowedSuggestionFields": ["groupId", "score", "relevance", "reason"],
        "suggestionFieldRules": {
            "groupId": "required string: one supplied workspaceSources alias",
            "score": "required number from 0 through 100",
            "relevance": "required string: high, medium, or low",
            "reason": "required brief string without private source details"
        },
        "warningFieldRules": {
            "warnings": "optional top-level array of concise strings only"
        },
        "forbiddenOutputFields": [
            "warnings inside suggestion objects",
            "selectedGroups",
            "groupIds",
            "sources",
            "groups",
            "filters"
        ],
        "rules": [
            "repair the malformed group-selection response by returning exactly one JSON object",
            "include only the allowedTopLevelFields",
            "include only the allowedSuggestionFields inside each suggestion object",
            "put warnings only in the top-level warnings array, never inside suggestion objects",
            "do not include selectedGroups, groupIds, sources, groups, filters, markdown, explanations outside JSON, or extra fields",
            "do not copy any invalid wrapper object from the previous response"
        ]
    })
    .to_string()
}

pub(crate) fn prepare_group_selection_request(
    config: &Config,
    runtime: &RuntimeState,
    provider_id: Option<&str>,
    goal: &str,
    max_suggestions: Option<usize>,
) -> Result<PreparedAiGroupSelectionRequest, String> {
    let goal = goal.trim();
    if goal.len() < 4 {
        return Err("Describe what you want to find.".into());
    }
    if goal.len() > 1_000 {
        return Err("Search request is too long.".into());
    }
    let max_suggestions = effective_group_suggestion_limit(max_suggestions);
    let (sources, alias_to_group_id) = group_selection_prompt_context(config, runtime)?;
    let provider = select_provider(config, provider_id)?.clone();
    let prompt = group_selection_user_prompt(goal, sources.clone(), max_suggestions);
    Ok(PreparedAiGroupSelectionRequest {
        provider,
        goal: goal.to_string(),
        max_suggestions,
        prompt,
        sources,
        alias_to_group_id,
    })
}

fn normalized_relevance(value: &str) -> Option<String> {
    let relevance = value.trim().to_ascii_lowercase();
    if matches!(relevance.as_str(), "high" | "medium" | "low") {
        Some(relevance)
    } else {
        None
    }
}

fn provider_group_selection_from_value(
    provider: &AiProviderConfig,
    goal: &str,
    max_suggestions: usize,
    alias_to_group_id: &HashMap<String, String>,
    value: Value,
) -> Result<AiGroupSelectionDraft, String> {
    let encoded = serde_json::to_string(&value).map_err(|e| e.to_string())?;
    if encoded.len() > MAX_AI_GROUP_SELECTION_BYTES {
        return Err("AI group suggestions are too large.".into());
    }
    let payload: AssistantGroupSelectionPayload = serde_json::from_value(value)
        .map_err(|e| format!("Provider group suggestion shape is invalid: {e}"))?;
    let mut suggestions = Vec::new();
    let mut warnings = Vec::new();
    let mut seen_aliases = HashSet::new();
    let mut seen_group_ids = HashSet::new();
    let mut ignored = 0usize;

    for item in payload.suggestions {
        if suggestions.len() >= max_suggestions {
            break;
        }
        let alias = item.group_id.trim();
        let Some(group_id) = alias_to_group_id.get(alias) else {
            ignored += 1;
            continue;
        };
        let Some(relevance) = normalized_relevance(&item.relevance) else {
            ignored += 1;
            continue;
        };
        if seen_aliases.contains(alias) {
            ignored += 1;
            continue;
        }
        if seen_group_ids.contains(group_id) {
            ignored += 1;
            continue;
        }
        let score = item.score.clamp(0, 100) as u8;
        let reason = sanitize_ai_text(
            &item.reason,
            MAX_AI_GROUP_REASON_CHARS,
            "AI suggested this source for the intent.",
        );
        seen_aliases.insert(alias.to_string());
        seen_group_ids.insert(group_id.clone());
        suggestions.push(AiGroupSuggestion {
            group_id: group_id.clone(),
            score,
            relevance,
            reason,
        });
    }

    for warning in payload.warnings.iter().take(10) {
        push_sanitized_warning(&mut warnings, warning);
    }
    if ignored > 0 {
        if warnings.len() >= MAX_AI_GROUP_WARNINGS {
            warnings.pop();
        }
        push_sanitized_warning(
            &mut warnings,
            "Some AI suggestions were ignored because they did not match existing Workspace sources.",
        );
    }
    if suggestions.is_empty() {
        if warnings.len() >= MAX_AI_GROUP_WARNINGS {
            warnings.pop();
        }
        push_sanitized_warning(
            &mut warnings,
            "AI did not return any valid existing Workspace sources.",
        );
    }

    Ok(AiGroupSelectionDraft {
        id: format!("group_selection_{}", uuid::Uuid::new_v4().simple()),
        provider_id: provider.id.clone(),
        goal: goal.to_string(),
        suggestions,
        warnings,
        recipe_ref: Some(crate::ai_control::builtin_group_selection_recipe_ref()),
        model_metadata: Some(crate::ai_control::model_metadata_from_provider(provider)),
    })
}

fn provider_group_selection_from_text(
    provider: &AiProviderConfig,
    goal: &str,
    max_suggestions: usize,
    alias_to_group_id: &HashMap<String, String>,
    text: &str,
) -> Result<AiGroupSelectionDraft, String> {
    let object = extract_json_object(text)?;
    let value: Value = serde_json::from_str(object)
        .map_err(|e| format!("Provider returned invalid group suggestion JSON: {e}"))?;
    provider_group_selection_from_value(provider, goal, max_suggestions, alias_to_group_id, value)
}

fn suggest_groups_with_provider_call<F>(
    request: PreparedAiGroupSelectionRequest,
    mut call: F,
) -> Result<AiGroupSelectionDraft, String>
where
    F: FnMut(&AiProviderConfig, &str, &str) -> Result<String, String>,
{
    let PreparedAiGroupSelectionRequest {
        provider,
        goal,
        max_suggestions,
        prompt,
        sources,
        alias_to_group_id,
    } = request;
    let text = call(&provider, group_selection_system_prompt(), &prompt)?;
    match provider_group_selection_from_text(
        &provider,
        &goal,
        max_suggestions,
        &alias_to_group_id,
        &text,
    ) {
        Ok(draft) => Ok(draft),
        Err(first_error) => {
            let repair_prompt =
                group_selection_repair_user_prompt(&goal, sources, max_suggestions, &first_error);
            let repaired = call(
                &provider,
                group_selection_repair_system_prompt(),
                &repair_prompt,
            )
            .map_err(|error| format!("AI group suggestion repair failed: {error}"))?;
            provider_group_selection_from_text(
                &provider,
                &goal,
                max_suggestions,
                &alias_to_group_id,
                &repaired,
            )
            .map_err(|repair_error| {
                format!(
                    "AI group suggestions were invalid after one repair attempt: {repair_error}"
                )
            })
        }
    }
}

pub(crate) fn suggest_groups_with_request(
    request: PreparedAiGroupSelectionRequest,
) -> Result<AiGroupSelectionDraft, String> {
    suggest_groups_with_provider_call(request, |provider, system_prompt, prompt| {
        call_provider_with_system_prompt(provider, system_prompt, prompt)
    })
}

fn parse_openai_compatible_text(value: &Value) -> Result<String, String> {
    value
        .pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .or_else(|| value.get("output_text").and_then(Value::as_str))
        .map(str::to_string)
        .ok_or_else(|| "Provider response did not include message content.".into())
}

fn parse_anthropic_text(value: &Value) -> Result<String, String> {
    value
        .get("content")
        .and_then(Value::as_array)
        .and_then(|items| {
            items
                .iter()
                .find(|item| item.get("type").and_then(Value::as_str) == Some("text"))
                .and_then(|item| item.get("text").and_then(Value::as_str))
        })
        .map(str::to_string)
        .ok_or_else(|| "Provider response did not include text content.".into())
}

fn call_openai_compatible(
    provider: &AiProviderConfig,
    secret: &str,
    system_prompt: &str,
    prompt: &str,
    json_mode: bool,
    max_tokens: u32,
) -> Result<String, String> {
    let url = format!("{}/chat/completions", provider_base_url(provider)?);
    let mut body = json!({
        "model": provider.model,
        "max_tokens": max_tokens,
        "temperature": 0.1,
        "messages": [
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": prompt }
        ]
    });
    if json_mode {
        body["response_format"] = json!({ "type": "json_object" });
    }
    let mut headers = Vec::new();
    if !secret.trim().is_empty() {
        headers.push(("Authorization", format!("Bearer {secret}")));
    }
    if provider.kind == AiProviderKind::OpenRouter {
        headers.push(("HTTP-Referer", "https://groupsignal.local".into()));
        headers.push(("X-OpenRouter-Title", "grpsignal Workspace Helper".into()));
    }
    post_json(&url, &headers, body).and_then(|value| parse_openai_compatible_text(&value))
}

fn call_anthropic(
    provider: &AiProviderConfig,
    secret: &str,
    system_prompt: &str,
    prompt: &str,
    max_tokens: u32,
) -> Result<String, String> {
    let url = format!("{}/messages", provider_base_url(provider)?);
    let headers = vec![
        ("x-api-key", secret.to_string()),
        ("anthropic-version", "2023-06-01".into()),
    ];
    let body = json!({
        "model": provider.model,
        "max_tokens": max_tokens,
        "temperature": 0.1,
        "system": system_prompt,
        "messages": [{ "role": "user", "content": prompt }]
    });
    post_json(&url, &headers, body).and_then(|value| parse_anthropic_text(&value))
}

fn should_retry_without_json_mode(error: &str) -> bool {
    error.contains("HTTP 400") || error.contains("HTTP 422")
}

fn call_provider_with_system_prompt_and_max_tokens(
    provider: &AiProviderConfig,
    system_prompt: &str,
    prompt: &str,
    max_tokens: u32,
) -> Result<String, String> {
    let secret = provider_secret(provider)?;
    match provider.kind {
        AiProviderKind::OpenAi => {
            call_openai_compatible(provider, &secret, system_prompt, prompt, true, max_tokens)
        }
        AiProviderKind::OpenRouter | AiProviderKind::OpenAiCompatible => {
            call_openai_compatible(provider, &secret, system_prompt, prompt, true, max_tokens)
                .or_else(|error| {
                    if should_retry_without_json_mode(&error) {
                        call_openai_compatible(
                            provider,
                            &secret,
                            system_prompt,
                            prompt,
                            false,
                            max_tokens,
                        )
                    } else {
                        Err(error)
                    }
                })
        }
        AiProviderKind::Anthropic => {
            call_anthropic(provider, &secret, system_prompt, prompt, max_tokens)
        }
    }
}

fn call_provider_with_system_prompt(
    provider: &AiProviderConfig,
    system_prompt: &str,
    prompt: &str,
) -> Result<String, String> {
    call_provider_with_system_prompt_and_max_tokens(
        provider,
        system_prompt,
        prompt,
        PROVIDER_MAX_OUTPUT_TOKENS,
    )
}

pub fn test_provider(provider: &AiProviderConfig) -> AiProviderHealth {
    let start = Instant::now();
    let prompt = r#"Return exactly this JSON object: {"ok":true}"#;
    let result = call_provider_with_system_prompt_and_max_tokens(
        provider,
        "Return only the requested JSON. No markdown. No explanation.",
        prompt,
        PROVIDER_TEST_MAX_OUTPUT_TOKENS,
    );
    AiProviderHealth {
        provider_id: provider.id.clone(),
        ok: result.is_ok(),
        latency_ms: start.elapsed().as_millis().min(u128::from(u64::MAX)) as u64,
        selected_model: provider.model.clone(),
        structured_output: matches!(
            provider.kind,
            AiProviderKind::OpenAi | AiProviderKind::OpenRouter | AiProviderKind::OpenAiCompatible
        ),
        error: result.err(),
    }
}

fn extract_json_object(text: &str) -> Result<&str, String> {
    let text = text.trim();
    if text.starts_with('{') && text.ends_with('}') {
        return Ok(text);
    }
    let start = text
        .find('{')
        .ok_or_else(|| "Provider did not return a JSON object.".to_string())?;
    let end = text
        .rfind('}')
        .ok_or_else(|| "Provider did not return a complete JSON object.".to_string())?;
    if start >= end {
        return Err("Provider did not return a complete JSON object.".into());
    }
    Ok(&text[start..=end])
}

fn normalize_terms(items: &[String], label: &str) -> Result<Vec<String>, String> {
    let mut seen = HashSet::new();
    let mut terms = Vec::new();
    for raw in items {
        for part in raw.split([',', '\n', ';']) {
            let term = part.trim();
            if term.is_empty() {
                continue;
            }
            if term.chars().count() > MAX_AI_TERM_CHARS {
                return Err(format!("{label} term is too long."));
            }
            let key = term.to_lowercase();
            if seen.insert(key) {
                terms.push(term.to_string());
            }
            if terms.len() > MAX_AI_TERMS {
                return Err(format!("Use {MAX_AI_TERMS} {label} terms or fewer."));
            }
        }
    }
    Ok(terms)
}

fn parse_price_bound(value: &str) -> Result<Option<u64>, String> {
    let value = value.trim();
    if value.is_empty() {
        return Ok(None);
    }
    value
        .parse::<u64>()
        .map(Some)
        .map_err(|_| "Price filters must be whole numbers.".into())
}

pub fn validate_ai_draft(config: &Config, draft: &mut AiSearchDraft) -> Result<(), String> {
    let encoded = serde_json::to_string(draft).map_err(|e| e.to_string())?;
    if encoded.len() > MAX_AI_DRAFT_BYTES {
        return Err("AI draft is too large.".into());
    }
    if let Some(recipe_ref) = &draft.recipe_ref {
        recipe_ref.validate()?;
    }
    if draft.group_ids.is_empty() {
        return Err("AI draft must select at least one group.".into());
    }
    let group_ids: HashSet<&str> = config
        .groups
        .iter()
        .map(|group| group.id.as_str())
        .collect();
    let mut seen = HashSet::new();
    for group_id in &draft.group_ids {
        if !group_ids.contains(group_id.as_str()) {
            return Err("AI draft selected an unknown group.".into());
        }
        if config
            .group_by_id(group_id)
            .and_then(|group| monitor_target_for_url(&group.url))
            .is_none()
        {
            return Err("AI draft selected a group without a valid monitor target.".into());
        }
        if !seen.insert(group_id.clone()) {
            return Err("AI draft selected the same group twice.".into());
        }
    }
    draft.filter_profile.keywords = normalize_terms(&draft.filter_profile.keywords, "search")?;
    draft.filter_profile.negative_keywords =
        normalize_terms(&draft.filter_profile.negative_keywords, "excluded")?;
    if draft.filter_profile.keywords.is_empty() {
        return Err("AI draft must include at least one search keyword.".into());
    }
    draft.filter_profile.match_mode = draft.filter_profile.match_mode.trim().to_ascii_lowercase();
    if draft.filter_profile.match_mode != "any" && draft.filter_profile.match_mode != "all" {
        return Err("Match mode must be any or all.".into());
    }
    draft.filter_profile.price_min = draft.filter_profile.price_min.trim().to_string();
    draft.filter_profile.price_max = draft.filter_profile.price_max.trim().to_string();
    let min = parse_price_bound(&draft.filter_profile.price_min)?;
    let max = parse_price_bound(&draft.filter_profile.price_max)?;
    if min.zip(max).map_or(false, |(min, max)| min > max) {
        return Err("Min price cannot be greater than max price.".into());
    }
    if draft.filter_profile.lookback_ms.unwrap_or(0) > 24 * 60 * 60 * 1_000 {
        return Err("History lookback must be 24 hours or less.".into());
    }
    draft.title = draft.title.trim().chars().take(90).collect();
    if draft.title.is_empty() {
        draft.title = "Search draft".into();
    }
    draft.explanation = draft.explanation.trim().chars().take(500).collect();
    draft.confidence = draft.confidence.trim().to_ascii_lowercase();
    if !matches!(draft.confidence.as_str(), "low" | "medium" | "high") {
        draft.confidence = "medium".into();
    }
    draft.warnings = draft
        .warnings
        .iter()
        .map(|warning| warning.trim().chars().take(240).collect::<String>())
        .filter(|warning| !warning.is_empty())
        .take(10)
        .collect();
    Ok(())
}

fn normalize_notes(notes: &[String]) -> String {
    let text = notes
        .iter()
        .map(|note| note.trim().chars().take(240).collect::<String>())
        .filter(|note| !note.is_empty())
        .take(5)
        .collect::<Vec<_>>()
        .join(" ");
    if text.is_empty() {
        "Review selected groups and filters before applying.".into()
    } else {
        text.chars().take(500).collect()
    }
}

fn provider_draft_from_value(
    config: &Config,
    provider: &AiProviderConfig,
    goal: &str,
    group_ids: &[String],
    value: Value,
) -> Result<AiSearchDraft, String> {
    let encoded = serde_json::to_string(&value).map_err(|e| e.to_string())?;
    if encoded.len() > MAX_AI_DRAFT_BYTES {
        return Err("AI draft is too large.".into());
    }
    let payload: AssistantSearchDraftPayload = serde_json::from_value(value)
        .map_err(|e| format!("Provider draft shape is invalid: {e}"))?;
    let mut draft = AiSearchDraft {
        id: format!("draft_{}", uuid::Uuid::new_v4().simple()),
        provider_id: provider.id.clone(),
        goal: goal.to_string(),
        title: payload.title,
        group_ids: group_ids.to_vec(),
        filter_profile: AiFilterProfile {
            keywords: payload.keywords,
            negative_keywords: payload.excluded_words,
            match_mode: payload.match_mode,
            price_min: payload
                .min_price
                .map(|price| price.to_string())
                .unwrap_or_default(),
            price_max: payload
                .max_price
                .map(|price| price.to_string())
                .unwrap_or_default(),
            lookback_ms: payload.lookback_ms,
        },
        confidence: "medium".into(),
        explanation: normalize_notes(&payload.notes),
        warnings: Vec::new(),
        recipe_ref: Some(crate::ai_control::builtin_filter_drafting_recipe_ref()),
        model_metadata: Some(crate::ai_control::model_metadata_from_provider(provider)),
    };
    validate_ai_draft(config, &mut draft)?;
    Ok(draft)
}

fn provider_draft_from_text(
    config: &Config,
    provider: &AiProviderConfig,
    goal: &str,
    group_ids: &[String],
    text: &str,
) -> Result<AiSearchDraft, String> {
    let object = extract_json_object(text)?;
    let draft_value: Value = serde_json::from_str(object)
        .map_err(|e| format!("Provider returned invalid draft JSON: {e}"))?;
    provider_draft_from_value(config, provider, goal, group_ids, draft_value)
}

fn draft_search_profile_with_provider_call<F>(
    config: &Config,
    provider_id: Option<&str>,
    group_ids: &[String],
    goal: &str,
    mut call: F,
) -> Result<AiSearchDraft, String>
where
    F: FnMut(&AiProviderConfig, &str, &str) -> Result<String, String>,
{
    let goal = goal.trim();
    if goal.len() < 4 {
        return Err("Describe what you want to find.".into());
    }
    if goal.len() > 1_000 {
        return Err("Search request is too long.".into());
    }
    let selected_groups = selected_group_context(config, group_ids)?;
    let provider = select_provider(config, provider_id)?;
    let prompt = draft_user_prompt(goal, selected_groups.clone());
    let text = call(provider, assistant_system_prompt(), &prompt)?;
    match provider_draft_from_text(config, provider, goal, group_ids, &text) {
        Ok(draft) => Ok(draft),
        Err(first_error) => {
            let repair_prompt = draft_repair_user_prompt(goal, selected_groups, &first_error);
            let repaired = call(provider, draft_repair_system_prompt(), &repair_prompt)
                .map_err(|error| format!("AI draft repair failed: {error}"))?;
            provider_draft_from_text(config, provider, goal, group_ids, &repaired).map_err(
                |repair_error| {
                    format!("AI draft was invalid after one repair attempt: {repair_error}")
                },
            )
        }
    }
}

pub fn draft_search_profile(
    config: &Config,
    provider_id: Option<&str>,
    group_ids: &[String],
    goal: &str,
) -> Result<AiSearchDraft, String> {
    draft_search_profile_with_provider_call(
        config,
        provider_id,
        group_ids,
        goal,
        |provider, system_prompt, prompt| {
            call_provider_with_system_prompt(provider, system_prompt, prompt)
        },
    )
}

fn filter_profile_command_value(profile: &AiFilterProfile) -> Result<String, String> {
    serde_json::to_string(&json!({
        "keywords": profile.keywords,
        "negativeKeywords": profile.negative_keywords,
        "matchMode": profile.match_mode,
        "priceMin": profile.price_min,
        "priceMax": profile.price_max,
        "lookbackMs": profile.lookback_ms,
    }))
    .map_err(|e| e.to_string())
}

pub fn validate_ai_apply_policy(action: &str) -> Result<(), String> {
    if action == "set_filter_profile" {
        Ok(())
    } else {
        Err(format!("AI action {action} is not allowed."))
    }
}

fn rejected_apply_result(reason: impl Into<String>, validated_groups: usize) -> AiApplyResult {
    AiApplyResult {
        success: false,
        mode: "manual".into(),
        validated_groups,
        saved_groups: 0,
        queued_commands: 0,
        pending_delivery_groups: 0,
        rejected_reason: Some(reason.into()),
        audit_record_id: None,
        applied_filter_profile: None,
        applied_group_ids: Vec::new(),
    }
}

fn source_detail_to_filter_profile(detail: &SourceDetail) -> AiFilterProfile {
    AiFilterProfile {
        keywords: detail.keywords.clone(),
        negative_keywords: detail.negative_keywords.clone(),
        match_mode: if detail.match_mode == "all" {
            "all".into()
        } else {
            "any".into()
        },
        price_min: detail.price_min.clone(),
        price_max: detail.price_max.clone(),
        lookback_ms: detail.lookback_ms,
    }
}

fn previous_profile_for_group(state: &AppState, group_id: &str) -> Option<AiFilterProfile> {
    state
        .config
        .ai_desired_profiles
        .get(group_id)
        .cloned()
        .or_else(|| {
            state
                .config
                .slot_for_group(group_id)
                .and_then(|slot| state.runtime.details.get(&slot.slot))
                .map(source_detail_to_filter_profile)
        })
}

fn profile_value(profile: &AiFilterProfile) -> Value {
    serde_json::to_value(profile).unwrap_or(Value::Null)
}

fn append_audit_record(state: &mut AppState, record: AiApplyHistoryRecord) {
    // Local UX/debug history only. Profile memory lives in ai-learning.json and
    // must stay separate from source-observed/source-derived runtime data.
    state.config.ai_apply_history.push(record);
    let len = state.config.ai_apply_history.len();
    if len > AI_APPLY_HISTORY_MAX {
        state
            .config
            .ai_apply_history
            .drain(..len - AI_APPLY_HISTORY_MAX);
    }
}

pub fn apply_search_draft(
    state: &mut AppState,
    mut draft: AiSearchDraft,
) -> Result<AiApplyResult, String> {
    if let Err(error) = validate_ai_apply_policy("set_filter_profile") {
        return Ok(rejected_apply_result(error, 0));
    }
    if let Err(error) = validate_ai_draft(&state.config, &mut draft) {
        return Ok(rejected_apply_result(error, 0));
    }
    let value = filter_profile_command_value(&draft.filter_profile)?;
    if let Err(error) = crate::state::validate_filter_profile_value(&value) {
        return Ok(rejected_apply_result(error, draft.group_ids.len()));
    }

    let mut queued = Vec::<PreparedHelperCommand>::new();
    let mut pending_delivery_group_ids = Vec::new();
    let mut previous_profiles = HashMap::new();
    let previous_group_ids = draft.group_ids.clone();
    for group_id in &draft.group_ids {
        if let Some(previous) = previous_profile_for_group(state, group_id) {
            previous_profiles.insert(group_id.clone(), profile_value(&previous));
        }
        match state.prepare_group_filter_profile_command(group_id, &value) {
            Ok(Some(command)) => queued.push(command),
            Ok(None) => pending_delivery_group_ids.push(group_id.clone()),
            Err(error) => return Ok(rejected_apply_result(error, draft.group_ids.len())),
        }
    }

    if let Err(error) = state.ensure_command_capacity_for(queued.len()) {
        return Ok(rejected_apply_result(error, draft.group_ids.len()));
    }

    let config_before = state.config.clone();
    let pending_before = state.runtime.pending_commands.clone();
    let details_before = state.runtime.details.clone();
    for group_id in &draft.group_ids {
        state
            .config
            .ai_desired_profiles
            .insert(group_id.clone(), draft.filter_profile.clone());
    }

    let mut queued_command_ids = Vec::new();
    for command in queued {
        match state.queue_prepared_command(command) {
            Ok(id) => queued_command_ids.push(id),
            Err(error) => {
                state.config = config_before;
                state.runtime.pending_commands = pending_before;
                state.runtime.details = details_before;
                return Ok(rejected_apply_result(error, draft.group_ids.len()));
            }
        }
    }

    let audit_record_id = format!("ai_apply_{}", uuid::Uuid::new_v4().simple());
    let previous_profile_known = previous_profiles.len() == previous_group_ids.len();
    let audit = AiApplyHistoryRecord {
        schema_version: 1,
        policy_version: Some(AI_APPLY_POLICY_VERSION.into()),
        profile_id: Some(state.config.active_ai_profile_id.clone()),
        id: audit_record_id.clone(),
        timestamp: now_ms().to_string(),
        mode: "manual".into(),
        provider_id: draft.provider_id.clone(),
        draft_id: Some(draft.id.clone()),
        draft_title: Some(draft.title.clone()),
        draft_goal: Some(draft.goal.clone()),
        selected_group_ids: previous_group_ids,
        previous_profile_known,
        previous_profiles: if previous_profiles.is_empty() {
            None
        } else {
            Some(previous_profiles)
        },
        next_profile: profile_value(&draft.filter_profile),
        queued_command_ids: queued_command_ids.clone(),
        pending_delivery_group_ids: pending_delivery_group_ids.clone(),
        result: AiApplyAuditResult {
            success: true,
            rejected_reason: None,
        },
    };
    append_audit_record(state, audit);

    Ok(AiApplyResult {
        success: true,
        mode: "manual".into(),
        validated_groups: draft.group_ids.len(),
        saved_groups: draft.group_ids.len(),
        queued_commands: queued_command_ids.len(),
        pending_delivery_groups: pending_delivery_group_ids.len(),
        rejected_reason: None,
        audit_record_id: Some(audit_record_id),
        applied_filter_profile: Some(draft.filter_profile),
        applied_group_ids: draft.group_ids,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{Browser, Group, GroupSource, SlotAssign};
    use crate::state::{HeartbeatRecord, RuntimeState};
    use std::path::PathBuf;
    use std::thread;

    fn test_config() -> Config {
        Config {
            groups: vec![
                Group {
                    id: "g1".into(),
                    name: "NYC Apartments".into(),
                    url: "https://web.telegram.org/k/#@nyc_apartments".into(),
                    source: Some(GroupSource::Telegram),
                    browser: Some(Browser::Chrome),
                    created_at: 1,
                },
                Group {
                    id: "g2".into(),
                    name: "Telegram Leads".into(),
                    url: "https://web.telegram.org/k/#@tel_aviv_rentals".into(),
                    source: Some(GroupSource::Telegram),
                    browser: Some(Browser::Edge),
                    created_at: 1,
                },
            ],
            slots: vec![
                SlotAssign {
                    slot: 1,
                    group_id: "g1".into(),
                    standby: false,
                },
                SlotAssign {
                    slot: 2,
                    group_id: "g2".into(),
                    standby: false,
                },
            ],
            ..Config::default()
        }
    }

    fn test_provider_config() -> AiProviderConfig {
        AiProviderConfig {
            id: "ai_test".into(),
            kind: AiProviderKind::OpenAi,
            label: "Test provider".into(),
            model: "gpt-4.1-mini".into(),
            base_url: None,
            enabled: true,
            is_default: true,
            has_secret: false,
            created_at: 1,
            updated_at: 1,
        }
    }

    fn draft() -> AiSearchDraft {
        AiSearchDraft {
            id: "draft_1".into(),
            provider_id: "ai_test".into(),
            goal: "find kettlebell under $80".into(),
            title: "Kettlebell search".into(),
            group_ids: vec!["g1".into()],
            filter_profile: AiFilterProfile {
                keywords: vec!["kettlebell".into(), "weights".into()],
                negative_keywords: vec!["sold".into()],
                match_mode: "any".into(),
                price_min: String::new(),
                price_max: "80".into(),
                lookback_ms: None,
            },
            confidence: "high".into(),
            explanation: "Looks for kettlebells under budget.".into(),
            warnings: Vec::new(),
            recipe_ref: None,
            model_metadata: None,
        }
    }

    fn active_heartbeat() -> HeartbeatRecord {
        HeartbeatRecord {
            at_ms: now_ms(),
            status: "active".into(),
            source: "telegram".into(),
            message: None,
            tab_id: Some(101),
            window_id: Some(201),
        }
    }

    fn state_with_config(config: Config) -> AppState {
        AppState {
            config_path: PathBuf::new(),
            learning_path: std::path::PathBuf::new(),
            learning_lock: std::sync::Arc::new(std::sync::Mutex::new(())),
            config,
            runtime: RuntimeState::default(),
        }
    }

    fn provider_payload() -> Value {
        json!({
            "title": "Tbilisi car search",
            "keywords": ["car", "auto", "Toyota"],
            "excludedWords": ["parts", "damaged", "sold"],
            "matchMode": "any",
            "minPrice": 5000,
            "maxPrice": 15000,
            "lookbackMs": 3_600_000,
            "notes": ["Selected user-added marketplace groups and applied the requested price cap."]
        })
    }

    fn config_with_provider() -> Config {
        let mut config = test_config();
        config.ai_providers.push(test_provider_config());
        config
    }

    #[test]
    fn candidate_review_prompt_uses_bounded_current_candidate_payload() {
        let input = CandidateReviewPromptInput {
            candidate_alias: "candidate_1".into(),
            intent_text: "Find no-fee apartments near transit.".into(),
            candidate_text: format!(
                "To move in: 1st month rent, security deposit, $20 application fee. {}",
                "x".repeat(MAX_AI_REVIEW_CANDIDATE_TEXT_CHARS + 50)
            ),
            matched_keyword: Some("no fee".into()),
            source_kind: Some("telegram".into()),
            card_label: Some("https://t.me/private_source g_secret".into()),
            link: Some("https://t.me/private_source/1".into()),
            include_link: false,
        };

        let prompt: Value =
            serde_json::from_str(&candidate_review_user_prompt(&input).unwrap()).unwrap();
        let prompt_text = prompt.to_string();
        let candidate = prompt.get("candidate").unwrap();

        assert_eq!(
            prompt.get("promptVersion").and_then(Value::as_str),
            Some(CANDIDATE_REVIEW_PROMPT_VERSION)
        );
        assert_eq!(
            candidate.get("id").and_then(Value::as_str),
            Some("candidate_1")
        );
        assert_eq!(
            candidate.get("matchedKeyword").and_then(Value::as_str),
            Some("no fee")
        );
        assert_eq!(
            candidate.get("sourceKind").and_then(Value::as_str),
            Some("telegram")
        );
        assert_eq!(
            candidate.get("cardLabel").and_then(Value::as_str),
            Some("Workspace source 1")
        );
        assert!(candidate.get("link").is_none());
        assert!(
            candidate
                .get("text")
                .and_then(Value::as_str)
                .unwrap()
                .chars()
                .count()
                <= MAX_AI_REVIEW_CANDIDATE_TEXT_CHARS
        );
        for forbidden in [
            "private-source",
            "g_secret",
            "rawItemJson",
            "source-history",
            "ai-learning",
            "activationToken",
            "license-secret",
        ] {
            assert!(
                !prompt_text.contains(forbidden),
                "prompt leaked forbidden text: {forbidden}"
            );
        }
    }

    #[test]
    fn candidate_review_prompt_rental_rubric_prioritizes_whole_apartment_fit() {
        let input = CandidateReviewPromptInput {
            candidate_alias: "candidate_1".into(),
            intent_text: "find me apartment for rent in NYC under $5000".into(),
            candidate_text: "Room Available in Prime West Village. Looking for a roommate in a shared apartment. The room pricing shown below is per room.".into(),
            matched_keyword: Some("apartment".into()),
            source_kind: Some("telegram".into()),
            card_label: Some("NYC rentals".into()),
            link: None,
            include_link: false,
        };

        let prompt: Value =
            serde_json::from_str(&candidate_review_user_prompt(&input).unwrap()).unwrap();
        let prompt_text = prompt.to_string();
        let rubric_text = prompt["verticalRubrics"]["realEstate"]
            .as_array()
            .unwrap()
            .iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join(" ");
        let candidate_text = prompt["candidate"]["text"].as_str().unwrap();

        assert_eq!(
            prompt.get("promptVersion").and_then(Value::as_str),
            Some(CANDIDATE_REVIEW_PROMPT_VERSION)
        );
        assert!(candidate_review_system_prompt().contains("housing arrangement outranks price fit"));
        assert!(candidate_review_system_prompt().contains("assume a whole apartment/unit"));
        assert!(rubric_text.contains("entire apartment/unit"));
        assert!(rubric_text.contains("never mark decision strong"));
        assert!(rubric_text.contains("person looking for housing"));
        assert!(rubric_text.contains("per-room"));
        assert!(prompt_text.contains("apply the realEstate verticalRubric"));
        assert!(candidate_text.contains("Room Available"));
        assert!(candidate_text.contains("Looking for a roommate"));
        assert!(candidate_text.contains("shared apartment"));
        assert!(candidate_text.contains("per room"));
    }

    #[test]
    fn candidate_review_prompt_preserves_room_share_clues_for_rental_cases() {
        let cases = [
            (
                "West Village roommate post",
                "Room Available in Prime West Village. Looking for a roommate in a shared apartment.",
                ["Room Available", "Looking for a roommate", "shared apartment"],
            ),
            (
                "Yorkville bedroom sublet",
                "Bedroom sublet available in Yorkville from July to August in a two bedroom apartment.",
                ["Bedroom sublet", "two bedroom apartment", "sublet"],
            ),
            (
                "Crown Heights room takeover",
                "Crown Heights room takeover in a shared lease. One bedroom in a 3BR apartment.",
                ["room takeover", "shared lease", "One bedroom"],
            ),
            (
                "Columbia private room",
                "Private room near Columbia in a shared apartment with two roommates.",
                ["Private room", "shared apartment", "roommates"],
            ),
            (
                "Lenox Hill studio",
                "Lenox Hill studio apartment for sublet at $4,600 per month.",
                ["studio apartment", "$4,600", "sublet"],
            ),
            (
                "LIC per-room pricing",
                "LIC apartment with room pricing per room. Rooms start at $2,100.",
                ["room pricing per room", "Rooms start", "$2,100"],
            ),
            (
                "Person looking to sublet",
                "Looking to sublet an apartment or room in NYC under $5,000 starting next month.",
                ["Looking to sublet", "apartment or room", "$5,000"],
            ),
        ];

        for (label, text, expected_phrases) in cases {
            let input = CandidateReviewPromptInput {
                candidate_alias: "candidate_1".into(),
                intent_text: "find me apartment for rent in NYC under $5000".into(),
                candidate_text: text.into(),
                matched_keyword: Some("apartment".into()),
                source_kind: Some("telegram".into()),
                card_label: Some(label.into()),
                link: None,
                include_link: false,
            };
            let prompt: Value =
                serde_json::from_str(&candidate_review_user_prompt(&input).unwrap()).unwrap();
            let candidate_text = prompt["candidate"]["text"].as_str().unwrap();

            for phrase in expected_phrases {
                assert!(
                    candidate_text.contains(phrase),
                    "{label} prompt lost candidate phrase: {phrase}"
                );
            }
        }
    }

    #[test]
    fn candidate_review_prompt_includes_capped_trace_link_only_when_requested() {
        let input = CandidateReviewPromptInput {
            candidate_alias: "candidate_1".into(),
            intent_text: "Find rentals.".into(),
            candidate_text: "Studio apartment.".into(),
            matched_keyword: None,
            source_kind: Some("telegram".into()),
            card_label: None,
            link: Some(format!(
                "https://example.com/post/1?access_token={}",
                "x".repeat(MAX_AI_REVIEW_LINK_CHARS + 100)
            )),
            include_link: true,
        };

        let prompt: Value =
            serde_json::from_str(&candidate_review_user_prompt(&input).unwrap()).unwrap();
        let link = prompt["candidate"]["link"].as_str().unwrap();

        assert_eq!(link, "https://example.com/post/1");
        assert!(!prompt.to_string().contains("access_token"));
    }

    #[test]
    fn candidate_review_provider_wrapper_calls_once_and_parses_strict_json() {
        let provider = test_provider_config();
        let mut calls = 0usize;
        let request = CandidateReviewRequest {
            provider: provider.clone(),
            candidate_alias: "candidate_1".into(),
            intent_text: "Find no-fee rentals.".into(),
            candidate_text: "No-fee studio apartment near subway.".into(),
            matched_keyword: Some("no fee".into()),
            source_kind: Some("telegram".into()),
            card_label: Some("NYC Apartments".into()),
            link: Some("https://example.com/post/1?tracker=yes".into()),
            include_link: false,
        };

        let review = review_candidate_with_provider_call(
            request,
            |called_provider, system_prompt, prompt| {
                calls += 1;
                assert_eq!(called_provider.id, provider.id);
                assert_eq!(system_prompt, candidate_review_system_prompt());
                let prompt: Value = serde_json::from_str(prompt).unwrap();
                assert_eq!(
                    prompt["candidate"]["text"].as_str(),
                    Some("No-fee studio apartment near subway.")
                );
                assert_eq!(
                    prompt["candidate"]["matchedKeyword"].as_str(),
                    Some("no fee")
                );
                assert!(prompt["candidate"].get("link").is_none());
                Ok(json!({
                    "id": "candidate_1",
                    "decision": "strong",
                    "score": 82,
                    "confidence": "high",
                    "reason": "Matches no-fee rental intent.",
                    "matchedFacts": [],
                    "missingInfo": [],
                    "riskFlags": []
                })
                .to_string())
            },
        )
        .unwrap();

        assert_eq!(calls, 1);
        assert_eq!(review.decision, "strong");
        assert_eq!(review.score, 82);
    }

    #[test]
    fn candidate_review_parse_valid_response_contract() {
        let response = json!({
            "id": "candidate_1",
            "decision": "strong",
            "score": 85,
            "confidence": "high",
            "reason": "Good match for no-fee apartment intent.",
            "matchedFacts": [
                {
                    "field": "rentOrPrice",
                    "value": "$3666 net",
                    "evidence": "Price is $4000 + 1mo free = $3666 net"
                }
            ],
            "missingInfo": ["exact move-in date"],
            "riskFlags": ["verify fee language"],
            "housingArrangement": "entire_apartment",
            "rentOrPrice": "$3666 net",
            "deposit": "one month",
            "agencyFee": "unknown",
            "utilities": "unknown",
            "costRisk": "medium"
        })
        .to_string();

        let review = parse_candidate_review_response("candidate_1", &response).unwrap();

        assert_eq!(review.decision, "strong");
        assert_eq!(review.score, 85);
        assert_eq!(review.confidence, "high");
        assert_eq!(review.matched_facts.len(), 1);
        assert_eq!(review.matched_facts[0].field, "rentOrPrice");
        assert_eq!(
            review.housing_arrangement.as_deref(),
            Some("entire_apartment")
        );
        assert_eq!(review.utilities.as_deref(), Some("unknown"));
        assert_eq!(review.cost_risk.as_deref(), Some("medium"));
    }

    #[test]
    fn candidate_review_parse_allows_absent_or_unknown_rental_fields() {
        let response = json!({
            "id": "candidate_1",
            "decision": "maybe",
            "score": 64,
            "confidence": "medium",
            "reason": "Relevant but missing price details.",
            "matchedFacts": [],
            "missingInfo": ["rent"],
            "riskFlags": []
        })
        .to_string();
        let unknown_response = json!({
            "id": "candidate_1",
            "decision": "maybe",
            "score": 64,
            "confidence": "medium",
            "reason": "Relevant but unclear.",
            "matchedFacts": [],
            "missingInfo": [],
            "riskFlags": [],
            "housingArrangement": "unknown_kind",
            "rentOrPrice": "",
            "utilities": "not sure",
            "costRisk": "unknown"
        })
        .to_string();

        let review = parse_candidate_review_response("candidate_1", &response).unwrap();
        let unknown = parse_candidate_review_response("candidate_1", &unknown_response).unwrap();

        assert_eq!(review.housing_arrangement, None);
        assert_eq!(review.rent_or_price, None);
        assert_eq!(unknown.housing_arrangement, None);
        assert_eq!(unknown.rent_or_price.as_deref(), Some("unknown"));
        assert_eq!(unknown.utilities, None);
        assert_eq!(unknown.cost_risk.as_deref(), Some("unknown"));
    }

    #[test]
    fn candidate_review_parse_rejects_mismatched_id_invalid_values_and_extra_fields() {
        let base = json!({
            "id": "candidate_1",
            "decision": "strong",
            "score": 85,
            "confidence": "high",
            "reason": "Good match.",
            "matchedFacts": [],
            "missingInfo": [],
            "riskFlags": []
        });
        let mut wrong_id = base.clone();
        wrong_id["id"] = json!("candidate_2");
        let mut bad_score = base.clone();
        bad_score["score"] = json!(101);
        let mut bad_decision = base.clone();
        bad_decision["decision"] = json!("approve");
        let mut bad_confidence = base.clone();
        bad_confidence["confidence"] = json!("certain");
        let mut extra = base.clone();
        extra["rawJson"] = json!({"secret": true});

        assert!(
            parse_candidate_review_response("candidate_1", &wrong_id.to_string())
                .unwrap_err()
                .contains("did not match")
        );
        assert!(
            parse_candidate_review_response("candidate_1", &bad_score.to_string())
                .unwrap_err()
                .contains("0..100")
        );
        assert!(
            parse_candidate_review_response("candidate_1", &bad_decision.to_string())
                .unwrap_err()
                .contains("decision")
        );
        assert!(
            parse_candidate_review_response("candidate_1", &bad_confidence.to_string())
                .unwrap_err()
                .contains("confidence")
        );
        assert!(
            parse_candidate_review_response("candidate_1", &extra.to_string())
                .unwrap_err()
                .contains("shape is invalid")
        );
    }

    #[test]
    fn candidate_review_parse_caps_reason_facts_missing_info_and_risk_flags() {
        let response = json!({
            "id": "candidate_1",
            "decision": "weak",
            "score": 45,
            "confidence": "low",
            "reason": "r".repeat(MAX_AI_REVIEW_REASON_CHARS + 50),
            "matchedFacts": (0..(MAX_AI_REVIEW_FACTS + 3)).map(|index| json!({
                "field": format!("field_{index}"),
                "value": "v".repeat(MAX_AI_REVIEW_FACT_VALUE_CHARS + 20),
                "evidence": "e".repeat(MAX_AI_REVIEW_FACT_EVIDENCE_CHARS + 20)
            })).collect::<Vec<_>>(),
            "missingInfo": (0..(MAX_AI_REVIEW_LIST_ITEMS + 3))
                .map(|_| "m".repeat(MAX_AI_REVIEW_LIST_ITEM_CHARS + 20))
                .collect::<Vec<_>>(),
            "riskFlags": (0..(MAX_AI_REVIEW_LIST_ITEMS + 3))
                .map(|_| "f".repeat(MAX_AI_REVIEW_LIST_ITEM_CHARS + 20))
                .collect::<Vec<_>>()
        })
        .to_string();

        let review = parse_candidate_review_response("candidate_1", &response).unwrap();

        assert_eq!(review.reason.chars().count(), MAX_AI_REVIEW_REASON_CHARS);
        assert_eq!(review.matched_facts.len(), MAX_AI_REVIEW_FACTS);
        assert_eq!(
            review.matched_facts[0].value.chars().count(),
            MAX_AI_REVIEW_FACT_VALUE_CHARS
        );
        assert_eq!(
            review.matched_facts[0].evidence.chars().count(),
            MAX_AI_REVIEW_FACT_EVIDENCE_CHARS
        );
        assert_eq!(review.missing_info.len(), MAX_AI_REVIEW_LIST_ITEMS);
        assert_eq!(review.risk_flags.len(), MAX_AI_REVIEW_LIST_ITEMS);
        assert_eq!(
            review.missing_info[0].chars().count(),
            MAX_AI_REVIEW_LIST_ITEM_CHARS
        );
    }

    #[test]
    fn group_selection_prompt_uses_aliases_and_safe_metadata_only() {
        let mut config = config_with_provider();
        config.groups[0].id = "https://t.me/+SecretInvite1234".into();
        config.groups[0].name =
            "Secret source https://private.example/source/123456789 @privatehandle".into();
        config.slots[0].group_id = config.groups[0].id.clone();
        config.license = Some(crate::config::LicenseConfig {
            activation_token: "activation-secret-123".into(),
            device_id: "device-secret-456".into(),
            state: "active".into(),
            access_path: "paid".into(),
            limits: json!({"secret": "license-limit"}),
            current_period_end: None,
            grace_ends_at: None,
            pilot_ends_at: None,
            support_until: None,
            checked_at: None,
            refresh_after: None,
            offline_until: None,
            signed_entitlement: json!({"token": "signed-secret"}),
            last_error: Some("license-error-secret".into()),
        });
        let mut runtime = RuntimeState::default();
        runtime.heartbeats.insert(1, active_heartbeat());
        runtime.details.insert(
            1,
            SourceDetail {
                diagnostics: serde_json::Value::Null,
                recent_matches: json!([{
                    "text": "raw feed text that must never enter group selection prompt"
                }]),
                ..SourceDetail::default()
            },
        );

        let request = prepare_group_selection_request(
            &config,
            &runtime,
            Some("ai_test"),
            "find apartment leads",
            Some(8),
        )
        .expect("request prepares");
        let prompt: Value = serde_json::from_str(&request.prompt).expect("prompt is json");
        let prompt_text = prompt.to_string();
        let sources = prompt
            .get("workspaceSources")
            .and_then(Value::as_array)
            .expect("sources are present");

        assert_eq!(
            sources[0].get("groupId").and_then(Value::as_str),
            Some("source_1")
        );
        assert_eq!(
            sources[0].get("name").and_then(Value::as_str),
            Some("Workspace source 1")
        );
        assert_eq!(
            sources[0].get("source").and_then(Value::as_str),
            Some("telegram")
        );
        assert_eq!(
            sources[0].get("browser").and_then(Value::as_str),
            Some("Chrome")
        );
        assert_eq!(
            sources[0].get("status").and_then(Value::as_str),
            Some("active")
        );
        assert_eq!(
            request
                .alias_to_group_id
                .get("source_1")
                .map(String::as_str),
            Some("https://t.me/+SecretInvite1234")
        );

        for forbidden in [
            "https://t.me",
            "SecretInvite1234",
            "private.example/source",
            "123456789",
            "@privatehandle",
            "web.telegram.org",
            "#@nyc_apartments",
            "recentMatches",
            "raw feed text",
            "activation-secret",
            "device-secret",
            "signed-secret",
            "license-error-secret",
        ] {
            assert!(
                !prompt_text.contains(forbidden),
                "prompt leaked forbidden text: {forbidden}"
            );
        }
        assert!(!prompt_text.contains("short reason"));
        assert!(!prompt_text.contains("short warning"));
    }

    #[test]
    fn group_selection_provider_output_maps_aliases_to_real_group_ids_and_normalizes() {
        let provider = test_provider_config();
        let alias_to_group_id = HashMap::from([
            ("source_1".to_string(), "real_group_1".to_string()),
            ("source_2".to_string(), "real_group_2".to_string()),
            ("source_3".to_string(), "real_group_3".to_string()),
            ("source_4".to_string(), "real_group_2".to_string()),
        ]);
        let long_reason = "great fit ".repeat(40);
        let value = json!({
            "suggestions": [
                {
                    "groupId": "source_1",
                    "score": 140,
                    "relevance": "HIGH",
                    "reason": "short reason"
                },
                {
                    "groupId": "source_1",
                    "score": 50,
                    "relevance": "medium",
                    "reason": "duplicate should be ignored"
                },
                {
                    "groupId": "unknown_source",
                    "score": 80,
                    "relevance": "high",
                    "reason": "unknown should be ignored"
                },
                {
                    "groupId": "source_2",
                    "score": -20,
                    "relevance": "medium",
                    "reason": "Useful local source"
                },
                {
                    "groupId": "source_4",
                    "score": 90,
                    "relevance": "high",
                    "reason": "same real group should be ignored"
                },
                {
                    "groupId": "source_3",
                    "score": 70,
                    "relevance": "great",
                    "reason": "invalid relevance should be ignored"
                },
                {
                    "groupId": "source_3",
                    "score": 65,
                    "relevance": "low",
                    "reason": long_reason
                }
            ],
            "warnings": [
                "short warning",
                "review manually",
                "hidden https://private.example/source/private warning",
                "warning 3",
                "warning 4",
                "warning 5",
                "warning 6",
                "warning 7",
                "warning 8",
                "warning 9",
                "warning 10",
                "warning 11"
            ]
        });

        let draft = provider_group_selection_from_value(
            &provider,
            "find leads",
            8,
            &alias_to_group_id,
            value,
        )
        .expect("provider output normalizes");

        assert_eq!(draft.provider_id, "ai_test");
        assert_eq!(draft.goal, "find leads");
        assert_eq!(draft.suggestions.len(), 3);
        assert_eq!(draft.suggestions[0].group_id, "real_group_1");
        assert_eq!(draft.suggestions[0].score, 100);
        assert_eq!(draft.suggestions[0].relevance, "high");
        assert_eq!(
            draft.suggestions[0].reason,
            "AI suggested this source for the intent."
        );
        assert_eq!(draft.suggestions[1].group_id, "real_group_2");
        assert_eq!(draft.suggestions[1].score, 0);
        assert_eq!(draft.suggestions[1].relevance, "medium");
        assert_eq!(draft.suggestions[2].group_id, "real_group_3");
        assert_eq!(draft.suggestions[2].score, 65);
        assert_eq!(draft.suggestions[2].relevance, "low");
        assert_eq!(
            draft.suggestions[2].reason.chars().count(),
            MAX_AI_GROUP_REASON_CHARS
        );
        assert!(draft
            .warnings
            .iter()
            .any(|warning| warning.contains("ignored")));
        assert!(draft.warnings.len() <= MAX_AI_GROUP_WARNINGS);
        assert!(!draft.warnings.join(" ").contains("private.example"));
        assert!(!draft.warnings.join(" ").contains("short warning"));
        assert_eq!(
            draft
                .recipe_ref
                .as_ref()
                .map(|recipe| recipe.recipe_id.as_str()),
            Some(crate::ai_control::GROUP_SELECTION_RECIPE_ID)
        );
        assert!(draft.model_metadata.is_some());
    }

    #[test]
    fn group_selection_returns_empty_warning_when_all_suggestions_are_invalid() {
        let provider = test_provider_config();
        let alias_to_group_id =
            HashMap::from([("source_1".to_string(), "real_group_1".to_string())]);
        let value = json!({
            "suggestions": [
                {
                    "groupId": "unknown_source",
                    "score": 70,
                    "relevance": "high",
                    "reason": "unknown"
                },
                {
                    "groupId": "source_1",
                    "score": 70,
                    "relevance": "excellent",
                    "reason": "invalid relevance"
                }
            ],
            "warnings": []
        });

        let draft = provider_group_selection_from_value(
            &provider,
            "find leads",
            8,
            &alias_to_group_id,
            value,
        )
        .expect("invalid provider output becomes empty draft");

        assert!(draft.suggestions.is_empty());
        assert!(draft
            .warnings
            .iter()
            .any(|warning| warning.contains("valid existing Workspace sources")));
    }

    #[test]
    fn group_selection_repair_prompt_lists_error_and_forbidden_fields() {
        let (sources, _) =
            group_selection_prompt_context(&config_with_provider(), &RuntimeState::default())
                .expect("prompt context builds");
        let prompt: Value = serde_json::from_str(&group_selection_repair_user_prompt(
            "find leads",
            sources,
            8,
            "unknown field `warnings` inside suggestion object",
        ))
        .expect("repair prompt is json");
        assert_eq!(
            prompt.get("validationError").and_then(Value::as_str),
            Some("unknown field `warnings` inside suggestion object")
        );
        let allowed_top = prompt
            .get("allowedTopLevelFields")
            .and_then(Value::as_array)
            .expect("allowed top-level fields are present")
            .iter()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>();
        assert_eq!(allowed_top, vec!["suggestions", "warnings"]);
        let allowed_suggestion = prompt
            .get("allowedSuggestionFields")
            .and_then(Value::as_array)
            .expect("allowed suggestion fields are present")
            .iter()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>();
        assert_eq!(
            allowed_suggestion,
            vec!["groupId", "score", "relevance", "reason"]
        );
        let prompt_text = prompt.to_string();
        for forbidden in [
            "warnings inside suggestion objects",
            "selectedGroups",
            "groupIds",
            "sources",
            "groups",
            "filters",
            "markdown",
            "extra fields",
        ] {
            assert!(
                prompt_text.contains(forbidden),
                "repair prompt should mention {forbidden}"
            );
        }
    }

    #[test]
    fn group_selection_contract_rejects_warning_inside_suggestion_object() {
        let provider = test_provider_config();
        let alias_to_group_id =
            HashMap::from([("source_1".to_string(), "real_group_1".to_string())]);
        let value = json!({
            "suggestions": [
                {
                    "groupId": "source_1",
                    "score": 87,
                    "relevance": "high",
                    "reason": "Good local match",
                    "warnings": ["wrong place"]
                }
            ],
            "warnings": []
        });

        let error = provider_group_selection_from_value(
            &provider,
            "find leads",
            8,
            &alias_to_group_id,
            value,
        )
        .err()
        .expect("misplaced warnings should be rejected");

        assert!(error.contains("shape is invalid"));
        assert!(error.contains("warnings"));
    }

    #[test]
    fn group_selection_repair_succeeds_after_misplaced_warning_response() {
        let config = config_with_provider();
        let request = prepare_group_selection_request(
            &config,
            &RuntimeState::default(),
            Some("ai_test"),
            "find apartment leads",
            Some(8),
        )
        .expect("request prepares");
        let mut calls = 0usize;

        let draft = suggest_groups_with_provider_call(request, |_, system_prompt, prompt| {
            calls += 1;
            if calls == 1 {
                assert_eq!(system_prompt, group_selection_system_prompt());
                assert!(prompt.contains("workspaceSources"));
                Ok(json!({
                    "suggestions": [
                        {
                            "groupId": "source_1",
                            "score": 87,
                            "relevance": "high",
                            "reason": "Good local match",
                            "warnings": ["wrong place"]
                        }
                    ],
                    "warnings": []
                })
                .to_string())
            } else {
                assert_eq!(system_prompt, group_selection_repair_system_prompt());
                assert!(prompt.contains("validationError"));
                assert!(prompt.contains("warnings inside suggestion objects"));
                assert!(prompt.contains("selectedGroups"));
                Ok(json!({
                    "suggestions": [
                        {
                            "groupId": "source_1",
                            "score": 87,
                            "relevance": "high",
                            "reason": "Good local match"
                        }
                    ],
                    "warnings": []
                })
                .to_string())
            }
        })
        .expect("repair should produce valid group suggestions");

        assert_eq!(calls, 2);
        assert_eq!(draft.suggestions.len(), 1);
        assert_eq!(draft.suggestions[0].group_id, "g1");
        assert_eq!(draft.suggestions[0].score, 87);
        assert_eq!(draft.suggestions[0].relevance, "high");
    }

    #[test]
    fn group_selection_repair_fails_safely_after_one_failed_repair() {
        let config = config_with_provider();
        let request = prepare_group_selection_request(
            &config,
            &RuntimeState::default(),
            Some("ai_test"),
            "find apartment leads",
            Some(8),
        )
        .expect("request prepares");
        let mut calls = 0usize;

        let error = suggest_groups_with_provider_call(request, |_, _, _| {
            calls += 1;
            if calls == 1 {
                Ok(json!({
                    "suggestions": [
                        {
                            "groupId": "source_1",
                            "score": 87,
                            "relevance": "high",
                            "reason": "Good local match",
                            "warnings": ["wrong place"]
                        }
                    ],
                    "warnings": []
                })
                .to_string())
            } else {
                Ok(json!({
                    "suggestions": [
                        {
                            "groupId": "source_1",
                            "score": 87,
                            "relevance": "high",
                            "reason": "Good local match"
                        }
                    ],
                    "selectedGroups": ["source_1"],
                    "warnings": []
                })
                .to_string())
            }
        })
        .err()
        .expect("failed repair should return an error");

        assert_eq!(calls, 2);
        assert!(error.contains("after one repair attempt"));
        assert!(error.contains("selectedGroups"));
    }

    #[test]
    fn group_selection_prepare_handles_empty_workspace_and_provider_resolution() {
        let mut empty = config_with_provider();
        empty.groups.clear();
        empty.slots.clear();
        let empty_error = prepare_group_selection_request(
            &empty,
            &RuntimeState::default(),
            Some("ai_test"),
            "find leads",
            None,
        )
        .err()
        .expect("empty workspace should fail");
        assert!(empty_error.contains("Telegram group"));

        let no_provider = test_config();
        let provider_error = prepare_group_selection_request(
            &no_provider,
            &RuntimeState::default(),
            None,
            "find leads",
            None,
        )
        .err()
        .expect("missing provider should fail");
        assert!(provider_error.contains("Set up an AI provider"));

        let mut disabled = config_with_provider();
        disabled.ai_providers[0].enabled = false;
        let disabled_error = prepare_group_selection_request(
            &disabled,
            &RuntimeState::default(),
            Some("ai_test"),
            "find leads",
            None,
        )
        .err()
        .expect("disabled provider should fail");
        assert!(disabled_error.contains("disabled"));
    }

    #[test]
    fn draft_prompt_uses_safe_group_metadata_only() {
        let selected = selected_group_context(&test_config(), &["g1".into(), "g2".into()]).unwrap();
        let prompt: Value =
            serde_json::from_str(&draft_user_prompt("find a car in Tbilisi", selected))
                .expect("prompt is json");
        let groups = prompt
            .get("sourceContext")
            .and_then(Value::as_array)
            .expect("groups are present");
        assert_eq!(groups.len(), 2);
        assert!(prompt.get("selectedGroups").is_none());
        assert_eq!(
            groups[0].get("alias").and_then(Value::as_str),
            Some("source_1")
        );
        assert_eq!(
            groups[1].get("alias").and_then(Value::as_str),
            Some("source_2")
        );
        assert_eq!(
            groups[0].get("source").and_then(Value::as_str),
            Some("telegram")
        );
        assert_eq!(
            groups[1].get("source").and_then(Value::as_str),
            Some("telegram")
        );
        assert!(groups[0].get("id").is_none());
        assert!(groups[0].get("name").is_none());
        assert!(groups[0].get("target").is_none());
        assert!(groups[0].get("url").is_none());
        let prompt_text = prompt.to_string();
        for forbidden in [
            "g1",
            "g2",
            "NYC Apartments",
            "Telegram Leads",
            "#@nyc_apartments",
            "nyc.market",
            "https://web.telegram.org",
            "private.example/source",
            "recentMatches",
            "short draft title",
            "short note",
        ] {
            assert!(
                !prompt_text.contains(forbidden),
                "draft prompt leaked forbidden source text: {forbidden}"
            );
        }
    }

    #[test]
    fn draft_repair_prompt_lists_error_allowed_fields_and_forbidden_fields() {
        let selected = selected_group_context(&test_config(), &["g1".into()]).unwrap();
        let prompt: Value = serde_json::from_str(&draft_repair_user_prompt(
            "find a car in Tbilisi",
            selected,
            "missing field `title`",
        ))
        .expect("repair prompt is json");
        assert_eq!(
            prompt.get("validationError").and_then(Value::as_str),
            Some("missing field `title`")
        );
        let allowed = prompt
            .get("allowedOutputFields")
            .and_then(Value::as_array)
            .expect("allowed fields are present")
            .iter()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>();
        assert_eq!(
            allowed,
            vec![
                "title",
                "keywords",
                "excludedWords",
                "matchMode",
                "minPrice",
                "maxPrice",
                "lookbackMs",
                "notes"
            ]
        );
        let prompt_text = prompt.to_string();
        assert!(prompt_text.contains("selectedGroups"));
        assert!(prompt_text.contains("extra fields"));
        assert!(prompt_text.contains("forbiddenOutputFields"));
    }

    #[test]
    fn draft_repair_succeeds_after_missing_title_response() {
        let mut config = config_with_provider();
        config.ai_providers[0].kind = AiProviderKind::OpenAiCompatible;
        config.ai_providers[0].base_url = Some("http://127.0.0.1:11434/v1".into());
        let selected = vec!["g1".into()];
        let mut calls = 0usize;

        let draft = draft_search_profile_with_provider_call(
            &config,
            Some("ai_test"),
            &selected,
            "find a car under 15k",
            |_, system_prompt, prompt| {
                calls += 1;
                if calls == 1 {
                    assert_eq!(system_prompt, assistant_system_prompt());
                    assert!(prompt.contains("sourceContext"));
                    Ok(json!({
                        "keywords": ["car"],
                        "excludedWords": [],
                        "matchMode": "any",
                        "notes": []
                    })
                    .to_string())
                } else {
                    assert_eq!(system_prompt, draft_repair_system_prompt());
                    assert!(prompt.contains("missing field"));
                    assert!(prompt.contains("selectedGroups"));
                    Ok(provider_payload().to_string())
                }
            },
        )
        .expect("repair should produce valid draft");

        assert_eq!(calls, 2);
        assert_eq!(draft.title, "Tbilisi car search");
        assert_eq!(draft.group_ids, selected);
        assert_eq!(draft.filter_profile.keywords, vec!["car", "auto", "Toyota"]);
    }

    #[test]
    fn draft_repair_fails_safely_after_one_failed_repair() {
        let config = config_with_provider();
        let selected = vec!["g1".into()];
        let mut calls = 0usize;

        let error = draft_search_profile_with_provider_call(
            &config,
            Some("ai_test"),
            &selected,
            "find a car under 15k",
            |_, _, _| {
                calls += 1;
                if calls == 1 {
                    Ok(json!({
                        "keywords": ["car"],
                        "excludedWords": [],
                        "matchMode": "any",
                        "notes": []
                    })
                    .to_string())
                } else {
                    Ok(json!({
                        "title": "Wrapped draft",
                        "selectedGroups": ["g1"],
                        "keywords": ["car"],
                        "excludedWords": [],
                        "matchMode": "any",
                        "notes": []
                    })
                    .to_string())
                }
            },
        )
        .err()
        .expect("failed repair should return an error");

        assert_eq!(calls, 2);
        assert!(error.contains("after one repair attempt"));
        assert!(error.contains("selectedGroups"));
    }

    #[test]
    fn provider_contract_normalizes_to_internal_search_draft() {
        let config = test_config();
        let provider = test_provider_config();
        let draft = provider_draft_from_value(
            &config,
            &provider,
            "find a car under 15k",
            &["g1".into(), "g2".into()],
            provider_payload(),
        )
        .expect("provider draft normalizes");
        assert_eq!(draft.provider_id, "ai_test");
        assert_eq!(draft.goal, "find a car under 15k");
        assert_eq!(draft.group_ids, vec!["g1", "g2"]);
        assert_eq!(draft.filter_profile.keywords, vec!["car", "auto", "Toyota"]);
        assert_eq!(
            draft.filter_profile.negative_keywords,
            vec!["parts", "damaged", "sold"]
        );
        assert_eq!(draft.filter_profile.match_mode, "any");
        assert_eq!(draft.filter_profile.price_min, "5000");
        assert_eq!(draft.filter_profile.price_max, "15000");
        assert_eq!(draft.filter_profile.lookback_ms, Some(3_600_000));
        assert!(draft.explanation.contains("price cap"));
    }

    #[test]
    fn provider_contract_rejects_unknown_fields() {
        let config = test_config();
        let provider = test_provider_config();
        let mut value = provider_payload();
        value["selectedGroups"] = json!(["g1"]);
        assert!(
            provider_draft_from_value(&config, &provider, "find car", &["g1".into()], value)
                .is_err()
        );
    }

    #[test]
    fn draft_search_profile_uses_openai_compatible_provider_contract() {
        let server = tiny_http::Server::http(("127.0.0.1", 0)).unwrap();
        let port = server.server_addr().to_ip().unwrap().port();
        let handle = thread::spawn(move || {
            let mut request = server.recv().unwrap();
            assert_eq!(request.url(), "/chat/completions");
            let mut body = String::new();
            request.as_reader().read_to_string(&mut body).unwrap();
            let body: Value = serde_json::from_str(&body).unwrap();
            let prompt = body
                .pointer("/messages/1/content")
                .and_then(Value::as_str)
                .unwrap();
            let prompt: Value = serde_json::from_str(prompt).unwrap();
            assert!(prompt.get("sourceContext").is_some());
            assert!(prompt.get("selectedGroups").is_none());
            let sources = prompt
                .get("sourceContext")
                .and_then(Value::as_array)
                .unwrap();
            assert_eq!(
                sources[0].get("alias").and_then(Value::as_str),
                Some("source_1")
            );
            assert!(sources[0].get("id").is_none());
            assert!(sources[0].get("name").is_none());
            assert!(sources[0].get("target").is_none());
            assert!(prompt
                .get("allowedOutputFields")
                .and_then(Value::as_array)
                .is_some());
            assert!(prompt
                .get("forbiddenOutputFields")
                .and_then(Value::as_array)
                .unwrap()
                .iter()
                .any(|field| field.as_str() == Some("selectedGroups")));
            assert!(prompt
                .get("fieldRules")
                .and_then(|shape| shape.get("targetGroups"))
                .is_none());
            let prompt_text = prompt.to_string();
            for forbidden in [
                "g1",
                "g2",
                "NYC Apartments",
                "Telegram Leads",
                "#@nyc_apartments",
                "nyc.market",
                "https://web.telegram.org",
                "private.example/source",
                "recentMatches",
            ] {
                assert!(
                    !prompt_text.contains(forbidden),
                    "provider prompt leaked forbidden source text: {forbidden}"
                );
            }
            let content = provider_payload().to_string();
            let response = json!({
                "choices": [{ "message": { "content": content } }]
            });
            request
                .respond(tiny_http::Response::from_string(response.to_string()))
                .unwrap();
        });

        let mut config = test_config();
        config.ai_providers.push(AiProviderConfig {
            id: "ai_mock".into(),
            kind: AiProviderKind::OpenAiCompatible,
            label: "Mock local".into(),
            model: "mock-model".into(),
            base_url: Some(format!("http://127.0.0.1:{port}")),
            enabled: true,
            is_default: true,
            has_secret: false,
            created_at: 1,
            updated_at: 1,
        });
        let selected = vec!["g1".into(), "g2".into()];
        let draft =
            draft_search_profile(&config, Some("ai_mock"), &selected, "find a car under 15k")
                .expect("mock provider draft succeeds");
        handle.join().unwrap();
        assert_eq!(draft.group_ids, vec!["g1", "g2"]);
        assert_eq!(draft.filter_profile.price_max, "15000");
        assert_eq!(draft.filter_profile.negative_keywords[0], "parts");
    }

    #[test]
    fn provider_config_never_serializes_secret() {
        let input = SaveAiProviderInput {
            id: Some("ai_test".into()),
            kind: AiProviderKind::OpenAi,
            label: "OpenAI".into(),
            model: "gpt-4.1-mini".into(),
            base_url: None,
            api_key: Some("sk-secret".into()),
            enabled: true,
            is_default: true,
        };
        let provider = build_provider_config(None, input, true).unwrap();
        let json = serde_json::to_string(&provider).unwrap();
        assert!(json.contains("\"hasSecret\":true"));
        assert!(!json.contains("sk-secret"));
        assert!(!json.contains("apiKey"));
    }

    #[test]
    fn provider_secret_route_rules_preserve_clear_and_replace() {
        let id = "ai_route_test";
        delete_provider_secret(id);
        store_provider_secret(id, "sk-old").unwrap();
        let existing = AiProviderConfig {
            id: id.into(),
            kind: AiProviderKind::OpenAi,
            label: "OpenAI".into(),
            model: "gpt-4.1".into(),
            base_url: None,
            enabled: true,
            is_default: true,
            has_secret: true,
            created_at: 1,
            updated_at: 1,
        };
        let mut same_route = existing.clone();
        same_route.label = "Renamed".into();
        same_route.model = "gpt-4.1-mini".into();
        assert!(!provider_credential_route_changed(
            Some(&existing),
            &same_route
        ));
        assert!(reconcile_provider_secret(id, true, false, "").unwrap());
        assert_eq!(load_provider_secret(id).as_deref(), Some("sk-old"));

        let mut custom_route = existing.clone();
        custom_route.kind = AiProviderKind::OpenAiCompatible;
        custom_route.base_url = Some("https://example.com/v1".into());
        assert!(provider_credential_route_changed(
            Some(&existing),
            &custom_route
        ));
        assert!(!reconcile_provider_secret(id, true, true, "").unwrap());
        assert!(load_provider_secret(id).is_none());

        store_provider_secret(id, "sk-old").unwrap();
        assert!(reconcile_provider_secret(id, true, true, "sk-new").unwrap());
        assert_eq!(load_provider_secret(id).as_deref(), Some("sk-new"));
        delete_provider_secret(id);
    }

    #[test]
    fn openai_compatible_base_url_change_clears_secret_without_new_key() {
        let id = "ai_base_url_test";
        delete_provider_secret(id);
        store_provider_secret(id, "sk-custom").unwrap();
        let existing = AiProviderConfig {
            id: id.into(),
            kind: AiProviderKind::OpenAiCompatible,
            label: "Custom".into(),
            model: "model".into(),
            base_url: Some("https://old.example.com/v1".into()),
            enabled: true,
            is_default: true,
            has_secret: true,
            created_at: 1,
            updated_at: 1,
        };
        let mut next = existing.clone();
        next.base_url = Some("https://new.example.com/v1".into());
        assert!(provider_credential_route_changed(Some(&existing), &next));
        assert!(!reconcile_provider_secret(id, true, true, "").unwrap());
        assert!(load_provider_secret(id).is_none());
    }

    #[test]
    fn custom_provider_can_be_used_without_key() {
        let provider = AiProviderConfig {
            id: "ai_local".into(),
            kind: AiProviderKind::OpenAiCompatible,
            label: "Local".into(),
            model: "llama".into(),
            base_url: Some("http://localhost:11434/v1".into()),
            enabled: true,
            is_default: true,
            has_secret: false,
            created_at: 1,
            updated_at: 1,
        };
        assert_eq!(provider_secret(&provider).unwrap(), "");
    }

    #[test]
    fn openrouter_provider_uses_fixed_base_url_and_requires_key() {
        let id = "ai_openrouter_test";
        delete_provider_secret(id);
        let provider = AiProviderConfig {
            id: id.into(),
            kind: AiProviderKind::OpenRouter,
            label: "OpenRouter".into(),
            model: "google/gemma-4-26b-a4b-it:free".into(),
            base_url: Some("http://localhost:11434/v1".into()),
            enabled: true,
            is_default: true,
            has_secret: false,
            created_at: 1,
            updated_at: 1,
        };

        assert_eq!(provider_base_url(&provider).unwrap(), OPENROUTER_BASE_URL);
        assert!(provider_secret(&provider)
            .unwrap_err()
            .contains("needs an API key"));

        store_provider_secret(id, "sk-or-secret").unwrap();
        assert_eq!(provider_secret(&provider).unwrap(), "sk-or-secret");
        delete_provider_secret(id);
    }

    #[test]
    fn provider_secret_flags_reflect_secure_storage() {
        let saved_id = "ai_secret_flag_saved";
        let missing_id = "ai_secret_flag_missing";
        delete_provider_secret(saved_id);
        delete_provider_secret(missing_id);
        store_provider_secret(saved_id, "sk-secret").unwrap();

        let mut config = test_config();
        config.ai_providers = vec![
            AiProviderConfig {
                id: saved_id.into(),
                kind: AiProviderKind::OpenRouter,
                label: "Saved".into(),
                model: "google/gemma-4-26b-a4b-it:free".into(),
                base_url: None,
                enabled: true,
                is_default: true,
                has_secret: false,
                created_at: 1,
                updated_at: 1,
            },
            AiProviderConfig {
                id: missing_id.into(),
                kind: AiProviderKind::OpenRouter,
                label: "Missing".into(),
                model: "google/gemma-4-26b-a4b-it:free".into(),
                base_url: None,
                enabled: true,
                is_default: false,
                has_secret: true,
                created_at: 1,
                updated_at: 1,
            },
        ];

        refresh_provider_secret_flags(&mut config);
        assert!(config.ai_providers[0].has_secret);
        assert!(!config.ai_providers[1].has_secret);
        delete_provider_secret(saved_id);
    }

    #[test]
    fn drafting_requires_user_selected_groups() {
        let config = test_config();
        let result = draft_search_profile(&config, None, &[], "find a car");
        assert!(result.unwrap_err().contains("Select at least one group"));
    }

    #[test]
    fn draft_validation_rejects_bad_shapes() {
        let config = test_config();
        let mut unknown = draft();
        unknown.group_ids = vec!["missing".into()];
        assert!(validate_ai_draft(&config, &mut unknown).is_err());

        let mut duplicate = draft();
        duplicate.group_ids = vec!["g1".into(), "g1".into()];
        assert!(validate_ai_draft(&config, &mut duplicate).is_err());

        let mut empty_keywords = draft();
        empty_keywords.filter_profile.keywords = Vec::new();
        assert!(validate_ai_draft(&config, &mut empty_keywords).is_err());

        let mut bad_mode = draft();
        bad_mode.filter_profile.match_mode = "maybe".into();
        assert!(validate_ai_draft(&config, &mut bad_mode).is_err());

        let mut bad_price = draft();
        bad_price.filter_profile.price_min = "100".into();
        bad_price.filter_profile.price_max = "80".into();
        assert!(validate_ai_draft(&config, &mut bad_price).is_err());

        let mut bad_lookback = draft();
        bad_lookback.filter_profile.lookback_ms = Some(24 * 60 * 60 * 1_000 + 1);
        assert!(validate_ai_draft(&config, &mut bad_lookback).is_err());
    }

    #[test]
    fn draft_validation_caps_pathological_terms() {
        let config = test_config();
        let mut oversized = draft();
        oversized.filter_profile.keywords = (0..201).map(|index| format!("term{index}")).collect();
        assert!(validate_ai_draft(&config, &mut oversized).is_err());

        let mut overlong = draft();
        overlong.filter_profile.keywords = vec!["x".repeat(MAX_AI_TERM_CHARS + 1)];
        assert!(validate_ai_draft(&config, &mut overlong).is_err());
    }

    #[test]
    fn drafting_validation_does_not_queue_commands() {
        let state = AppState {
            config_path: PathBuf::new(),
            learning_path: std::path::PathBuf::new(),
            learning_lock: std::sync::Arc::new(std::sync::Mutex::new(())),
            config: test_config(),
            runtime: RuntimeState::default(),
        };
        let mut clean = draft();
        validate_ai_draft(&state.config, &mut clean).unwrap();
        assert!(state.runtime.pending_commands.is_empty());
    }

    #[test]
    fn applying_draft_queues_filter_profile_for_selected_groups() {
        let mut state = state_with_config(test_config());
        state.runtime.heartbeats.insert(1, active_heartbeat());
        let result = apply_search_draft(&mut state, draft()).unwrap();
        assert!(result.success);
        assert_eq!(state.runtime.pending_commands.len(), 1);
        let command = &state.runtime.pending_commands[0];
        assert_eq!(command.kind, "set_filter_profile");
        assert_eq!(command.group_id.as_deref(), Some("g1"));
        assert_eq!(command.target.as_deref(), Some("#@nyc_apartments"));
        assert_eq!(command.target_browser, Some(Browser::Chrome));
        assert!(command.value.contains("kettlebell"));
        assert!(command.value.contains("\"priceMax\":\"80\""));
    }

    #[test]
    fn standby_apply_saves_desired_profile_without_queueing() {
        let mut config = test_config();
        config.slots[0].standby = true;
        let mut state = state_with_config(config);
        let result = apply_search_draft(&mut state, draft()).unwrap();
        assert!(result.success);
        assert_eq!(result.saved_groups, 1);
        assert_eq!(result.queued_commands, 0);
        assert_eq!(result.pending_delivery_groups, 1);
        assert!(state.runtime.pending_commands.is_empty());
        assert_eq!(
            state.config.ai_desired_profiles.get("g1").unwrap().keywords,
            vec!["kettlebell", "weights"]
        );
    }

    #[test]
    fn duplicate_same_target_apply_uses_selected_group_slot_scope() {
        let mut config = test_config();
        config.groups.push(Group {
            id: "g3".into(),
            name: "Duplicate Apartments".into(),
            url: "https://web.telegram.org/k/#@nyc_apartments".into(),
            source: Some(GroupSource::Telegram),
            browser: Some(Browser::Firefox),
            created_at: 1,
        });
        config.slots.push(SlotAssign {
            slot: 3,
            group_id: "g3".into(),
            standby: false,
        });
        let mut state = state_with_config(config);
        state.runtime.heartbeats.insert(3, active_heartbeat());
        let mut draft = draft();
        draft.group_ids = vec!["g3".into()];
        let result = apply_search_draft(&mut state, draft).unwrap();
        assert!(result.success);
        assert_eq!(state.runtime.pending_commands.len(), 1);
        let command = &state.runtime.pending_commands[0];
        assert_eq!(command.group_id.as_deref(), Some("g3"));
        assert_eq!(command.target.as_deref(), Some("#@nyc_apartments"));
        assert_eq!(command.target_browser, Some(Browser::Firefox));
        assert_eq!(command.tab_id, Some(101));
        assert!(state.runtime.details.get(&1).is_none());
        assert_eq!(
            state.runtime.details.get(&3).unwrap().keywords,
            vec!["kettlebell", "weights"]
        );
    }

    #[test]
    fn valid_apply_queues_all_live_selected_groups() {
        let mut state = state_with_config(test_config());
        state.runtime.heartbeats.insert(1, active_heartbeat());
        state.runtime.heartbeats.insert(
            2,
            HeartbeatRecord {
                source: "telegram".into(),
                ..active_heartbeat()
            },
        );
        let mut draft = draft();
        draft.group_ids = vec!["g1".into(), "g2".into()];
        let result = apply_search_draft(&mut state, draft).unwrap();
        assert!(result.success);
        assert_eq!(result.queued_commands, 2);
        assert_eq!(state.runtime.pending_commands.len(), 2);
        assert_eq!(state.config.ai_apply_history.len(), 1);
        assert_eq!(
            state.config.ai_apply_history[0].profile_id.as_deref(),
            Some(crate::config::DEFAULT_AI_PROFILE_ID)
        );
    }

    #[test]
    fn atomic_rejection_leaves_no_queue_or_desired_profile() {
        let mut state = state_with_config(test_config());
        state.runtime.heartbeats.insert(1, active_heartbeat());
        let mut bad = draft();
        bad.filter_profile.keywords = (0..80)
            .map(|index| format!("verylongterm{index:02}xxxxxxxx"))
            .collect();
        let result = apply_search_draft(&mut state, bad).unwrap();
        assert!(!result.success);
        assert!(result
            .rejected_reason
            .as_deref()
            .unwrap_or_default()
            .contains("Filter profile is too large"));
        assert!(state.runtime.pending_commands.is_empty());
        assert!(state.config.ai_desired_profiles.is_empty());
        assert!(state.config.ai_apply_history.is_empty());
    }

    #[test]
    fn unknown_group_rejects_without_partial_apply() {
        let mut state = state_with_config(test_config());
        let mut bad = draft();
        bad.group_ids = vec!["g1".into(), "missing".into()];
        let result = apply_search_draft(&mut state, bad).unwrap();
        assert!(!result.success);
        assert!(state.runtime.pending_commands.is_empty());
        assert!(state.config.ai_desired_profiles.is_empty());
    }

    #[test]
    fn command_capacity_rejects_before_mutating() {
        let mut state = state_with_config(test_config());
        state.runtime.heartbeats.insert(1, active_heartbeat());
        for index in 0..20 {
            state
                .queue_command("add_keyword", &format!("term{index}"), None)
                .unwrap();
        }
        let result = apply_search_draft(&mut state, draft()).unwrap();
        assert!(!result.success);
        assert_eq!(state.runtime.pending_commands.len(), 20);
        assert!(state.config.ai_desired_profiles.is_empty());
    }

    #[test]
    fn ai_policy_allows_only_filter_profile() {
        assert!(validate_ai_apply_policy("set_filter_profile").is_ok());
        for action in [
            "start_monitoring",
            "stop_monitoring",
            "focus_window",
            "reload",
            "clear_feed",
            "open_source",
            "close_source",
            "send_message",
            "join_group",
            "future_action",
        ] {
            assert!(validate_ai_apply_policy(action).is_err(), "{action}");
        }
    }

    #[test]
    fn audit_history_is_bounded_and_contains_safe_metadata() {
        let mut config = test_config();
        config.slots[0].standby = true;
        let mut state = state_with_config(config);
        for index in 0..55 {
            let mut next = draft();
            next.id = format!("draft_{index}");
            next.filter_profile.keywords = vec![format!("term{index}")];
            let result = apply_search_draft(&mut state, next).unwrap();
            assert!(result.success);
        }
        assert_eq!(state.config.ai_apply_history.len(), AI_APPLY_HISTORY_MAX);
        let record = state.config.ai_apply_history.last().unwrap();
        assert_eq!(record.schema_version, 1);
        assert_eq!(record.mode, "manual");
        assert_eq!(
            record.profile_id.as_deref(),
            Some(crate::config::DEFAULT_AI_PROFILE_ID)
        );
        assert!(!record.previous_profile_known || record.previous_profiles.is_some());
        assert_eq!(record.pending_delivery_group_ids, vec!["g1"]);
        let json = serde_json::to_string(record).unwrap();
        assert!(!json.contains("sk-"));
        assert!(!json.contains("recentMatches"));
    }
}
