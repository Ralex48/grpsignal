use crate::ai::{self, CandidateReviewRequest};
use crate::config::now_ms;
use crate::events;
use crate::source_history::{SourceHistoryAiReviewUpsert, SourceHistoryManager};
use crate::state::{CandidateReviewQueueItem, SharedState};
use serde_json::{Map, Value};
use std::thread;
use std::time::Duration;
use tauri::AppHandle;

const WORKER_IDLE_SLEEP_MS: u64 = 1_000;

fn request_for_item(item: &CandidateReviewQueueItem) -> CandidateReviewRequest {
    CandidateReviewRequest {
        provider: item.provider.clone(),
        candidate_alias: item.candidate_alias.clone(),
        intent_text: item.intent_text.clone(),
        candidate_text: item.candidate_text.clone(),
        matched_keyword: item.matched_keyword.clone(),
        source_kind: Some(item.source_kind.as_str().into()),
        card_label: item.card_label.clone(),
        link: item.link.clone(),
        include_link: false,
    }
}

fn run_once_with_review<F, G, H>(
    shared: &SharedState,
    mut on_claim: G,
    mut review: F,
    mut persist: H,
) -> bool
where
    F: FnMut(CandidateReviewRequest) -> Result<ai::AiCandidateReviewResult, String>,
    G: FnMut(),
    H: FnMut(&CandidateReviewQueueItem, &Result<ai::AiCandidateReviewResult, String>),
{
    let Some(item) = shared
        .0
        .lock()
        .ok()
        .and_then(|mut state| state.claim_next_candidate_review_job())
    else {
        return false;
    };
    on_claim();
    let result = review(request_for_item(&item));
    let completed = if let Ok(mut state) = shared.0.lock() {
        state.complete_candidate_review_job(&item, result.clone())
    } else {
        false
    };
    if completed {
        persist(&item, &result);
    }
    completed
}

fn persistence_for_result(
    item: &CandidateReviewQueueItem,
    result: &Result<ai::AiCandidateReviewResult, String>,
) -> SourceHistoryAiReviewUpsert {
    let now = now_ms();
    match result {
        Ok(review) => SourceHistoryAiReviewUpsert {
            candidate_key: item.key.clone(),
            local_source_item_id: item.local_source_item_id.clone(),
            source_kind: item.source_kind.as_str().into(),
            group_id: item.group_id.clone(),
            profile_id: item.profile_id.clone(),
            intent_hash: item.intent_hash.clone(),
            provider_id: item.provider_id.clone(),
            model_id: item.model_id.clone(),
            prompt_version: item.prompt_version.clone(),
            generation_key: item.generation_key.clone(),
            strictness: item.strictness.clone(),
            review_preset_id: item.review_preset_id.clone(),
            status: "reviewed".into(),
            decision: Some(review.decision.clone()),
            score: Some(i64::from(review.score)),
            confidence: Some(review.confidence.clone()),
            reason: Some(review.reason.clone()),
            matched_facts: serde_json::to_value(&review.matched_facts)
                .unwrap_or_else(|_| Value::Array(Vec::new())),
            missing_info: serde_json::to_value(&review.missing_info)
                .unwrap_or_else(|_| Value::Array(Vec::new())),
            risk_flags: serde_json::to_value(&review.risk_flags)
                .unwrap_or_else(|_| Value::Array(Vec::new())),
            vertical_fields: candidate_review_vertical_fields(review),
            reviewed_at_ms: Some(now),
            now_ms: now,
        },
        Err(error) => SourceHistoryAiReviewUpsert {
            candidate_key: item.key.clone(),
            local_source_item_id: item.local_source_item_id.clone(),
            source_kind: item.source_kind.as_str().into(),
            group_id: item.group_id.clone(),
            profile_id: item.profile_id.clone(),
            intent_hash: item.intent_hash.clone(),
            provider_id: item.provider_id.clone(),
            model_id: item.model_id.clone(),
            prompt_version: item.prompt_version.clone(),
            generation_key: item.generation_key.clone(),
            strictness: item.strictness.clone(),
            review_preset_id: item.review_preset_id.clone(),
            status: "failed".into(),
            decision: None,
            score: None,
            confidence: None,
            reason: Some(error.clone()),
            matched_facts: Value::Array(Vec::new()),
            missing_info: Value::Array(Vec::new()),
            risk_flags: Value::Array(Vec::new()),
            vertical_fields: Value::Object(Map::new()),
            reviewed_at_ms: None,
            now_ms: now,
        },
    }
}

