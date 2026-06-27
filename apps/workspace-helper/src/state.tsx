import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  AiApplyResult,
  AiApplyLearningContext,
  AiAssistantJobModes,
  AiGroupSelectionDraft,
  AiLearningControlResult,
  AiLocalProfile,
  AiLearningSummary,
  AiProfileState,
  AiProviderConfig,
  AiProviderHealth,
  AiSearchDraft,
  BrowserId,
  BrowserInfo,
  Config,
  ClearAiLearningResult,
  LicenseConfig,
  RuntimeSnapshot,
  SaveResult,
  SaveAiProviderInput,
  SaveCandidateReviewProfileInput,
  ListCandidateReviewIntentsInput,
  CandidateReviewIntentRecord,
  SetCandidateReviewSlotInput,
  QueryReportMatchesInput,
  DeleteReportMatchesInput,
  DeleteReportMatchesResult,
  ReportMatchRow,
  ReportMatchesResult,
  ReportMatchesSummary,
  SystemLoadSnapshot,
  Theme,
  WorkspaceReport,
} from "./types";
import { activationTicketFromUrl, redeemActivationTicket, stableLicenseDeviceId } from "./licenseActivation";

const IS_TAURI = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

// ---------------------------------------------------------------------------
// Browser-preview mock: lets the UI render outside Tauri (vite dev in a plain
// browser). All real behavior lives in Rust; this is demo data only.
// ---------------------------------------------------------------------------

const demoConfig: Config = {
  version: 1,
  theme: "night",
  browser: "firefox",
  activeLimitOverride: null,
  apiPort: 17872,
  pairingToken: "demo0token0not0real0000000000000",
  tokenCreatedAt: Date.now() - 86_400_000,
  groups: [
    { id: "g1", name: "NYC Apartments", url: "https://web.telegram.org/k/#@nycapartments", browser: "chrome", source: "telegram", createdAt: 0 },
    { id: "g2", name: "Miami Rentals", url: "https://web.telegram.org/k/#@miamirentals", browser: "edge", source: "telegram", createdAt: 0 },
    { id: "g3", name: "Dubai Rentals", url: "https://web.telegram.org/k/#@dubairentals", browser: "firefox", source: "telegram", createdAt: 0 },
    { id: "g4", name: "São Paulo Cars", url: "https://web.telegram.org/k/#@spcars", browser: "chrome", source: "telegram", createdAt: 0 },
    { id: "g5", name: "Jakarta Buy & Sell", url: "https://web.telegram.org/k/#@jakartabuysell", browser: "edge", source: "telegram", createdAt: 0 },
    { id: "g6", name: "Berlin Flats", url: "https://web.telegram.org/k/#@berlinflats", browser: "firefox", source: "telegram", createdAt: 0 },
    { id: "g7", name: "Mexico City Rentals & Roommates — Condesa", url: "https://web.telegram.org/k/#@cdmxrentals", browser: "chrome", source: "telegram", createdAt: 0 },
    { id: "g8", name: "Bangkok Marketplace", url: "https://web.telegram.org/k/#@bkkmarket", browser: "edge", createdAt: 0 },
  ],
  aiProviders: [],
  aiDesiredProfiles: {},
  aiApplyHistory: [],
  aiAssistantJobModes: {
    groupSelection: "manual",
    filterDrafting: "manual",
    candidateReview: "manual",
  },
  aiLearning: { enabled: false },
  aiLocalProfiles: [
    {
      id: "profile_default",
      name: "Default",
      kind: "default",
      createdAt: Date.now() - 86_400_000,
      updatedAt: Date.now() - 86_400_000,
      archivedAt: null,
    },
  ],
  activeAiProfileId: "profile_default",
  aiCandidateReviewProfiles: {
    profile_default: {
      intentText: "",
      updatedAtMs: null,
      providerId: null,
      strictness: null,
      reviewPresetId: null,
    },
  },
  aiCandidateReviewSlots: {},
  slots: [
    { slot: 1, groupId: "g1", standby: false },
    { slot: 2, groupId: "g2", standby: false },
    { slot: 3, groupId: "g3", standby: false },
    { slot: 4, groupId: "g4", standby: false },
    { slot: 5, groupId: "g5", standby: false },
    { slot: 6, groupId: "g6", standby: false },
    { slot: 7, groupId: "g7", standby: true },
    { slot: 8, groupId: "g8", standby: true },
  ],
};

function demoMonitorTarget(url: string): string | null {
  if (url.includes("#")) return url.slice(url.indexOf("#")).toLowerCase();
  return null;
}

function demoRuntime(config: Config): RuntimeSnapshot {
  const now = Date.now();
  const statuses = ["active", "opened", "opened", "never_opened"] as const;
  const demoStatuses: Record<string, (typeof statuses)[number]> = {
    g1: "active",
    g2: "active",
    g3: "opened",
    g4: "opened",
    g5: "opened",
    g6: "never_opened",
  };
  const statusIndex = (groupId: string) =>
    Array.from(groupId).reduce((sum, char) => sum + char.charCodeAt(0), 0) % statuses.length;
  const demoMatches = [
    { at: new Date(now - 95_000).toISOString(), keyword: "no fee", text: "2BR in Williamsburg, no fee, straight from the owner. $3,100/mo heat included. DM for pics.", link: null },
    { at: new Date(now - 14 * 60_000).toISOString(), keyword: "studio", text: "Studio on Bedford Ave, $2,400, available July 1. Elevator building, laundry in basement.", link: null },
    { at: new Date(now - 41 * 60_000).toISOString(), keyword: "no fee", text: "Sunny 1BR near McCarren Park — no fee, $2,850. Pets OK, exposed brick, open Saturday.", link: null },
    { at: new Date(now - 2 * 3_600_000).toISOString(), keyword: "loft", text: "Greenpoint loft share, $1,900/room, artists welcome. Huge windows, freight elevator.", link: null },
  ];
  return {
    slots: config.slots.map((assign, i) => {
      const group = config.groups.find((g) => g.id === assign.groupId)!;
      const status = assign.standby ? "standby" : demoStatuses[group.id] ?? statuses[statusIndex(group.id)];
      const sourceKind = group.source ?? "telegram";
      const matches = demoMatches;
      return {
        slot: assign.slot,
        groupId: group.id,
        name: group.name,
        url: group.url,
        sourceKind,
        monitorTarget: demoMonitorTarget(group.url),
        browser: group.browser ?? config.browser,
        status,
        detail:
          status === "active"
            ? "Monitoring active."
            : status === "opened"
              ? "Window opened — monitoring not confirmed until the extension reports in."
              : status === "standby"
                ? "On standby — not counted against the window limit."
                : "Not opened yet. Use Open to launch its window.",
        standby: assign.standby,
        lastOpenedAt: status === "never_opened" || status === "standby" ? null : now - (i + 1) * 65_000,
        lastHeartbeatAt: status === "active" ? now - 12_000 : null,
        control: null,
        source:
          status === "active"
            ? {
                keywords: ["no fee", "studio", "loft", "1br", "2br"],
                negativeKeywords: ["agency", "broker fee", "sold"],
                signalBot: { connected: true, label: "…9146" },
                metrics: { matchCount: matches.length, lastMatchAt: matches[0].at },
                recentMatches: matches.map((m, j) => ({
                  ...m,
                  link: `https://t.me/nycapartments/${1230 + j}`,
                  ownerLink: j === 2 ? null : "https://t.me/some_owner",
                  id: 4298413360 + j,
                  sender: 410041020 + j,
                  time: m.at,
                  media: j % 2 === 0,
                  mode: "live",
                })),
              }
            : status === "opened" && i === 1
              ? {
                  keywords: ["marina", "jbr", "studio"],
                  negativeKeywords: [],
                  signalBot: { connected: false },
                  metrics: { matchCount: 0 },
                  recentMatches: [],
                }
              : null,
      };
    }),
    untracked: [],
    extensionInstances: [
      {
        instanceId: "gsi_demo_chrome",
        source: "telegram",
        browser: "chrome",
        browserLabel: "Chrome",
        browserUserAgent: null,
        lastSeenAtMs: now - 10_000,
        signalBot: { connected: true, label: "…9146" },
        billing: { active: true, phase: "trial", trialDaysRemaining: 7 },
        deliverySettings: { browserNotificationsEnabled: false },
        relay: { enabled: true },
        telegramConnection: { connected: true, status: "connected" },
      },
    ],
    apiServer: { running: true, port: config.apiPort, error: null },
    effectiveLimit: config.activeLimitOverride ?? 18,
    activeCount: config.slots.filter((s) => !s.standby).length,
    generatedAt: now,
  };
}

