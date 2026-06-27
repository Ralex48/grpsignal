import { useEffect, useMemo, useRef, useState } from "react";
import { useHelper } from "../state";
import type {
  AiProfileState,
  AiProviderConfig,
  AiProviderHealth,
  AiProviderKind,
  CandidateReviewIntentRecord,
  Config,
} from "../types";

const PROVIDER_LABELS: Record<AiProviderKind, string> = {
  openAi: "OpenAI API",
  anthropic: "Claude API",
  openRouter: "OpenRouter API",
  openAiCompatible: "Local or custom",
};

const DEFAULT_MODELS: Record<AiProviderKind, string> = {
  openAi: "gpt-4.1-mini",
  anthropic: "claude-3-5-sonnet-latest",
  openRouter: "google/gemma-4-26b-a4b-it:free",
  openAiCompatible: "llama3.1",
};

const DEFAULT_BASE_URL = "http://localhost:11434/v1";
const DEFAULT_AI_PROFILE_ID = "profile_default";

function providerSummary(provider: AiProviderConfig) {
  const pieces = [PROVIDER_LABELS[provider.kind], provider.model];
  if (provider.kind === "openAiCompatible" && provider.baseUrl) pieces.push(provider.baseUrl);
  return pieces.join(" · ");
}

function profileStateFromConfig(config: Config | null): AiProfileState {
  const profiles = [...(config?.aiLocalProfiles ?? [])]
    .filter((profile) => !profile.archivedAt)
    .sort((a, b) => {
      if (a.kind === "default") return -1;
      if (b.kind === "default") return 1;
      return b.updatedAt - a.updatedAt || a.name.localeCompare(b.name);
    });
  const activeProfileId = profiles.some((profile) => profile.id === config?.activeAiProfileId)
    ? config?.activeAiProfileId ?? "profile_default"
    : profiles[0]?.id ?? "profile_default";
  return {
    profiles,
    archivedProfiles: [],
    activeProfileId,
  };
}

function profileStateContainsId(state: AiProfileState, profileId: string) {
  return (
    state.profiles.some((profile) => profile.id === profileId) ||
    state.archivedProfiles.some((profile) => profile.id === profileId)
  );
}

function optimisticDeleteProfileState(state: AiProfileState, profileId: string): AiProfileState {
  return {
    profiles: state.profiles.filter((profile) => profile.id !== profileId),
    archivedProfiles: state.archivedProfiles.filter((profile) => profile.id !== profileId),
    activeProfileId: "profile_default",
  };
}

