export type BrowserId = "system" | "chrome" | "firefox" | "edge" | "brave";
export type GroupSourceId = "telegram";
export type Theme = "night" | "day";
export type SlotStatusId = "standby" | "never_opened" | "opened" | "active";
export type SlotControlState = "queued" | "sent" | "accepted" | "acked" | "failed" | "expired";
export type SystemPressure = "low" | "moderate" | "high";
export type AiProviderKind = "openAi" | "anthropic" | "openRouter" | "openAiCompatible";
export type AiMatchMode = "any" | "all";
export type AiJobMode = "manual" | "auto";
export type AiLearningStatus = "off" | "new" | "learning" | "personalized";
export type AiRecipeSource = "builtin" | "server";
export type AiRunProviderKind = "openai" | "anthropic" | "openrouter" | "ollama" | "openaiCompatible" | "unknown";
export type AiRunModelFamily = "gpt" | "claude" | "qwen" | "llama" | "mistral" | "unknown";
export type AiLocalProfileKind = "default" | "custom";
export type CandidateReviewSortMode = "time" | "ai";
export type ReportAiFilter =
  | "all"
  | "reviewed"
  | "strong"
  | "maybe"
  | "strongMaybe"
  | "weak"
  | "reject"
  | "unreviewed"
  | "failed";

export interface AiRecipeRef {
  recipeId: string;
  recipeVersion: number;
  schemaVersion: number;
  validationVersion: number;
  source: AiRecipeSource;
}

export interface AiRunModelMetadata {
  providerKind: AiRunProviderKind;
  modelFamily: AiRunModelFamily;
}

export interface AiAssistantJobModes {
  groupSelection: AiJobMode;
  filterDrafting: AiJobMode;
  candidateReview: AiJobMode;
}

export interface AiLearningSettings {
  enabled: boolean;
}

export interface AiLearningSummary {
  enabled: boolean;
  eventCount: number;
  status: AiLearningStatus;
  lastUpdatedAt?: string | null;
}

export interface AiLearningControlResult {
  settings: AiLearningSettings;
  summary: AiLearningSummary;
}

export interface ClearAiLearningResult {
  existed: boolean;
  removed: boolean;
}

export interface AiLocalProfile {
  id: string;
  name: string;
  kind: AiLocalProfileKind;
  createdAt: number;
  updatedAt: number;
  archivedAt?: number | null;
}

export interface AiProfileState {
  profiles: AiLocalProfile[];
  archivedProfiles: AiLocalProfile[];
  activeProfileId: string;
}

export interface CandidateReviewProfileSettings {
  intentText: string;
  updatedAtMs?: number | null;
  providerId?: string | null;
  strictness?: string | null;
  reviewPresetId?: string | null;
}

export interface CandidateReviewSlotSettings {
  enabled: boolean;
  profileId?: string | null;
  sortMode?: CandidateReviewSortMode | null;
}

export interface SaveCandidateReviewProfileInput {
  profileId?: string | null;
  intentText: string;
  providerId?: string | null;
  strictness?: string | null;
  reviewPresetId?: string | null;
}

export interface ListCandidateReviewIntentsInput {
  profileId?: string | null;
  limit?: number | null;
}

export interface CandidateReviewIntentRecord {
  intentId: string;
  intentHash: string;
  profileId: string;
  intentText: string;
  providerId?: string | null;
  modelId?: string | null;
  promptVersion: string;
  strictness?: string | null;
  reviewPresetId?: string | null;
  createdAtMs: number;
  updatedAtMs: number;
  useCount: number;
}

export interface SetCandidateReviewSlotInput {
  groupId: string;
  enabled: boolean;
  profileId?: string | null;
  sortMode?: CandidateReviewSortMode | null;
}

export interface QueryReportMatchesInput {
  aiFilter?: ReportAiFilter | null;
  profileId?: string | null;
  sourceKind?: GroupSourceId | null;
  groupId?: string | null;
  keyword?: string | null;
  fromMs?: number | null;
  toMs?: number | null;
  limit?: number | null;
  offset?: number | null;
}