function demoReportMatches(
  config: Config,
  input: QueryReportMatchesInput = {},
  deletedIds: ReadonlySet<string> = new Set(),
): ReportMatchesResult {
  const rows = demoRuntime(config).slots.flatMap<ReportMatchRow>((slot) =>
    (slot.source?.recentMatches ?? []).map((match, index) => {
      const atMs = match.at ? Date.parse(match.at) : Date.now();
      const reviewed = index % 4 !== 2;
      const failed = index % 7 === 5;
      const decisions = ["strong", "maybe", "weak", "reject"] as const;
      const decision = failed ? null : decisions[index % decisions.length];
      const score = decision === "strong" ? 88 : decision === "maybe" ? 66 : decision === "weak" ? 38 : decision === "reject" ? 12 : null;
      return {
        sourceItemId: `${slot.groupId}:${String(match.id ?? index)}`,
        sourceKind: slot.sourceKind,
        groupId: slot.groupId,
        groupName: slot.name,
        slot: slot.slot,
        text: match.text,
        link: match.link,
        matchedKeyword: match.keyword,
        firstSeenMs: atMs,
        lastSeenMs: atMs,
        seenCount: 1,
        aiReviewId: reviewed || failed ? `review_demo_${slot.groupId}_${index}` : null,
        aiStatus: failed ? "failed" : reviewed ? "reviewed" : null,
        aiDecision: reviewed && decision ? decision : null,
        aiScore: reviewed && score !== null ? score : null,
        aiConfidence: reviewed ? "medium" : null,
        aiReason: reviewed && decision ? `Preview ${decision} match from saved local history.` : null,
        aiProfileId: reviewed || failed ? "profile_default" : null,
        aiProviderId: reviewed || failed ? "preview-provider" : null,
        aiModelId: reviewed || failed ? "preview-model" : null,
        aiPromptVersion: reviewed || failed ? "candidateReview.v1" : null,
        aiReviewedAtMs: reviewed || failed ? atMs + 1000 : null,
      };
    }),
  );
  const scoped = rows
    .filter((row) => !deletedIds.has(row.sourceItemId))
    .map((row) => {
      if (input.profileId && row.aiProfileId && row.aiProfileId !== input.profileId) {
        return clearDemoAiReview(row);
      }
      return row;
    })
    .filter((row) => {
      if (input.sourceKind && row.sourceKind !== input.sourceKind) return false;
      if (input.groupId && row.groupId !== input.groupId) return false;
      if (typeof input.fromMs === "number" && row.lastSeenMs < input.fromMs) return false;
      if (typeof input.toMs === "number" && row.lastSeenMs > input.toMs) return false;
      const keyword = input.keyword?.trim().toLowerCase();
      if (keyword) {
        const haystack = `${row.matchedKeyword ?? ""} ${row.text ?? ""}`.toLowerCase();
        if (!haystack.includes(keyword)) return false;
      }
      return true;
    })
    .sort((a, b) => b.lastSeenMs - a.lastSeenMs);
  const filtered = scoped.filter((row) => demoReportAiFilter(row, input.aiFilter ?? "all"));
  const limit = Math.max(1, Math.min(input.limit ?? 100, 500));
  const offset = Math.max(0, input.offset ?? 0);
  return {
    summary: demoReportSummary(scoped),
    rows: filtered.slice(offset, offset + limit),
    hasMore: offset + limit < filtered.length,
  };
}

function clearDemoAiReview(row: ReportMatchRow): ReportMatchRow {
  return {
    ...row,
    aiReviewId: null,
    aiStatus: null,
    aiDecision: null,
    aiScore: null,
    aiConfidence: null,
    aiReason: null,
    aiProfileId: null,
    aiProviderId: null,
    aiModelId: null,
    aiPromptVersion: null,
    aiReviewedAtMs: null,
  };
}

function demoReportAiFilter(row: ReportMatchRow, filter: QueryReportMatchesInput["aiFilter"]): boolean {
  switch (filter) {
    case "reviewed":
      return row.aiStatus === "reviewed";
    case "strong":
      return row.aiStatus === "reviewed" && row.aiDecision === "strong";
    case "maybe":
      return row.aiStatus === "reviewed" && row.aiDecision === "maybe";
    case "strongMaybe":
      return row.aiStatus === "reviewed" && (row.aiDecision === "strong" || row.aiDecision === "maybe");
    case "weak":
      return row.aiStatus === "reviewed" && row.aiDecision === "weak";
    case "reject":
      return row.aiStatus === "reviewed" && row.aiDecision === "reject";
    case "unreviewed":
      return !row.aiReviewId;
    case "failed":
      return row.aiStatus === "failed";
    case "all":
    default:
      return true;
  }
}

function demoReportSummary(rows: ReportMatchRow[]): ReportMatchesSummary {
  return rows.reduce<ReportMatchesSummary>(
    (summary, row) => {
      summary.all += 1;
      if (!row.aiReviewId) summary.unreviewed += 1;
      if (row.aiStatus === "failed") summary.failed += 1;
      if (row.aiStatus === "reviewed") {
        summary.reviewed += 1;
        if (row.aiDecision === "strong") summary.strong += 1;
        if (row.aiDecision === "maybe") summary.maybe += 1;
        if (row.aiDecision === "weak") summary.weak += 1;
        if (row.aiDecision === "reject") summary.reject += 1;
      }
      return summary;
    },
    { all: 0, reviewed: 0, strong: 0, maybe: 0, weak: 0, reject: 0, unreviewed: 0, failed: 0 },
  );
}