export default function Assistant() {
  const {
    config,
    runtime,
    saveAiProvider,
    deleteAiProvider,
    testAiProvider,
    clearAiLearning,
    listAiLocalProfiles,
    createAiLocalProfile,
    renameAiLocalProfile,
    selectAiLocalProfile,
    deleteAiLocalProfile,
    saveCandidateReviewProfile,
    listCandidateReviewIntents,
    setNotice,
  } = useHelper();
  const providers = config?.aiProviders ?? [];
  const defaultProviderId = providers.find((provider) => provider.enabled && provider.isDefault)?.id;
  const [providerKind, setProviderKind] = useState<AiProviderKind>("openAi");
  const [editingProvider, setEditingProvider] = useState<AiProviderConfig | null>(null);
  const [providerLabel, setProviderLabel] = useState("OpenAI");
  const [model, setModel] = useState(DEFAULT_MODELS.openAi);
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [providerDefault, setProviderDefault] = useState(true);
  const [providerEnabled, setProviderEnabled] = useState(true);
  const [providerFormOpen, setProviderFormOpen] = useState(false);
  const [savingProvider, setSavingProvider] = useState(false);
  const [testingProviderId, setTestingProviderId] = useState<string | null>(null);
  const [providerError, setProviderError] = useState<string | null>(null);
  const [health, setHealth] = useState<AiProviderHealth | null>(null);
  const [providerId, setProviderId] = useState(defaultProviderId ?? "");
  const [goal, setGoal] = useState("");
  const [candidateReviewIntentSaving, setCandidateReviewIntentSaving] = useState(false);
  const [candidateReviewIntentError, setCandidateReviewIntentError] = useState<string | null>(null);
  const [candidateReviewIntents, setCandidateReviewIntents] = useState<CandidateReviewIntentRecord[]>([]);
  const [candidateReviewIntentsLoading, setCandidateReviewIntentsLoading] = useState(false);
  const [learningBusy, setLearningBusy] = useState(false);
  const [learningError, setLearningError] = useState<string | null>(null);
  const [profileState, setProfileState] = useState<AiProfileState | null>(null);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileEditMode, setProfileEditMode] = useState<"create" | "rename" | null>(null);
  const [profileDraftName, setProfileDraftName] = useState("");
  const [profileDeleteConfirmId, setProfileDeleteConfirmId] = useState<string | null>(null);
  const profileListRequestId = useRef(0);

  const selectedProviderId = providerId || defaultProviderId || providers[0]?.id || "";
  const defaultProvider = providers.find((provider) => provider.enabled && provider.isDefault) ?? providers[0];
  const showProviderSetupForm = providers.length === 0 || providerFormOpen || Boolean(editingProvider);
  const fallbackProfileState = useMemo(() => profileStateFromConfig(config), [config]);
  const visibleProfileState = profileState ?? fallbackProfileState;
  const activeProfile =
    visibleProfileState.profiles.find((profile) => profile.id === visibleProfileState.activeProfileId) ??
    visibleProfileState.profiles[0] ??
    null;
  const profileControlsReady = profileLoaded && !profileBusy;
  const candidateReviewProfileId = activeProfile?.id ?? DEFAULT_AI_PROFILE_ID;
  const candidateReviewProfile = config?.aiCandidateReviewProfiles?.[candidateReviewProfileId];
  const savedCandidateReviewIntent = candidateReviewProfile?.intentText.trim() ?? "";
  const candidateReviewIntentMatchesGoal = Boolean(goal.trim() && goal.trim() === savedCandidateReviewIntent);

  async function refreshCandidateReviewIntents() {
    setCandidateReviewIntentsLoading(true);
    try {
      const records = await listCandidateReviewIntents({
        profileId: candidateReviewProfileId,
        limit: 20,
      });
      setCandidateReviewIntents(records);
    } catch (error) {
      console.warn("Candidate Review intent history could not load", error);
    } finally {
      setCandidateReviewIntentsLoading(false);
    }
  }

  useEffect(() => {
    if (!config) return;
    void refreshCandidateReviewIntents();
    // listCandidateReviewIntents is intentionally omitted because helper actions are rebuilt on refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidateReviewProfileId, config?.aiCandidateReviewProfiles?.[candidateReviewProfileId]?.updatedAtMs]);

  useEffect(() => {
    if (!config || profileLoaded) return;
    const requestId = profileListRequestId.current + 1;
    profileListRequestId.current = requestId;
    setProfileLoaded(true);
    setProfileBusy(true);
    setProfileError(null);
    listAiLocalProfiles()
      .then((state) => {
        if (profileListRequestId.current === requestId) setProfileState(state);
      })
      .catch((error) => {
        if (profileListRequestId.current === requestId) setProfileError(String(error));
      })
      .finally(() => {
        if (profileListRequestId.current === requestId) {
          setProfileBusy(false);
        }
      });
  }, [config, profileLoaded]);

  useEffect(() => {
    if (profileDeleteConfirmId && profileDeleteConfirmId !== activeProfile?.id) {
      setProfileDeleteConfirmId(null);
    }
  }, [activeProfile?.id, profileDeleteConfirmId]);

  function changeGoal(value: string) {
    setGoal(value);
  }

  function resetProviderForm(kind: AiProviderKind = providerKind) {
    setProviderFormOpen(true);
    setEditingProvider(null);
    setProviderKind(kind);
    setProviderLabel(
      kind === "openAi"
        ? "OpenAI"
        : kind === "anthropic"
          ? "Claude"
          : kind === "openRouter"
            ? "OpenRouter"
            : "Local model",
    );
    setModel(DEFAULT_MODELS[kind]);
    setBaseUrl(kind === "openAiCompatible" ? DEFAULT_BASE_URL : "");
    setApiKey("");
    setProviderDefault(providers.length === 0);
    setProviderEnabled(true);
    setProviderError(null);
  }

  function editProvider(provider: AiProviderConfig) {
    setProviderFormOpen(true);
    setEditingProvider(provider);
    setProviderKind(provider.kind);
    setProviderLabel(provider.label);
    setModel(provider.model);
    setBaseUrl(provider.baseUrl ?? "");
    setApiKey("");
    setProviderDefault(provider.isDefault);
    setProviderEnabled(provider.enabled);
    setProviderError(null);
  }

  async function saveProvider() {
    const editingProviderId = editingProvider?.id;
    const savedKind = providerKind;
    const savedLabel = providerLabel;
    const savedModel = model;
    setSavingProvider(true);
    setProviderError(null);
    try {
      const saved = await saveAiProvider({
        id: editingProviderId,
        kind: savedKind,
        label: savedLabel,
        model: savedModel,
        baseUrl: savedKind === "openAiCompatible" ? baseUrl : null,
        apiKey,
        enabled: providerEnabled,
        isDefault: providerDefault,
      });
      const nextProvider =
        (editingProviderId
          ? saved.find((provider) => provider.id === editingProviderId)
          : saved
              .filter(
                (provider) =>
                  provider.kind === savedKind &&
                  provider.label === savedLabel &&
                  provider.model === savedModel,
              )
              .sort((left, right) => right.updatedAt - left.updatedAt)[0]) ?? saved[0];
      if (nextProvider) setProviderId(nextProvider.id);
      setApiKey("");
      resetProviderForm(savedKind);
      setProviderFormOpen(false);
    } catch (e) {
      setProviderError(String(e));
    } finally {
      setSavingProvider(false);
    }
  }

  async function runProviderTest(id: string) {
    if (testingProviderId) return;
    setTestingProviderId(id);
    setHealth(null);
    setProviderError(null);
    try {
      const result = await testAiProvider(id);
      setHealth(result);
    } catch (e) {
      setProviderError(String(e));
    } finally {
      setTestingProviderId(null);
    }
  }

  async function saveCandidateReviewIntent() {
    const intentText = goal.trim();
    if (!intentText) {
      setCandidateReviewIntentError("Describe what you want first.");
      return;
    }
    setCandidateReviewIntentSaving(true);
    setCandidateReviewIntentError(null);
    try {
      const providerForReview = providers.find((provider) => provider.id === selectedProviderId);
      await saveCandidateReviewProfile({
        profileId: candidateReviewProfileId,
        intentText,
        providerId: providerForReview?.id ?? null,
        strictness: candidateReviewProfile?.strictness ?? null,
        reviewPresetId: candidateReviewProfile?.reviewPresetId ?? null,
      });
      await refreshCandidateReviewIntents();
      setNotice("Candidate Review intent saved.");
    } catch (e) {
      setCandidateReviewIntentError(String(e));
    } finally {
      setCandidateReviewIntentSaving(false);
    }
  }

  function loadCandidateReviewIntent(intentId: string) {
    const record = candidateReviewIntents.find((item) => item.intentId === intentId);
    if (!record) return;
    changeGoal(record.intentText);
    if (record.providerId && providers.some((provider) => provider.id === record.providerId)) {
      setProviderId(record.providerId);
    }
    setCandidateReviewIntentError(null);
  }

  async function selectProfile(profileId: string) {
    if (!profileId || profileId === visibleProfileState.activeProfileId) return;
    setProfileBusy(true);
    setProfileError(null);
    try {
      const next = await selectAiLocalProfile(profileId);
      setProfileState(next);
    } catch (e) {
      setProfileError(String(e));
    } finally {
      setProfileBusy(false);
    }
  }

  function beginCreateProfile() {
    setProfileEditMode("create");
    setProfileDraftName("");
    setProfileDeleteConfirmId(null);
    setProfileError(null);
  }

  function beginRenameProfile() {
    if (!activeProfile) return;
    setProfileEditMode("rename");
    setProfileDraftName(activeProfile.name);
    setProfileDeleteConfirmId(null);
    setProfileError(null);
  }

  async function deleteActiveProfile() {
    if (!activeProfile || activeProfile.kind === "default") return;
    const deletingProfile = activeProfile;
    const previousProfileState = visibleProfileState;
    setProfileBusy(true);
    setProfileError(null);
    setProfileState(optimisticDeleteProfileState(previousProfileState, deletingProfile.id));
    try {
      const next = await deleteAiLocalProfile(deletingProfile.id);
      if (profileStateContainsId(next, deletingProfile.id)) {
        setProfileState(previousProfileState);
        setProfileError("Profile could not be deleted. Try again.");
      } else {
        setProfileState(next);
        setProfileEditMode(null);
        setProfileDraftName("");
        setProfileDeleteConfirmId(null);
      }
    } catch (e) {
      setProfileState(previousProfileState);
      setProfileError(String(e));
    } finally {
      setProfileBusy(false);
    }
  }

  async function saveProfileName() {
    const name = profileDraftName.trim();
    if (!name) {
      setProfileError("Profile name is required.");
      return;
    }
    setProfileBusy(true);
    setProfileError(null);
    try {
      const next =
        profileEditMode === "create"
          ? await createAiLocalProfile(name)
          : activeProfile
            ? await renameAiLocalProfile(activeProfile.id, name)
            : null;
      if (next) setProfileState(next);
      setProfileEditMode(null);
      setProfileDraftName("");
      setProfileDeleteConfirmId(null);
    } catch (e) {
      setProfileError(String(e));
    } finally {
      setProfileBusy(false);
    }
  }

  async function clearLearningSignals() {
    const confirmed = window.confirm(
      "Clear local profile memory? This deletes only local memory signals. It does not delete your groups, filters, provider settings, AI Review intents, or license/account data.",
    );
    if (!confirmed) return;
    setLearningBusy(true);
    setLearningError(null);
    try {
      await clearAiLearning();
    } catch (e) {
      setLearningError(String(e));
    } finally {
      setLearningBusy(false);
    }
  }

  if (!config || !runtime) return null;

  return (
    <>
      <div className="section-head">
        <div>
          <div className="eyebrow">
            <span className="brand-dot" /> AI Assistance
          </div>
          <h1>AI Assistance</h1>
          <p className="sub">
            Connect your AI provider and set up profile intents for AI Review. Local monitoring and saved matches keep working without AI.
          </p>
        </div>
      </div>

      <div className="assistant-layout">
        <section className="card assistant-provider-card">
          <div className="assistant-card-head">
            <div>
              <h3>AI Provider</h3>
              <p className="hint">Bring your own provider. Keys stay in local secure storage.</p>
            </div>
            <button className="btn btn-ghost btn-sm" onClick={() => resetProviderForm()}>
              New provider
            </button>
          </div>

          {showProviderSetupForm ? (
            <div className="assistant-provider-form">
              <label className="field assistant-provider-kind">
                <span>Provider</span>
                <select
                  value={providerKind}
                  onChange={(event) => resetProviderForm(event.target.value as AiProviderKind)}
                >
                  {Object.entries(PROVIDER_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field assistant-provider-label">
                <span>Label</span>
                <input value={providerLabel} onChange={(event) => setProviderLabel(event.target.value)} />
              </label>
              <label className="field assistant-provider-model">
                <span>Model</span>
                <input value={model} onChange={(event) => setModel(event.target.value)} />
              </label>
              {providerKind === "openAiCompatible" && (
                <label className="field wide">
                  <span>Base URL</span>
                  <input
                    type="url"
                    value={baseUrl}
                    placeholder={DEFAULT_BASE_URL}
                    onChange={(event) => setBaseUrl(event.target.value)}
                  />
                </label>
              )}
              <label className="field wide">
                <span>API key</span>
                <input
                  type="password"
                  value={apiKey}
                  placeholder={editingProvider?.hasSecret ? "Saved - enter a new key to replace" : "Paste key"}
                  onChange={(event) => setApiKey(event.target.value)}
                />
              </label>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={providerEnabled}
                  onChange={(event) => setProviderEnabled(event.target.checked)}
                />
                Enabled
              </label>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={providerDefault}
                  onChange={(event) => setProviderDefault(event.target.checked)}
                />
                Default
              </label>
              <button className="btn btn-signal" disabled={savingProvider} onClick={() => void saveProvider()}>
                {savingProvider ? "Saving..." : editingProvider ? "Save changes" : "Save provider"}
              </button>
              {providers.length > 0 && (
                <button
                  className="btn btn-ghost"
                  disabled={savingProvider}
                  onClick={() => {
                    setProviderFormOpen(false);
                    setEditingProvider(null);
                    setProviderError(null);
                  }}
                >
                  Cancel
                </button>
              )}
            </div>
          ) : (
            <div className="assistant-provider-list">
              {defaultProvider && (
                <div className="assistant-provider-row assistant-provider-primary">
                  <div>
                    <span>Default provider</span>
                    <strong>{defaultProvider.label}</strong>
                    <span>
                      {providerSummary(defaultProvider)} · {defaultProvider.enabled ? "Enabled" : "Disabled"}
                    </span>
                    <span>{defaultProvider.hasSecret ? "Key saved" : "No key saved"}</span>
                  </div>
                  <div className="assistant-row-actions">
                    <button className="btn btn-ghost btn-sm" onClick={() => editProvider(defaultProvider)}>
                      Edit
                    </button>
                    <button
                      className="btn btn-ghost btn-sm"
                      disabled={testingProviderId !== null}
                      onClick={() => void runProviderTest(defaultProvider.id)}
                    >
                      {testingProviderId === defaultProvider.id ? "Testing..." : "Test"}
                    </button>
                    <button
                      className="btn btn-danger btn-sm"
                      onClick={() => void deleteAiProvider(defaultProvider.id).catch((e) => setProviderError(String(e)))}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              )}
              {providers
                .filter((provider) => provider.id !== defaultProvider?.id)
                .map((provider) => (
                  <div className="assistant-provider-row" key={provider.id}>
                    <div>
                      <strong>{provider.label}</strong>
                      <span>{providerSummary(provider)}</span>
                      <span>
                        {provider.enabled ? "Enabled" : "Disabled"} · {provider.hasSecret ? "Key saved" : "No key saved"}
                      </span>
                    </div>
                    <div className="assistant-row-actions">
                      <button className="btn btn-ghost btn-sm" onClick={() => editProvider(provider)}>
                        Edit
                      </button>
                      <button
                        className="btn btn-ghost btn-sm"
                        disabled={testingProviderId !== null}
                        onClick={() => void runProviderTest(provider.id)}
                      >
                        {testingProviderId === provider.id ? "Testing..." : "Test"}
                      </button>
                      <button
                        className="btn btn-danger btn-sm"
                        onClick={() => void deleteAiProvider(provider.id).catch((e) => setProviderError(String(e)))}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                ))}
            </div>
          )}

          {providerError && <div className="form-error">{providerError}</div>}
          {health && (
            <div className={health.ok ? "banner banner-info" : "banner banner-danger"}>
              {health.ok
                ? `Connected to ${health.selectedModel} in ${health.latencyMs}ms.`
                : health.error || "Provider test failed."}
            </div>
          )}
        </section>

        <section className="card assistant-learning-card">
          <div className="assistant-control-head">
            <div>
              <h3>Local profile memory</h3>
              <p className="hint">
                Memory stays on this device. Profile memory improves from approved choices,
                corrections, edits, and dismissals. Manual Workspace remains the
                no-AI, no-memory path.
              </p>
            </div>
          </div>

          <div className="assistant-profile-panel">
            <div className="assistant-profile-main">
              <label className="field">
                <span>AI profile</span>
                <select
                  value={activeProfile?.id ?? ""}
                  disabled={!profileControlsReady || visibleProfileState.profiles.length === 0}
                  onChange={(event) => void selectProfile(event.target.value)}
                >
                  {visibleProfileState.profiles.map((profile) => (
                    <option key={profile.id} value={profile.id}>
                      {profile.name}
                    </option>
                  ))}
                </select>
              </label>
              <div className="assistant-profile-actions">
                <button className="btn btn-ghost btn-sm" disabled={!profileControlsReady} onClick={beginCreateProfile}>
                  New
                </button>
                <button
                  className="btn btn-ghost btn-sm"
                  disabled={!profileControlsReady || !activeProfile}
                  onClick={beginRenameProfile}
                >
                  Rename
                </button>
                {activeProfile?.kind === "custom" && (
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={!profileControlsReady}
                    onClick={() => {
                      setProfileEditMode(null);
                      setProfileDraftName("");
                      setProfileError(null);
                      setProfileDeleteConfirmId(activeProfile.id);
                    }}
                  >
                    Delete profile
                  </button>
                )}
              </div>
            </div>
            <p className="hint">
              Keeps AI Assistance preferences separate for different searches or people. Stored locally.
            </p>

            {activeProfile && profileDeleteConfirmId === activeProfile.id && (
              <div className="assistant-profile-confirm">
                <span>Delete “{activeProfile.name}”?</span>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  disabled={!profileControlsReady}
                  onClick={deleteActiveProfile}
                >
                  Confirm delete
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={!profileControlsReady}
                  onClick={() => setProfileDeleteConfirmId(null)}
                >
                  Cancel
                </button>
              </div>
            )}

            {profileEditMode && (
              <div className="assistant-profile-form">
                <label className="field">
                  <span>{profileEditMode === "create" ? "New profile name" : "Profile name"}</span>
                  <input
                    value={profileDraftName}
                    maxLength={60}
                    placeholder={profileEditMode === "create" ? "e.g. Apartment search" : "Profile name"}
                    onChange={(event) => setProfileDraftName(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") void saveProfileName();
                      if (event.key === "Escape") {
                        setProfileEditMode(null);
                        setProfileDraftName("");
                      }
                    }}
                  />
                </label>
                <button className="btn btn-signal btn-sm" disabled={profileBusy} onClick={() => void saveProfileName()}>
                  {profileEditMode === "create" ? "Create" : "Save"}
                </button>
                <button
                  className="btn btn-ghost btn-sm"
                  disabled={profileBusy}
                  onClick={() => {
                    setProfileEditMode(null);
                    setProfileDraftName("");
                  }}
                >
                  Cancel
                </button>
              </div>
            )}

            {profileError && <div className="form-error">{profileError}</div>}
          </div>

          {learningError && <div className="form-error">{learningError}</div>}

          <div className="assistant-control-actions">
            <button className="btn btn-danger btn-sm" disabled={learningBusy} onClick={() => void clearLearningSignals()}>
              Clear local memory
            </button>
          </div>

          <p className="hint">
            Profile memory is prepared for future explicit approved actions and corrections. It does not learn from AI guesses alone.
          </p>
        </section>

        <section className="card assistant-draft-card">
          <div className="assistant-card-head">
            <div>
              <h3>AI Review Intent</h3>
              <p className="hint">
                Describe what you want for this profile. AI Review uses that intent to grade matches on each card, then saves the results in Recent Matches and Reports.
              </p>
            </div>
          </div>
          <div className="assistant-draft-form">
            <label className="field wide">
              <span>1. Describe what you want</span>
              <textarea
                rows={4}
                value={goal}
                placeholder="e.g. find apartments under $5,000 in New York"
                onChange={(event) => changeGoal(event.target.value)}
              />
            </label>
            <div className="candidate-review-intent-row wide">
              <div>
                <span className="field-label">Candidate Review intent</span>
                <p className="hint">
                  {candidateReviewIntentMatchesGoal
                    ? "Saved for AI Review."
                    : savedCandidateReviewIntent
                      ? "Saved intent differs from this description."
                      : "Not saved yet."}
                </p>
              </div>
              <select
                aria-label="Recent Candidate Review intents"
                className="candidate-review-intent-select"
                disabled={candidateReviewIntentsLoading || candidateReviewIntents.length === 0}
                onChange={(event) => {
                  loadCandidateReviewIntent(event.currentTarget.value);
                  event.currentTarget.value = "";
                }}
                value=""
              >
                <option value="">
                  {candidateReviewIntentsLoading
                    ? "Loading intents..."
                    : candidateReviewIntents.length
                      ? "Recent intents"
                      : "No saved intents"}
                </option>
                {candidateReviewIntents.map((intent) => (
                  <option key={intent.intentId} value={intent.intentId}>
                    {intent.intentText}
                  </option>
                ))}
              </select>
              <button
                className="btn btn-ghost btn-sm"
                disabled={candidateReviewIntentSaving || !goal.trim()}
                onClick={() => void saveCandidateReviewIntent()}
              >
                {candidateReviewIntentSaving ? "Saving..." : "Save for AI Review"}
              </button>
            </div>
            {candidateReviewIntentError && (
              <div className="form-error wide">{candidateReviewIntentError}</div>
            )}
            <div className="banner banner-info wide">
              Save one intent per profile, then turn AI Review on for the cards that should use it. Reviewed matches stay attached to that card/profile and appear in Recent Matches and Reports.
            </div>
          </div>
        </section>
      </div>
    </>
  );
}