fn candidate_review_vertical_fields(review: &ai::AiCandidateReviewResult) -> Value {
    let mut object = Map::new();
    if let Some(value) = review.housing_arrangement.as_deref() {
        object.insert("housingArrangement".into(), Value::String(value.into()));
    }
    if let Some(value) = review.rent_or_price.as_deref() {
        object.insert("rentOrPrice".into(), Value::String(value.into()));
    }
    if let Some(value) = review.deposit.as_deref() {
        object.insert("deposit".into(), Value::String(value.into()));
    }
    if let Some(value) = review.agency_fee.as_deref() {
        object.insert("agencyFee".into(), Value::String(value.into()));
    }
    if let Some(value) = review.utilities.as_deref() {
        object.insert("utilities".into(), Value::String(value.into()));
    }
    if let Some(value) = review.cost_risk.as_deref() {
        object.insert("costRisk".into(), Value::String(value.into()));
    }
    Value::Object(object)
}

fn run_once(app: &AppHandle, shared: &SharedState, source_history: &SourceHistoryManager) -> bool {
    let did_work = run_once_with_review(
        shared,
        || events::emit_runtime_status(app, shared),
        ai::review_candidate,
        |item, result| {
            let _ = source_history.submit_ai_review_result(persistence_for_result(item, result));
        },
    );
    if did_work {
        events::emit_runtime_status(app, shared);
    }
    did_work
}