const demoBrowsers: BrowserInfo[] = [
  { browser: "system", name: "System default", installed: true, newWindowGuaranteed: false, defaultLimit: 6 },
  { browser: "chrome", name: "Chrome", installed: true, newWindowGuaranteed: true, defaultLimit: 6 },
  { browser: "firefox", name: "Firefox", installed: true, newWindowGuaranteed: true, defaultLimit: 6 },
  { browser: "edge", name: "Edge", installed: false, newWindowGuaranteed: true, defaultLimit: 6 },
  { browser: "brave", name: "Brave", installed: true, newWindowGuaranteed: true, defaultLimit: 6 },
];

function demoSystemLoad(): SystemLoadSnapshot {
  const total = 32 * 1024 * 1024 * 1024;
  const used = 13.7 * 1024 * 1024 * 1024;
  return {
    cpuPercent: 18.4,
    loadPercent: Math.round((used / total) * 100),
    memoryUsedBytes: used,
    memoryTotalBytes: total,
    memoryAppBytes: 9.4 * 1024 * 1024 * 1024,
    memoryWiredBytes: 3.1 * 1024 * 1024 * 1024,
    memoryCompressedBytes: 1.2 * 1024 * 1024 * 1024,
    memoryReclaimableBytes: 8.6 * 1024 * 1024 * 1024,
    memoryFreeBytes: 3.7 * 1024 * 1024 * 1024,
    memoryStatusLevel: 1,
    swapUsedBytes: 280 * 1024 * 1024,
    swapTotalBytes: 4 * 1024 * 1024 * 1024,
    helperMemoryBytes: 52 * 1024 * 1024,
    topCpuConsumers: [
      { label: "Node/dev servers", cpuPercent: 318, processCount: 1 },
      { label: "Codex", cpuPercent: 42, processCount: 8 },
      { label: "Chrome", cpuPercent: 18, processCount: 6 },
    ],
    topMemoryConsumers: [
      { label: "Firefox", memoryBytes: 5.8 * 1024 * 1024 * 1024, processCount: 16 },
      { label: "Codex", memoryBytes: 1.7 * 1024 * 1024 * 1024, processCount: 8 },
      { label: "Chrome", memoryBytes: 920 * 1024 * 1024, processCount: 6 },
    ],
    pressure: "low",
    generatedAt: Date.now(),
  };
}

function splitTerms(value: string): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  value
    .split(/[,\n;]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .forEach((term) => {
      const key = term.toLowerCase();
      if (!seen.has(key) && terms.length < 12) {
        seen.add(key);
        terms.push(term);
      }
    });
  return terms;
}

function demoDraft(goal: string, providerId: string, groupIds: string[]): AiSearchDraft {
  const price = goal.match(/(?:under|below|up to|<=|\$)\s*\$?(\d{1,7})/i)?.[1] ?? "";
  const ignored = new Set([
    "find",
    "search",
    "under",
    "below",
    "with",
    "near",
    "from",
    "that",
    "this",
    "please",
    "looking",
    "want",
    "need",
  ]);
  const keywords = splitTerms(
    goal
    .replace(/[$€£₾₪]/g, " ")
    .split(/[^A-Za-z0-9\u0590-\u05ff\u0400-\u04ff]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 2 && !ignored.has(part.toLowerCase()) && !/^\d+$/.test(part))
    .slice(0, 8)
    .join(", "),
  );
  return {
    id: `draft_${Date.now()}`,
    providerId,
    goal,
    title: "Search draft",
    groupIds,
    filterProfile: {
      keywords: keywords.length ? keywords : ["kettlebell"],
      negativeKeywords: ["sold", "agency"],
      matchMode: "any",
      priceMin: "",
      priceMax: price,
      lookbackMs: null,
    },
    confidence: "medium",
    explanation: "Preview draft generated locally; real drafts come from your saved provider.",
    warnings: ["Review selected groups and price before applying."],
  };
}

function demoGroupSuggestions(
  goal: string,
  providerId: string,
  maxSuggestions: number,
  config: Config,
): AiGroupSelectionDraft {
  const terms = new Set(
    goal
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((term) => term.length > 2),
  );
  const scored = config.slots
    .map((assign, index) => {
      const group = config.groups.find((item) => item.id === assign.groupId);
      const name = group?.name ?? "Workspace source";
      const lower = name.toLowerCase();
      const termHits = Array.from(terms).filter((term) => lower.includes(term)).length;
      const score = Math.min(96, 62 + termHits * 12 - (assign.standby ? 8 : 0) - index);
      return {
        groupId: assign.groupId,
        score: Math.max(35, score),
        relevance: score >= 78 ? "high" : score >= 58 ? "medium" : "low",
        reason:
          termHits > 0
            ? "Name matches the request terms."
            : assign.standby
              ? "Related workspace source, currently on standby."
              : "Available workspace source for review.",
      } satisfies AiGroupSelectionDraft["suggestions"][number];
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, Math.min(maxSuggestions, 20)));
  return {
    id: `group_selection_${Date.now()}`,
    providerId,
    goal,
    suggestions: scored,
    warnings: scored.length === 0 ? ["No valid Workspace sources were suggested."] : [],
    recipeRef: {
      recipeId: "groupSelection.base",
      recipeVersion: 1,
      schemaVersion: 1,
      validationVersion: 1,
      source: "builtin",
    },
  };
}

function demoLearningSummary(enabled: boolean, eventCount: number, lastUpdatedAt: string | null): AiLearningSummary {
  return {
    enabled,
    eventCount,
    status: !enabled ? "off" : eventCount === 0 ? "new" : eventCount < 50 ? "learning" : "personalized",
    lastUpdatedAt,
  };
}

function normalizeDemoProfileName(value: string): string {
  const name = value.trim().split(/\s+/).filter(Boolean).join(" ");
  if (!name || name.length > 60) throw new Error("Profile name must be 1-60 characters.");
  const lower = name.toLowerCase();
  if (
    /https?:\/\//.test(lower) ||
    lower.includes("www.") ||
    lower.includes("t.me/") ||
    lower.includes("telegram.me/") ||
    lower.includes("joinchat") ||
    lower.includes("access_token") ||
    lower.includes("api_key") ||
    lower.includes("apikey") ||
    lower.includes("secret=") ||
    lower.includes("bearer ") ||
    lower.includes("sk-")
  ) {
    throw new Error("Profile name cannot include links, invite codes, tokens, or secrets.");
  }
  return name;
}

function demoProfileState(config: Config): AiProfileState {
  const profiles = [...config.aiLocalProfiles]
    .filter((profile) => !profile.archivedAt)
    .sort((a, b) => {
      if (a.kind === "default") return -1;
      if (b.kind === "default") return 1;
      return b.updatedAt - a.updatedAt || a.id.localeCompare(b.id);
    });
  const archivedProfiles = [...config.aiLocalProfiles]
    .filter((profile) => profile.kind === "custom" && profile.archivedAt)
    .sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0) || a.id.localeCompare(b.id));
  const activeProfileId = profiles.some((profile) => profile.id === config.activeAiProfileId)
    ? config.activeAiProfileId
    : "profile_default";
  config.activeAiProfileId = activeProfileId;
  return { profiles, archivedProfiles, activeProfileId };
}

