use crate::ai::{
    valid_provider_id, AiApplyHistoryRecord, AiFilterProfile, AiProviderConfig, AiProviderKind,
    AI_APPLY_HISTORY_MAX, OPENROUTER_BASE_URL,
};
use crate::ai_control::{AiAssistantJobModes, AiLearningSettings};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;

pub const DEFAULT_API_PORT: u16 = 17872;
pub const API_PORT_FALLBACK_END: u16 = 17876;
pub const DEFAULT_WORKSPACE_ACTIVE_LIMIT: u8 = 18;
pub const DEFAULT_AI_PROFILE_ID: &str = "profile_default";
pub const DEFAULT_AI_PROFILE_NAME: &str = "Default";
pub const MAX_STORED_AI_PROFILES: usize = 100;
const AI_PROFILE_ID_GENERATION_ATTEMPTS: usize = 8;
const MAX_CANDIDATE_REVIEW_INTENT_CHARS: usize = 1000;
const MAX_CANDIDATE_REVIEW_PRESET_ID_CHARS: usize = 80;

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Hash, Debug, Default)]
#[serde(rename_all = "lowercase")]
pub enum AiLocalProfileKind {
    Default,
    Custom,
    #[default]
    #[serde(other)]
    Unknown,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiLocalProfile {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub kind: AiLocalProfileKind,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub updated_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived_at: Option<u64>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiProfileState {
    pub profiles: Vec<AiLocalProfile>,
    pub archived_profiles: Vec<AiLocalProfile>,
    pub active_profile_id: String,
}

impl AiLocalProfile {
    fn default_profile(timestamp: u64) -> Self {
        Self {
            id: DEFAULT_AI_PROFILE_ID.into(),
            name: DEFAULT_AI_PROFILE_NAME.into(),
            kind: AiLocalProfileKind::Default,
            created_at: timestamp,
            updated_at: timestamp,
            archived_at: None,
        }
    }
}

pub fn default_active_ai_profile_id() -> String {
    DEFAULT_AI_PROFILE_ID.into()
}

pub fn api_port_candidates(preferred_port: u16) -> Vec<u16> {
    let mut ports = vec![DEFAULT_API_PORT];
    if preferred_port >= 1024 && !ports.contains(&preferred_port) {
        ports.push(preferred_port);
    }
    for port in (DEFAULT_API_PORT + 1)..=API_PORT_FALLBACK_END {
        if !ports.contains(&port) {
            ports.push(port);
        }
    }
    ports
}

pub fn default_ai_local_profiles() -> Vec<AiLocalProfile> {
    vec![AiLocalProfile::default_profile(now_ms())]
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CandidateReviewProfileSettings {
    pub intent_text: String,
    pub updated_at_ms: Option<u64>,
    pub provider_id: Option<String>,
    pub strictness: Option<String>,
    pub review_preset_id: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CandidateReviewSlotSettings {
    pub enabled: bool,
    pub profile_id: Option<String>,
    pub sort_mode: Option<String>,
}

pub fn default_candidate_review_profiles() -> HashMap<String, CandidateReviewProfileSettings> {
    let mut profiles = HashMap::new();
    profiles.insert(
        DEFAULT_AI_PROFILE_ID.into(),
        CandidateReviewProfileSettings::default(),
    );
    profiles
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Hash, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Browser {
    System,
    Chrome,
    Firefox,
    Edge,
    Brave,
}

impl Browser {
    pub fn display_name(&self) -> &'static str {
        match self {
            Browser::System => "System default",
            Browser::Chrome => "Chrome",
            Browser::Firefox => "Firefox",
            Browser::Edge => "Edge",
            Browser::Brave => "Brave",
        }
    }

    pub fn default_active_limit(&self) -> u8 {
        6
    }

    pub fn supports_workspace_windows(&self) -> bool {
        matches!(self, Browser::Chrome | Browser::Firefox | Browser::Edge)
    }
}

#[derive(Clone, PartialEq, Eq, Hash, Debug)]
pub enum GroupSource {
    Telegram,
    Facebook,
    Unsupported(String),
}

impl GroupSource {
    pub fn as_str(&self) -> &str {
        match self {
            GroupSource::Telegram => "telegram",
            GroupSource::Facebook => "facebook",
            GroupSource::Unsupported(value) => value.as_str(),
        }
    }

    pub fn from_source_text(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "telegram" => Some(GroupSource::Telegram),
            "facebook" => Some(GroupSource::Facebook),
            _ => None,
        }
    }

    pub fn from_storage_text(value: &str) -> Option<Self> {
        let value = value.trim().to_ascii_lowercase();
        if value.is_empty() {
            return None;
        }
        Some(match value.as_str() {
            "telegram" => GroupSource::Telegram,
            "facebook" => GroupSource::Facebook,
            _ => GroupSource::Unsupported(value),
        })
    }

    pub fn is_public_active(&self) -> bool {
        matches!(self, GroupSource::Telegram)
    }
}

impl Serialize for GroupSource {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(self.as_str())
    }
}

impl<'de> Deserialize<'de> for GroupSource {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let value = String::deserialize(deserializer)?;
        GroupSource::from_storage_text(&value)
            .ok_or_else(|| serde::de::Error::custom("source kind must be a non-empty string"))
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    pub id: String,
    pub name: String,
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<GroupSource>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub browser: Option<Browser>,
    pub created_at: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SlotAssign {
    pub slot: u8,
    pub group_id: String,
    pub standby: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LicenseConfig {
    pub activation_token: String,
    pub device_id: String,
    pub state: String,
    pub access_path: String,
    #[serde(default)]
    pub limits: serde_json::Value,
    #[serde(default)]
    pub current_period_end: Option<String>,
    #[serde(default)]
    pub grace_ends_at: Option<String>,
    #[serde(default)]
    pub pilot_ends_at: Option<String>,
    #[serde(default)]
    pub support_until: Option<String>,
    #[serde(default)]
    pub checked_at: Option<String>,
    #[serde(default)]
    pub refresh_after: Option<String>,
    #[serde(default)]
    pub offline_until: Option<String>,
    #[serde(default)]
    pub signed_entitlement: serde_json::Value,
    #[serde(default)]
    pub last_error: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    pub version: u32,
    pub theme: String,
    pub browser: Browser,
    pub active_limit_override: Option<u8>,
    pub api_port: u16,
    pub pairing_token: String,
    pub token_created_at: u64,
    pub groups: Vec<Group>,
    pub slots: Vec<SlotAssign>,
    pub ai_providers: Vec<AiProviderConfig>,
    pub ai_desired_profiles: HashMap<String, AiFilterProfile>,
    /// Local UX/debug history only. Profile memory lives in ai-learning.json.
    pub ai_apply_history: Vec<AiApplyHistoryRecord>,
    pub ai_assistant_job_modes: AiAssistantJobModes,
    pub ai_learning: AiLearningSettings,
    #[serde(default = "default_ai_local_profiles")]
    pub ai_local_profiles: Vec<AiLocalProfile>,
    #[serde(default = "default_active_ai_profile_id")]
    pub active_ai_profile_id: String,
    #[serde(default = "default_candidate_review_profiles")]
    pub ai_candidate_review_profiles: HashMap<String, CandidateReviewProfileSettings>,
    #[serde(default)]
    pub ai_candidate_review_slots: HashMap<String, CandidateReviewSlotSettings>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub license: Option<LicenseConfig>,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            version: 1,
            theme: "night".into(),
            browser: Browser::Chrome,
            active_limit_override: None,
            api_port: DEFAULT_API_PORT,
            pairing_token: String::new(),
            token_created_at: 0,
            groups: Vec::new(),
            slots: Vec::new(),
            ai_providers: Vec::new(),
            ai_desired_profiles: HashMap::new(),
            ai_apply_history: Vec::new(),
            ai_assistant_job_modes: AiAssistantJobModes::default(),
            ai_learning: AiLearningSettings::default(),
            ai_local_profiles: default_ai_local_profiles(),
            active_ai_profile_id: default_active_ai_profile_id(),
            ai_candidate_review_profiles: default_candidate_review_profiles(),
            ai_candidate_review_slots: HashMap::new(),
            license: None,
        }
    }
}

impl Config {
    pub fn repair_candidate_review_settings(&mut self, group_ids: &HashSet<String>) -> bool {
        let original_profiles = self.ai_candidate_review_profiles.clone();
        let original_slots = self.ai_candidate_review_slots.clone();
        let selectable_profile_ids: HashSet<String> = self
            .ai_local_profiles
            .iter()
            .filter(|profile| {
                profile.archived_at.is_none()
                    && matches!(
                        profile.kind,
                        AiLocalProfileKind::Default | AiLocalProfileKind::Custom
                    )
            })
            .map(|profile| profile.id.clone())
            .collect();

        for settings in self.ai_candidate_review_profiles.values_mut() {
            settings.intent_text = normalize_candidate_review_intent(&settings.intent_text);
            settings.provider_id =
                normalize_candidate_review_provider_id(settings.provider_id.as_deref());
            settings.strictness =
                normalize_candidate_review_strictness(settings.strictness.as_deref());
            settings.review_preset_id =
                normalize_candidate_review_preset_id(settings.review_preset_id.as_deref());
        }

        self.ai_candidate_review_profiles
            .entry(DEFAULT_AI_PROFILE_ID.into())
            .or_default();

        self.ai_candidate_review_slots
            .retain(|group_id, _| group_ids.contains(group_id));
        for settings in self.ai_candidate_review_slots.values_mut() {
            settings.profile_id = normalize_candidate_review_slot_profile_id(
                settings.profile_id.as_deref(),
                &selectable_profile_ids,
            );
            settings.sort_mode =
                normalize_candidate_review_sort_mode(settings.sort_mode.as_deref());
        }

        self.ai_candidate_review_profiles != original_profiles
            || self.ai_candidate_review_slots != original_slots
    }

    pub fn repair_candidate_review_settings_for_current_groups(&mut self) -> bool {
        let group_ids: HashSet<String> = self.groups.iter().map(|group| group.id.clone()).collect();
        self.repair_candidate_review_settings(&group_ids)
    }

    pub fn ensure_ai_local_profiles(&mut self) -> bool {
        let now = now_ms();
        let original_profiles = self.ai_local_profiles.clone();
        let original_active = self.active_ai_profile_id.clone();
        let mut repaired = Vec::new();
        let mut seen_ids = HashSet::new();
        let mut seen_active_names = HashSet::new();

        let default_template = self
            .ai_local_profiles
            .iter()
            .find(|profile| {
                profile.id == DEFAULT_AI_PROFILE_ID
                    || matches!(profile.kind, AiLocalProfileKind::Default)
            })
            .cloned();
        let default_name = default_template
            .as_ref()
            .and_then(|profile| normalize_ai_profile_name(&profile.name).ok())
            .unwrap_or_else(|| DEFAULT_AI_PROFILE_NAME.into());
        let default_created_at = default_template
            .as_ref()
            .map(|profile| profile.created_at)
            .filter(|timestamp| *timestamp > 0)
            .unwrap_or(now);
        let default_updated_at = default_template
            .as_ref()
            .map(|profile| profile.updated_at)
            .filter(|timestamp| *timestamp > 0)
            .unwrap_or(default_created_at);
        let default_profile = AiLocalProfile {
            id: DEFAULT_AI_PROFILE_ID.into(),
            name: default_name,
            kind: AiLocalProfileKind::Default,
            created_at: default_created_at,
            updated_at: default_updated_at,
            archived_at: None,
        };
        seen_ids.insert(default_profile.id.clone());
        seen_active_names.insert(profile_name_key(&default_profile.name));
        repaired.push(default_profile);

        for profile in &self.ai_local_profiles {
            if repaired.len() >= MAX_STORED_AI_PROFILES {
                break;
            }
            if profile.id == DEFAULT_AI_PROFILE_ID
                || matches!(
                    profile.kind,
                    AiLocalProfileKind::Default | AiLocalProfileKind::Unknown
                )
            {
                continue;
            }
            if !matches!(profile.kind, AiLocalProfileKind::Custom)
                || !valid_ai_local_profile_id(&profile.id)
                || !seen_ids.insert(profile.id.clone())
            {
                continue;
            }
            let Ok(name) = normalize_ai_profile_name(&profile.name) else {
                continue;
            };
            let name_key = profile_name_key(&name);
            if profile.archived_at.is_none() && !seen_active_names.insert(name_key) {
                continue;
            }
            let created_at = if profile.created_at > 0 {
                profile.created_at
            } else {
                now
            };
            let updated_at = if profile.updated_at > 0 {
                profile.updated_at
            } else {
                created_at
            };
            repaired.push(AiLocalProfile {
                id: profile.id.clone(),
                name,
                kind: AiLocalProfileKind::Custom,
                created_at,
                updated_at,
                archived_at: profile.archived_at,
            });
        }

        let active_valid = repaired.iter().any(|profile| {
            profile.id == self.active_ai_profile_id
                && profile.archived_at.is_none()
                && matches!(
                    profile.kind,
                    AiLocalProfileKind::Default | AiLocalProfileKind::Custom
                )
        });
        if !active_valid {
            self.active_ai_profile_id = DEFAULT_AI_PROFILE_ID.into();
        }
        self.ai_local_profiles = repaired;
        self.ai_local_profiles != original_profiles || self.active_ai_profile_id != original_active
    }

    pub fn ai_profile_state(&self) -> AiProfileState {
        let mut profiles: Vec<AiLocalProfile> = self
            .ai_local_profiles
            .iter()
            .filter(|profile| profile.archived_at.is_none())
            .cloned()
            .collect();
        profiles.sort_by(|a, b| match (a.kind, b.kind) {
            (AiLocalProfileKind::Default, AiLocalProfileKind::Default) => a.id.cmp(&b.id),
            (AiLocalProfileKind::Default, _) => std::cmp::Ordering::Less,
            (_, AiLocalProfileKind::Default) => std::cmp::Ordering::Greater,
            _ => b
                .updated_at
                .cmp(&a.updated_at)
                .then_with(|| a.id.cmp(&b.id)),
        });

        let mut archived_profiles: Vec<AiLocalProfile> = self
            .ai_local_profiles
            .iter()
            .filter(|profile| {
                profile.archived_at.is_some() && matches!(profile.kind, AiLocalProfileKind::Custom)
            })
            .cloned()
            .collect();
        archived_profiles.sort_by(|a, b| {
            b.archived_at
                .unwrap_or(0)
                .cmp(&a.archived_at.unwrap_or(0))
                .then_with(|| a.id.cmp(&b.id))
        });

        AiProfileState {
            profiles,
            archived_profiles,
            active_profile_id: self.active_ai_profile_id.clone(),
        }
    }

    pub fn ai_local_profile_is_available(&self, profile_id: &str) -> bool {
        let profile_id = profile_id.trim();
        self.ai_local_profiles.iter().any(|profile| {
            profile.id == profile_id
                && profile.archived_at.is_none()
                && matches!(
                    profile.kind,
                    AiLocalProfileKind::Default | AiLocalProfileKind::Custom
                )
        })
    }

    pub fn repaired_ai_profile_state(&mut self) -> (AiProfileState, bool) {
        let repaired = self.ensure_ai_local_profiles();
        (self.ai_profile_state(), repaired)
    }

    pub fn migrate_openrouter_custom_providers(&mut self) -> bool {
        let mut migrated = false;
        for provider in &mut self.ai_providers {
            let is_openrouter_url = provider
                .base_url
                .as_deref()
                .map(|url| {
                    url.trim()
                        .trim_end_matches('/')
                        .eq_ignore_ascii_case(OPENROUTER_BASE_URL)
                })
                .unwrap_or(false);
            if provider.kind == AiProviderKind::OpenAiCompatible && is_openrouter_url {
                provider.kind = AiProviderKind::OpenRouter;
                provider.base_url = None;
                migrated = true;
            }
        }
        migrated
    }

    pub fn create_ai_local_profile(&mut self, name: &str) -> Result<(), String> {
        self.ensure_ai_local_profiles();
        if self.ai_local_profiles.len() >= MAX_STORED_AI_PROFILES {
            return Err("Local profile limit reached.".into());
        }
        let name = normalize_ai_profile_name(name)?;
        if self.non_archived_profile_name_exists(&name, None) {
            return Err("A profile with this name already exists.".into());
        }
        let id = generate_ai_local_profile_id(&self.ai_local_profiles)?;
        let now = now_ms();
        self.ai_local_profiles.push(AiLocalProfile {
            id,
            name,
            kind: AiLocalProfileKind::Custom,
            created_at: now,
            updated_at: now,
            archived_at: None,
        });
        Ok(())
    }

    pub fn rename_ai_local_profile(&mut self, profile_id: &str, name: &str) -> Result<(), String> {
        self.ensure_ai_local_profiles();
        let profile_id = profile_id.trim();
        let name = normalize_ai_profile_name(name)?;
        let is_non_archived = self
            .ai_local_profiles
            .iter()
            .find(|profile| profile.id == profile_id)
            .map(|profile| profile.archived_at.is_none())
            .ok_or_else(|| "AI profile not found.".to_string())?;
        if is_non_archived && self.non_archived_profile_name_exists(&name, Some(profile_id)) {
            return Err("A profile with this name already exists.".into());
        }
        let profile = self
            .ai_local_profiles
            .iter_mut()
            .find(|profile| profile.id == profile_id)
            .ok_or_else(|| "AI profile not found.".to_string())?;
        profile.name = name;
        profile.updated_at = now_ms();
        Ok(())
    }

    pub fn select_ai_local_profile(&mut self, profile_id: &str) -> Result<(), String> {
        self.ensure_ai_local_profiles();
        let profile_id = profile_id.trim();
        let selectable = self
            .ai_local_profiles
            .iter()
            .any(|profile| profile.id == profile_id && profile.archived_at.is_none());
        if !selectable {
            return Err("AI profile is not available.".into());
        }
        self.active_ai_profile_id = profile_id.to_string();
        Ok(())
    }

    pub fn delete_ai_local_profile(&mut self, profile_id: &str) -> Result<(), String> {
        self.ensure_ai_local_profiles();
        let profile_id = profile_id.trim();
        self.validate_delete_ai_local_profile(profile_id)?;
        let before = self.ai_local_profiles.len();
        self.ai_local_profiles.retain(|profile| {
            !(profile.id == profile_id && matches!(profile.kind, AiLocalProfileKind::Custom))
        });
        if self.ai_local_profiles.len() == before {
            return Err("AI profile not found.".into());
        }
        self.purge_ai_apply_history_for_deleted_profile(profile_id);
        if self.active_ai_profile_id == profile_id {
            self.active_ai_profile_id = DEFAULT_AI_PROFILE_ID.into();
        }
        Ok(())
    }

    fn purge_ai_apply_history_for_deleted_profile(&mut self, profile_id: &str) {
        // Legacy records were not profile-scoped, so discard them on custom
        // profile deletion instead of guessing whether they belong to the user.
        self.ai_apply_history.retain(|record| {
            matches!(record.profile_id.as_deref(), Some(record_profile_id) if record_profile_id != profile_id)
        });
    }

    pub fn validate_delete_ai_local_profile(&self, profile_id: &str) -> Result<(), String> {
        let profile_id = profile_id.trim();
        if profile_id == DEFAULT_AI_PROFILE_ID {
            return Err("Default profile cannot be deleted.".into());
        }
        let profile = self
            .ai_local_profiles
            .iter()
            .find(|profile| profile.id == profile_id)
            .ok_or_else(|| "AI profile not found.".to_string())?;
        if !matches!(profile.kind, AiLocalProfileKind::Custom) {
            return Err("Only custom profiles can be deleted.".into());
        }
        Ok(())
    }

    fn non_archived_profile_name_exists(&self, name: &str, except_id: Option<&str>) -> bool {
        let key = profile_name_key(name);
        self.ai_local_profiles.iter().any(|profile| {
            profile.archived_at.is_none()
                && Some(profile.id.as_str()) != except_id
                && profile_name_key(&profile.name) == key
        })
    }

    pub fn effective_limit(&self) -> u8 {
        self.active_limit_override
            .unwrap_or(DEFAULT_WORKSPACE_ACTIVE_LIMIT)
            .max(1)
    }

    pub fn active_count(&self) -> usize {
        self.slots.iter().filter(|s| !s.standby).count()
    }

    pub fn slot_for_group(&self, group_id: &str) -> Option<&SlotAssign> {
        self.slots.iter().find(|s| s.group_id == group_id)
    }

    pub fn group_by_id(&self, group_id: &str) -> Option<&Group> {
        self.groups.iter().find(|g| g.id == group_id)
    }

    pub fn browser_for_group(&self, group_id: &str) -> Browser {
        self.group_by_id(group_id)
            .and_then(|group| group.browser)
            .unwrap_or(Browser::Chrome)
    }

    pub fn next_free_slot(&self) -> u8 {
        let mut slot = 1u8;
        while self.slots.iter().any(|s| s.slot == slot) {
            slot += 1;
        }
        slot
    }

    /// Auto-standby the newest active slots until the active count fits the
    /// effective limit. Returns the display names of groups moved to standby.
    pub fn enforce_limit(&mut self) -> Vec<String> {
        let limit = self.effective_limit() as usize;
        let mut moved = Vec::new();
        while self.active_count() > limit {
            let victim = self
                .slots
                .iter_mut()
                .filter(|s| !s.standby)
                .max_by_key(|s| s.slot);
            if let Some(slot) = victim {
                slot.standby = true;
                let id = slot.group_id.clone();
                if let Some(group) = self.groups.iter().find(|g| g.id == id) {
                    moved.push(group.name.clone());
                }
            } else {
                break;
            }
        }
        moved
    }

    pub fn reorder_slots_by_group_ids(
        &mut self,
        ordered_group_ids: &[String],
    ) -> Result<(), String> {
        if ordered_group_ids.len() != self.slots.len() {
            return Err("Workspace order changed — refresh and try again.".into());
        }
        if ordered_group_ids.len() > u8::MAX as usize {
            return Err("Too many workspace groups to reorder.".into());
        }

        let current: HashSet<&str> = self
            .slots
            .iter()
            .map(|slot| slot.group_id.as_str())
            .collect();
        let standby_by_group: HashMap<String, bool> = self
            .slots
            .iter()
            .map(|slot| (slot.group_id.clone(), slot.standby))
            .collect();
        let mut seen = HashSet::new();
        for group_id in ordered_group_ids {
            let group_id = group_id.trim();
            if group_id.is_empty() {
                return Err("Group id is required.".into());
            }
            if !current.contains(group_id) {
                return Err("Workspace order contains an unknown group.".into());
            }
            if !seen.insert(group_id.to_string()) {
                return Err("Workspace order contains a duplicate group.".into());
            }
        }
        if seen.len() != current.len() {
            return Err("Workspace order changed — refresh and try again.".into());
        }

        self.slots = ordered_group_ids
            .iter()
            .enumerate()
            .map(|(index, group_id)| SlotAssign {
                slot: index as u8 + 1,
                group_id: group_id.trim().to_string(),
                standby: *standby_by_group.get(group_id.trim()).unwrap_or(&false),
            })
            .collect();
        Ok(())
    }
}

pub fn validate_group_url(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err("Group URL is required.".into());
    }
    if monitor_target_for_url(trimmed).is_none() {
        return Err("Paste a Telegram Web group URL (https://web.telegram.org/…).".into());
    }
    Ok(trimmed.to_string())
}

/// Lowercased URL fragment (`#@user` / `#-123…`) used to match heartbeats to
/// groups across `/k/` and `/a/` Telegram Web variants.
pub fn url_fragment(url: &str) -> Option<String> {
    url.find('#')
        .map(|i| url[i..].trim_end_matches('/').to_ascii_lowercase())
        .filter(|f| f.len() > 1)
}

pub fn valid_telegram_fragment(value: &str) -> bool {
    let value = value.trim();
    if let Some(name) = value.strip_prefix("#@") {
        return (3..=64).contains(&name.len())
            && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
    }
    if let Some(id) = value.strip_prefix("#-") {
        return (3..=32).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit());
    }
    false
}

