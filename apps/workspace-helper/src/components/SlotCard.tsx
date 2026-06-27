import {
  useEffect,
  useMemo,
  useState,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
} from "react";
import { useHelper } from "../state";
import { classifyMatchLink } from "../linkClassification";
import { displayKeywordForMatch } from "../matchKeywords";
import { timeAgo, type MatchItem, type SlotView } from "../types";
import StatusPill from "./StatusPill";

const DEFAULT_AI_PROFILE_ID = "profile_default";

const BROWSER_BADGES: Record<string, { label: string; title: string }> = {
  chrome: { label: "Chrome", title: "Chrome" },
  edge: { label: "Edge", title: "Microsoft Edge" },
  firefox: { label: "Firefox", title: "Firefox" },
  brave: { label: "Brave", title: "Brave" },
  system: { label: "Browser", title: "System browser" },
};

const SOURCE_LABELS: Record<string, { label: string; title: string; linkLabel: string }> = {
  telegram: { label: "Telegram group", title: "Telegram monitor", linkLabel: "Open message" },
};

const HISTORY_OPTIONS = [
  { label: "None", value: 0 },
  { label: "1 hour", value: 60 * 60 * 1000 },
];

type FilterProfile = {
  keywords: string;
  negativeKeywords: string;
  matchMode: "any" | "all";
  priceMin: string;
  priceMax: string;
  lookbackMs: number;
};

function normalizeTermText(value: string): string {
  return value
    .split(/[,\n;]+/)
    .map((term) => term.trim())
    .filter(Boolean)
    .join(", ");
}

function normalizePriceText(value: string | number | null | undefined): string {
  const text = String(value ?? "").trim();
  if (!text) return "";
  const number = Number(text);
  return Number.isFinite(number) && number >= 0 ? String(Math.floor(number)) : text.slice(0, 32);
}

function normalizeMatchMode(value: string | null | undefined): "any" | "all" {
  return value === "all" ? "all" : "any";
}

function normalizeLookbackMs(value: number | null | undefined): number {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number) || number < 0) return 0;
  const option = HISTORY_OPTIONS.find((item) => item.value === number);
  return option ? option.value : 0;
}

function filterProfileSignature(profile: FilterProfile): string {
  return JSON.stringify({
    keywords: normalizeTermText(profile.keywords),
    negativeKeywords: normalizeTermText(profile.negativeKeywords),
    matchMode: profile.matchMode,
    priceMin: normalizePriceText(profile.priceMin),
    priceMax: normalizePriceText(profile.priceMax),
    lookbackMs: normalizeLookbackMs(profile.lookbackMs),
  });
}

function sourceFilterProfile(view: SlotView): FilterProfile {
  return {
    keywords: view.source?.keywords?.join(", ") ?? "",
    negativeKeywords: view.source?.negativeKeywords?.join(", ") ?? "",
    matchMode: normalizeMatchMode(view.source?.matchMode),
    priceMin: normalizePriceText(view.source?.priceMin),
    priceMax: normalizePriceText(view.source?.priceMax),
    lookbackMs: normalizeLookbackMs(view.source?.lookbackMs),
  };
}

function parseMonitoringStartedAt(view: SlotView): number | null {
  const raw = view.source?.metrics?.monitoringStartedAtMs ?? view.source?.metrics?.monitoringStartedAt ?? null;
  return parseMetricTime(raw);
}