export interface DeleteReportMatchesInput {
  sourceItemIds: string[];
}

export interface DeleteReportMatchesResult {
  deletedCount: number;
}

export interface ReportMatchesSummary {
  all: number;
  reviewed: number;
  strong: number;
  maybe: number;
  weak: number;
  reject: number;
  unreviewed: number;
  failed: number;
}

export interface ReportMatchRow {
  sourceItemId: string;
  sourceKind: string;
  groupId: string;
  groupName?: string | null;
  slot?: number | null;
  text?: string | null;
  link?: string | null;
  matchedKeyword?: string | null;
  firstSeenMs: number;
  lastSeenMs: number;
  seenCount: number;
  aiReviewId?: string | null;
  aiStatus?: string | null;
  aiDecision?: string | null;
  aiScore?: number | null;
  aiConfidence?: string | null;
  aiReason?: string | null;
  aiProfileId?: string | null;
  aiProviderId?: string | null;
  aiModelId?: string | null;
  aiPromptVersion?: string | null;
  aiReviewedAtMs?: number | null;
}

export interface ReportMatchesResult {
  summary: ReportMatchesSummary;
  rows: ReportMatchRow[];
  hasMore: boolean;
}

export type AiLearningJob = "groupSelection" | "filterDrafting" | "candidateReview";
export type AiLearningAction =
  | "accepted"
  | "rejected"
  | "edited"
  | "saved"
  | "dismissed"
  | "manually_enabled"
  | "manually_disabled"
  | "marked_good"
  | "marked_bad";
export type AiLearningEventOrigin = "user_action";
export type AiLearningSourceKind = "telegram" | "unknown";
export type AiLearningRelevance = "high" | "medium" | "low" | "irrelevant";
export type AiLearningTier = "strong" | "good" | "weak" | "reject";
export type AiLearningReasonTag =
  | "wrong_location"
  | "too_expensive"
  | "agency"
  | "spam"
  | "duplicate"
  | "useful"
  | "not_relevant"
  | "good_source"
  | "bad_source"
  | "too_noisy"
  | "wrong_category"
  | "better_than_expected"
  | "worse_than_expected";

export interface AiLearningEvent {
  id: string;
  schemaVersion: number;
  job: AiLearningJob;
  action: AiLearningAction;
  eventOrigin: AiLearningEventOrigin;
  createdAt: string;
  intentHash?: string;
  searchProfileId?: string;
  groupId?: string;
  sourceKind?: AiLearningSourceKind;
  aiScore?: number;
  aiRelevance?: AiLearningRelevance;
  aiTier?: AiLearningTier;
  aiReasonHash?: string;
  recipeRef?: AiRecipeRef;
  modelMetadata?: AiRunModelMetadata;
  reasonTags?: AiLearningReasonTag[];
  jobModeAtAction?: AiJobMode;
  extracted?: {
    price?: number;
    currency?: string;
    location?: string;
    category?: string;
    sourceTrustDelta?: number;
  };
}

export interface SlotControl {
  state: SlotControlState;
  commandId: string;
  kind: string;
  label: string;
  message: string | null;
  updatedAtMs: number;
}

export interface Group {
  id: string;
  name: string;
  url: string;
  source?: GroupSourceId | null;
  browser?: BrowserId | null;
  createdAt: number;
}

export interface SlotAssign {
  slot: number;
  groupId: string;
  standby: boolean;
}

export interface Config {
  version: number;
  theme: Theme;
  browser: BrowserId;
  activeLimitOverride: number | null;
  apiPort: number;
  pairingToken: string;
  tokenCreatedAt: number;
  groups: Group[];
  slots: SlotAssign[];
  aiProviders: AiProviderConfig[];
  aiDesiredProfiles: Record<string, AiFilterProfile>;
  aiApplyHistory: AiApplyHistoryRecord[];
  aiAssistantJobModes: AiAssistantJobModes;
  aiLearning: AiLearningSettings;
  aiLocalProfiles: AiLocalProfile[];
  activeAiProfileId: string;
  aiCandidateReviewProfiles: Record<string, CandidateReviewProfileSettings>;
  aiCandidateReviewSlots: Record<string, CandidateReviewSlotSettings>;
  license?: LicenseConfig | null;
}