pub fn monitor_target_for_url(url: &str) -> Option<String> {
    if url.trim().starts_with("https://web.telegram.org/") {
        let fragment = url_fragment(url)?
            .trim_end_matches('/')
            .to_ascii_lowercase();
        if valid_telegram_fragment(&fragment) {
            return Some(fragment);
        }
    }
    None
}

pub fn source_for_monitor_target(target: &str) -> Option<GroupSource> {
    let target = target.trim().to_ascii_lowercase();
    if valid_telegram_fragment(&target) {
        Some(GroupSource::Telegram)
    } else {
        None
    }
}

pub fn source_for_url(url: &str) -> Option<GroupSource> {
    monitor_target_for_url(url).and_then(|target| source_for_monitor_target(&target))
}

pub fn normalize_monitor_target(value: &str) -> Option<String> {
    let value = value.trim().trim_end_matches('/');
    if value.starts_with("https://") {
        return monitor_target_for_url(value);
    }
    let lower = value.to_ascii_lowercase();
    if valid_telegram_fragment(&lower) {
        return Some(lower);
    }
    None
}

pub fn normalize_ai_profile_name(value: &str) -> Result<String, String> {
    if value.chars().any(|ch| ch.is_control()) {
        return Err("Profile name cannot include control characters.".into());
    }
    let normalized = value.split_whitespace().collect::<Vec<_>>().join(" ");
    if normalized.is_empty() {
        return Err("Profile name is required.".into());
    }
    if normalized.chars().count() > 60 {
        return Err("Profile name must be 60 characters or fewer.".into());
    }
    if ai_profile_name_has_private_marker(&normalized) {
        return Err("Profile name cannot include links, invite codes, tokens, or secrets.".into());
    }
    Ok(normalized)
}

