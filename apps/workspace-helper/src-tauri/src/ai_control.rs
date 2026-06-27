use serde::{Deserialize, Serialize};

pub const AI_RECIPE_VERSION: u32 = 1;
pub const AI_RECIPE_SCHEMA_VERSION: u32 = 1;
pub const AI_RECIPE_VALIDATION_VERSION: u32 = 1;

pub const GROUP_SELECTION_RECIPE_ID: &str = "groupSelection.base";
pub const FILTER_DRAFTING_RECIPE_ID: &str = "filterDrafting.base";
pub const CANDIDATE_REVIEW_RECIPE_ID: &str = "candidateReview.base";

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum AiJobMode {
    Manual,
    Auto,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AiAssistantJobModes {
    pub group_selection: AiJobMode,
    pub filter_drafting: AiJobMode,
    pub candidate_review: AiJobMode,
}

impl Default for AiAssistantJobModes {
    fn default() -> Self {
        Self {
            group_selection: AiJobMode::Manual,
            filter_drafting: AiJobMode::Manual,
            candidate_review: AiJobMode::Manual,
        }
    }
}

impl AiAssistantJobModes {
    pub fn validate(&self) -> Result<(), String> {
        Ok(())
    }
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct AiLearningSettings {
    pub enabled: bool,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum AiRecipeSource {
    Builtin,
    Server,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AiRecipeRef {
    pub recipe_id: String,
    pub recipe_version: u32,
    pub schema_version: u32,
    pub validation_version: u32,
    pub source: AiRecipeSource,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum AiProviderKindMetadata {
    #[serde(rename = "openai")]
    OpenAi,
    #[serde(rename = "anthropic")]
    Anthropic,
    #[serde(rename = "openrouter")]
    OpenRouter,
    #[serde(rename = "ollama")]
    Ollama,
    #[serde(rename = "openaiCompatible")]
    OpenAiCompatible,
    #[serde(rename = "unknown")]
    Unknown,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum AiModelFamily {
    Gpt,
    Claude,
    Qwen,
    Llama,
    Mistral,
    Unknown,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AiRunModelMetadata {
    pub provider_kind: AiProviderKindMetadata,
    pub model_family: AiModelFamily,
}

pub fn builtin_group_selection_recipe_ref() -> AiRecipeRef {
    builtin_recipe_ref(GROUP_SELECTION_RECIPE_ID)
}

pub fn builtin_filter_drafting_recipe_ref() -> AiRecipeRef {
    builtin_recipe_ref(FILTER_DRAFTING_RECIPE_ID)
}

pub fn builtin_candidate_review_recipe_ref() -> AiRecipeRef {
    builtin_recipe_ref(CANDIDATE_REVIEW_RECIPE_ID)
}

fn builtin_recipe_ref(recipe_id: &str) -> AiRecipeRef {
    AiRecipeRef {
        recipe_id: recipe_id.into(),
        recipe_version: AI_RECIPE_VERSION,
        schema_version: AI_RECIPE_SCHEMA_VERSION,
        validation_version: AI_RECIPE_VALIDATION_VERSION,
        source: AiRecipeSource::Builtin,
    }
}

impl AiRecipeRef {
    pub fn validate(&self) -> Result<(), String> {
        validate_recipe_id(&self.recipe_id)?;
        if self.recipe_version == 0 || self.schema_version == 0 || self.validation_version == 0 {
            return Err("AI recipe versions must be positive.".into());
        }
        if self.source != AiRecipeSource::Builtin {
            return Err("Server AI recipe refs are disabled in this build.".into());
        }
        Ok(())
    }
}

pub fn model_metadata_from_provider(provider: &crate::ai::AiProviderConfig) -> AiRunModelMetadata {
    let provider_kind = match provider.kind {
        crate::ai::AiProviderKind::OpenAi => AiProviderKindMetadata::OpenAi,
        crate::ai::AiProviderKind::Anthropic => AiProviderKindMetadata::Anthropic,
        crate::ai::AiProviderKind::OpenRouter => AiProviderKindMetadata::OpenRouter,
        crate::ai::AiProviderKind::OpenAiCompatible => openai_compatible_metadata_kind(provider),
    };
    AiRunModelMetadata {
        provider_kind,
        model_family: model_family_from_name(&provider.model),
    }
}

fn openai_compatible_metadata_kind(
    provider: &crate::ai::AiProviderConfig,
) -> AiProviderKindMetadata {
    let base_url = provider
        .base_url
        .as_deref()
        .unwrap_or("")
        .to_ascii_lowercase();
    if base_url.contains("ollama")
        || base_url.contains("localhost:11434")
        || base_url.contains("127.0.0.1:11434")
        || base_url.contains("[::1]:11434")
        || base_url.contains("::1:11434")
    {
        AiProviderKindMetadata::Ollama
    } else {
        AiProviderKindMetadata::OpenAiCompatible
    }
}

fn model_family_from_name(model: &str) -> AiModelFamily {
    let lower = model.to_ascii_lowercase();
    if lower.contains("gpt") || lower.contains("o3") || lower.contains("o4") {
        AiModelFamily::Gpt
    } else if lower.contains("claude") {
        AiModelFamily::Claude
    } else if lower.contains("qwen") {
        AiModelFamily::Qwen
    } else if lower.contains("llama") {
        AiModelFamily::Llama
    } else if lower.contains("mistral") || lower.contains("mixtral") {
        AiModelFamily::Mistral
    } else {
        AiModelFamily::Unknown
    }
}

fn validate_recipe_id(value: &str) -> Result<(), String> {
    let trimmed = value.trim();
    if trimmed.is_empty()
        || trimmed.len() > 80
        || contains_forbidden_metadata(trimmed)
        || trimmed.bytes().any(|b| b.is_ascii_whitespace())
        || trimmed
            .bytes()
            .any(|b| !(b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.')))
    {
        return Err("Invalid AI recipe id.".into());
    }
    Ok(())
}

pub fn contains_forbidden_metadata(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    lower.contains("http://")
        || lower.contains("https://")
        || lower.contains("t.me")
        || lower.contains("telegram.me")
        || lower.contains("joinchat")
        || lower.contains("invite/")
        || lower.contains("+/")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_job_modes_are_manual() {
        let modes = AiAssistantJobModes::default();
        assert_eq!(modes.group_selection, AiJobMode::Manual);
        assert_eq!(modes.filter_drafting, AiJobMode::Manual);
        assert_eq!(modes.candidate_review, AiJobMode::Manual);
    }

    #[test]
    fn learning_default_is_off() {
        assert!(!AiLearningSettings::default().enabled);
    }

    #[test]
    fn invalid_job_mode_is_rejected_by_deserialize() {
        let json = r#"{
          "groupSelection": "manual",
          "filterDrafting": "rocket",
          "candidateReview": "manual"
        }"#;
        assert!(serde_json::from_str::<AiAssistantJobModes>(json).is_err());
    }

    #[test]
    fn builtin_recipe_refs_are_safe_and_valid() {
        for recipe in [
            builtin_group_selection_recipe_ref(),
            builtin_filter_drafting_recipe_ref(),
            builtin_candidate_review_recipe_ref(),
        ] {
            recipe.validate().unwrap();
            assert_eq!(recipe.source, AiRecipeSource::Builtin);
            assert_eq!(recipe.recipe_version, 1);
            assert_eq!(recipe.schema_version, 1);
            assert_eq!(recipe.validation_version, 1);
        }
    }

    #[test]
    fn recipe_metadata_rejects_urls_and_text_like_ids() {
        let mut recipe = builtin_filter_drafting_recipe_ref();
        recipe.recipe_id = "https://example.test/private".into();
        assert!(recipe.validate().is_err());
        recipe.recipe_id = "filter drafting raw text".into();
        assert!(recipe.validate().is_err());
        recipe.recipe_id = "filterDrafting.base".into();
        recipe.source = AiRecipeSource::Server;
        assert!(recipe.validate().is_err());
    }

    #[test]
    fn model_metadata_uses_safe_provider_and_model_families_only() {
        let metadata = model_metadata_from_provider(&provider_config(
            crate::ai::AiProviderKind::OpenAi,
            "gpt-4.1-mini",
            None,
        ));
        assert_eq!(metadata.provider_kind, AiProviderKindMetadata::OpenAi);
        assert_eq!(metadata.model_family, AiModelFamily::Gpt);

        let metadata = model_metadata_from_provider(&provider_config(
            crate::ai::AiProviderKind::OpenRouter,
            "google/gemma-4-26b-a4b-it:free",
            None,
        ));
        assert_eq!(metadata.provider_kind, AiProviderKindMetadata::OpenRouter);
        assert_eq!(metadata.model_family, AiModelFamily::Unknown);

        let metadata = model_metadata_from_provider(&provider_config(
            crate::ai::AiProviderKind::OpenAiCompatible,
            "qwen2.5",
            Some("http://localhost:11434/v1"),
        ));
        assert_eq!(metadata.provider_kind, AiProviderKindMetadata::Ollama);
        assert_eq!(metadata.model_family, AiModelFamily::Qwen);
        let json = serde_json::to_string(&metadata).unwrap();
        assert!(!json.contains("localhost"));
        assert!(!json.contains("11434"));
        assert!(!json.contains("qwen2.5"));

        let metadata = model_metadata_from_provider(&provider_config(
            crate::ai::AiProviderKind::OpenAiCompatible,
            "qwen2.5",
            Some("http://localhost:1234/v1"),
        ));
        assert_eq!(
            metadata.provider_kind,
            AiProviderKindMetadata::OpenAiCompatible
        );
        assert_eq!(metadata.model_family, AiModelFamily::Qwen);
    }

    fn provider_config(
        kind: crate::ai::AiProviderKind,
        model: &str,
        base_url: Option<&str>,
    ) -> crate::ai::AiProviderConfig {
        crate::ai::AiProviderConfig {
            id: "ai_test".into(),
            kind,
            label: "Test provider".into(),
            model: model.into(),
            base_url: base_url.map(str::to_string),
            enabled: true,
            is_default: true,
            has_secret: false,
            created_at: 1,
            updated_at: 1,
        }
    }
}