export interface SignedEntitlement {
  alg: string;
  kid: string;
  payload: {
    schemaVersion: number;
    licenseId: string;
    activationId: string | null;
    deviceId: string | null;
    accessPath: string;
    state: string;
    active: boolean;
    limits: Record<string, unknown>;
    maxDevices: number;
    issuedAt: string;
    refreshAfter: string;
    offlineUntil: string;
    currentPeriodEnd?: string | null;
    graceEndsAt?: string | null;
    pilotEndsAt?: string | null;
    expiresAt?: string | null;
    supportUntil?: string | null;
  };
  signature: string;
}

export interface LicenseConfig {
  activationToken: string;
  deviceId: string;
  state: string;
  accessPath: string;
  limits?: Record<string, unknown>;
  currentPeriodEnd?: string | null;
  graceEndsAt?: string | null;
  pilotEndsAt?: string | null;
  supportUntil?: string | null;
  checkedAt?: string | null;
  refreshAfter?: string | null;
  offlineUntil?: string | null;
  signedEntitlement: SignedEntitlement;
  lastError?: string | null;
}

export interface AiProviderConfig {
  id: string;
  kind: AiProviderKind;
  label: string;
  model: string;
  baseUrl?: string | null;
  enabled: boolean;
  isDefault: boolean;
  hasSecret: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface SaveAiProviderInput {
  id?: string;
  kind: AiProviderKind;
  label: string;
  model: string;
  baseUrl?: string | null;
  apiKey?: string;
  enabled: boolean;
  isDefault: boolean;
}

export interface AiProviderHealth {
  providerId: string;
  ok: boolean;
  latencyMs: number;
  selectedModel: string;
  structuredOutput: boolean;
  error?: string | null;
}

export interface AiFilterProfile {
  keywords: string[];
  negativeKeywords: string[];
  matchMode: AiMatchMode;
  priceMin: string;
  priceMax: string;
  lookbackMs?: number | null;
}

export interface AiSearchDraft {
  id: string;
  providerId: string;
  goal: string;
  title: string;
  groupIds: string[];
  filterProfile: AiFilterProfile;
  confidence: "low" | "medium" | "high" | string;
  explanation: string;
  warnings: string[];
  recipeRef?: AiRecipeRef;
  modelMetadata?: AiRunModelMetadata;
}

export interface AiApplyLearningContext {
  draftId: string;
  draftProfileId: string;
  draftIntentText: string;
  originalFilterProfile: AiFilterProfile;
}

export interface AiGroupSuggestion {
  groupId: string;
  score: number;
  relevance: "high" | "medium" | "low" | string;
  reason: string;
}

export interface AiGroupSelectionDraft {
  id: string;
  providerId: string;
  goal: string;
  suggestions: AiGroupSuggestion[];
  warnings: string[];
  recipeRef?: AiRecipeRef;
  modelMetadata?: AiRunModelMetadata;
}

export interface AiApplyResult {
  success: boolean;
  mode: "manual" | string;
  validatedGroups: number;
  savedGroups: number;
  queuedCommands: number;
  pendingDeliveryGroups: number;
  rejectedReason?: string | null;
  auditRecordId?: string | null;
}

export interface AiApplyHistoryRecord {
  schemaVersion: number;
  policyVersion?: string | null;
  profileId?: string | null;
  id: string;
  timestamp: string;
  mode: "manual" | string;
  providerId: string;
  draftId?: string | null;
  draftTitle?: string | null;
  draftGoal?: string | null;
  selectedGroupIds: string[];
  previousProfileKnown: boolean;
  previousProfiles?: Record<string, unknown> | null;
  nextProfile: unknown;
  queuedCommandIds: string[];
  pendingDeliveryGroupIds: string[];
  result: { success: boolean; rejectedReason?: string | null };
}

export interface BrowserInfo {
  browser: BrowserId;
  name: string;
  installed: boolean;
  newWindowGuaranteed: boolean;
  defaultLimit: number;
}

export interface MatchItem {
  at: string | null;
  keyword: string | null;
  text: string;
  textTruncated?: boolean | null;
  textOriginalLength?: number | null;
  textLimit?: number | null;
  link: string | null;
  ownerLink?: string | null;
  id?: string | number | null;
  sender?: string | number | null;
  time?: string | number | null;
  firstSeenMs?: number | null;
  first_seen_ms?: number | null;
  capturedAtMs?: number | null;
  captured_at_ms?: number | null;
  observedAtMs?: number | null;
  observed_at_ms?: number | null;
  lastSeenMs?: number | null;
  last_seen_ms?: number | null;
  media?: boolean;
  mode?: string | null;
  aiReviewStatus?: "unscored" | "queued" | "reviewing" | "reviewed" | "failed" | string;
  aiScore?: number | null;
  aiDecision?: "strong" | "maybe" | "weak" | "reject" | string | null;
  aiReason?: string | null;
  aiReviewedAtMs?: number | null;
}

export interface SourceDetail {
  keywords: string[];
  negativeKeywords: string[];
  matchMode?: "any" | "all" | string;
  priceMin?: string;
  priceMax?: string;
  lookbackMs?: number | null;
  signalBot?: { connected?: boolean; label?: string | null } | null;
  metrics: {
    matchCount?: number;
    rawMessageCount?: number;
    lastMatchAt?: string | null;
    monitoringStartedAtMs?: number | string | null;
    monitoringStartedAt?: string | null;
    heartbeatCount?: number;
    reloadCount?: number | string | null;
    safetyBufferLevel?: string | null;
    safetyBufferPercent?: number | string | null;
    safetyBufferRechargeActive?: boolean | null;
    safetyBufferRechargeStartedAtMs?: number | string | null;
    safetyBufferRechargeUntilMs?: number | string | null;
  } | null;
  diagnostics?: SourceDiagnosticsEnvelope | null;
  recentMatches: MatchItem[] | null;
}

export interface SourceDiagnosticsEnvelope {
  diagnosticsSessionId?: string | null;
  diagnosticsSummary?: SourceDiagnosticsSummary | null;
  readerHealth?: ReaderHealth | null;
  recentEvents?: SourceDiagnosticsEvent[] | null;
}

export interface ReaderHealth {
  sourceKind?: "telegram" | string;
  readerStrategy?: "telegram_web_dom_v1" | string;
  readerHealthy?: boolean;
  readerState?: "reading" | "waiting" | "degraded" | "stale" | "broken" | string;
  lastDomMutationAt?: string | null;
  lastReadableMessageAt?: string | null;
  lastReadableTextLength?: number | null;
  messageContainerCount?: number | null;
  readableMessageCount?: number | null;
  messagesSeenCount?: number | null;
  matchesSeenCount?: number | null;
  matchesSentCount?: number | null;
  zeroReadableStreak?: number | null;
  extractionFailureCount?: number | null;
  extractorFailureReason?:
    | "none"
    | "no_telegram_web"
    | "no_chat_open"
    | "no_message_containers"
    | "containers_without_readable_text"
    | "dom_mutating_but_no_text"
    | "tab_hidden_or_inactive"
    | "helper_disconnected"
    | "unknown"
    | string;
  telegramWebVariant?: string | null;
  extensionVersion?: string | null;
  connected?: boolean | null;
  sameAsLive?: boolean | null;
  selectorSummary?: { selector?: string | null; count?: number | null }[] | null;
  domFingerprint?:
    | {
        tag?: string | null;
        classHash?: string | null;
        childCount?: number | null;
        textLength?: number | null;
        hasCleanTextNode?: boolean | null;
        hasMedia?: boolean | null;
        midHash?: string | null;
      }[]
    | null;
  observedAt?: string | null;
}

export interface SourceDiagnosticsSummary {
  schemaVersion?: string | null;
  sourceType?: string | null;
  connectorId?: string | null;
  connectorVersion?: string | null;
  extensionVariantLabel?: string | null;
  timerProfileLabel?: string | null;
  sessionId?: string | null;
  status?: string | null;
  lifecycle?: string | null;
  closeReason?: string | null;
  slotCardId?: string | null;
  timerConfig?: Record<string, unknown> | null;
  commonCounters?: Record<string, unknown> | null;
  sourceSpecific?: Record<string, unknown> | null;
}

export interface SourceDiagnosticsEvent {
  atMs?: number | string | null;
  kind?: string | null;
  category?: string | null;
  counts?: Record<string, number | string | boolean | null> | null;
}

export interface ExtensionInstance {
  instanceId: string;
  source: string;
  browser: BrowserId | null;
  browserLabel: string | null;
  browserUserAgent: string | null;
  lastSeenAtMs: number;
  signalBot?: { connected?: boolean; label?: string | null } | null;
  billing?: {
    active?: boolean;
    owner?: boolean;
    phase?: string;
    licensing_enforced?: boolean;
    release_mode?: string;
    trialDaysRemaining?: number;
    trial_days_remaining?: number;
    lastError?: string | null;
    last_error?: string | null;
    plan?: Record<string, unknown>;
  } | null;
  deliverySettings?: {
    browserNotificationsEnabled?: boolean;
    browser_notifications_enabled?: boolean;
  } | null;
  relay?: { enabled?: boolean; lastError?: string | null; last_error?: string | null } | null;
  telegramConnection?: { connected?: boolean; status?: string; telegramUsername?: string; telegram_username?: string } | null;
}

export interface SlotView {
  slot: number;
  groupId: string;
  name: string;
  url: string;
  sourceKind: GroupSourceId;
  monitorTarget: string | null;
  browser: BrowserId;
  status: SlotStatusId;
  detail: string;
  standby: boolean;
  lastOpenedAt: number | null;
  lastHeartbeatAt: number | null;
  source: SourceDetail | null;
  control: SlotControl | null;
}

export interface UntrackedHeartbeat {
  atMs: number;
  groupUrl: string;
  groupName: string | null;
  source: string;
}

export interface ApiServerStatus {
  running: boolean;
  port: number;
  error: string | null;
}

export interface PendingPairing {
  id: string;
  name: string;
  origin: string;
  createdAtMs: number;
  approved: boolean;
}

export interface RuntimeSnapshot {
  slots: SlotView[];
  untracked: UntrackedHeartbeat[];
  extensionInstances: ExtensionInstance[];
  apiServer: ApiServerStatus;
  pendingPairing?: PendingPairing | null;
  effectiveLimit: number;
  activeCount: number;
  generatedAt: number;
}

export interface SaveResult {
  config: Config;
  movedToStandby: string[];
}

export interface WorkspaceReport {
  launched: number[];
  focusedExisting: number[];
  skippedActive: number[];
  errors: { slot: number; error: string }[];
}

export interface SystemLoadSnapshot {
  cpuPercent: number;
  loadPercent: number;
  memoryUsedBytes: number;
  memoryTotalBytes: number;
  memoryAppBytes: number;
  memoryWiredBytes: number;
  memoryCompressedBytes: number;
  memoryReclaimableBytes: number;
  memoryFreeBytes: number;
  memoryStatusLevel: number | null;
  swapUsedBytes: number;
  swapTotalBytes: number;
  helperMemoryBytes: number;
  topCpuConsumers: SystemCpuConsumer[];
  topMemoryConsumers: SystemMemoryConsumer[];
  pressure: SystemPressure;
  generatedAt: number;
}

export interface SystemCpuConsumer {
  label: string;
  cpuPercent: number;
  processCount: number;
}

export interface SystemMemoryConsumer {
  label: string;
  memoryBytes: number;
  processCount: number;
}

export const STATUS_LABELS: Record<SlotStatusId, string> = {
  standby: "Standby",
  never_opened: "No signal",
  opened: "Not confirmed",
  active: "Active",
};

export function timeAgo(ms: number | null | undefined, now = Date.now()): string {
  if (!ms) return "—";
  const seconds = Math.max(0, Math.round((now - ms) / 1000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const precision = value >= 100 || unit === 0 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(precision)} ${units[unit]}`;
}