fn ai_profile_name_has_private_marker(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    let compact: String = lower
        .chars()
        .filter(|ch| !ch.is_whitespace() && *ch != '-' && *ch != '_')
        .collect();
    let exact_markers = [
        "http://",
        "https://",
        "www.",
        "t.me/",
        "telegram.me/",
        "joinchat",
        "tg://",
        "facebook.com/",
        "fb.com/",
        "invite/",
        "access_token",
        "authtoken",
        "api_key",
        "api key",
        "apikey",
        "secret=",
        "bearer ",
        "sk-",
        "service_role",
        "license_key",
        "activation_token",
        "payment_token",
        "stripe_",
    ];
    if exact_markers.iter().any(|needle| lower.contains(needle)) {
        return true;
    }
    [
        "accesstoken",
        "authtoken",
        "apikey",
        "servicerole",
        "licensekey",
        "activationtoken",
        "paymenttoken",
    ]
    .iter()
    .any(|needle| compact.contains(needle))
}

fn profile_name_key(value: &str) -> String {
    value.trim().to_ascii_lowercase()
}

pub fn valid_ai_local_profile_id(value: &str) -> bool {
    value
        .strip_prefix("profile_")
        .map(|suffix| suffix.len() == 32 && suffix.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .unwrap_or(false)
}

pub(crate) fn generate_ai_local_profile_id_with<F>(
    profiles: &[AiLocalProfile],
    mut next_suffix: F,
) -> Result<String, String>
where
    F: FnMut() -> String,
{
    let existing: HashSet<&str> = profiles.iter().map(|profile| profile.id.as_str()).collect();
    for _ in 0..AI_PROFILE_ID_GENERATION_ATTEMPTS {
        let suffix = next_suffix();
        if suffix.len() == 32 && suffix.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            let id = format!("profile_{suffix}");
            if !existing.contains(id.as_str()) {
                return Ok(id);
            }
        }
    }
    Err("Could not create a unique AI profile id.".into())
}

