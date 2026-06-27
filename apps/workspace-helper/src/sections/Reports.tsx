import { useEffect, useMemo, useState } from "react";
import { PUBLIC_SOURCE_KIND, PUBLIC_SOURCE_LABEL, publicGroups, publicSlots } from "../publicSources";
import { useHelper } from "../state";
import { classifyMatchLink } from "../linkClassification";
import type {
  AiLocalProfile,
  Group,
  GroupSourceId,
  QueryReportMatchesInput,
  ReportAiFilter,
  ReportMatchesResult,
  ReportMatchRow,
  SlotView,
} from "../types";

type ReportActivityMatch = {
  atMs: number;
  groupName: string;
  sourceKind: GroupSourceId;
  keyword: string;
};

type ChartBucket = {
  key: string;
  label: string;
  shortLabel: string;
  count: number;
};

type CountRow = {
  name: string;
  count: number;
};

type ReportRow = {
  day: string;
  platform: GroupSourceId;
  group: string;
  keyword: string;
  count: number;
};

type NoticeSetter = (text: string | null) => void;

type SaveReportExportResult = {
  path: string;
};

type ReportsView = "overview" | "saved";

type SavedFilterOption = {
  id: ReportAiFilter;
  label: string;
  count: (summary: ReportMatchesResult["summary"]) => number;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_DAYS = 7;
const MAX_REPORT_WEEKS = 16;
const MIN_REPORT_DAYS = 1;
const MAX_REPORT_DAYS = MAX_REPORT_WEEKS * WEEK_DAYS;
const REPORT_ROW_SEP = "\u001f";
const REPORT_RANGE_PRESETS = [
  { days: 1, label: "1d" },
  { days: 7, label: "1w" },
  { days: 14, label: "2w" },
  { days: 28, label: "4w" },
  { days: 56, label: "8w" },
  { days: 112, label: "16w" },
] as const;
const REPORT_OVERVIEW_LIMIT = 500;
const SAVED_HISTORY_LIMIT = 100;
const SAVED_TEXT_PREVIEW_CHARS = 360;

const SAVED_AI_FILTERS: SavedFilterOption[] = [
  { id: "all", label: "All", count: (summary) => summary.all },
  { id: "reviewed", label: "Reviewed", count: (summary) => summary.reviewed },
  { id: "strong", label: "Strong", count: (summary) => summary.strong },
  { id: "maybe", label: "Maybe", count: (summary) => summary.maybe },
  { id: "strongMaybe", label: "Strong + maybe", count: (summary) => summary.strong + summary.maybe },
  { id: "weak", label: "Weak", count: (summary) => summary.weak },
  { id: "reject", label: "Reject", count: (summary) => summary.reject },
  { id: "unreviewed", label: "Unreviewed", count: (summary) => summary.unreviewed },
  { id: "failed", label: "Failed", count: (summary) => summary.failed },
];

const SOURCE_LABELS: Record<GroupSourceId, string> = {
  telegram: "Telegram",
};

const EMPTY_SAVED_HISTORY: ReportMatchesResult = {
  summary: {
    all: 0,
    reviewed: 0,
    strong: 0,
    maybe: 0,
    weak: 0,
    reject: 0,
    unreviewed: 0,
    failed: 0,
  },
  rows: [],
  hasMore: false,
};

export default function Reports() {
  const { config, runtime, isTauri, openExternal, queryReportMatches, deleteReportMatches, setNotice } = useHelper();
  const [view, setView] = useState<ReportsView>("overview");
  const [selectedDays, setSelectedDays] = useState(MIN_REPORT_DAYS);
  const [savedAiFilter, setSavedAiFilter] = useState<ReportAiFilter>("all");
  const [savedProfileId, setSavedProfileId] = useState("");
  const [savedGroupId, setSavedGroupId] = useState("");
  const [savedKeywordDraft, setSavedKeywordDraft] = useState("");
  const [savedKeyword, setSavedKeyword] = useState("");
  const [savedHistory, setSavedHistory] = useState<ReportMatchesResult>(EMPTY_SAVED_HISTORY);
  const [overviewHistory, setOverviewHistory] = useState<ReportMatchesResult>(EMPTY_SAVED_HISTORY);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [savedLoading, setSavedLoading] = useState(false);
  const [savedLoadingMore, setSavedLoadingMore] = useState(false);
  const [savedError, setSavedError] = useState<string | null>(null);
  const [expandedSavedRows, setExpandedSavedRows] = useState<Set<string>>(() => new Set());
  const [selectedSavedRows, setSelectedSavedRows] = useState<Set<string>>(() => new Set());
  const [savedDeleting, setSavedDeleting] = useState(false);
  const [confirmingSavedDelete, setConfirmingSavedDelete] = useState(false);
  const reportRefreshKey = useMemo(() => buildReportRefreshKey(publicSlots(runtime?.slots ?? [])), [runtime?.slots]);
  const report = useMemo(() => buildReport(overviewHistory, selectedDays), [overviewHistory, selectedDays]);

  const activeProfiles = useMemo(
    () => (config?.aiLocalProfiles ?? []).filter((profile) => !profile.archivedAt),
    [config?.aiLocalProfiles],
  );
  const savedQuery = useMemo<QueryReportMatchesInput>(() => {
    const nowMs = Date.now();
    const days = clampReportDays(selectedDays);
    return {
      aiFilter: savedAiFilter,
      profileId: savedProfileId || null,
      sourceKind: PUBLIC_SOURCE_KIND,
      groupId: savedGroupId || null,
      keyword: savedKeyword.trim() || null,
      fromMs: startOfDay(nowMs - (days - 1) * DAY_MS),
      toMs: nowMs,
      limit: SAVED_HISTORY_LIMIT,
      offset: 0,
    };
  }, [reportRefreshKey, savedAiFilter, savedGroupId, savedKeyword, savedProfileId, selectedDays]);
  const savedQueryKey = JSON.stringify(savedQuery);
  const overviewQuery = useMemo<QueryReportMatchesInput>(() => {
    const nowMs = Date.now();
    const days = clampReportDays(selectedDays);
    return {
      aiFilter: "all",
      profileId: null,
      sourceKind: PUBLIC_SOURCE_KIND,
      groupId: null,
      keyword: null,
      fromMs: startOfDay(nowMs - (days - 1) * DAY_MS),
      toMs: nowMs,
      limit: REPORT_OVERVIEW_LIMIT,
      offset: 0,
    };
  }, [reportRefreshKey, selectedDays]);
  const overviewQueryKey = JSON.stringify(overviewQuery);

  useEffect(() => {
    const timer = window.setTimeout(() => setSavedKeyword(savedKeywordDraft), 300);
    return () => window.clearTimeout(timer);
  }, [savedKeywordDraft]);

  useEffect(() => {
    let alive = true;
    setOverviewError(null);
    queryReportMatches(overviewQuery)
      .then((next) => {
        if (!alive) return;
        setOverviewHistory(next);
      })
      .catch((error) => {
        if (!alive) return;
        console.warn("Overview report query failed", error);
        setOverviewError("Report overview could not load from saved history.");
        setOverviewHistory(EMPTY_SAVED_HISTORY);
      });
    return () => {
      alive = false;
    };
    // queryReportMatches is intentionally omitted because the provider object is rebuilt on refresh.
  }, [overviewQueryKey, reportRefreshKey]);

  useEffect(() => {
    if (view !== "saved") return;
    let alive = true;
    setSavedLoading(true);
    setSavedError(null);
    setExpandedSavedRows(new Set());
    setSelectedSavedRows(new Set());
    setConfirmingSavedDelete(false);
    queryReportMatches(savedQuery)
      .then((next) => {
        if (!alive) return;
        setSavedHistory(next);
      })
      .catch((error) => {
        if (!alive) return;
        console.warn("Saved history report query failed", error);
        setSavedError("Saved history could not load. Local storage may need an update.");
        setSavedHistory(EMPTY_SAVED_HISTORY);
      })
      .finally(() => {
        if (alive) setSavedLoading(false);
      });
    return () => {
      alive = false;
    };
    // queryReportMatches is intentionally omitted because the provider object is rebuilt on refresh.
  }, [reportRefreshKey, savedQueryKey, view]);

  if (!runtime || !config) return null;

  const maxDay = Math.max(1, ...report.chartBuckets.map((bucket) => bucket.count));
  const maxGroup = Math.max(1, report.topGroups[0]?.count ?? 1);
  const busiest = report.busiestBucket;
  const savedGroups = publicGroups(config.groups);

  const loadMoreSavedHistory = async () => {
    setSavedLoadingMore(true);
    setSavedError(null);
    try {
      const next = await queryReportMatches({
        ...savedQuery,
        offset: savedHistory.rows.length,
      });
      setSavedHistory((current) => ({
        summary: next.summary,
        rows: [...current.rows, ...next.rows],
        hasMore: next.hasMore,
      }));
    } catch (error) {
      console.warn("Saved history report query failed", error);
      setSavedError("Saved history could not load more rows.");
    } finally {
      setSavedLoadingMore(false);
    }
  };

  const openSavedMatch = async (row: ReportMatchRow) => {
    if (!row.link) return;
    try {
      await openExternal(row.link);
    } catch (error) {
      setNotice(`Could not open link: ${errorMessage(error)}`);
    }
  };

  const toggleSavedRowSelection = (id: string, selected: boolean) => {
    setSelectedSavedRows((current) => {
      const next = new Set(current);
      if (selected) next.add(id);
      else next.delete(id);
      if (!next.size) setConfirmingSavedDelete(false);
      return next;
    });
  };

  const setVisibleSavedRowsSelected = (selected: boolean) => {
    const visibleIds = savedHistory.rows.map((row) => row.sourceItemId);
    setSelectedSavedRows((current) => {
      const next = new Set(current);
      visibleIds.forEach((id) => {
        if (selected) next.add(id);
        else next.delete(id);
      });
      if (!next.size) setConfirmingSavedDelete(false);
      return next;
    });
  };

  const requestDeleteSelectedSavedMatches = () => {
    if (!selectedSavedRows.size || savedDeleting) return;
    setSavedError(null);
    setConfirmingSavedDelete(true);
  };

  const deleteSelectedSavedMatches = async () => {
    const sourceItemIds = Array.from(selectedSavedRows);
    if (!sourceItemIds.length || savedDeleting) return;
    setSavedDeleting(true);
    setSavedError(null);
    try {
      const result = await deleteReportMatches({ sourceItemIds });
      if (result.deletedCount < 1) {
        throw new Error("No selected matches were deleted. Refresh Reports and try again.");
      }
      const [nextSavedHistory, nextOverviewHistory] = await Promise.all([
        queryReportMatches(savedQuery),
        queryReportMatches(overviewQuery),
      ]);
      setSavedHistory(nextSavedHistory);
      setOverviewHistory(nextOverviewHistory);
      setOverviewError(null);
      setSelectedSavedRows(new Set());
      setConfirmingSavedDelete(false);
      setExpandedSavedRows((current) => {
        const next = new Set(current);
        sourceItemIds.forEach((id) => next.delete(id));
        return next;
      });
      setNotice(`Deleted ${result.deletedCount} saved match${result.deletedCount === 1 ? "" : "es"}.`);
    } catch (error) {
      console.warn("Saved history delete failed", error);
      const message = `Saved matches could not be deleted: ${errorMessage(error)}`;
      setSavedError(message);
      setNotice(message);
    } finally {
      setSavedDeleting(false);
    }
  };

  return (
    <>
      <div className="section-head reports-head">
        <div>
          <div className="eyebrow">
            <span className="brand-dot" /> Telegram report
          </div>
          <h1>Reports</h1>
          <p className="sub">
            Daily Telegram candidates from local saved history. Reports show unique useful candidates, not raw observations.
          </p>
        </div>
      </div>

      <p className="report-period">
        {report.fromLabel} – {report.toLabel} · {report.total} Telegram candidate{report.total === 1 ? "" : "s"} in {report.rangeLabel.toLowerCase()}
      </p>

      <div className="report-view-tabs" role="tablist" aria-label="Report views">
        <button className={view === "overview" ? "is-selected" : ""} onClick={() => setView("overview")} role="tab" type="button">
          Overview
        </button>
        <button className={view === "saved" ? "is-selected" : ""} onClick={() => setView("saved")} role="tab" type="button">
          Saved candidates
        </button>
      </div>

      <section className="card report-range-card" aria-label="Report range">
        <div className="report-range-head">
          <div>
            <h3>Report range</h3>
            <strong>{report.rangeLabel}</strong>
          </div>
          <span>{report.fromLabel} – {report.toLabel}</span>
        </div>
        <div className="report-range-presets" role="group" aria-label="Report range presets">
          {REPORT_RANGE_PRESETS.map((preset) => (
            <button
              className={preset.days === selectedDays ? "is-selected" : ""}
              key={preset.days}
              type="button"
              onClick={() => setSelectedDays(preset.days)}
            >
              {preset.label}
            </button>
          ))}
        </div>
        <div className="report-range-slider">
          <span>1d</span>
          <input
            aria-label="Report range in days"
            max={MAX_REPORT_DAYS}
            min={MIN_REPORT_DAYS}
            onChange={(event) => setSelectedDays(clampReportDays(Number(event.currentTarget.value)))}
            step={1}
            type="range"
            value={selectedDays}
          />
          <span>16w</span>
        </div>
      </section>

      {view === "overview" ? (
        <>
          {overviewError && <div className="saved-history-error" role="alert">{overviewError}</div>}
          <div className="report-proof-tiles">
            <ProofTile value={String(report.total)} label="matches in report" tone="green" />
            <ProofTile value={String(report.groupCount)} label="active groups" tone="warm" />
            <ProofTile value={String(report.keywordCount)} label="keywords fired" tone="cream" />
            <ProofTile
              value={busiest ? busiest.shortLabel : "—"}
              label={busiest ? `busiest ${report.bucketMode} (${busiest.count})` : `busiest ${report.bucketMode}`}
              tone="gold"
            />
          </div>

          <section className="card report-panel weekly-report-card">
            <h3>{report.chartTitle}</h3>
            <div className="weekly-chart">
              {report.chartBuckets.map((bucket) => (
                <div className="weekly-col" key={bucket.key} title={`${bucket.label}: ${bucket.count}`}>
                  <span className="weekly-val">{bucket.count || ""}</span>
                  <i
                    className={bucket.key === busiest?.key && bucket.count > 0 ? "hot" : ""}
                    style={{ height: `${Math.max(3, Math.round((bucket.count / maxDay) * 112))}px` }}
                  />
                  <span className="weekly-lab">{bucket.shortLabel}</span>
                </div>
              ))}
            </div>
          </section>

          <section className="report-two-col">
            <div className="card report-panel">
              <h3>Top groups</h3>
              {report.topGroups.length ? (
                <ul className="top-group-list">
                  {report.topGroups.slice(0, 8).map((group) => (
                    <li key={group.name}>
                      <span className="g-name" title={group.name}>{group.name}</span>
                      <span className="g-bar">
                        <i style={{ width: `${Math.max(3, Math.round((group.count / maxGroup) * 100))}%` }} />
                      </span>
                      <b>{group.count}</b>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyReport title="No group activity yet" body="Groups will appear here after matches are reported." />
              )}
            </div>

            <div className="card report-panel">
              <h3>Top keywords</h3>
              {report.topKeywords.length ? (
                <div className="report-chip-row">
                  {report.topKeywords.slice(0, 12).map((keyword) => (
                    <span className="report-chip" key={keyword.name}>
                      {keyword.name} <b>{keyword.count}</b>
                    </span>
                  ))}
                </div>
              ) : (
                <EmptyReport title="No keywords fired yet" body="Keyword performance starts once matches arrive." />
              )}
            </div>
          </section>

          <section className="card report-panel source-report-card">
            <h3>Telegram activity</h3>
            {report.sources.length ? (
              <div className="report-chip-row">
                {report.sources.map((source) => (
                  <span className={`report-chip source-${source.kind}`} key={source.kind}>
                    {SOURCE_LABELS[source.kind]} <b>{source.count}</b>
                  </span>
                ))}
              </div>
            ) : (
              <EmptyReport title="No Telegram activity yet" body="Telegram totals will appear here after matches." />
            )}
          </section>

          <section className="card report-panel report-download-card">
            <h3>Take it with you</h3>
            {/* TODO: Let PDF/export reuse SQL saved-history filters after report builder options settle. */}
            <div className="report-downloads">
              <button type="button" className="btn btn-signal" onClick={() => void downloadReportCsv(report, isTauri, setNotice)}>
                Download CSV
              </button>
              <button type="button" className="btn btn-warm" onClick={() => void downloadReportPdf(report, isTauri, setNotice)}>
                Download PDF
              </button>
            </div>
          </section>
        </>
      ) : (
        <SavedMatchesView
          aiFilter={savedAiFilter}
          error={savedError}
          expandedRows={expandedSavedRows}
          groups={savedGroups}
          history={savedHistory}
          keyword={savedKeywordDraft}
          loading={savedLoading}
          loadingMore={savedLoadingMore}
          deleting={savedDeleting}
          confirmingDelete={confirmingSavedDelete}
          onAiFilter={setSavedAiFilter}
          onCancelDelete={() => setConfirmingSavedDelete(false)}
          onConfirmDelete={() => void deleteSelectedSavedMatches()}
          onDeleteSelected={requestDeleteSelectedSavedMatches}
          onGroup={setSavedGroupId}
          onKeyword={setSavedKeywordDraft}
          onLoadMore={() => void loadMoreSavedHistory()}
          onOpen={(row) => void openSavedMatch(row)}
          onProfile={setSavedProfileId}
          onSelectRow={toggleSavedRowSelection}
          onSelectVisible={setVisibleSavedRowsSelected}
          onToggleRow={(id) => {
            setExpandedSavedRows((current) => {
              const next = new Set(current);
              if (next.has(id)) next.delete(id);
              else next.add(id);
              return next;
            });
          }}
          profiles={activeProfiles}
          selectedGroupId={savedGroupId}
          selectedProfileId={savedProfileId}
          selectedRowIds={selectedSavedRows}
        />
      )}
    </>
  );
}

function ProofTile({
  value,
  label,
  tone,
}: {
  value: string;
  label: string;
  tone: "green" | "warm" | "cream" | "gold";
}) {
  return (
    <div className={`card proof-tile proof-${tone}`}>
      <b>{value}</b>
      <span>{label}</span>
    </div>
  );
}

function EmptyReport({ title, body }: { title: string; body: string }) {
  return (
    <div className="empty-report">
      <strong>{title}</strong>
      <span>{body}</span>
    </div>
  );
}

function SavedMatchesView({
  aiFilter,
  error,
  expandedRows,
  groups,
  history,
  keyword,
  loading,
  loadingMore,
  deleting,
  confirmingDelete,
  onAiFilter,
  onCancelDelete,
  onConfirmDelete,
  onDeleteSelected,
  onGroup,
  onKeyword,
  onLoadMore,
  onOpen,
  onProfile,
  onSelectRow,
  onSelectVisible,
  onToggleRow,
  profiles,
  selectedGroupId,
  selectedProfileId,
  selectedRowIds,
}: {
  aiFilter: ReportAiFilter;
  error: string | null;
  expandedRows: Set<string>;
  groups: Group[];
  history: ReportMatchesResult;
  keyword: string;
  loading: boolean;
  loadingMore: boolean;
  deleting: boolean;
  confirmingDelete: boolean;
  onAiFilter: (value: ReportAiFilter) => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
  onDeleteSelected: () => void;
  onGroup: (value: string) => void;
  onKeyword: (value: string) => void;
  onLoadMore: () => void;
  onOpen: (row: ReportMatchRow) => void;
  onProfile: (value: string) => void;
  onSelectRow: (id: string, selected: boolean) => void;
  onSelectVisible: (selected: boolean) => void;
  onToggleRow: (id: string) => void;
  profiles: AiLocalProfile[];
  selectedGroupId: string;
  selectedProfileId: string;
  selectedRowIds: Set<string>;
}) {
  const visibleIds = history.rows.map((row) => row.sourceItemId);
  const selectedVisibleCount = visibleIds.filter((id) => selectedRowIds.has(id)).length;
  const allVisibleSelected = visibleIds.length > 0 && selectedVisibleCount === visibleIds.length;
  const selectedCount = selectedRowIds.size;

  return (
    <>
      <div className="report-proof-tiles">
        <ProofTile value={String(history.summary.all)} label="saved matches" tone="green" />
        <ProofTile value={String(history.summary.reviewed)} label="AI reviewed" tone="warm" />
        <ProofTile value={String(history.summary.strong + history.summary.maybe)} label="strong + maybe" tone="cream" />
        <ProofTile value={String(history.summary.unreviewed)} label="unreviewed" tone="gold" />
      </div>

      <section className="card report-panel saved-history-card">
        <div className="saved-history-head">
          <div>
            <h3>Saved Telegram candidates</h3>
            <span>{loading ? "Loading…" : `${history.rows.length} shown${history.hasMore ? "+" : ""}`}</span>
          </div>
          <div className="saved-history-actions">
            {selectedCount > 0 && (
              <span>{selectedCount} selected</span>
            )}
            <button
              className="btn btn-ghost btn-sm"
              disabled={!history.rows.length || deleting}
              onClick={() => onSelectVisible(!allVisibleSelected)}
              type="button"
            >
              {allVisibleSelected ? "Clear visible" : "Select visible"}
            </button>
            <button
              className="btn btn-danger btn-sm"
              disabled={!selectedCount || deleting}
              onClick={onDeleteSelected}
              type="button"
            >
              {deleting ? "Deleting…" : "Delete selected"}
            </button>
          </div>
        </div>

        {confirmingDelete && selectedCount > 0 && (
          <div className="saved-history-delete-confirm" role="alert">
            <span>Delete selected matches from local history? This cannot be undone.</span>
            <button className="btn btn-ghost btn-sm" disabled={deleting} onClick={onCancelDelete} type="button">
              Cancel
            </button>
            <button className="btn btn-danger btn-sm" disabled={deleting} onClick={onConfirmDelete} type="button">
              {deleting ? "Deleting…" : `Delete ${selectedCount}`}
            </button>
          </div>
        )}

        <div className="saved-history-filters" role="group" aria-label="Saved match AI filters">
          {SAVED_AI_FILTERS.map((filter) => (
            <button
              className={filter.id === aiFilter ? "is-selected" : ""}
              key={filter.id}
              onClick={() => onAiFilter(filter.id)}
              type="button"
            >
              {filter.label} <b>{filter.count(history.summary)}</b>
            </button>
          ))}
        </div>

        <div className="saved-history-filter-grid">
          <label>
            <span>Profile</span>
            <select value={selectedProfileId} onChange={(event) => onProfile(event.currentTarget.value)}>
              <option value="">All</option>
              {profiles.map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Source</span>
            <input readOnly value={PUBLIC_SOURCE_LABEL} />
          </label>
          <label>
            <span>Card</span>
            <select value={selectedGroupId} onChange={(event) => onGroup(event.currentTarget.value)}>
              <option value="">All</option>
              {groups.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Keyword</span>
            <input
              onChange={(event) => onKeyword(event.currentTarget.value)}
              placeholder="Exact keyword"
              type="search"
              value={keyword}
            />
          </label>
        </div>

        {error && <div className="saved-history-error" role="alert">{error}</div>}

        {history.rows.length ? (
          <div className="saved-history-list">
            {history.rows.map((row) => (
              <SavedMatchRow
                expanded={expandedRows.has(row.sourceItemId)}
                key={row.sourceItemId}
                onOpen={() => onOpen(row)}
                onSelect={(selected) => onSelectRow(row.sourceItemId, selected)}
                onToggle={() => onToggleRow(row.sourceItemId)}
                row={row}
                selected={selectedRowIds.has(row.sourceItemId)}
              />
            ))}
          </div>
        ) : (
          <EmptyReport
            title={loading ? "Loading saved matches…" : "No saved matches"}
            body={loading ? " " : "Try another filter or wait for local history to collect matches."}
          />
        )}

        {history.hasMore && (
          <button className="btn btn-ghost saved-history-more" disabled={loadingMore} onClick={onLoadMore} type="button">
            {loadingMore ? "Loading…" : "Load more"}
          </button>
        )}
      </section>
    </>
  );
}

function SavedMatchRow({
  expanded,
  onOpen,
  onSelect,
  onToggle,
  row,
  selected,
}: {
  expanded: boolean;
  onOpen: () => void;
  onSelect: (selected: boolean) => void;
  onToggle: () => void;
  row: ReportMatchRow;
  selected: boolean;
}) {
  const text = row.text?.trim() || "";
  const canExpand = text.length > SAVED_TEXT_PREVIEW_CHARS;
  const preview = !canExpand || expanded ? text : `${text.slice(0, SAVED_TEXT_PREVIEW_CHARS).trimEnd()}…`;
  const linkAction = classifyMatchLink(row.sourceKind, row.link);

  return (
    <article className={`saved-match-row${selected ? " is-selected" : ""}`}>
      <label className="saved-match-select">
        <input
          aria-label={`Select saved match ${row.matchedKeyword || row.sourceItemId}`}
          checked={selected}
          onChange={(event) => onSelect(event.currentTarget.checked)}
          type="checkbox"
        />
        <span />
      </label>
      <div className="saved-match-main">
        <div className="saved-match-title">
          <span>{row.matchedKeyword || "match"}</span>
          <time>{formatSavedMatchTime(row.lastSeenMs)}</time>
        </div>
        <p>{preview || "No message text saved."}</p>
        {canExpand && (
          <button className="saved-match-expand" onClick={onToggle} type="button">
            {expanded ? "Show less" : "Show full"}
          </button>
        )}
        <div className="saved-match-meta">
          <span>{sourceLabel(row.sourceKind)}</span>
          <span>{row.groupName || row.groupId}</span>
          {row.seenCount > 1 && <span>{row.seenCount} seen</span>}
        </div>
      </div>
      <aside className="saved-match-review">
        <SavedAiBadge row={row} />
        {row.aiReason && <p>{row.aiReason}</p>}
        <button
          className="btn btn-ghost btn-sm"
          disabled={!linkAction.href}
          title={linkAction.title}
          onClick={onOpen}
          type="button"
        >
          {linkAction.href ? linkAction.label : "No link"}
        </button>
      </aside>
    </article>
  );
}

function SavedAiBadge({ row }: { row: ReportMatchRow }) {
  if (row.aiStatus === "failed") {
    return <span className="saved-ai-badge saved-ai-failed">AI failed</span>;
  }
  if (row.aiStatus === "reviewed") {
    const decision = row.aiDecision || "reviewed";
    const score = typeof row.aiScore === "number" ? row.aiScore : null;
    return (
      <span className={`saved-ai-badge saved-ai-${decision}`}>
        AI {score !== null ? `${score} ` : ""}
        {decision}
      </span>
    );
  }
  return <span className="saved-ai-badge saved-ai-unreviewed">Unreviewed</span>;
}

function sourceLabel(value: string): string {
  return value === "telegram" ? SOURCE_LABELS[value] : value;
}

function formatSavedMatchTime(value: number): string {
  return new Date(value).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function buildReport(history: ReportMatchesResult, daysInput: number) {
  const matches = collectReportMatches(history.rows);
  const selectedDays = clampReportDays(daysInput);
  const selectedWeeks = Math.max(1, Math.ceil(selectedDays / WEEK_DAYS));
  const nowMs = Date.now();
  const days = selectedDays;
  const fromMs = startOfDay(nowMs - (days - 1) * DAY_MS);
  const periodMatches = matches.filter((match) => {
    return match.atMs >= fromMs && match.atMs <= nowMs;
  });
  const bucketMode = days <= 14 ? "day" : "week";
  const chartBuckets = bucketMode === "day"
    ? buildDayBuckets(periodMatches, nowMs, days)
    : buildWeekBuckets(periodMatches, fromMs, nowMs, selectedWeeks);
  const busiestBucket = chartBuckets.reduce<ChartBucket | null>(
    (best, bucket) => (!best || bucket.count > best.count ? bucket : best),
    null,
  );

  return {
    bucketMode,
    busiestBucket: busiestBucket?.count ? busiestBucket : null,
    chartBuckets,
    chartTitle: bucketMode === "day" ? "Matches by day" : "Matches by week",
    fromLabel: longDayLabel(startOfDay(fromMs)),
    toLabel: longDayLabel(nowMs),
    groupCount: countBy(periodMatches, (match) => match.groupName).length,
    keywordCount: countBy(periodMatches, reportKeywordForMatch).length,
    rangeLabel: reportRangeLabel(selectedDays),
    rows: buildReportRows(periodMatches),
    selectedDays,
    sources: countSources(periodMatches),
    topGroups: countBy(periodMatches, (match) => match.groupName),
    topKeywords: countBy(periodMatches, reportKeywordForMatch),
    total: history.summary.all,
  };
}

function buildReportRefreshKey(slots: SlotView[]): string {
  return slots.map((slot) => {
    const metrics = slot.source?.metrics;
    const recent = (slot.source?.recentMatches ?? []).slice(0, 10).map((match) => [
      match.id ?? "",
      match.at ?? "",
      match.aiReviewStatus ?? "",
      match.aiScore ?? "",
      match.aiDecision ?? "",
      match.aiReviewedAtMs ?? "",
    ].join(",")).join(";");
    return [
      slot.groupId,
      metrics?.matchCount ?? "",
      metrics?.lastMatchAt ?? "",
      slot.source?.recentMatches?.length ?? 0,
      recent,
    ].join(":");
  }).join("|");
}

function collectReportMatches(rows: ReportMatchRow[]): ReportActivityMatch[] {
  return rows.flatMap((row) => {
    const sourceKind = reportSourceKind(row.sourceKind);
    if (!sourceKind) return [];
    return [{
      atMs: row.lastSeenMs,
      groupName: row.groupName?.trim() || row.groupId || "(unknown card)",
      keyword: row.matchedKeyword?.trim() || "(no keyword)",
      sourceKind,
    }];
  }).sort((a, b) => b.atMs - a.atMs);
}

function buildDayBuckets(matches: ReportActivityMatch[], nowMs: number, days: number): ChartBucket[] {
  const counts = new Map<string, number>();
  matches.forEach((match) => {
    const key = dayKey(match.atMs);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  });

  return Array.from({ length: days }, (_, index) => {
    const atMs = nowMs - (days - 1 - index) * DAY_MS;
    const key = dayKey(atMs);
    return {
      key,
      label: longDayLabel(atMs),
      shortLabel: weekdayLabel(atMs),
      count: counts.get(key) ?? 0,
    };
  });
}

function buildWeekBuckets(matches: ReportActivityMatch[], fromMs: number, nowMs: number, weeks: number): ChartBucket[] {
  return Array.from({ length: weeks }, (_, index) => {
    const startMs = fromMs + index * WEEK_DAYS * DAY_MS;
    const endMs = Math.min(startMs + WEEK_DAYS * DAY_MS - 1, nowMs);
    const count = matches.reduce((sum, match) => {
      return match.atMs >= startMs && match.atMs <= endMs ? sum + 1 : sum;
    }, 0);
    return {
      key: `${dayKey(startMs)}:${dayKey(endMs)}`,
      label: `${longDayLabel(startMs)} – ${longDayLabel(endMs)}`,
      shortLabel: `W${index + 1}`,
      count,
    };
  });
}

function countBy(matches: ReportActivityMatch[], keyFn: (match: ReportActivityMatch) => string): CountRow[] {
  const counts = new Map<string, number>();
  matches.forEach((match) => {
    const key = keyFn(match).trim();
    if (!key) return;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  });
  return Array.from(counts, ([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
}

function countSources(matches: ReportActivityMatch[]): Array<{ kind: GroupSourceId; count: number }> {
  const counts = new Map<GroupSourceId, number>();
  matches.forEach((match) => counts.set(match.sourceKind, (counts.get(match.sourceKind) ?? 0) + 1));
  return Array.from(counts, ([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count);
}

function buildReportRows(matches: ReportActivityMatch[]): ReportRow[] {
  const rows = new Map<string, ReportRow>();
  matches.forEach((match) => {
    const row: ReportRow = {
      day: dayKey(match.atMs),
      platform: match.sourceKind,
      group: match.groupName,
      keyword: reportKeywordForMatch(match) || "(no keyword)",
      count: 1,
    };
    const key = [row.day, row.platform, row.group, row.keyword].join(REPORT_ROW_SEP);
    const existing = rows.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      rows.set(key, row);
    }
  });

  return Array.from(rows.values()).sort((a, b) => (
    a.day.localeCompare(b.day) ||
    a.platform.localeCompare(b.platform) ||
    a.group.localeCompare(b.group) ||
    a.keyword.localeCompare(b.keyword)
  ));
}

function reportKeywordForMatch(match: ReportActivityMatch): string {
  return match.keyword;
}

function reportSourceKind(sourceKind: string): GroupSourceId | null {
  return sourceKind === "telegram" ? sourceKind : null;
}

function clampReportDays(value: number): number {
  if (!Number.isFinite(value)) return MIN_REPORT_DAYS;
  return Math.min(MAX_REPORT_DAYS, Math.max(MIN_REPORT_DAYS, Math.round(value)));
}

function reportRangeLabel(daysInput: number): string {
  const days = clampReportDays(daysInput);
  if (days === 1) return "Today";
  if (days === WEEK_DAYS) return "Last 7 days";
  if (days % WEEK_DAYS === 0) return `Last ${days / WEEK_DAYS} weeks`;
  return `Last ${days} days`;
}

function reportRangeSlug(daysInput: number): string {
  const days = clampReportDays(daysInput);
  if (days > 1 && days % WEEK_DAYS === 0) return `${days / WEEK_DAYS}w`;
  return `${days}d`;
}

function startOfDay(atMs: number): number {
  const date = new Date(atMs);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function dayKey(atMs: number): string {
  const date = new Date(atMs);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function longDayLabel(atMs: number): string {
  return new Date(atMs).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function weekdayLabel(atMs: number): string {
  return new Date(atMs).toLocaleDateString(undefined, { weekday: "short" });
}

async function downloadReportCsv(report: ReturnType<typeof buildReport>, isTauri: boolean, setNotice: NoticeSetter) {
  const lines = ["date,platform,group,keyword,matches"];
  report.rows.forEach((row) => {
    lines.push([
      row.day,
      row.platform,
      csvField(row.group),
      csvField(row.keyword),
      String(row.count),
    ].join(","));
  });
  const fileName = reportFileName("csv", report);
  try {
    await saveReportFile(
      fileName,
      new TextEncoder().encode(`\ufeff${lines.join("\r\n")}\r\n`),
      "text/csv;charset=utf-8",
      isTauri,
      setNotice,
    );
  } catch (error) {
    setNotice(`CSV export failed: ${errorMessage(error)}`);
  }
}

async function downloadReportPdf(report: ReturnType<typeof buildReport>, isTauri: boolean, setNotice: NoticeSetter) {
  const fileName = reportFileName("pdf", report);
  try {
    await document.fonts?.ready;
    await saveReportFile(fileName, buildReportPdf(report), "application/pdf", isTauri, setNotice);
  } catch (error) {
    setNotice(`PDF export failed: ${errorMessage(error)}`);
  }
}

function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function reportFileName(ext: "csv" | "pdf", report: ReturnType<typeof buildReport>): string {
  return `grpsignal-${reportRangeSlug(report.selectedDays)}-report-${dayKey(Date.now())}.${ext}`;
}

async function saveReportFile(
  fileName: string,
  bytes: Uint8Array,
  mimeType: string,
  isTauri: boolean,
  setNotice: NoticeSetter,
) {
  if (isTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    const result = await invoke<SaveReportExportResult>("save_report_export", {
      input: { fileName, bytes: Array.from(bytes) },
    });
    setNotice(`Saved export: ${result.path}`);
    return;
  }
  downloadBlob(new Blob([bytes], { type: mimeType }), fileName);
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function buildReportPdf(report: ReturnType<typeof buildReport>): Uint8Array {
  const pageWidth = 595;
  const pageHeight = 842;
  const scale = 2;
  const canvas = document.createElement("canvas");
  canvas.width = pageWidth * scale;
  canvas.height = pageHeight * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not create PDF canvas");

  ctx.scale(scale, scale);
  ctx.fillStyle = "#f8faf6";
  ctx.fillRect(0, 0, pageWidth, pageHeight);
  ctx.textBaseline = "top";

  drawPdfHeader(ctx, report);
  drawPdfTiles(ctx, report);
  drawPdfDayChart(ctx, report);
  drawPdfGroups(ctx, report);
  drawPdfKeywords(ctx, report);
  drawPdfSources(ctx, report);
  drawPdfFooter(ctx);

  const jpegBytes = dataUrlBytes(canvas.toDataURL("image/jpeg", 0.92));
  return buildImagePdf(jpegBytes, canvas.width, canvas.height, pageWidth, pageHeight);
}

function drawPdfHeader(ctx: CanvasRenderingContext2D, report: ReturnType<typeof buildReport>) {
  ctx.fillStyle = "#56b071";
  ctx.beginPath();
  ctx.arc(54, 55, 7, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#17211a";
  ctx.font = "700 21px Hanken Grotesk, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif";
  ctx.fillText("grpsignal · Activity report", 70, 43);

  ctx.fillStyle = "#6e7a6c";
  ctx.font = "13px Hanken Grotesk, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif";
  ctx.fillText(`${report.fromLabel} – ${report.toLabel} · ${report.rangeLabel.toLowerCase()}: ${report.total} matches`, 50, 78);

  ctx.fillStyle = "#56b071";
  ctx.fillRect(50, 106, 58, 3);
  ctx.fillStyle = "#d2b48c";
  ctx.fillRect(112, 106, 24, 3);
}

function drawPdfTiles(ctx: CanvasRenderingContext2D, report: ReturnType<typeof buildReport>) {
  const busiest = report.busiestBucket;
  const tiles = [
    { value: String(report.total), label: "matches in report", color: "#2f8b54" },
    { value: String(report.groupCount), label: "active groups", color: "#9a7a4f" },
    { value: String(report.keywordCount), label: "keywords fired", color: "#a47732" },
    { value: busiest ? busiest.shortLabel : "—", label: busiest ? `busiest ${report.bucketMode} (${busiest.count})` : `busiest ${report.bucketMode}`, color: "#987923" },
  ];
  const x0 = 50;
  const y = 130;
  const gap = 10;
  const w = (495 - gap * 3) / 4;

  tiles.forEach((tile, index) => {
    const x = x0 + index * (w + gap);
    drawRoundRect(ctx, x, y, w, 72, 10, "#ffffff", "#dfe7dc");
    ctx.fillStyle = tile.color;
    ctx.font = "700 24px Hanken Grotesk, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif";
    drawEllipsizedText(ctx, tile.value, x + 14, y + 13, w - 28);
    ctx.fillStyle = "#6e7a6c";
    ctx.font = "12px Hanken Grotesk, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif";
    drawEllipsizedText(ctx, tile.label, x + 14, y + 48, w - 28);
  });
}

function drawPdfDayChart(ctx: CanvasRenderingContext2D, report: ReturnType<typeof buildReport>) {
  drawPdfSection(ctx, report.chartTitle, 50, 226, 495, 150);
  const maxDay = Math.max(1, ...report.chartBuckets.map((bucket) => bucket.count));
  const chartX = 78;
  const chartY = 262;
  const chartH = 76;
  const gap = report.chartBuckets.length > 8 ? 5 : 12;
  const colW = (440 - gap * (report.chartBuckets.length - 1)) / report.chartBuckets.length;
  const labelSize = report.chartBuckets.length > 8 ? 9 : 11;

  report.chartBuckets.forEach((bucket, index) => {
    const x = chartX + index * (colW + gap);
    const h = Math.max(3, Math.round((bucket.count / maxDay) * chartH));
    ctx.fillStyle = "#526051";
    ctx.font = `${labelSize}px JetBrains Mono, SF Mono, ui-monospace, monospace`;
    if (bucket.count) ctx.fillText(String(bucket.count), x + colW / 2 - ctx.measureText(String(bucket.count)).width / 2, chartY - 20);
    drawRoundRect(ctx, x, chartY + chartH - h, colW, h, 4, bucket.key === report.busiestBucket?.key ? "#d2b48c" : "#56b071");
    ctx.fillStyle = "#6e7a6c";
    ctx.fillText(bucket.shortLabel, x + colW / 2 - ctx.measureText(bucket.shortLabel).width / 2, chartY + chartH + 12);
  });
}

function drawPdfGroups(ctx: CanvasRenderingContext2D, report: ReturnType<typeof buildReport>) {
  drawPdfSection(ctx, "Top groups", 50, 400, 495, 130);
  const rows = report.topGroups.slice(0, 6);
  const maxGroup = Math.max(1, rows[0]?.count ?? 1);
  if (!rows.length) {
    drawEmptyPdfText(ctx, "No matches in this report yet.", 72, 444);
    return;
  }

  rows.forEach((row, index) => {
    const y = 438 + index * 15;
    ctx.fillStyle = "#17211a";
    ctx.font = "11.5px Hanken Grotesk, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif";
    drawEllipsizedText(ctx, row.name, 72, y, 210);
    drawRoundRect(ctx, 310, y + 4, 160, 7, 4, "#e4ebe1");
    drawRoundRect(ctx, 310, y + 4, Math.max(3, Math.round((row.count / maxGroup) * 160)), 7, 4, "#d2b48c");
    ctx.fillStyle = "#17211a";
    ctx.font = "700 11.5px Hanken Grotesk, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif";
    drawRightText(ctx, String(row.count), 515, y);
  });
}

function drawPdfKeywords(ctx: CanvasRenderingContext2D, report: ReturnType<typeof buildReport>) {
  drawPdfSection(ctx, "Top keywords", 50, 554, 495, 92);
  if (!report.topKeywords.length) {
    drawEmptyPdfText(ctx, "No keywords fired in this report.", 72, 598);
    return;
  }

  let x = 72;
  let y = 594;
  ctx.font = "11px Hanken Grotesk, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif";
  report.topKeywords.slice(0, 10).forEach((keyword) => {
    const label = `${keyword.name}  ${keyword.count}`;
    const w = Math.min(190, Math.ceil(ctx.measureText(label).width) + 22);
    if (x + w > 520) {
      x = 72;
      y += 28;
    }
    drawRoundRect(ctx, x, y, w, 22, 11, "#fff5df", "#dfcda8");
    ctx.fillStyle = "#17211a";
    drawEllipsizedText(ctx, label, x + 11, y + 5, w - 22);
    x += w + 8;
  });
}

function drawPdfSources(ctx: CanvasRenderingContext2D, report: ReturnType<typeof buildReport>) {
  drawPdfSection(ctx, "Sources", 50, 670, 495, 64);
  if (!report.sources.length) {
    drawEmptyPdfText(ctx, "—", 72, 710);
    return;
  }

  let x = 72;
  ctx.font = "12px Hanken Grotesk, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif";
  report.sources.forEach((source) => {
    const label = `${SOURCE_LABELS[source.kind]}: ${source.count}`;
    ctx.fillStyle = "#56b071";
    ctx.beginPath();
    ctx.arc(x + 4, 710, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#17211a";
    ctx.fillText(label, x + 14, 704);
    x += 24 + ctx.measureText(label).width;
  });
}

function drawPdfFooter(ctx: CanvasRenderingContext2D) {
  ctx.strokeStyle = "#dfe7dc";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(50, 770);
  ctx.lineTo(545, 770);
  ctx.stroke();
  ctx.fillStyle = "#6e7a6c";
  ctx.font = "10.5px Hanken Grotesk, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif";
  ctx.fillText("Generated locally from report counts (group, keyword, time). Full message text is not included.", 50, 790);
}

function drawPdfSection(
  ctx: CanvasRenderingContext2D,
  title: string,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  drawRoundRect(ctx, x, y, w, h, 12, "#ffffff", "#dfe7dc");
  ctx.fillStyle = "#6e7a6c";
  ctx.font = "700 11px Hanken Grotesk, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif";
  ctx.fillText(title.toUpperCase(), x + 22, y + 20);
}

function drawEmptyPdfText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number) {
  ctx.fillStyle = "#6e7a6c";
  ctx.font = "12px Hanken Grotesk, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif";
  ctx.fillText(text, x, y);
}

function drawRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill: string,
  stroke?: string,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

function drawEllipsizedText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, maxWidth: number) {
  ctx.fillText(ellipsizeText(ctx, text, maxWidth), x, y);
}

function drawRightText(ctx: CanvasRenderingContext2D, text: string, rightX: number, y: number) {
  ctx.fillText(text, rightX - ctx.measureText(text).width, y);
}

function ellipsizeText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let next = text;
  while (next.length > 1 && ctx.measureText(`${next}…`).width > maxWidth) {
    next = next.slice(0, -1);
  }
  return `${next}…`;
}

function dataUrlBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(",")[1] ?? "";
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function buildImagePdf(
  jpegBytes: Uint8Array,
  imageWidth: number,
  imageHeight: number,
  pageWidth: number,
  pageHeight: number,
): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;

  const push = (chunk: string | Uint8Array) => {
    const bytes = typeof chunk === "string" ? encoder.encode(chunk) : chunk;
    chunks.push(bytes);
    length += bytes.length;
  };
  const object = (id: number, body: () => void) => {
    offsets[id] = length;
    push(`${id} 0 obj\n`);
    body();
    push("\nendobj\n");
  };

  push("%PDF-1.4\n%\u00ff\u00ff\u00ff\u00ff\n");
  object(1, () => push("<< /Type /Catalog /Pages 2 0 R >>"));
  object(2, () => push("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"));
  object(3, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`));
  object(4, () => {
    push(`<< /Type /XObject /Subtype /Image /Width ${imageWidth} /Height ${imageHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`);
    push(jpegBytes);
    push("\nendstream");
  });
  const content = `q\n${pageWidth} 0 0 ${pageHeight} 0 0 cm\n/Im0 Do\nQ`;
  object(5, () => push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`));

  const xrefStart = length;
  push(`xref\n0 6\n0000000000 65535 f \n`);
  for (let id = 1; id <= 5; id += 1) {
    push(`${String(offsets[id]).padStart(10, "0")} 00000 n \n`);
  }
  push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`);

  const out = new Uint8Array(length);
  let offset = 0;
  chunks.forEach((chunk) => {
    out.set(chunk, offset);
    offset += chunk.length;
  });
  return out;
}