pub fn start(app: AppHandle, shared: SharedState, source_history: SourceHistoryManager) {
    thread::spawn(move || loop {
        if !run_once(&app, &shared, &source_history) {
            thread::sleep(Duration::from_millis(WORKER_IDLE_SLEEP_MS));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::{
        AiCandidateReviewResult, AiProviderConfig, AiProviderKind, CANDIDATE_REVIEW_PROMPT_VERSION,
    };
    use crate::config::{Browser, Config, Group, GroupSource, SlotAssign, DEFAULT_AI_PROFILE_ID};
    use crate::state::{AppState, RuntimeState, SourceDetail};
    use std::sync::{Arc, Mutex};

    fn worker_state() -> SharedState {
        let mut config = Config::default();
        config.groups.push(Group {
            id: "g1".into(),
            name: "NYC Apartments".into(),
            url: "https://web.telegram.org/k/#@nyc_apartments".into(),
            source: Some(GroupSource::Telegram),
            browser: Some(Browser::Chrome),
            created_at: 1,
        });
        config.slots.push(SlotAssign {
            slot: 1,
            group_id: "g1".into(),
            standby: false,
        });
        config.ai_providers.push(AiProviderConfig {
            id: "ai_provider".into(),
            kind: AiProviderKind::OpenAi,
            label: "Provider".into(),
            model: "gpt-test".into(),
            base_url: None,
            enabled: true,
            is_default: true,
            has_secret: false,
            created_at: 1,
            updated_at: 1,
        });
        config.ai_candidate_review_profiles.insert(
            DEFAULT_AI_PROFILE_ID.into(),
            crate::config::CandidateReviewProfileSettings {
                intent_text: "find no-fee rentals".into(),
                updated_at_ms: Some(1),
                provider_id: None,
                strictness: None,
                review_preset_id: None,
            },
        );
        config.ai_candidate_review_slots.insert(
            "g1".into(),
            crate::config::CandidateReviewSlotSettings {
                enabled: true,
                profile_id: Some(DEFAULT_AI_PROFILE_ID.into()),
                sort_mode: Some("ai".into()),
            },
        );
        SharedState(Arc::new(Mutex::new(AppState {
            config_path: std::path::PathBuf::new(),
            learning_path: std::path::PathBuf::new(),
            learning_lock: Arc::new(Mutex::new(())),
            config,
            runtime: RuntimeState::default(),
        })))
    }

    fn enqueue_one(shared: &SharedState) {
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
            Some(SourceDetail {
                diagnostics: serde_json::Value::Null,
                recent_matches: serde_json::json!([
                    {
                        "id": "post_1",
                        "keyword": "rent",
                        "text": "No-fee apartment near subway",
                        "link": "https://example.test/post/1?tracker=yes"
                    }
                ]),
                ..SourceDetail::default()
            }),
        );
        assert_eq!(outcome.candidate_review_candidates.len(), 1);
        assert_eq!(
            state.submit_candidate_review_queue_items(outcome.candidate_review_candidates),
            1
        );
    }

    #[test]
    fn worker_reviews_one_candidate_and_updates_runtime_snapshot_only() {
        let shared = worker_state();
        enqueue_one(&shared);
        let mut persisted = Vec::new();
        let did_work = run_once_with_review(
            &shared,
            || {},
            |request| {
                assert_eq!(request.provider.id, "ai_provider");
                assert_eq!(request.candidate_alias, "candidate_1");
                assert_eq!(request.intent_text, "find no-fee rentals");
                assert_eq!(request.candidate_text, "No-fee apartment near subway");
                assert_eq!(request.matched_keyword.as_deref(), Some("rent"));
                assert_eq!(request.source_kind.as_deref(), Some("telegram"));
                assert_eq!(request.card_label.as_deref(), Some("NYC Apartments"));
                assert!(!request.include_link);
                assert!(request.link.as_deref().unwrap().contains("tracker=yes"));
                Ok(AiCandidateReviewResult {
                    id: "candidate_1".into(),
                    decision: "strong".into(),
                    score: 88,
                    confidence: "high".into(),
                    reason: "Matches the intent.".into(),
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
            },
            |item, result| persisted.push(persistence_for_result(item, result)),
        );

        let state = shared.0.lock().unwrap();
        let snapshot = state.snapshot();
        let item = &snapshot.slots[0].source.as_ref().unwrap().recent_matches[0];
        let raw = &state.runtime.details[&1].recent_matches[0];

        assert!(did_work);
        assert!(state.runtime.candidate_review_queue.is_empty());
        assert_eq!(item["aiReviewStatus"].as_str(), Some("reviewed"));
        assert_eq!(item["aiScore"].as_u64(), Some(88));
        assert_eq!(item["aiDecision"].as_str(), Some("strong"));
        assert_eq!(item["aiReason"].as_str(), Some("Matches the intent."));
        assert!(raw.get("aiReviewStatus").is_none());
        assert_eq!(persisted.len(), 1);
        assert_eq!(persisted[0].status, "reviewed");
        assert_eq!(persisted[0].decision.as_deref(), Some("strong"));
        assert_eq!(persisted[0].score, Some(88));
        assert_eq!(persisted[0].profile_id, DEFAULT_AI_PROFILE_ID);
        assert_eq!(persisted[0].provider_id, "ai_provider");
        assert_eq!(persisted[0].model_id, "gpt-test");
        assert_eq!(persisted[0].prompt_version, CANDIDATE_REVIEW_PROMPT_VERSION);
        assert_eq!(persisted[0].source_kind, "telegram");
        assert_eq!(persisted[0].group_id, "g1");
        assert!(persisted[0].local_source_item_id.is_some());
        assert!(persisted[0].reviewed_at_ms.is_some());
    }

    #[test]
    fn worker_marks_invalid_review_failed_without_requeueing_same_generation() {
        let shared = worker_state();
        enqueue_one(&shared);
        let mut persisted = Vec::new();
        assert!(run_once_with_review(
            &shared,
            || {},
            |_| { Err("Candidate review shape is invalid.".into()) },
            |item, result| persisted.push(persistence_for_result(item, result)),
        ));

        let mut state = shared.0.lock().unwrap();
        let snapshot = state.snapshot();
        let item = &snapshot.slots[0].source.as_ref().unwrap().recent_matches[0];
        assert_eq!(item["aiReviewStatus"].as_str(), Some("failed"));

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
                    { "id": "post_1", "text": "No-fee apartment near subway" }
                ]),
                ..SourceDetail::default()
            }),
        );

        assert!(outcome.candidate_review_candidates.is_empty());
        assert!(state.runtime.candidate_review_queue.is_empty());
        assert_eq!(persisted.len(), 1);
        assert_eq!(persisted[0].status, "failed");
        assert_eq!(persisted[0].decision, None);
        assert_eq!(persisted[0].score, None);
        assert_eq!(
            persisted[0].reason.as_deref(),
            Some("Candidate review shape is invalid.")
        );
        assert_eq!(persisted[0].reviewed_at_ms, None);
    }

    #[test]
    fn worker_ignores_stale_completion_after_runtime_clear() {
        let shared = worker_state();
        enqueue_one(&shared);
        let item = shared
            .0
            .lock()
            .unwrap()
            .claim_next_candidate_review_job()
            .unwrap();
        {
            let mut state = shared.0.lock().unwrap();
            state.clear_all_candidate_reviews();
            assert!(!state.complete_candidate_review_job(
                &item,
                Ok(AiCandidateReviewResult {
                    id: "candidate_1".into(),
                    decision: "strong".into(),
                    score: 90,
                    confidence: "high".into(),
                    reason: "Old result.".into(),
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
            assert!(state.runtime.candidate_reviews.is_empty());
        }
    }

    #[test]
    fn worker_request_uses_current_prompt_version() {
        let shared = worker_state();
        enqueue_one(&shared);
        let item = shared
            .0
            .lock()
            .unwrap()
            .claim_next_candidate_review_job()
            .unwrap();
        assert_eq!(item.prompt_version, CANDIDATE_REVIEW_PROMPT_VERSION);
        assert_eq!(item.profile_id, DEFAULT_AI_PROFILE_ID);
        assert_eq!(item.provider_id, "ai_provider");
        assert_eq!(item.model_id, "gpt-test");
        assert!(item.local_source_item_id.is_some());
    }
}