fn generate_ai_local_profile_id(profiles: &[AiLocalProfile]) -> Result<String, String> {
    generate_ai_local_profile_id_with(profiles, || uuid::Uuid::new_v4().simple().to_string())
}

fn trim_and_cap_chars(value: &str, max_chars: usize) -> String {
    value.trim().chars().take(max_chars).collect()
}

fn normalize_candidate_review_intent(value: &str) -> String {
    trim_and_cap_chars(value, MAX_CANDIDATE_REVIEW_INTENT_CHARS)
}

fn normalize_candidate_review_provider_id(value: Option<&str>) -> Option<String> {
    let value = value.map(str::trim).filter(|value| !value.is_empty())?;
    if valid_provider_id(value) {
        Some(value.to_string())
    } else {
        None
    }
}

fn normalize_candidate_review_strictness(value: Option<&str>) -> Option<String> {
    match value.map(str::trim).filter(|value| !value.is_empty()) {
        Some(value) if value.eq_ignore_ascii_case("normal") => Some("normal".into()),
        Some(value) if value.eq_ignore_ascii_case("strict") => Some("strict".into()),
        _ => None,
    }
}

fn normalize_candidate_review_preset_id(value: Option<&str>) -> Option<String> {
    let value = value?.trim();
    if value.is_empty()
        || value.contains("://")
        || !value
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-' | '.' | ':'))
    {
        None
    } else {
        Some(
            value
                .chars()
                .take(MAX_CANDIDATE_REVIEW_PRESET_ID_CHARS)
                .collect(),
        )
    }
}

fn normalize_candidate_review_slot_profile_id(
    value: Option<&str>,
    selectable_profile_ids: &HashSet<String>,
) -> Option<String> {
    let value = value.map(str::trim).filter(|value| !value.is_empty())?;
    selectable_profile_ids
        .contains(value)
        .then(|| value.to_string())
}

fn normalize_candidate_review_sort_mode(value: Option<&str>) -> Option<String> {
    match value.map(str::trim).filter(|value| !value.is_empty()) {
        Some("time") => Some("time".into()),
        Some("ai") => Some("ai".into()),
        _ => None,
    }
}

pub fn load(path: &Path) -> Config {
    let mut config: Config = fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    if config.pairing_token.is_empty() {
        config.pairing_token = uuid::Uuid::new_v4().simple().to_string();
        config.token_created_at = now_ms();
    }
    if config.api_port == 0 {
        config.api_port = DEFAULT_API_PORT;
    }
    if config.theme != "night" && config.theme != "day" {
        config.theme = "night".into();
    }
    let group_ids: HashSet<String> = config.groups.iter().map(|group| group.id.clone()).collect();
    config
        .ai_desired_profiles
        .retain(|group_id, _| group_ids.contains(group_id));
    let len = config.ai_apply_history.len();
    if len > AI_APPLY_HISTORY_MAX {
        config.ai_apply_history.drain(..len - AI_APPLY_HISTORY_MAX);
    }
    config.migrate_openrouter_custom_providers();
    config.ensure_ai_local_profiles();
    config.repair_candidate_review_settings(&group_ids);
    config
}

pub fn save(path: &Path, config: &Config) -> Result<(), String> {
    let json = serde_json::to_string_pretty(config).map_err(|e| e.to_string())?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    write_config_temp_file(&tmp, &json)?;
    best_effort_user_only_permissions(&tmp);
    fs::rename(&tmp, path).map_err(|e| e.to_string())?;
    best_effort_user_only_permissions(path);
    Ok(())
}

#[cfg(unix)]
fn write_config_temp_file(path: &Path, contents: &str) -> Result<(), String> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;

    if path.exists() {
        fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .map_err(|e| e.to_string())?;
    file.write_all(contents.as_bytes())
        .map_err(|e| e.to_string())?;
    file.sync_all().map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(not(unix))]
fn write_config_temp_file(path: &Path, contents: &str) -> Result<(), String> {
    fs::write(path, contents).map_err(|e| e.to_string())
}