function demoNonArchivedProfileNameExists(config: Config, name: string, exceptId?: string): boolean {
  const key = name.toLowerCase();
  return config.aiLocalProfiles.some(
    (profile) => !profile.archivedAt && profile.id !== exceptId && profile.name.toLowerCase() === key,
  );
}

function demoEnsureProfiles(config: Config): AiProfileState {
  const now = Date.now();
  const existingDefault = config.aiLocalProfiles.find((profile) => profile.id === "profile_default");
  const defaultProfile: AiLocalProfile = {
    id: "profile_default",
    name: existingDefault?.name?.trim() || "Default",
    kind: "default",
    createdAt: existingDefault?.createdAt || now,
    updatedAt: existingDefault?.updatedAt || existingDefault?.createdAt || now,
    archivedAt: null,
  };
  const seen = new Set<string>(["profile_default"]);
  config.aiLocalProfiles = [
    defaultProfile,
    ...config.aiLocalProfiles.filter((profile) => {
      if (profile.kind !== "custom" || seen.has(profile.id) || !/^profile_[a-fA-F0-9]{32}$/.test(profile.id)) {
        return false;
      }
      seen.add(profile.id);
      return true;
    }),
  ];
  return demoProfileState(config);
}

// ---------------------------------------------------------------------------

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

let tauriInvoke: Invoke | null = null;
let tauriListen:
  | (<T>(event: string, handler: (event: { payload: T }) => void) => Promise<() => void>)
  | null = null;

async function loadTauriApis() {
  if (!IS_TAURI || tauriInvoke) return;
  const core = await import("@tauri-apps/api/core");
  const event = await import("@tauri-apps/api/event");
  tauriInvoke = core.invoke;
  tauriListen = event.listen;
}

interface HelperState {
  ready: boolean;
  isTauri: boolean;
  config: Config | null;
  runtime: RuntimeSnapshot | null;
  getSystemLoad: () => Promise<SystemLoadSnapshot>;
  browsers: BrowserInfo[];
  notice: string | null;
  setNotice: (text: string | null) => void;
  refresh: () => Promise<void>;
  saveGroup: (input: { id?: string; name: string; url: string; browser?: BrowserId }) => Promise<SaveResult>;
  removeGroup: (id: string) => Promise<void>;
  setBrowser: (browser: BrowserId) => Promise<SaveResult>;
  setLimitOverride: (limit: number | null) => Promise<SaveResult>;
  setStandby: (groupId: string, standby: boolean) => Promise<void>;
  reorderSlots: (groupIds: string[]) => Promise<void>;
  setTheme: (theme: Theme) => Promise<void>;
  launchSlot: (slot: number) => Promise<void>;
  focusSlot: (slot: number) => Promise<void>;
  openWorkspace: () => Promise<WorkspaceReport>;
  restoreWorkspace: () => Promise<WorkspaceReport>;
  simulateHeartbeat: (slot: number) => Promise<void>;
  queueTermCommand: (kind: string, value: string, target?: string) => Promise<void>;
  queueExtensionCommand: (instanceId: string, kind: string, value?: string) => Promise<void>;
  openExternal: (url: string) => Promise<void>;
  approvePairing: (id: string) => Promise<void>;
  denyPairing: (id: string) => Promise<void>;
  regenerateToken: () => Promise<void>;
  setApiPort: (port: number) => Promise<void>;
  restartApiServer: () => Promise<void>;
  saveLicenseActivation: (record: LicenseConfig) => Promise<void>;
  clearLicenseActivation: () => Promise<void>;
  listAiProviders: () => Promise<AiProviderConfig[]>;
  saveAiProvider: (input: SaveAiProviderInput) => Promise<AiProviderConfig[]>;
  deleteAiProvider: (id: string) => Promise<AiProviderConfig[]>;
  testAiProvider: (providerId: string) => Promise<AiProviderHealth>;
  draftAiSearchProfile: (input: { providerId?: string; groupIds: string[]; goal: string }) => Promise<AiSearchDraft>;
  suggestAiGroups: (input: { providerId?: string; goal: string; maxSuggestions?: number }) => Promise<AiGroupSelectionDraft>;
  applyAiSearchDraft: (
    draft: AiSearchDraft,
    options?: { draftInstanceId?: string; learningContext?: AiApplyLearningContext | null },
  ) => Promise<AiApplyResult>;
  setAiAssistantJobModes: (modes: AiAssistantJobModes) => Promise<AiAssistantJobModes>;
  setAiLearningEnabled: (enabled: boolean) => Promise<AiLearningControlResult>;
  getAiLearningSummary: () => Promise<AiLearningSummary>;
  clearAiLearning: () => Promise<ClearAiLearningResult>;
  listAiLocalProfiles: () => Promise<AiProfileState>;
  createAiLocalProfile: (name: string) => Promise<AiProfileState>;
  renameAiLocalProfile: (profileId: string, name: string) => Promise<AiProfileState>;
  selectAiLocalProfile: (profileId: string) => Promise<AiProfileState>;
  deleteAiLocalProfile: (profileId: string) => Promise<AiProfileState>;
  saveCandidateReviewProfile: (input: SaveCandidateReviewProfileInput) => Promise<Config>;
  listCandidateReviewIntents: (input?: ListCandidateReviewIntentsInput) => Promise<CandidateReviewIntentRecord[]>;
  setCandidateReviewSlot: (input: SetCandidateReviewSlotInput) => Promise<Config>;
  queryReportMatches: (input: QueryReportMatchesInput) => Promise<ReportMatchesResult>;
  deleteReportMatches: (input: DeleteReportMatchesInput) => Promise<DeleteReportMatchesResult>;
}

const Ctx = createContext<HelperState | null>(null);

export function useHelper(): HelperState {
  const value = useContext(Ctx);
  if (!value) throw new Error("useHelper outside provider");
  return value;
}