function parseMetricTime(raw: number | string | boolean | null | undefined): number | null {
  if (typeof raw === "boolean") return null;
  if (typeof raw === "number") return Number.isFinite(raw) && raw > 0 ? raw : null;
  if (typeof raw !== "string" || !raw.trim()) return null;
  const numeric = Number(raw);
  if (Number.isFinite(numeric) && numeric > 0) return numeric < 1_000_000_000_000 ? numeric * 1000 : numeric;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseMetricCount(raw: number | string | boolean | null | undefined): number | null {
  const number = Number(raw ?? 0);
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : null;
}

function metricValue(
  metrics: Record<string, unknown> | null | undefined,
  ...keys: string[]
): number | string | boolean | null | undefined {
  if (!metrics) return null;
  for (const key of keys) {
    const value = metrics[key];
    if (value !== undefined && value !== null) return value as number | string | boolean;
  }
  return null;
}

function parseMetricBool(raw: number | string | boolean | null | undefined): boolean {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "number") return raw > 0;
  if (typeof raw === "string") {
    const text = raw.trim().toLowerCase();
    return text === "true" || text === "1" || text === "yes";
  }
  return false;
}

function formatDurationMs(durationMs: number): string {
  const seconds = Math.max(0, Math.floor(durationMs / 1000));
  if (seconds < 60) return `${Math.max(1, seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (hours < 24) return remainingMinutes ? `${hours}h ${remainingMinutes}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remainingHours = hours % 24;
  return remainingHours ? `${days}d ${remainingHours}h` : `${days}d`;
}

function formatMonitoringDuration(startedAtMs: number | null, now = Date.now()): string {
  if (!startedAtMs) return "—";
  return formatDurationMs(now - startedAtMs);
}

function rechargeMetric(view: SlotView): { label: string; title: string } | null {
  const metrics = view.source?.metrics as Record<string, unknown> | null | undefined;
  const now = Date.now();
  const rechargeUntil = parseMetricTime(metricValue(
    metrics,
    "safetyBufferRechargeUntilMs",
    "safety_buffer_recharge_until_ms",
  ));
  const rechargeActive = parseMetricBool(metricValue(
    metrics,
    "safetyBufferRechargeActive",
    "safety_buffer_recharge_active",
  )) || Boolean(rechargeUntil && rechargeUntil > now);
  if (!rechargeActive) return null;
  const remaining = rechargeUntil ? Math.max(0, rechargeUntil - now) : null;
  const reloadCount = parseMetricCount(metricValue(metrics, "reloadCount", "reload_count"));
  const reloadText = reloadCount && reloadCount > 0
    ? ` · ${reloadCount} reload${reloadCount === 1 ? "" : "s"}`
    : "";
  const percent = Number(metricValue(metrics, "safetyBufferPercent", "safety_buffer_percent") ?? NaN);
  const percentText = Number.isFinite(percent) ? `Safety buffer ${Math.round(percent)}%. ` : "";
  const remainingText = remaining !== null ? ` ${formatDurationMs(remaining)}` : "";
  return {
    label: `Recharging${remainingText}${reloadText}`,
    title: `${percentText}${remaining !== null ? `Ready in ${formatDurationMs(remaining)}. ` : ""}Reloading resumes when the safety buffer is ready.`,
  };
}