#[cfg(unix)]
fn best_effort_user_only_permissions(path: &Path) {
    use std::os::unix::fs::PermissionsExt;

    let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
fn best_effort_user_only_permissions(_path: &Path) {}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai_control::AiJobMode;
    use std::path::PathBuf;

    fn config_with_groups(n: u8, browser: Browser) -> Config {
        let mut config = Config {
            browser,
            ..Config::default()
        };
        for i in 1..=n {
            config.groups.push(Group {
                id: format!("g{i}"),
                name: format!("Group {i}"),
                url: format!("https://web.telegram.org/k/#@group{i}"),
                source: Some(GroupSource::Telegram),
                browser: Some(browser),
                created_at: 0,
            });
            let slot = config.next_free_slot();
            config.slots.push(SlotAssign {
                slot,
                group_id: format!("g{i}"),
                standby: false,
            });
        }
        config
    }

    fn temp_config_path(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "grpsignal-config-test-{}-{}",
            name,
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir.join("config.json")
    }

    #[test]
    fn api_port_candidates_try_default_then_fallback_range() {
        assert_eq!(
            api_port_candidates(DEFAULT_API_PORT),
            vec![17872, 17873, 17874, 17875, 17876]
        );
        assert_eq!(
            api_port_candidates(18000),
            vec![17872, 18000, 17873, 17874, 17875, 17876]
        );
    }

    fn custom_profile(
        id: &str,
        name: &str,
        updated_at: u64,
        archived_at: Option<u64>,
    ) -> AiLocalProfile {
        AiLocalProfile {
            id: id.into(),
            name: name.into(),
            kind: AiLocalProfileKind::Custom,
            created_at: updated_at.saturating_sub(1),
            updated_at,
            archived_at,
        }
    }

    fn apply_history_record(profile_id: Option<&str>, draft_goal: &str) -> AiApplyHistoryRecord {
        AiApplyHistoryRecord {
            schema_version: 1,
            policy_version: Some("ai-filter-profile-v1".into()),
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
            result: crate::ai::AiApplyAuditResult {
                success: true,
                rejected_reason: None,
            },
        }
    }

    fn candidate_review_profile(config: &Config) -> &CandidateReviewProfileSettings {
        config
            .ai_candidate_review_profiles
            .get(DEFAULT_AI_PROFILE_ID)
            .unwrap()
    }

    #[test]
    fn url_validation() {
        assert!(validate_group_url("https://web.telegram.org/k/#@foo").is_ok());
        assert!(validate_group_url("  https://web.telegram.org/a/#-123  ").is_ok());
        assert!(validate_group_url("https://telegram.org/k/#@foo").is_err());
        assert!(validate_group_url("http://web.telegram.org/k/#@foo").is_err());
        assert!(validate_group_url("https://example.test/groups/nyc.marketplace/").is_err());
        assert!(validate_group_url("https://example.test/profile.php?id=1").is_err());
        assert!(validate_group_url("").is_err());
    }

    #[test]
    fn old_config_without_ai_control_fields_loads_defaults() {
        let path = temp_config_path("old-ai-control");
        fs::write(
            &path,
            r#"{
              "version": 1,
              "theme": "night",
              "browser": "chrome",
              "activeLimitOverride": null,
              "apiPort": 17872,
              "pairingToken": "existing-token",
              "tokenCreatedAt": 1,
              "groups": [],
              "slots": [],
              "aiProviders": [],
              "aiDesiredProfiles": {},
              "aiApplyHistory": []
            }"#,
        )
        .unwrap();

        let config = load(&path);
        assert_eq!(
            config.ai_assistant_job_modes.group_selection,
            AiJobMode::Manual
        );
        assert_eq!(
            config.ai_assistant_job_modes.filter_drafting,
            AiJobMode::Manual
        );
        assert_eq!(
            config.ai_assistant_job_modes.candidate_review,
            AiJobMode::Manual
        );
        assert!(!config.ai_learning.enabled);
    }

    #[test]
    fn old_config_without_ai_profile_fields_loads_default_profile() {
        let path = temp_config_path("old-ai-profile");
        fs::write(
            &path,
            r#"{
              "version": 1,
              "theme": "night",
              "browser": "chrome",
              "activeLimitOverride": null,
              "apiPort": 17872,
              "pairingToken": "existing-token",
              "tokenCreatedAt": 1,
              "groups": [],
              "slots": [],
              "aiProviders": [],
              "aiDesiredProfiles": {},
              "aiApplyHistory": []
            }"#,
        )
        .unwrap();

        let config = load(&path);
        let state = config.ai_profile_state();

        assert_eq!(state.profiles.len(), 1);
        assert_eq!(state.profiles[0].id, DEFAULT_AI_PROFILE_ID);
        assert_eq!(state.profiles[0].kind, AiLocalProfileKind::Default);
        assert_eq!(state.profiles[0].name, DEFAULT_AI_PROFILE_NAME);
        assert_eq!(state.active_profile_id, DEFAULT_AI_PROFILE_ID);
    }

    #[test]
    fn candidate_review_config_missing_fields_loads_defaults() {
        let path = temp_config_path("candidate-review-old-config");
        fs::write(
            &path,
            r#"{
              "version": 1,
              "theme": "night",
              "browser": "chrome",
              "activeLimitOverride": null,
              "apiPort": 17872,
              "pairingToken": "existing-token",
              "tokenCreatedAt": 1,
              "groups": [],
              "slots": [],
              "aiProviders": [],
              "aiDesiredProfiles": {},
              "aiApplyHistory": []
            }"#,
        )
        .unwrap();

        let config = load(&path);

        assert!(config
            .ai_candidate_review_profiles
            .contains_key(DEFAULT_AI_PROFILE_ID));
        assert_eq!(
            candidate_review_profile(&config),
            &CandidateReviewProfileSettings::default()
        );
        assert!(config.ai_candidate_review_slots.is_empty());
    }

    #[test]
    fn candidate_review_config_repairs_empty_or_missing_default_profile() {
        for (name, profile_json) in [
            ("candidate-review-empty-profiles", "{}"),
            (
                "candidate-review-missing-default-profile",
                r#"{
                  "profile_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa": {
                    "intentText": "custom intent",
                    "updatedAtMs": 22,
                    "providerId": "ai_custom",
                    "strictness": "strict",
                    "reviewPresetId": "rental.v1"
                  }
                }"#,
            ),
        ] {
            let path = temp_config_path(name);
            fs::write(
                &path,
                format!(
                    r#"{{
                      "version": 1,
                      "theme": "night",
                      "browser": "chrome",
                      "activeLimitOverride": null,
                      "apiPort": 17872,
                      "pairingToken": "existing-token",
                      "tokenCreatedAt": 1,
                      "groups": [],
                      "slots": [],
                      "aiProviders": [],
                      "aiDesiredProfiles": {{}},
                      "aiApplyHistory": [],
                      "aiCandidateReviewProfiles": {profile_json},
                      "aiCandidateReviewSlots": {{}}
                    }}"#
                ),
            )
            .unwrap();

            let config = load(&path);

            assert!(config
                .ai_candidate_review_profiles
                .contains_key(DEFAULT_AI_PROFILE_ID));
            assert_eq!(
                candidate_review_profile(&config),
                &CandidateReviewProfileSettings::default()
            );
        }
    }

    #[test]
    fn candidate_review_config_default_profile_settings_round_trip() {
        let path = temp_config_path("candidate-review-default-profile-round-trip");
        let mut config = Config::default();
        config.ai_candidate_review_profiles.insert(
            DEFAULT_AI_PROFILE_ID.into(),
            CandidateReviewProfileSettings {
                intent_text: "  no-fee apartment near trains  ".into(),
                updated_at_ms: Some(123),
                provider_id: Some("  ai_provider  ".into()),
                strictness: Some(" STRICT ".into()),
                review_preset_id: Some(" rental.v1 ".into()),
            },
        );

        save(&path, &config).unwrap();
        let loaded = load(&path);
        let settings = candidate_review_profile(&loaded);

        assert_eq!(settings.intent_text, "no-fee apartment near trains");
        assert_eq!(settings.updated_at_ms, Some(123));
        assert_eq!(settings.provider_id.as_deref(), Some("ai_provider"));
        assert_eq!(settings.strictness.as_deref(), Some("strict"));
        assert_eq!(settings.review_preset_id.as_deref(), Some("rental.v1"));
    }

    #[test]
    fn candidate_review_config_preserves_multilingual_intent_text() {
        let path = temp_config_path("candidate-review-multilingual-intent");
        let intent = "ვეძებ ბინას საბურთალოზე; ищу квартиру без агента; busco piso cerca del metro; أبحث عن شقة قريبة; מחפש דירה ללא תיווך; 東京で駅近の部屋";
        let mut config = Config::default();
        config.ai_candidate_review_profiles.insert(
            DEFAULT_AI_PROFILE_ID.into(),
            CandidateReviewProfileSettings {
                intent_text: format!("  {intent}  "),
                updated_at_ms: Some(456),
                provider_id: None,
                strictness: None,
                review_preset_id: None,
            },
        );

        save(&path, &config).unwrap();
        let loaded = load(&path);
        let settings = candidate_review_profile(&loaded);

        assert_eq!(settings.intent_text, intent);
        assert_eq!(settings.updated_at_ms, Some(456));
    }

    #[test]
    fn candidate_review_config_per_slot_settings_round_trip_by_group_id() {
        let path = temp_config_path("candidate-review-slot-round-trip");
        let mut config = config_with_groups(1, Browser::Chrome);
        config.ai_candidate_review_slots.insert(
            "g1".into(),
            CandidateReviewSlotSettings {
                enabled: true,
                profile_id: Some(DEFAULT_AI_PROFILE_ID.into()),
                sort_mode: Some("ai".into()),
            },
        );

        save(&path, &config).unwrap();
        let loaded = load(&path);
        let settings = loaded.ai_candidate_review_slots.get("g1").unwrap();

        assert!(settings.enabled);
        assert_eq!(settings.profile_id.as_deref(), Some(DEFAULT_AI_PROFILE_ID));
        assert_eq!(settings.sort_mode.as_deref(), Some("ai"));
    }

    #[test]
    fn candidate_review_config_keeps_custom_slot_profile_id_when_profile_exists() {
        let path = temp_config_path("candidate-review-custom-slot-profile");
        let mut config = config_with_groups(1, Browser::Chrome);
        config.ai_local_profiles.push(custom_profile(
            "profile_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "NYC rentals",
            10,
            None,
        ));
        config.ai_candidate_review_slots.insert(
            "g1".into(),
            CandidateReviewSlotSettings {
                enabled: true,
                profile_id: Some("profile_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into()),
                sort_mode: Some("ai".into()),
            },
        );

        save(&path, &config).unwrap();
        let loaded = load(&path);
        let settings = loaded.ai_candidate_review_slots.get("g1").unwrap();

        assert!(settings.enabled);
        assert_eq!(
            settings.profile_id.as_deref(),
            Some("profile_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
        );
        assert_eq!(settings.sort_mode.as_deref(), Some("ai"));
    }

    #[test]
    fn candidate_review_config_drops_stale_slot_keys_after_group_repair() {
        let path = temp_config_path("candidate-review-stale-slot");
        fs::write(
            &path,
            r#"{
              "version": 1,
              "theme": "night",
              "browser": "chrome",
              "activeLimitOverride": null,
              "apiPort": 17872,
              "pairingToken": "existing-token",
              "tokenCreatedAt": 1,
              "groups": [
                {
                  "id": "valid_group_id",
                  "name": "Valid group",
                  "url": "https://web.telegram.org/k/#@valid_group",
                  "source": "telegram",
                  "browser": "chrome",
                  "createdAt": 1
                }
              ],
              "slots": [
                { "slot": 1, "groupId": "valid_group_id", "standby": false }
              ],
              "aiProviders": [],
              "aiDesiredProfiles": {},
              "aiApplyHistory": [],
              "aiCandidateReviewProfiles": {},
              "aiCandidateReviewSlots": {
                "valid_group_id": { "enabled": true, "profileId": "profile_default" },
                "stale_group_id": { "enabled": true, "profileId": "profile_default" }
              }
            }"#,
        )
        .unwrap();

        let config = load(&path);

        assert!(config
            .ai_candidate_review_slots
            .contains_key("valid_group_id"));
        assert!(!config
            .ai_candidate_review_slots
            .contains_key("stale_group_id"));
        assert_eq!(config.ai_candidate_review_slots.len(), 1);
    }

    #[test]
    fn candidate_review_config_invalid_slot_profile_id_repairs_to_null() {
        let path = temp_config_path("candidate-review-invalid-slot-profile");
        let mut config = config_with_groups(1, Browser::Chrome);
        config.ai_candidate_review_slots.insert(
            "g1".into(),
            CandidateReviewSlotSettings {
                enabled: true,
                profile_id: Some("profile_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into()),
                sort_mode: Some("sometimes".into()),
            },
        );

        save(&path, &config).unwrap();
        let loaded = load(&path);
        let settings = loaded.ai_candidate_review_slots.get("g1").unwrap();

        assert!(settings.enabled);
        assert_eq!(settings.profile_id, None);
        assert_eq!(settings.sort_mode, None);
    }

    #[test]
    fn candidate_review_config_optional_strings_normalize_predictably() {
        let path = temp_config_path("candidate-review-optional-normalization");
        let mut config = Config::default();
        config.ai_candidate_review_profiles.insert(
            DEFAULT_AI_PROFILE_ID.into(),
            CandidateReviewProfileSettings {
                intent_text: "  Find owner listings  ".into(),
                updated_at_ms: Some(77),
                provider_id: Some("  ai_keep  ".into()),
                strictness: Some(" Normal ".into()),
                review_preset_id: Some(" candidateReview.base ".into()),
            },
        );

        save(&path, &config).unwrap();
        let loaded = load(&path);
        let settings = candidate_review_profile(&loaded);

        assert_eq!(settings.intent_text, "Find owner listings");
        assert_eq!(settings.provider_id.as_deref(), Some("ai_keep"));
        assert_eq!(settings.strictness.as_deref(), Some("normal"));
        assert_eq!(
            settings.review_preset_id.as_deref(),
            Some("candidateReview.base")
        );

        let mut empty_config = Config::default();
        empty_config.ai_candidate_review_profiles.insert(
            DEFAULT_AI_PROFILE_ID.into(),
            CandidateReviewProfileSettings {
                intent_text: "   ".into(),
                updated_at_ms: Some(88),
                provider_id: Some("   ".into()),
                strictness: Some("unknown".into()),
                review_preset_id: Some(" https://example.com/preset ".into()),
            },
        );
        let group_ids = HashSet::new();
        empty_config.repair_candidate_review_settings(&group_ids);
        let settings = candidate_review_profile(&empty_config);

        assert_eq!(settings.intent_text, "");
        assert_eq!(settings.updated_at_ms, Some(88));
        assert_eq!(settings.provider_id, None);
        assert_eq!(settings.strictness, None);
        assert_eq!(settings.review_preset_id, None);
    }

    #[test]
    fn candidate_review_config_oversized_fields_are_capped_or_cleared() {
        let mut config = Config::default();
        config.ai_candidate_review_profiles.insert(
            DEFAULT_AI_PROFILE_ID.into(),
            CandidateReviewProfileSettings {
                intent_text: "x".repeat(MAX_CANDIDATE_REVIEW_INTENT_CHARS + 25),
                updated_at_ms: None,
                provider_id: Some("p".repeat(81)),
                strictness: Some("very-strict".into()),
                review_preset_id: Some("p".repeat(MAX_CANDIDATE_REVIEW_PRESET_ID_CHARS + 25)),
            },
        );
        let group_ids = HashSet::new();

        config.repair_candidate_review_settings(&group_ids);
        let settings = candidate_review_profile(&config);

        assert_eq!(
            settings.intent_text.chars().count(),
            MAX_CANDIDATE_REVIEW_INTENT_CHARS
        );
        assert_eq!(settings.provider_id, None);
        assert_eq!(settings.strictness, None);
        assert_eq!(
            settings.review_preset_id.as_ref().unwrap().chars().count(),
            MAX_CANDIDATE_REVIEW_PRESET_ID_CHARS
        );
    }

    #[test]
    fn ai_profile_repair_normalizes_default_duplicates_and_active_id() {
        let mut config = Config::default();
        config.active_ai_profile_id = "missing".into();
        config.ai_local_profiles = vec![
            AiLocalProfile {
                id: "profile_default".into(),
                name: "  ".into(),
                kind: AiLocalProfileKind::Custom,
                created_at: 0,
                updated_at: 0,
                archived_at: Some(10),
            },
            AiLocalProfile {
                id: "profile_bad_default".into(),
                name: "Custom default".into(),
                kind: AiLocalProfileKind::Default,
                created_at: 4,
                updated_at: 5,
                archived_at: None,
            },
            custom_profile(
                "profile_11111111111111111111111111111111",
                "Search A",
                20,
                None,
            ),
            custom_profile(
                "profile_11111111111111111111111111111111",
                "Duplicate id",
                30,
                None,
            ),
            custom_profile("not_valid", "Invalid id", 40, None),
            AiLocalProfile {
                id: "profile_22222222222222222222222222222222".into(),
                name: "Unknown kind".into(),
                kind: AiLocalProfileKind::Unknown,
                created_at: 50,
                updated_at: 50,
                archived_at: None,
            },
        ];

        let (state, repaired) = config.repaired_ai_profile_state();

        assert!(repaired);
        assert_eq!(
            state
                .profiles
                .iter()
                .filter(|profile| profile.id == DEFAULT_AI_PROFILE_ID)
                .count(),
            1
        );
        assert_eq!(state.profiles[0].id, DEFAULT_AI_PROFILE_ID);
        assert_eq!(state.profiles[0].kind, AiLocalProfileKind::Default);
        assert_eq!(state.profiles[0].name, DEFAULT_AI_PROFILE_NAME);
        assert_eq!(state.active_profile_id, DEFAULT_AI_PROFILE_ID);
        assert_eq!(
            state
                .profiles
                .iter()
                .filter(|profile| profile.id == "profile_11111111111111111111111111111111")
                .count(),
            1
        );
        assert!(!state
            .profiles
            .iter()
            .any(|profile| profile.id == "not_valid"));
    }

    #[test]
    fn default_profile_can_be_renamed_but_not_deleted() {
        let mut config = Config::default();

        config
            .rename_ai_local_profile(DEFAULT_AI_PROFILE_ID, "Main profile")
            .unwrap();
        let default = config
            .ai_local_profiles
            .iter()
            .find(|profile| profile.id == DEFAULT_AI_PROFILE_ID)
            .unwrap();
        assert_eq!(default.name, "Main profile");
        assert_eq!(default.kind, AiLocalProfileKind::Default);
        assert!(config
            .delete_ai_local_profile(DEFAULT_AI_PROFILE_ID)
            .is_err());
    }

    #[test]
    fn ai_profile_create_limit_counts_archived_and_delete_frees_slot() {
        let mut config = Config::default();
        for index in 0..(MAX_STORED_AI_PROFILES - 1) {
            let id = format!("profile_{index:032x}");
            config.ai_local_profiles.push(custom_profile(
                &id,
                &format!("Profile {index}"),
                index as u64 + 1,
                if index % 2 == 0 { Some(100) } else { None },
            ));
        }
        assert!(config.create_ai_local_profile("Overflow").is_err());
        let archived_id = config
            .ai_local_profiles
            .iter()
            .find(|profile| profile.archived_at.is_some())
            .unwrap()
            .id
            .clone();
        config.delete_ai_local_profile(&archived_id).unwrap();
        config.create_ai_local_profile("Now fits").unwrap();
    }

    #[test]
    fn ai_profile_id_generation_retries_collisions() {
        let profiles = vec![custom_profile(
            "profile_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "Taken",
            1,
            Some(2),
        )];
        let mut suffixes = vec![
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_string(),
            "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".to_string(),
        ]
        .into_iter();

        let id = generate_ai_local_profile_id_with(&profiles, || suffixes.next().unwrap()).unwrap();

        assert_eq!(id, "profile_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
    }

    #[test]
    fn ai_profile_rename_validates_names_and_updates_timestamp() {
        let mut config = Config::default();
        config.ai_local_profiles.push(custom_profile(
            "profile_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "Apartment deals",
            1,
            None,
        ));
        let before = config.ai_local_profiles[1].updated_at;

        config
            .rename_ai_local_profile("profile_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "Telegram rooms")
            .unwrap();
        let updated = config
            .ai_local_profiles
            .iter()
            .find(|profile| profile.id == "profile_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
            .unwrap();
        assert_eq!(updated.name, "Telegram rooms");
        assert!(updated.updated_at >= before);
        assert!(config
            .rename_ai_local_profile(DEFAULT_AI_PROFILE_ID, "Telegram rooms")
            .is_err());
        assert!(config
            .rename_ai_local_profile(
                "profile_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                "https://example.com/secret",
            )
            .is_err());
    }

    #[test]
    fn archived_names_can_be_reused_by_new_profiles() {
        let mut config = Config::default();
        let archived_id = "profile_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        config
            .ai_local_profiles
            .push(custom_profile(archived_id, "Deals", 1, Some(2)));

        config.create_ai_local_profile("Deals").unwrap();
    }

    #[test]
    fn delete_active_profile_falls_back_only_to_default() {
        let mut config = Config::default();
        let id = "profile_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        config
            .ai_local_profiles
            .push(custom_profile(id, "Search profile", 1, None));
        config.select_ai_local_profile(id).unwrap();

        config.delete_ai_local_profile(id).unwrap();
        assert_eq!(config.active_ai_profile_id, DEFAULT_AI_PROFILE_ID);
        assert!(!config
            .ai_local_profiles
            .iter()
            .any(|profile| profile.id == id));
    }

    #[test]
    fn delete_profile_purges_scoped_and_legacy_ai_apply_history() {
        let mut config = Config::default();
        let deleted_id = "profile_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        let kept_id = "profile_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        config
            .ai_local_profiles
            .push(custom_profile(deleted_id, "Delete", 1, None));
        config
            .ai_local_profiles
            .push(custom_profile(kept_id, "Keep", 2, None));
        config.active_ai_profile_id = deleted_id.into();
        config.ai_apply_history = vec![
            apply_history_record(Some(deleted_id), "deleted profile draft goal"),
            apply_history_record(None, "legacy unscoped draft goal"),
            apply_history_record(Some(kept_id), "kept profile draft goal"),
        ];

        config.delete_ai_local_profile(deleted_id).unwrap();

        assert_eq!(config.ai_apply_history.len(), 1);
        assert_eq!(
            config.ai_apply_history[0].profile_id.as_deref(),
            Some(kept_id)
        );
        let saved = serde_json::to_value(&config).unwrap();
        let history = saved
            .get("aiApplyHistory")
            .expect("history serializes")
            .to_string();
        assert!(!history.contains(deleted_id));
        assert!(!history.contains("deleted profile draft goal"));
        assert!(!history.contains("legacy unscoped draft goal"));
        assert!(history.contains(kept_id));
        assert!(history.contains("kept profile draft goal"));
    }

    #[test]
    fn ai_profile_state_orders_active_and_archived_profiles() {
        let mut config = Config::default();
        config.ai_local_profiles = vec![
            AiLocalProfile::default_profile(1),
            custom_profile(
                "profile_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                "Older",
                10,
                None,
            ),
            custom_profile(
                "profile_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
                "Newer",
                30,
                None,
            ),
            custom_profile(
                "profile_cccccccccccccccccccccccccccccccc",
                "Archived old",
                40,
                Some(5),
            ),
            custom_profile(
                "profile_dddddddddddddddddddddddddddddddd",
                "Archived new",
                50,
                Some(9),
            ),
        ];
        config.ensure_ai_local_profiles();

        let state = config.ai_profile_state();

        let profile_names: Vec<&str> = state
            .profiles
            .iter()
            .map(|profile| profile.name.as_str())
            .collect();
        assert_eq!(profile_names, vec!["Default", "Newer", "Older"]);
        let archived_names: Vec<&str> = state
            .archived_profiles
            .iter()
            .map(|profile| profile.name.as_str())
            .collect();
        assert_eq!(archived_names, vec!["Archived new", "Archived old"]);
    }

    #[test]
    fn ai_profile_name_validation_allows_human_names_and_rejects_private_markers() {
        assert_eq!(
            normalize_ai_profile_name("  Apartment   deals  ").unwrap(),
            "Apartment deals"
        );
        assert_eq!(
            normalize_ai_profile_name("Telegram rooms").unwrap(),
            "Telegram rooms"
        );
        assert_eq!(
            normalize_ai_profile_name("License plate search").unwrap(),
            "License plate search"
        );
        assert_eq!(
            normalize_ai_profile_name("Basketball tickets").unwrap(),
            "Basketball tickets"
        );
        assert!(normalize_ai_profile_name("https://t.me/joinchat/abc").is_err());
        assert!(normalize_ai_profile_name("api_key sk-123").is_err());
        assert!(normalize_ai_profile_name("access_token=abc").is_err());
        assert!(normalize_ai_profile_name("bad\u{0007}name").is_err());
    }

    #[test]
    fn select_rejects_unknown_archived_and_deleted_profiles() {
        let mut config = Config::default();
        let id = "profile_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        config
            .ai_local_profiles
            .push(custom_profile(id, "Archived", 1, Some(2)));

        assert!(config.select_ai_local_profile("missing").is_err());
        assert!(config.select_ai_local_profile(id).is_err());
        config.delete_ai_local_profile(id).unwrap();
        assert!(config.select_ai_local_profile(id).is_err());
    }

    #[test]
    fn serialized_ai_profile_contains_only_allowed_fields() {
        let profile = custom_profile(
            "profile_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "Local profile",
            2,
            Some(3),
        );
        let value = serde_json::to_value(&profile).unwrap();
        let object = value.as_object().unwrap();
        let keys: HashSet<&str> = object.keys().map(|key| key.as_str()).collect();
        assert_eq!(
            keys,
            HashSet::from(["id", "name", "kind", "createdAt", "updatedAt", "archivedAt"])
        );
    }

    #[test]
    fn config_serializes_ai_profile_metadata_with_camel_case_fields() {
        let mut config = Config::default();
        config.ai_local_profiles = vec![custom_profile(
            "profile_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "Local profile",
            2,
            Some(3),
        )];
        config.active_ai_profile_id = "profile_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into();
        let value = serde_json::to_value(&config).unwrap();

        assert!(value.get("aiLocalProfiles").is_some());
        assert!(value.get("activeAiProfileId").is_some());
        assert!(value.get("aiCandidateReviewProfiles").is_some());
        assert!(value.get("aiCandidateReviewSlots").is_some());
        assert!(value.get("ai_local_profiles").is_none());
        assert!(value.get("active_ai_profile_id").is_none());
        assert!(value.get("ai_candidate_review_profiles").is_none());
        assert!(value.get("ai_candidate_review_slots").is_none());
        let profile = &value["aiLocalProfiles"][0];
        assert!(profile.get("createdAt").is_some());
        assert!(profile.get("updatedAt").is_some());
        assert!(profile.get("archivedAt").is_some());
        assert!(profile.get("created_at").is_none());
        assert!(profile.get("updated_at").is_none());
        assert!(profile.get("archived_at").is_none());
    }

    #[test]
    fn ai_control_settings_persist_across_reload() {
        let path = temp_config_path("ai-control-persist");
        let mut config = Config::default();
        config.ai_assistant_job_modes.group_selection = AiJobMode::Auto;
        config.ai_learning.enabled = true;

        save(&path, &config).unwrap();
        let loaded = load(&path);

        assert_eq!(
            loaded.ai_assistant_job_modes.group_selection,
            AiJobMode::Auto
        );
        assert_eq!(
            loaded.ai_assistant_job_modes.filter_drafting,
            AiJobMode::Manual
        );
        assert!(loaded.ai_learning.enabled);
    }

    #[cfg(unix)]
    #[test]
    fn config_save_writes_user_only_permissions() {
        use std::os::unix::fs::PermissionsExt;

        let path = temp_config_path("config-permissions");
        let tmp = path.with_extension("json.tmp");
        fs::write(&tmp, "{}").unwrap();
        fs::set_permissions(&tmp, fs::Permissions::from_mode(0o644)).unwrap();

        save(&path, &Config::default()).unwrap();

        let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        assert!(!tmp.exists());
    }

    #[test]
    fn config_serialization_does_not_include_provider_api_keys() {
        let mut config = Config::default();
        config.ai_providers.push(AiProviderConfig {
            id: "ai_test".into(),
            kind: crate::ai::AiProviderKind::OpenAi,
            label: "OpenAI".into(),
            model: "gpt-4.1-mini".into(),
            base_url: None,
            enabled: true,
            is_default: true,
            has_secret: true,
            created_at: 1,
            updated_at: 2,
        });
        let json = serde_json::to_string(&config).unwrap();
        assert!(!json.contains("apiKey"));
        assert!(!json.contains("secret"));
    }

    #[test]
    fn openrouter_custom_provider_migrates_to_dedicated_kind_on_load() {
        let path = temp_config_path("openrouter-provider-migration");
        fs::write(
            &path,
            r#"{
              "version": 1,
              "theme": "night",
              "browser": "chrome",
              "activeLimitOverride": null,
              "apiPort": 17872,
              "pairingToken": "existing-token",
              "tokenCreatedAt": 1,
              "groups": [],
              "slots": [],
              "aiProviders": [
                {
                  "id": "ai_openrouter",
                  "kind": "openAiCompatible",
                  "label": "OpenRouter",
                  "model": "google/gemma-4-26b-a4b-it:free",
                  "baseUrl": "https://openrouter.ai/api/v1/",
                  "enabled": true,
                  "isDefault": true,
                  "hasSecret": true,
                  "createdAt": 1,
                  "updatedAt": 2
                }
              ],
              "aiDesiredProfiles": {},
              "aiApplyHistory": []
            }"#,
        )
        .unwrap();

        let config = load(&path);

        assert_eq!(
            config.ai_providers[0].kind,
            crate::ai::AiProviderKind::OpenRouter
        );
        assert_eq!(config.ai_providers[0].base_url, None);
    }

    #[test]
    fn fragment_matching() {
        assert_eq!(
            url_fragment("https://web.telegram.org/k/#@Foo"),
            Some("#@foo".into())
        );
        assert_eq!(
            url_fragment("https://web.telegram.org/a/#-5186127597"),
            Some("#-5186127597".into())
        );
        assert_eq!(url_fragment("https://web.telegram.org/k/"), None);
    }

    #[test]
    fn monitor_target_normalization() {
        assert_eq!(
            monitor_target_for_url("https://web.telegram.org/k/#@Foo"),
            Some("#@foo".into())
        );
        assert_eq!(
            monitor_target_for_url("https://example.test/groups/NYC.Market/permalink/1"),
            None
        );
        assert_eq!(normalize_monitor_target("EXAMPLE:GROUPS/NYC.Market/"), None);
        assert_eq!(
            source_for_monitor_target("#@group1"),
            Some(GroupSource::Telegram)
        );
        assert_eq!(source_for_monitor_target("fb:groups/group1"), None);
        assert!(normalize_monitor_target("fb:groups/__proto__/evil").is_none());
        assert!(normalize_monitor_target("#__proto__").is_none());
    }

    #[test]
    fn old_facebook_and_unknown_source_values_load_without_repairing_away() {
        let path = temp_config_path("old-unsupported-sources");
        fs::write(
            &path,
            r#"{
              "version": 1,
              "theme": "night",
              "browser": "chrome",
              "activeLimitOverride": null,
              "apiPort": 17872,
              "pairingToken": "existing-token",
              "tokenCreatedAt": 1,
              "groups": [
                {
                  "id": "old_facebook",
                  "name": "Old unsupported source",
                  "url": "https://www.facebook.com/groups/legacy",
                  "source": "facebook",
                  "browser": "chrome",
                  "createdAt": 1
                },
                {
                  "id": "old_unknown",
                  "name": "Old unknown source",
                  "url": "https://example.test/source",
                  "source": "legacy_custom_source",
                  "browser": "chrome",
                  "createdAt": 2
                }
              ],
              "slots": [
                { "slot": 1, "groupId": "old_facebook", "standby": false },
                { "slot": 2, "groupId": "old_unknown", "standby": true }
              ]
            }"#,
        )
        .unwrap();

        let loaded = load(&path);

        assert_eq!(loaded.groups.len(), 2);
        assert_eq!(loaded.slots.len(), 2);
        assert_eq!(loaded.groups[0].source, Some(GroupSource::Facebook));
        assert_eq!(
            loaded.groups[1].source,
            Some(GroupSource::Unsupported("legacy_custom_source".into()))
        );
    }

    #[test]
    fn limits_per_browser() {
        assert_eq!(Browser::Chrome.default_active_limit(), 6);
        assert_eq!(Browser::Firefox.default_active_limit(), 6);
        assert_eq!(Browser::Brave.default_active_limit(), 6);
        assert_eq!(Browser::System.default_active_limit(), 6);
        assert_eq!(Config::default().effective_limit(), 18);
    }

    #[test]
    fn enforce_limit_moves_newest_to_standby() {
        let mut config = config_with_groups(19, Browser::Chrome);
        let moved = config.enforce_limit();
        assert_eq!(moved, vec!["Group 19".to_string()]);
        assert_eq!(config.active_count(), 18);
        assert!(config.slot_for_group("g19").unwrap().standby);
    }

    #[test]
    fn enforce_limit_respects_override() {
        let mut config = config_with_groups(8, Browser::Chrome);
        config.active_limit_override = Some(18);
        assert!(config.enforce_limit().is_empty());
        assert_eq!(config.active_count(), 8);
    }

    #[test]
    fn eighteen_active_fit_default_limit() {
        let mut config = config_with_groups(18, Browser::Firefox);
        assert!(config.enforce_limit().is_empty());
        assert_eq!(config.active_count(), 18);
    }

    #[test]
    fn next_free_slot_fills_gaps() {
        let mut config = config_with_groups(3, Browser::Chrome);
        config.slots.retain(|s| s.slot != 2);
        assert_eq!(config.next_free_slot(), 2);
    }

    #[test]
    fn reorder_slots_preserves_group_state() {
        let mut config = config_with_groups(3, Browser::Chrome);
        config.slots[1].standby = true;

        config
            .reorder_slots_by_group_ids(&["g3".into(), "g1".into(), "g2".into()])
            .unwrap();

        let pairs: Vec<(&str, u8, bool)> = config
            .slots
            .iter()
            .map(|slot| (slot.group_id.as_str(), slot.slot, slot.standby))
            .collect();
        assert_eq!(
            pairs,
            vec![("g3", 1, false), ("g1", 2, false), ("g2", 3, true)]
        );
    }

    #[test]
    fn reorder_slots_rejects_invalid_orders() {
        let mut config = config_with_groups(3, Browser::Chrome);
        assert!(config
            .reorder_slots_by_group_ids(&["g1".into(), "g1".into(), "g3".into()])
            .is_err());
        assert!(config
            .reorder_slots_by_group_ids(&["g1".into(), "g2".into(), "missing".into()])
            .is_err());
        assert!(config
            .reorder_slots_by_group_ids(&["g1".into(), "g2".into()])
            .is_err());
    }
}