export function HelperProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [config, setConfig] = useState<Config | null>(null);
  const [runtime, setRuntime] = useState<RuntimeSnapshot | null>(null);
  const [browsers, setBrowsers] = useState<BrowserInfo[]>([]);
  const [notice, setNoticeRaw] = useState<string | null>(null);
  const noticeTimer = useRef<number | null>(null);
  const mockConfig = useRef<Config>(structuredClone(demoConfig));
  const mockCandidateReviewIntents = useRef<CandidateReviewIntentRecord[]>([]);
  const mockDeletedReportMatchIds = useRef<Set<string>>(new Set());
  const mockLearning = useRef<{ eventCount: number; lastUpdatedAt: string | null }>({
    eventCount: 0,
    lastUpdatedAt: null,
  });

  const setNotice = useCallback((text: string | null) => {
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    setNoticeRaw(text);
    if (text) {
      noticeTimer.current = window.setTimeout(() => setNoticeRaw(null), 7000);
    }
  }, []);

  const call = useCallback(
    async (cmd: string, args?: Record<string, unknown>): Promise<unknown> => {
      if (IS_TAURI) {
        await loadTauriApis();
        return tauriInvoke!(cmd, args);
      }
      // Preview mock — config mutations kept in memory.
      const mock = mockConfig.current;
      switch (cmd) {
        case "get_config":
          return structuredClone(mock);
        case "save_license_activation":
          mock.license = structuredClone(args?.record as LicenseConfig);
          return structuredClone(mock);
        case "clear_license_activation":
          mock.license = null;
          return structuredClone(mock);
        case "get_runtime_status":
          return demoRuntime(mock);
        case "get_browser_availability":
          return demoBrowsers;
        case "get_system_load":
          return demoSystemLoad();
        case "list_ai_providers":
          return structuredClone(mock.aiProviders ?? []);
        case "save_ai_provider": {
          const input = args?.input as SaveAiProviderInput;
          const now = Date.now();
          const id = input.id || `ai_${Math.random().toString(36).slice(2, 10)}`;
          const existing = mock.aiProviders.find((provider) => provider.id === id);
          const provider: AiProviderConfig = {
            id,
            kind: input.kind,
            label: input.label.trim(),
            model: input.model.trim(),
            baseUrl: input.kind === "openAiCompatible" ? input.baseUrl?.trim() || null : null,
            enabled: input.enabled,
            isDefault: input.isDefault || mock.aiProviders.length === 0,
            hasSecret: Boolean(input.apiKey?.trim()) || Boolean(existing?.hasSecret),
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
          };
          if (provider.isDefault) {
            mock.aiProviders = mock.aiProviders.map((item) => ({ ...item, isDefault: false }));
          }
          const index = mock.aiProviders.findIndex((item) => item.id === id);
          if (index >= 0) {
            mock.aiProviders[index] = provider;
          } else {
            mock.aiProviders.push(provider);
          }
          if (!mock.aiProviders.some((item) => item.enabled && item.isDefault)) {
            const firstEnabled = mock.aiProviders.find((item) => item.enabled);
            if (firstEnabled) firstEnabled.isDefault = true;
          }
          return structuredClone(mock.aiProviders);
        }
        case "delete_ai_provider": {
          const id = args?.id as string;
          mock.aiProviders = mock.aiProviders.filter((provider) => provider.id !== id);
          if (!mock.aiProviders.some((item) => item.enabled && item.isDefault)) {
            const firstEnabled = mock.aiProviders.find((item) => item.enabled);
            if (firstEnabled) firstEnabled.isDefault = true;
          }
          return structuredClone(mock.aiProviders);
        }
        case "test_ai_provider": {
          const providerId = args?.providerId as string;
          const provider = mock.aiProviders.find((item) => item.id === providerId);
          return {
            providerId,
            ok: Boolean(provider),
            latencyMs: 32,
            selectedModel: provider?.model ?? "unknown",
            structuredOutput: provider?.kind !== "anthropic",
            error: provider ? null : "Provider not found.",
          } satisfies AiProviderHealth;
        }
        case "draft_ai_search_profile": {
          const input = args?.input as { providerId?: string; groupIds?: string[]; goal: string };
          const providerId =
            input.providerId ||
            mock.aiProviders.find((provider) => provider.enabled && provider.isDefault)?.id ||
            mock.aiProviders.find((provider) => provider.enabled)?.id ||
            "preview-provider";
          return demoDraft(input.goal, providerId, input.groupIds ?? []);
        }
        case "suggest_ai_groups": {
          const input = args?.input as { providerId?: string; goal: string; maxSuggestions?: number };
          if (mock.slots.length === 0) throw new Error("Add at least one Workspace group before asking AI to suggest sources.");
          const providerId =
            input.providerId ||
            mock.aiProviders.find((provider) => provider.enabled && provider.isDefault)?.id ||
            mock.aiProviders.find((provider) => provider.enabled)?.id;
          if (!providerId) throw new Error("Set up an AI provider first.");
          return demoGroupSuggestions(input.goal, providerId, input.maxSuggestions ?? 8, mock);
        }
        case "apply_ai_search_draft": {
          const draft = (args?.input as {
            draft: AiSearchDraft;
            draftInstanceId?: string;
            learningContext?: AiApplyLearningContext;
          }).draft;
          for (const groupId of draft.groupIds) {
            mock.aiDesiredProfiles[groupId] = structuredClone(draft.filterProfile);
          }
          return {
            success: true,
            mode: "manual",
            validatedGroups: draft.groupIds.length,
            savedGroups: draft.groupIds.length,
            queuedCommands: draft.groupIds.length,
            pendingDeliveryGroups: 0,
            auditRecordId: `ai_apply_${Date.now()}`,
          } satisfies AiApplyResult;
        }
        case "set_ai_assistant_job_modes": {
          mock.aiAssistantJobModes = structuredClone(args?.modes as AiAssistantJobModes);
          return structuredClone(mock.aiAssistantJobModes);
        }
        case "set_ai_learning_enabled": {
          mock.aiLearning = { enabled: Boolean(args?.enabled) };
          return {
            settings: structuredClone(mock.aiLearning),
            summary: demoLearningSummary(
              mock.aiLearning.enabled,
              mockLearning.current.eventCount,
              mockLearning.current.lastUpdatedAt,
            ),
          } satisfies AiLearningControlResult;
        }
        case "get_ai_learning_summary":
          return demoLearningSummary(
            mock.aiLearning.enabled,
            mockLearning.current.eventCount,
            mockLearning.current.lastUpdatedAt,
          );
        case "clear_ai_learning": {
          const existed = mockLearning.current.eventCount > 0;
          mockLearning.current = { eventCount: 0, lastUpdatedAt: null };
          return { existed, removed: existed } satisfies ClearAiLearningResult;
        }
        case "list_ai_local_profiles":
          return structuredClone(demoEnsureProfiles(mock));
        case "create_ai_local_profile": {
          demoEnsureProfiles(mock);
          if (mock.aiLocalProfiles.length >= 100) throw new Error("Local profile limit reached.");
          const input = args?.input as { name: string };
          const name = normalizeDemoProfileName(input.name);
          if (demoNonArchivedProfileNameExists(mock, name)) {
            throw new Error("A profile with this name already exists.");
          }
          const now = Date.now();
          let id = "";
          do {
            id = `profile_${Math.random().toString(16).slice(2).padEnd(32, "0").slice(0, 32)}`;
          } while (mock.aiLocalProfiles.some((profile) => profile.id === id));
          mock.aiLocalProfiles.push({
            id,
            name,
            kind: "custom",
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
          });
          return structuredClone(demoProfileState(mock));
        }
        case "rename_ai_local_profile": {
          demoEnsureProfiles(mock);
          const input = args?.input as { profileId: string; name: string };
          const name = normalizeDemoProfileName(input.name);
          const profile = mock.aiLocalProfiles.find((item) => item.id === input.profileId);
          if (!profile) throw new Error("AI profile not found.");
          if (!profile.archivedAt && demoNonArchivedProfileNameExists(mock, name, input.profileId)) {
            throw new Error("A profile with this name already exists.");
          }
          profile.name = name;
          profile.updatedAt = Date.now();
          return structuredClone(demoProfileState(mock));
        }
        case "select_ai_local_profile": {
          demoEnsureProfiles(mock);
          const input = args?.input as { profileId: string };
          const profile = mock.aiLocalProfiles.find((item) => item.id === input.profileId && !item.archivedAt);
          if (!profile) throw new Error("AI profile is not available.");
          mock.activeAiProfileId = profile.id;
          return structuredClone(demoProfileState(mock));
        }
        case "delete_ai_local_profile": {
          demoEnsureProfiles(mock);
          const input = args?.input as { profileId: string };
          if (input.profileId === "profile_default") throw new Error("Default profile cannot be deleted.");
          const before = mock.aiLocalProfiles.length;
          mock.aiLocalProfiles = mock.aiLocalProfiles.filter((profile) => profile.id !== input.profileId);
          if (mock.aiLocalProfiles.length === before) throw new Error("AI profile not found.");
          if (mock.activeAiProfileId === input.profileId) mock.activeAiProfileId = "profile_default";
          return structuredClone(demoProfileState(mock));
        }
        case "save_candidate_review_profile": {
          demoEnsureProfiles(mock);
          const input = args?.input as SaveCandidateReviewProfileInput;
          const profileId = input.profileId?.trim() || "profile_default";
          if (!mock.aiLocalProfiles.some((profile) => profile.id === profileId && !profile.archivedAt)) {
            throw new Error("AI profile is not available.");
          }
          const providerId = input.providerId?.trim() || null;
          if (providerId && !mock.aiProviders.some((provider) => provider.id === providerId)) {
            throw new Error("AI provider not found.");
          }
          const strictness = input.strictness?.trim().toLowerCase();
          mock.aiCandidateReviewProfiles = {
            ...mock.aiCandidateReviewProfiles,
            [profileId]: {
              intentText: input.intentText.trim().slice(0, 1000),
              updatedAtMs: Date.now(),
              providerId,
              strictness: strictness === "normal" || strictness === "strict" ? strictness : null,
              reviewPresetId: input.reviewPresetId?.trim().slice(0, 80) || null,
            },
          };
          const intentText = mock.aiCandidateReviewProfiles[profileId].intentText;
          if (intentText) {
            const now = Date.now();
            const provider = mock.aiProviders.find((item) => item.id === providerId) ?? null;
            const existing = mockCandidateReviewIntents.current.find(
              (item) => item.profileId === profileId && item.intentText === intentText && item.providerId === providerId,
            );
            if (existing) {
              existing.updatedAtMs = now;
              existing.useCount += 1;
            } else {
              mockCandidateReviewIntents.current.unshift({
                intentId: `candidate_review_intent_demo_${now}`,
                intentHash: `demo_${Math.abs(intentText.split("").reduce((sum, char) => sum + char.charCodeAt(0), 0))}`,
                profileId,
                intentText,
                providerId,
                modelId: provider?.model ?? null,
                promptVersion: "candidateReview.v1.1",
                strictness: mock.aiCandidateReviewProfiles[profileId].strictness,
                reviewPresetId: mock.aiCandidateReviewProfiles[profileId].reviewPresetId,
                createdAtMs: now,
                updatedAtMs: now,
                useCount: 1,
              });
              mockCandidateReviewIntents.current = mockCandidateReviewIntents.current.slice(0, 20);
            }
          }
          return structuredClone(mock);
        }
        case "list_candidate_review_intents": {
          const input = args?.input as ListCandidateReviewIntentsInput | undefined;
          const profileId = input?.profileId?.trim() || "";
          const limit = Math.max(1, Math.min(input?.limit ?? 20, 50));
          return structuredClone(
            mockCandidateReviewIntents.current
              .filter((item) => !profileId || item.profileId === profileId)
              .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
              .slice(0, limit),
          );
        }
        case "set_candidate_review_slot": {
          const input = args?.input as SetCandidateReviewSlotInput;
          const groupId = input.groupId.trim();
          if (!mock.groups.some((group) => group.id === groupId)) throw new Error("Group not found.");
          const profileId = input.profileId?.trim() || null;
          if (profileId && !mock.aiLocalProfiles.some((profile) => profile.id === profileId && !profile.archivedAt)) {
            throw new Error("AI profile is not available.");
          }
          const existingSortMode = mock.aiCandidateReviewSlots[groupId]?.sortMode ?? null;
          const sortMode = input.sortMode === "time" || input.sortMode === "ai"
            ? input.sortMode
            : existingSortMode;
          if (!input.enabled && !profileId && !sortMode) {
            delete mock.aiCandidateReviewSlots[groupId];
          } else {
            mock.aiCandidateReviewSlots[groupId] = { enabled: input.enabled, profileId, sortMode };
          }
          return structuredClone(mock);
        }
        case "query_report_matches":
          return structuredClone(demoReportMatches(
            mock,
            args?.input as QueryReportMatchesInput,
            mockDeletedReportMatchIds.current,
          ));
        case "delete_report_matches": {
          const input = args?.input as DeleteReportMatchesInput;
          const ids = Array.from(new Set(input?.sourceItemIds ?? []));
          ids.forEach((id) => mockDeletedReportMatchIds.current.add(id));
          return { deletedCount: ids.length };
        }
        case "set_theme":
          mock.theme = args?.theme as Theme;
          return structuredClone(mock);
        case "set_browser":
          mock.browser = args?.browser as BrowserId;
          return { config: structuredClone(mock), movedToStandby: [] };
        case "save_group":
        case "set_active_limit_override":
          return { config: structuredClone(mock), movedToStandby: [] };
        case "set_standby": {
          const assign = mock.slots.find((s) => s.groupId === args?.groupId);
          if (assign) assign.standby = args?.standby as boolean;
          return { config: structuredClone(mock), movedToStandby: [] };
        }
        case "reorder_workspace_slots": {
          const groupIds = Array.isArray(args?.groupIds) ? (args.groupIds as string[]) : [];
          const standbyByGroup = new Map(mock.slots.map((slot) => [slot.groupId, slot.standby]));
          if (
            groupIds.length === mock.slots.length &&
            groupIds.every((groupId) => standbyByGroup.has(groupId))
          ) {
            mock.slots = groupIds.map((groupId, index) => ({
              slot: index + 1,
              groupId,
              standby: standbyByGroup.get(groupId) ?? false,
            }));
          }
          return structuredClone(mock);
        }
        case "open_workspace":
        case "restore_workspace":
          return { launched: [1, 2], focusedExisting: [], skippedActive: [], errors: [] };
        case "queue_extension_command":
        case "queue_term_command":
          return demoRuntime(mock);
        default:
          return structuredClone(mock);
      }
    },
    [],
  );

  const refresh = useCallback(async () => {
    const snapshot = (await call("get_runtime_status")) as RuntimeSnapshot;
    setRuntime(snapshot);
  }, [call]);

  const getSystemLoad = useCallback(
    async () => (await call("get_system_load")) as SystemLoadSnapshot,
    [call],
  );

  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    (async () => {
      const [cfg, rt, av] = await Promise.all([
        call("get_config") as Promise<Config>,
        call("get_runtime_status") as Promise<RuntimeSnapshot>,
        call("get_browser_availability") as Promise<BrowserInfo[]>,
      ]);
      if (disposed) return;
      setConfig(cfg);
      setRuntime(rt);
      setBrowsers(av);
      setReady(true);
      if (IS_TAURI) {
        await loadTauriApis();
        unlisteners.push(
          await tauriListen!<RuntimeSnapshot>("runtime-status", (e) => setRuntime(e.payload)),
        );
        unlisteners.push(await tauriListen!<Config>("config-changed", (e) => setConfig(e.payload)));
      }
    })();
    const poll = window.setInterval(() => {
      void refresh();
    }, 15_000);
    return () => {
      disposed = true;
      window.clearInterval(poll);
      unlisteners.forEach((u) => u());
    };
  }, [call, refresh]);

  useEffect(() => {
    if (!IS_TAURI || !ready) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    let unlistenFallback: (() => void) | null = null;
    let pendingPoll: number | null = null;
    const handledTickets = new Set<string>();

    const redeemFromUrls = async (urls: string[]) => {
      for (const url of urls) {
        const ticket = activationTicketFromUrl(url);
        if (!ticket) {
          if (url.startsWith("grpsignal:") && !disposed) {
            setNotice("Activation link did not include a valid ticket. Click Activate Helper again.");
          }
          continue;
        }
        if (handledTickets.has(ticket)) continue;
        handledTickets.add(ticket);
        setNotice("Activating grpsignal access...");
        try {
          const record = await redeemActivationTicket(ticket, stableLicenseDeviceId());
          if (disposed) return;
          const cfg = (await call("save_license_activation", { record })) as Config;
          if (disposed) return;
          setConfig(cfg);
          await refresh();
          if (!disposed) setNotice("grpsignal access activated on this device.");
        } catch (error) {
          if (!disposed) {
            setNotice(error instanceof Error ? error.message : "grpsignal activation link failed.");
          }
        }
      }
    };

    const drainPendingDeepLinks = async () => {
      const pending = await call("take_pending_deep_links").catch(() => []);
      if (Array.isArray(pending) && !disposed) await redeemFromUrls(pending.map(String));
    };

    (async () => {
      await loadTauriApis();
      if (tauriListen && !disposed) {
        unlistenFallback = await tauriListen<string[]>("grpsignal-deep-link", (event) => {
          void redeemFromUrls(event.payload);
        });
      }
      const startup = await call("get_startup_deep_links").catch(() => []);
      if (Array.isArray(startup) && !disposed) await redeemFromUrls(startup.map(String));
      await drainPendingDeepLinks();
      if (!disposed) {
        pendingPoll = window.setInterval(() => {
          void drainPendingDeepLinks();
        }, 1_000);
      }
      try {
        const deepLink = await import("@tauri-apps/plugin-deep-link");
        const current = await deepLink.getCurrent().catch(() => null);
        if (current && !disposed) await redeemFromUrls(current);
        if (!disposed) {
          unlisten = await deepLink.onOpenUrl((urls) => {
            void redeemFromUrls(urls);
          });
        }
      } catch (error) {
        if (!unlistenFallback && !disposed) {
          setNotice(error instanceof Error ? error.message : "Could not initialize grpsignal activation links.");
        }
      }
    })().catch((error) => {
      if (!disposed) {
        setNotice(error instanceof Error ? error.message : "Could not initialize grpsignal activation links.");
      }
    });

    return () => {
      disposed = true;
      if (pendingPoll) window.clearInterval(pendingPoll);
      if (unlisten) unlisten();
      if (unlistenFallback) unlistenFallback();
    };
  }, [call, ready, refresh, setNotice]);

  const value: HelperState = {
    ready,
    isTauri: IS_TAURI,
    config,
    runtime,
    getSystemLoad,
    browsers,
    notice,
    setNotice,
    refresh,
    saveGroup: async (input) => {
      const result = (await call("save_group", input)) as SaveResult;
      setConfig(result.config);
      if (result.movedToStandby.length) {
        setNotice(
          `Active window limit reached — moved to standby: ${result.movedToStandby.join(", ")}.`,
        );
      }
      await refresh();
      return result;
    },
    removeGroup: async (id) => {
      const cfg = (await call("remove_group", { id })) as Config;
      setConfig(cfg);
      setNotice("Group removed — disconnect queued.");
      await refresh();
    },
    setBrowser: async (browser) => {
      const result = (await call("set_browser", { browser })) as SaveResult;
      setConfig(result.config);
      if (result.movedToStandby.length) {
        setNotice(
          `New window limit is lower — moved to standby: ${result.movedToStandby.join(", ")}.`,
        );
      }
      await refresh();
      return result;
    },
    setLimitOverride: async (limit) => {
      const result = (await call("set_active_limit_override", { limit })) as SaveResult;
      setConfig(result.config);
      if (result.movedToStandby.length) {
        setNotice(`Limit lowered — moved to standby: ${result.movedToStandby.join(", ")}.`);
      }
      await refresh();
      return result;
    },
    setStandby: async (groupId, standby) => {
      const result = (await call("set_standby", { groupId, standby })) as SaveResult;
      setConfig(result.config);
      await refresh();
    },
    reorderSlots: async (groupIds) => {
      const cfg = (await call("reorder_workspace_slots", { groupIds })) as Config;
      setConfig(cfg);
      await refresh();
    },
    setTheme: async (theme) => {
      const cfg = (await call("set_theme", { theme })) as Config;
      setConfig(cfg);
    },
    launchSlot: async (slot) => {
      const snapshot = (await call("launch_slot", { slot })) as RuntimeSnapshot;
      setRuntime(snapshot);
    },
    focusSlot: async (slot) => {
      const snapshot = (await call("focus_slot", { slot })) as RuntimeSnapshot;
      setRuntime(snapshot);
    },
    openWorkspace: async () => {
      const report = (await call("open_workspace")) as WorkspaceReport;
      await refresh();
      return report;
    },
    restoreWorkspace: async () => {
      const report = (await call("restore_workspace")) as WorkspaceReport;
      await refresh();
      return report;
    },
    simulateHeartbeat: async (slot) => {
      const snapshot = (await call("simulate_heartbeat", { slot })) as RuntimeSnapshot;
      setRuntime(snapshot);
    },
    queueTermCommand: async (kind, value, target) => {
      const snapshot = (await call("queue_term_command", { kind, value, target })) as RuntimeSnapshot;
      setRuntime(snapshot);
      const scope = target ? "this group" : "all groups";
      const messages: Record<string, string> = {
        set_keywords: `Search terms queued — apply to ${scope} within seconds.`,
        set_negative_keywords: `Excluded words queued — apply to ${scope} within seconds.`,
        stop_monitoring: "Stopping...",
        start_monitoring: "Starting...",
        focus_window: "Focusing...",
        clear_feed: "Feed clear queued — applies to this group within seconds.",
        add_keyword: `Term “${value}” queued — applies to ${scope} within seconds.`,
        add_negative: `Excluded word “${value}” queued — applies to ${scope} within seconds.`,
      };
      setNotice(messages[kind] ?? "Command queued.");
    },
    queueExtensionCommand: async (instanceId, kind, value = "") => {
      const snapshot = (await call("queue_extension_command", {
        instanceId,
        kind,
        value,
      })) as RuntimeSnapshot;
      setRuntime(snapshot);
      const messages: Record<string, string> = {
        signal_bot_connect: "Signal Bot connect queued.",
        signal_bot_refresh: "Signal Bot refresh queued.",
        set_browser_notifications: value === "true" ? "Browser notifications turning on." : "Browser notifications turning off.",
        billing_refresh: "License refresh queued.",
        billing_checkout: "Opening grpsignal account.",
        set_owner_token: "Legacy owner-code command ignored.",
        retry_failed_delivery: "Retrying failed deliveries.",
        clear_extension_dashboard: "Extension dashboard clear queued.",
        set_relay_enabled: value === "true" ? "Telegram alerts turning on." : "Telegram alerts turning off.",
      };
      setNotice(messages[kind] ?? "Extension command queued.");
    },
    openExternal: async (url) => {
      await call("open_external", { url });
    },
    approvePairing: async (id) => {
      const snapshot = (await call("approve_pairing", { id })) as RuntimeSnapshot;
      setRuntime(snapshot);
    },
    denyPairing: async (id) => {
      const snapshot = (await call("deny_pairing", { id })) as RuntimeSnapshot;
      setRuntime(snapshot);
    },
    regenerateToken: async () => {
      const cfg = (await call("regenerate_token")) as Config;
      setConfig(cfg);
    },
    setApiPort: async (port) => {
      const cfg = (await call("set_api_port", { port })) as Config;
      setConfig(cfg);
      await refresh();
    },
    restartApiServer: async () => {
      await call("restart_api_server");
      await refresh();
    },
    saveLicenseActivation: async (record) => {
      const cfg = (await call("save_license_activation", { record })) as Config;
      setConfig(cfg);
      await refresh();
    },
    clearLicenseActivation: async () => {
      const cfg = (await call("clear_license_activation")) as Config;
      setConfig(cfg);
      await refresh();
    },
    listAiProviders: async () => {
      const providers = (await call("list_ai_providers")) as AiProviderConfig[];
      setConfig((current) => (current ? { ...current, aiProviders: providers } : current));
      return providers;
    },
    saveAiProvider: async (input) => {
      const providers = (await call("save_ai_provider", { input })) as AiProviderConfig[];
      setConfig((current) => (current ? { ...current, aiProviders: providers } : current));
      setNotice("AI provider saved.");
      return providers;
    },
    deleteAiProvider: async (id) => {
      const providers = (await call("delete_ai_provider", { id })) as AiProviderConfig[];
      setConfig((current) => (current ? { ...current, aiProviders: providers } : current));
      setNotice("AI provider removed.");
      return providers;
    },
    testAiProvider: async (providerId) =>
      (await call("test_ai_provider", { providerId })) as AiProviderHealth,
    draftAiSearchProfile: async (input) =>
      (await call("draft_ai_search_profile", { input })) as AiSearchDraft,
    suggestAiGroups: async (input) =>
      (await call("suggest_ai_groups", { input })) as AiGroupSelectionDraft,
    applyAiSearchDraft: async (draft, options) => {
      const result = (await call("apply_ai_search_draft", {
        input: {
          draft,
          draftInstanceId: options?.draftInstanceId,
          learningContext: options?.learningContext ?? undefined,
        },
      })) as AiApplyResult;
      setNotice(
        result.success
          ? `Applied to ${result.savedGroups} group${result.savedGroups === 1 ? "" : "s"}.`
          : `Nothing was applied. Rejected: ${result.rejectedReason ?? "AI apply was rejected."}`,
      );
      await refresh();
      return result;
    },
    setAiAssistantJobModes: async (modes) => {
      const next = (await call("set_ai_assistant_job_modes", { modes })) as AiAssistantJobModes;
      setConfig((current) => (current ? { ...current, aiAssistantJobModes: next } : current));
      return next;
    },
    setAiLearningEnabled: async (enabled) => {
      const result = (await call("set_ai_learning_enabled", { enabled })) as AiLearningControlResult;
      setConfig((current) => (current ? { ...current, aiLearning: result.settings } : current));
      setNotice(
        enabled
          ? "Local profile memory is ready for future approved actions and corrections."
          : "Local profile memory is paused.",
      );
      return result;
    },
    getAiLearningSummary: async () =>
      (await call("get_ai_learning_summary")) as AiLearningSummary,
    clearAiLearning: async () => {
      const result = (await call("clear_ai_learning")) as ClearAiLearningResult;
      setNotice(
        result.removed
          ? "Local profile memory cleared."
          : "No local profile memory was stored.",
      );
      return result;
    },
    listAiLocalProfiles: async () => {
      const profileState = (await call("list_ai_local_profiles")) as AiProfileState;
      setConfig((current) =>
        current
          ? {
              ...current,
              aiLocalProfiles: [...profileState.profiles, ...profileState.archivedProfiles],
              activeAiProfileId: profileState.activeProfileId,
            }
          : current,
      );
      return profileState;
    },
    createAiLocalProfile: async (name) => {
      const profileState = (await call("create_ai_local_profile", { input: { name } })) as AiProfileState;
      setConfig((current) =>
        current
          ? {
              ...current,
              aiLocalProfiles: [...profileState.profiles, ...profileState.archivedProfiles],
              activeAiProfileId: profileState.activeProfileId,
            }
          : current,
      );
      return profileState;
    },
    renameAiLocalProfile: async (profileId, name) => {
      const profileState = (await call("rename_ai_local_profile", { input: { profileId, name } })) as AiProfileState;
      setConfig((current) =>
        current
          ? {
              ...current,
              aiLocalProfiles: [...profileState.profiles, ...profileState.archivedProfiles],
              activeAiProfileId: profileState.activeProfileId,
            }
          : current,
      );
      return profileState;
    },
    selectAiLocalProfile: async (profileId) => {
      const profileState = (await call("select_ai_local_profile", { input: { profileId } })) as AiProfileState;
      setConfig((current) =>
        current
          ? {
              ...current,
              aiLocalProfiles: [...profileState.profiles, ...profileState.archivedProfiles],
              activeAiProfileId: profileState.activeProfileId,
            }
          : current,
      );
      return profileState;
    },
    deleteAiLocalProfile: async (profileId) => {
      const profileState = (await call("delete_ai_local_profile", { input: { profileId } })) as AiProfileState;
      setConfig((current) =>
        current
          ? {
              ...current,
              aiLocalProfiles: [...profileState.profiles, ...profileState.archivedProfiles],
              activeAiProfileId: profileState.activeProfileId,
            }
          : current,
      );
      return profileState;
    },
    saveCandidateReviewProfile: async (input) => {
      const cfg = (await call("save_candidate_review_profile", { input })) as Config;
      setConfig(cfg);
      return cfg;
    },
    listCandidateReviewIntents: async (input = {}) =>
      (await call("list_candidate_review_intents", { input })) as CandidateReviewIntentRecord[],
    setCandidateReviewSlot: async (input) => {
      const cfg = (await call("set_candidate_review_slot", { input })) as Config;
      setConfig(cfg);
      return cfg;
    },
    queryReportMatches: async (input) =>
      (await call("query_report_matches", { input })) as ReportMatchesResult,
    deleteReportMatches: async (input) =>
      (await call("delete_report_matches", { input })) as DeleteReportMatchesResult,
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