function matchTimeMs(match: MatchItem): number {
  if (match.at) {
    const parsed = Date.parse(match.at);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (typeof match.time === "number" && Number.isFinite(match.time)) {
    return match.time < 1_000_000_000_000 ? match.time * 1000 : match.time;
  }
  if (typeof match.time === "string") {
    const numeric = Number(match.time);
    if (Number.isFinite(numeric) && numeric > 0) {
      return numeric < 1_000_000_000_000 ? numeric * 1000 : numeric;
    }
    const parsed = Date.parse(match.time);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function numericMatchTimeMs(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return value < 1_000_000_000_000 ? value * 1000 : value;
}

function liveFeedCaptureTimeMs(match: MatchItem): number {
  return (
    numericMatchTimeMs(match.firstSeenMs) ||
    numericMatchTimeMs(match.first_seen_ms) ||
    numericMatchTimeMs(match.capturedAtMs) ||
    numericMatchTimeMs(match.captured_at_ms) ||
    matchTimeMs(match) ||
    numericMatchTimeMs(match.observedAtMs) ||
    numericMatchTimeMs(match.observed_at_ms) ||
    numericMatchTimeMs(match.lastSeenMs) ||
    numericMatchTimeMs(match.last_seen_ms)
  );
}

function sortedLiveFeedMatches(matches: MatchItem[]): MatchItem[] {
  return matches
    .map((match, index) => ({ match, index }))
    .sort((left, right) => {
      const leftTime = liveFeedCaptureTimeMs(left.match);
      const rightTime = liveFeedCaptureTimeMs(right.match);
      if (leftTime !== rightTime) return rightTime - leftTime;
      return left.index - right.index;
    })
    .map(({ match }) => match);
}

function isReviewedMatch(match: MatchItem): boolean {
  return match.aiReviewStatus === "reviewed";
}

function sortedAiOffMatches(matches: MatchItem[]): MatchItem[] {
  const unreviewed = matches.filter((match) => !isReviewedMatch(match));
  const reviewed = matches.filter(isReviewedMatch);
  return [...sortedLiveFeedMatches(unreviewed), ...sortedAiReviewMatches(reviewed)];
}

function aiReviewSortGroup(match: MatchItem): number {
  if (match.aiReviewStatus === "failed") return 5;
  if (match.aiReviewStatus === "reviewed") {
    if (match.aiDecision === "strong") return 0;
    if (match.aiDecision === "maybe") return 1;
    if (match.aiDecision === "weak") return 3;
    if (match.aiDecision === "reject") return 4;
  }
  return 2;
}

function sortedAiReviewMatches(matches: MatchItem[]): MatchItem[] {
  return matches
    .map((match, index) => ({ match, index }))
    .sort((left, right) => {
      const leftGroup = aiReviewSortGroup(left.match);
      const rightGroup = aiReviewSortGroup(right.match);
      if (leftGroup !== rightGroup) return leftGroup - rightGroup;
      if (leftGroup === 0 || leftGroup === 1) {
        const leftScore = typeof left.match.aiScore === "number" ? left.match.aiScore : -1;
        const rightScore = typeof right.match.aiScore === "number" ? right.match.aiScore : -1;
        if (leftScore !== rightScore) return rightScore - leftScore;
      }
      const leftTime = matchTimeMs(left.match);
      const rightTime = matchTimeMs(right.match);
      if (leftTime !== rightTime) return rightTime - leftTime;
      return left.index - right.index;
    })
    .map(({ match }) => match);
}

function aiReviewBadge(match: MatchItem): { label: string; tone: string } | null {
  if (match.aiReviewStatus === "reviewed") {
    const decision = match.aiDecision ? ` ${match.aiDecision}` : "";
    if (typeof match.aiScore === "number") {
      return { label: `AI grade: ${match.aiScore}${decision}`, tone: match.aiDecision ?? "reviewed" };
    }
    return decision ? { label: `AI${decision}`, tone: match.aiDecision ?? "reviewed" } : null;
  }
  if (match.aiReviewStatus === "reviewing") return { label: "AI reviewing", tone: "reviewing" };
  if (match.aiReviewStatus === "queued") return { label: "AI queued", tone: "queued" };
  if (match.aiReviewStatus === "failed") return { label: "AI failed", tone: "failed" };
  return null;
}

export default function SlotCard({
  view,
  onEdit,
  reorder,
}: {
  view: SlotView;
  onEdit: () => void;
  reorder?: {
    state: "dragging" | "over" | null;
    cardProps: HTMLAttributes<HTMLElement>;
    handleProps: ButtonHTMLAttributes<HTMLButtonElement>;
  };
}) {
  const {
    config,
    launchSlot,
    focusSlot,
    setStandby,
    removeGroup,
    queueTermCommand,
    setCandidateReviewSlot,
    openExternal,
    refresh,
    setNotice,
  } = useHelper();
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [matchesExpanded, setMatchesExpanded] = useState(false);
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const [aiReviewBusy, setAiReviewBusy] = useState(false);

  const sourceProfile = sourceFilterProfile(view);
  const sourceProfileKey = filterProfileSignature(sourceProfile);
  const [filterProfile, setFilterProfile] = useState<FilterProfile>(sourceProfile);
  const [filterDirty, setFilterDirty] = useState(false);
  const [pendingFilterProfile, setPendingFilterProfile] = useState<FilterProfile | null>(null);
  const pendingFilterKey = pendingFilterProfile ? filterProfileSignature(pendingFilterProfile) : null;
  useEffect(() => {
    if (pendingFilterProfile && sourceProfileKey === filterProfileSignature(pendingFilterProfile)) {
      setPendingFilterProfile(null);
      if (!filterDirty) setFilterProfile(sourceProfile);
      return;
    }
    if (!filterDirty) setFilterProfile(pendingFilterProfile ?? sourceProfile);
  }, [sourceProfileKey, pendingFilterKey, filterDirty]);

  const monitorTarget = view.monitorTarget;
  const control = view.control;
  const controlBusy =
    control?.state === "queued" || control?.state === "sent" || control?.state === "accepted";
  const startBusy = controlBusy && control?.kind === "start_monitoring";
  const stopBusy = controlBusy && control?.kind === "stop_monitoring";
  const clearFeedBusy = controlBusy && control?.kind === "clear_feed";
  const focusBusy = controlBusy && control?.kind === "focus_window";
  const saveFilterBusy = controlBusy && control?.kind === "set_filter_profile";
  const controlTone =
    control?.state === "failed" || control?.state === "expired" ? " bad" : controlBusy ? " busy" : "";
  const showControl =
    control &&
    control.kind !== "focus_window";
  const browserBadge = BROWSER_BADGES[view.browser] ?? BROWSER_BADGES.system;
  const sourceLabel = SOURCE_LABELS[view.sourceKind] ?? SOURCE_LABELS.telegram;
  const focusSupported =
    view.browser === "chrome" ||
    view.browser === "edge" ||
    view.browser === "brave" ||
    view.browser === "firefox";
  const hasFocusableWindow =
    view.status === "active" || (view.status === "opened" && view.lastOpenedAt !== null);
  const focusEnabled = focusSupported && hasFocusableWindow && !focusBusy;
  const recentMatches = view.source?.recentMatches ?? [];
  const aiReviewSlot = config?.aiCandidateReviewSlots?.[view.groupId] ?? null;
  const aiReviewEnabled = Boolean(aiReviewSlot?.enabled);
  const aiReviewProfiles = useMemo(
    () =>
      [...(config?.aiLocalProfiles ?? [])]
        .filter((profile) => !profile.archivedAt)
        .sort((a, b) => {
          if (a.id === DEFAULT_AI_PROFILE_ID) return -1;
          if (b.id === DEFAULT_AI_PROFILE_ID) return 1;
          return (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.name.localeCompare(b.name);
        }),
    [config?.aiLocalProfiles],
  );
  const aiReviewProfileOptions = aiReviewProfiles.length
    ? aiReviewProfiles
    : [{
        id: DEFAULT_AI_PROFILE_ID,
        name: "Default",
        kind: "default" as const,
        createdAt: 0,
        updatedAt: 0,
        archivedAt: null,
      }];
  const aiReviewProfileId =
    aiReviewProfileOptions.some((profile) => profile.id === aiReviewSlot?.profileId)
      ? aiReviewSlot?.profileId ?? DEFAULT_AI_PROFILE_ID
      : DEFAULT_AI_PROFILE_ID;
  const aiReviewProfileSettings = config?.aiCandidateReviewProfiles?.[aiReviewProfileId];
  const aiReviewIntent = aiReviewProfileSettings?.intentText?.trim() ?? "";
  const aiReviewConfiguredProviderId = aiReviewProfileSettings?.providerId?.trim() ?? "";
  const aiReviewConfiguredProvider = aiReviewConfiguredProviderId
    ? config?.aiProviders?.find((provider) => provider.id === aiReviewConfiguredProviderId) ?? null
    : null;
  const aiReviewProviderReady = aiReviewConfiguredProviderId
    ? Boolean(aiReviewConfiguredProvider?.enabled)
    : Boolean(config?.aiProviders?.some((provider) => provider.enabled));
  const aiReviewProviderUnavailableReason = aiReviewConfiguredProviderId
    ? aiReviewConfiguredProvider
      ? "Enable the selected Candidate Review provider first."
      : "The selected Candidate Review provider is unavailable."
    : "Add an enabled AI provider first.";
  const aiReviewCanEnable = Boolean(aiReviewIntent && aiReviewProviderReady);
  const aiReviewSortMode = aiReviewSlot?.sortMode ?? (aiReviewEnabled ? "ai" : "time");
  const displayMatches = useMemo(
    () => (aiReviewSortMode === "ai" ? sortedAiReviewMatches(recentMatches) : sortedAiOffMatches(recentMatches)),
    [aiReviewSortMode, recentMatches],
  );
  const searchTermCount = view.source?.keywords?.filter(Boolean).length ?? 0;
  const excludedTermCount = view.source?.negativeKeywords?.filter(Boolean).length ?? 0;
  const historyLabel =
    HISTORY_OPTIONS.find((option) => option.value === sourceProfile.lookbackMs)?.label ?? "None";
  const recharge = rechargeMetric(view);
  const monitoringDuration = formatMonitoringDuration(
    parseMonitoringStartedAt(view),
  );
  const footerStatus = recharge?.label ?? `Monitoring ${monitoringDuration}`;
  const footerTitle = recharge?.title;

  async function queue(kind: string, value: string, target?: string): Promise<boolean> {
    try {
      await queueTermCommand(kind as never, value, target);
      return true;
    } catch (e) {
      setNotice(String(e));
      return false;
    }
  }

  function updateFilter<K extends keyof FilterProfile>(key: K, value: FilterProfile[K]) {
    setFilterProfile((current) => ({ ...current, [key]: value }));
    setFilterDirty(true);
    setPendingFilterProfile(null);
  }

  async function saveFilterProfile(overrides: Partial<FilterProfile> = {}) {
    const next: FilterProfile = { ...filterProfile, ...overrides };
    const payload = JSON.stringify({
      keywords: next.keywords,
      negativeKeywords: next.negativeKeywords,
      matchMode: next.matchMode,
      priceMin: normalizePriceText(next.priceMin),
      priceMax: normalizePriceText(next.priceMax),
      lookbackMs: normalizeLookbackMs(next.lookbackMs),
    });
    if (await queue("set_filter_profile", payload, monitorTarget ?? undefined)) {
      setFilterProfile(next);
      setPendingFilterProfile(next);
      setFilterDirty(false);
    }
  }

  async function act(fn: () => Promise<void>, failPrefix: string) {
    try {
      await fn();
    } catch (e) {
      setNotice(`${failPrefix}: ${String(e)}`);
    }
  }

  async function setAiReviewEnabled(nextEnabled: boolean) {
    if (aiReviewBusy || nextEnabled === aiReviewEnabled) return;
    if (nextEnabled && !aiReviewIntent) {
      setNotice("Save a Candidate Review intent in AI Assistance first.");
      return;
    }
    if (nextEnabled && !aiReviewProviderReady) {
      setNotice(aiReviewProviderUnavailableReason);
      return;
    }
    setAiReviewBusy(true);
    try {
      await setCandidateReviewSlot({
        groupId: view.groupId,
        enabled: nextEnabled,
        profileId: aiReviewProfileId,
        sortMode: nextEnabled ? "ai" : aiReviewSortMode,
      });
      await refresh();
      setNotice(nextEnabled ? "AI Review on." : "AI Review off.");
    } catch (e) {
      setNotice(`AI Review update failed: ${String(e)}`);
    } finally {
      setAiReviewBusy(false);
    }
  }

  async function setAiReviewProfile(profileId: string) {
    if (aiReviewBusy || profileId === aiReviewProfileId) return;
    setAiReviewBusy(true);
    try {
      await setCandidateReviewSlot({
        groupId: view.groupId,
        enabled: aiReviewEnabled,
        profileId,
        sortMode: aiReviewSortMode,
      });
      await refresh();
      setNotice("AI Review profile saved.");
    } catch (e) {
      setNotice(`AI Review profile update failed: ${String(e)}`);
    } finally {
      setAiReviewBusy(false);
    }
  }

  const dragClass =
    reorder?.state === "dragging"
      ? " is-dragging"
      : reorder?.state === "over"
        ? " is-drag-over"
        : "";

  return (
    <article {...reorder?.cardProps} className={`card slot-card${dragClass}`}>
      <div className="slot-head">
        <div className="slot-identity">
          {reorder && (
            <button
              type="button"
              className="slot-drag-handle"
              aria-label={`Move ${view.name}`}
              {...reorder.handleProps}
            />
          )}
          <span className={`browser-badge browser-${view.browser}`} title={browserBadge.title}>
            {browserBadge.label}
          </span>
        </div>
        <StatusPill status={view.status} />
        <div className="slot-source-row">
          <span className={`source-badge source-${view.sourceKind}`} title={sourceLabel.title}>
            {sourceLabel.label}
          </span>
        </div>
      </div>
      <h3 className="slot-name" title={view.name}>
        {view.name}
      </h3>
      <div className="slot-url" title={view.url}>
        {view.url}
      </div>
      {view.status !== "never_opened" && <p className="slot-detail">{view.detail}</p>}
      {monitorTarget && (
        <div className="slot-monitor-action">
          {view.status === "active" ? (
            <button
              className="btn btn-danger btn-sm"
              disabled={stopBusy}
              onClick={() => void queue("stop_monitoring", "", monitorTarget)}
            >
              {stopBusy ? "Stopping..." : "Stop monitoring"}
            </button>
          ) : (
            <button
              className="btn btn-signal btn-sm"
              disabled={startBusy}
              title="Opens this group when needed and arms monitoring when the extension reports in."
              onClick={() => void queue("start_monitoring", "", monitorTarget)}
            >
              {startBusy ? "Starting..." : "Start monitoring"}
            </button>
          )}
          {showControl && (
            <p className={`slot-control${controlTone}`}>
              {control.label}
              {control.message ? ` - ${control.message}` : ""}
            </p>
          )}
        </div>
      )}
      {view.source && (
        <>
          <div className="filter-summary">
            <span>{searchTermCount || "No"} search term{searchTermCount === 1 ? "" : "s"}</span>
            <span>{excludedTermCount || "No"} excluded</span>
            <span>History {historyLabel}</span>
            <button
              className="feed-toggle"
              type="button"
              onClick={() => setFiltersExpanded((value) => !value)}
            >
              {filtersExpanded ? "Hide filters" : "Edit filters"}
            </button>
          </div>
          {filtersExpanded && (
            <>
              <div className="feed-head">Search Terms</div>
              <div className="term-add">
                <input
                  type="text"
                  placeholder="куплю, ищу, rent, sublet"
                  value={filterProfile.keywords}
                  onChange={(e) => {
                    updateFilter("keywords", e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void saveFilterProfile();
                  }}
                />
                <button
                  className="btn btn-signal btn-sm"
                  disabled={!filterDirty || saveFilterBusy}
                  onClick={() => void saveFilterProfile()}
                >
                  {saveFilterBusy ? "Saving..." : "Save"}
                </button>
                <button
                  className="btn btn-ghost btn-sm"
                  disabled={saveFilterBusy}
                  onClick={() => void saveFilterProfile({ keywords: "" })}
                >
                  Clear
                </button>
              </div>
              <div className="feed-head">Excluded Words</div>
              <div className="term-add">
                <input
                  type="text"
                  placeholder="agency, broker, sold"
                  value={filterProfile.negativeKeywords}
                  onChange={(e) => {
                    updateFilter("negativeKeywords", e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void saveFilterProfile();
                  }}
                />
                <button
                  className="btn btn-warm btn-sm"
                  disabled={!filterDirty || saveFilterBusy}
                  onClick={() => void saveFilterProfile()}
                >
                  {saveFilterBusy ? "Saving..." : "Save"}
                </button>
                <button
                  className="btn btn-ghost btn-sm"
                  disabled={saveFilterBusy}
                  onClick={() => void saveFilterProfile({ negativeKeywords: "" })}
                >
                  Clear
                </button>
              </div>
              <div className="filter-grid">
                <label>
                  <span>Match</span>
                  <select
                    value={filterProfile.matchMode}
                    onChange={(e) => updateFilter("matchMode", normalizeMatchMode(e.target.value))}
                  >
                    <option value="any">Any term</option>
                    <option value="all">All terms</option>
                  </select>
                </label>
                <label>
                  <span>Min price</span>
                  <input
                    type="number"
                    min={0}
                    placeholder="0"
                    value={filterProfile.priceMin}
                    onChange={(e) => updateFilter("priceMin", e.target.value)}
                  />
                </label>
                <label>
                  <span>Max price</span>
                  <input
                    type="number"
                    min={0}
                    placeholder="Any"
                    value={filterProfile.priceMax}
                    onChange={(e) => updateFilter("priceMax", e.target.value)}
                  />
                </label>
                <label>
                  <span>History</span>
                  <select
                    value={filterProfile.lookbackMs}
                    onChange={(e) => updateFilter("lookbackMs", Number(e.target.value))}
                  >
                    {HISTORY_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </>
          )}
          <div className="feed-head feed-head-row">
            <span>Recent Matches{recentMatches.length ? ` (${recentMatches.length})` : ""}</span>
            <div className="feed-head-actions">
              {recentMatches.length > 0 && (
                <button
                  className="feed-toggle"
                  type="button"
                  onClick={() => setMatchesExpanded((value) => !value)}
                >
                  {matchesExpanded
                    ? "Compact"
                    : (recentMatches.length > 1 ? "Show all" : "Show full")}
                </button>
              )}
              {monitorTarget && recentMatches.length > 0 && (
                <button
                  className="feed-toggle feed-toggle-danger"
                  type="button"
                  disabled={clearFeedBusy}
                  onClick={() => void queue("clear_feed", "", monitorTarget)}
                >
                  {clearFeedBusy ? "Clearing..." : "Clear feed"}
                </button>
              )}
            </div>
          </div>
          {recentMatches.length ? (
            <div className={`slot-feed${matchesExpanded ? " is-expanded" : " is-compact"}`}>
              {displayMatches.map((m, i) => {
                const displayKeyword = displayKeywordForMatch(m, view.sourceKind, view.source?.keywords ?? []);
                const reviewBadge = aiReviewEnabled || m.aiReviewStatus === "reviewed" ? aiReviewBadge(m) : null;
                const linkAction = classifyMatchLink(view.sourceKind, m.link);
                const bits = [
                  `keyword ${displayKeyword || "?"}`,
                  m.mode ? `mode ${m.mode}` : null,
                  m.id != null ? `id ${m.id}` : null,
                  m.sender != null ? `sender ${m.sender}` : null,
                  m.time ? `time ${new Date(m.time).toLocaleTimeString()}` : null,
                  m.media ? "media" : null,
                ].filter(Boolean);
                return (
                  <article className="feed-item" key={`${m.id ?? m.link ?? m.at ?? "match"}-${i}`}>
                    <div className="feed-title">
                      <span>{displayKeyword || "match"} | {m.at ? timeAgo(Date.parse(m.at)) : "—"}</span>
                      {reviewBadge && (
                        <span className={`feed-ai-badge is-${reviewBadge.tone}`}>
                          {reviewBadge.label}
                        </span>
                      )}
                    </div>
                    <div className="feed-text">{m.text}</div>
                    {m.aiReviewStatus === "reviewed" && m.aiReason && (
                      <div className="feed-ai-reason">{m.aiReason}</div>
                    )}
                    <div className="feed-bits">{bits.join(" | ")}</div>
                    {(m.link || m.ownerLink) && (
                      <div className="feed-actions">
                        {m.link && (
                          <button
                            className="feed-link"
                            title={linkAction.title}
                            onClick={() => void openExternal(m.link!)}
                          >
                            {linkAction.label || sourceLabel.linkLabel}
                          </button>
                        )}
                        {m.ownerLink && (
                          <button className="feed-link" onClick={() => void openExternal(m.ownerLink!)}>
                            Owner
                          </button>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="feed-empty">No matches recorded yet.</div>
          )}
        </>
      )}
      <div className="ai-review-control">
        <label className="ai-review-profile" aria-label="AI Review profile">
          <select
            value={aiReviewProfileId}
            disabled={aiReviewBusy}
            onChange={(event) => void setAiReviewProfile(event.currentTarget.value)}
          >
            {aiReviewProfileOptions.map((profile) => (
              <option key={profile.id} value={profile.id}>
                {profile.name || (profile.id === DEFAULT_AI_PROFILE_ID ? "Default" : profile.id)}
              </option>
            ))}
          </select>
        </label>
        <div className="ai-review-segment" role="group" aria-label="AI Review">
          <button
            type="button"
            className={!aiReviewEnabled ? "is-active" : ""}
            disabled={aiReviewBusy || !aiReviewEnabled}
            title="AI Review off"
            onClick={() => void setAiReviewEnabled(false)}
          >
            AI Off
          </button>
          <button
            type="button"
            className={aiReviewEnabled ? "is-active" : ""}
            disabled={aiReviewBusy || aiReviewEnabled}
            title={
              aiReviewCanEnable
                ? "AI Review on"
                : !aiReviewIntent
                  ? "Save a Candidate Review intent in AI Assistance first."
                  : aiReviewProviderUnavailableReason
            }
            onClick={() => void setAiReviewEnabled(true)}
          >
            AI On
          </button>
        </div>
      </div>
      <div className="slot-meta">
        <span title={footerTitle}>{footerStatus}</span>
      </div>
      <div className="slot-actions">
        <button
          className="btn btn-signal btn-sm"
          onClick={() =>
            void act(
              () => (hasFocusableWindow ? focusSlot(view.slot) : launchSlot(view.slot)),
              "Open failed",
            )
          }
        >
          Open
        </button>
        <button
          className="btn btn-ghost btn-sm"
          disabled={!focusEnabled}
          title={
            !focusSupported
              ? "Focus for this browser is not available yet. Use Open instead."
              : focusEnabled
              ? "Brings this group's browser window to the front when the matching tab is open."
              : "Open this group first, then Focus can bring its window forward."
          }
          onClick={() => void act(() => focusSlot(view.slot), "Focus failed")}
        >
          Focus
        </button>
        <button
          className="btn btn-warm btn-sm"
          onClick={() => void act(() => setStandby(view.groupId, true), "Standby failed")}
        >
          Standby
        </button>
        <span className="spacer" />
        <button className="btn btn-ghost btn-sm" onClick={onEdit}>
          Edit
        </button>
        {confirmRemove ? (
          <button
            className="btn btn-danger btn-sm"
            title="Click again to remove this source."
            onBlur={() => setConfirmRemove(false)}
            onClick={() => void act(() => removeGroup(view.groupId), "Remove failed")}
          >
            Remove
          </button>
        ) : (
          <button className="btn btn-ghost btn-sm" onClick={() => setConfirmRemove(true)}>
            Remove
          </button>
        )}
      </div>
    </article>
  );
}
