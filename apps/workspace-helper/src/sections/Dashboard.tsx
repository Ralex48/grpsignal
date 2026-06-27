import { useEffect, useState } from "react";
import { publicGroups, publicSlots } from "../publicSources";
import { useHelper } from "../state";
import { formatBytes, timeAgo, type Config, type RuntimeSnapshot, type SlotView, type SystemLoadSnapshot } from "../types";

export default function Dashboard({ goWorkspace }: { goWorkspace: () => void }) {
  const { runtime, config, getSystemLoad, openWorkspace, restartApiServer, setNotice } = useHelper();
  const [systemLoad, setSystemLoad] = useState<SystemLoadSnapshot | null>(null);

  useEffect(() => {
    let disposed = false;
    async function refreshSystemLoad() {
      try {
        const snapshot = await getSystemLoad();
        if (!disposed) setSystemLoad(snapshot);
      } catch {
        // Keep the last good value during warmup or a transient sampler miss.
      }
    }
    void refreshSystemLoad();
    const poll = window.setInterval(() => void refreshSystemLoad(), 5_000);
    return () => {
      disposed = true;
      window.clearInterval(poll);
    };
  }, [getSystemLoad]);

  if (!runtime || !config) return null;

  const dashboard = dashboardMetrics(runtime, config);

  async function openAll() {
    try {
      const report = await openWorkspace();
      const focusedCount = report.focusedExisting.length;
      const focused = focusedCount
        ? ` Focused ${focusedCount} already-open window${focusedCount === 1 ? "" : "s"}.`
        : "";
      setNotice(
        report.launched.length
          ? `Opened ${report.launched.length} window${report.launched.length === 1 ? "" : "s"}.${focused}`
          : focused.trim()
            ? focused.trim()
          : "Nothing to open — add groups or activate standby slots.",
      );
    } catch (e) {
      setNotice(`Open workspace failed: ${String(e)}`);
    }
  }

  return (
    <>
      <div className="section-head">
        <div>
          <div className="eyebrow">
            <span className="brand-dot" /> overview
          </div>
          <h1>Dashboard</h1>
          <p className="sub">
            Open Telegram Web, choose the groups you want to watch, tell grpsignal what you want,
            and save useful matches locally. Each Telegram group runs in its own browser window so
            monitoring stays isolated and easy to control.
          </p>
        </div>
        <div className="head-actions">
          <button className="btn btn-signal" onClick={() => void openAll()}>
            Open workspace
          </button>
          <button className="btn btn-ghost" onClick={goWorkspace}>
            Manage groups
          </button>
        </div>
      </div>

      <div className="grid grid-4">
        <StatTile
          tone={dashboard.monitorTone}
          value={`${dashboard.active}/${dashboard.liveSources}`}
          label="Monitoring now"
          meta={dashboard.monitorMeta}
        />
        <StatTile
          tone={dashboard.matchCount > 0 ? "green" : "warm"}
          value={dashboard.matchCount}
          label="Matches captured"
          meta={dashboard.matchMeta}
        />
        <LastMatchTile match={dashboard.latestMatch} now={runtime.generatedAt} />
        <StatTile
          value={dashboard.configuredGroups}
          label="Telegram groups configured"
          meta={dashboard.coverageMeta}
        />
      </div>

      <div className="dashboard-health">
        <div className="card local-api-card">
          <div className="local-api-main">
            <h3>Local API</h3>
            {runtime.apiServer.running ? (
              <p className="hint">
                Telegram extensions report monitoring status here. Pairing details live in Settings.
              </p>
            ) : (
              <p className="hint">
                Offline{runtime.apiServer.error ? ` — ${runtime.apiServer.error}` : ""}.
              </p>
            )}
          </div>
          <div className="local-api-status">
            <span
              className={runtime.apiServer.running ? "api-state is-running" : "api-state is-offline"}
            >
              {runtime.apiServer.running ? "Listening" : "Offline"}
            </span>
            {runtime.apiServer.running ? (
              <code>127.0.0.1:{runtime.apiServer.port}</code>
            ) : (
              <button
                className="btn btn-ghost btn-sm"
                onClick={() => void restartApiServer()}
              >
                Retry
              </button>
            )}
          </div>
        </div>
        <SystemHealthCard load={systemLoad} />
      </div>

      {runtime.untracked.filter((item) => item.source === "telegram").length > 0 && (
        <div className="card" style={{ marginTop: 16 }}>
          <h3>Untracked monitoring</h3>
          <p className="hint">
            The Telegram extension reported groups that aren&apos;t in your workspace yet:
          </p>
          <ul style={{ margin: "10px 0 0", paddingLeft: 18 }}>
            {runtime.untracked.filter((item) => item.source === "telegram").slice(-5).map((u, i) => (
              <li key={i} style={{ fontSize: "0.86rem", color: "var(--muted)" }}>
                <code>{u.groupName || u.groupUrl}</code> · {timeAgo(u.atMs)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

type StatTone = "green" | "warm" | "amber";

function StatTile({
  value,
  label,
  meta,
  tone,
}: {
  value: number | string;
  label: string;
  meta: string;
  tone?: StatTone;
}) {
  return (
    <div className={`card stat${tone ? ` tone-${tone}` : ""}`}>
      <span className="num">{value}</span>
      <span className="label">{label}</span>
      <span className="meta">{meta}</span>
    </div>
  );
}

function LastMatchTile({
  match,
  now,
}: {
  match: { atMs: number; keyword: string | null; groupName: string; text: string } | null;
  now: number;
}) {
  return (
    <div className="card stat last-match-card">
      <span className="label">Last match</span>
      {match ? (
        <>
          <span className="meta">
            {compactParts([compactTimeAgo(match.atMs, now), match.keyword, match.groupName])}
          </span>
          <div className="last-match-scroll">{match.text}</div>
        </>
      ) : (
        <span className="meta">Waiting for the first match</span>
      )}
    </div>
  );
}

function dashboardMetrics(runtime: RuntimeSnapshot, config: Config) {
  const visibleSlots = publicSlots(runtime.slots);
  const liveSlots = visibleSlots.filter((slot) => slot.status !== "standby");
  const active = liveSlots.filter((slot) => slot.status === "active").length;
  const opened = liveSlots.filter((slot) => slot.status === "opened").length;
  const neverOpened = liveSlots.filter((slot) => slot.status === "never_opened").length;
  const standby = visibleSlots.filter((slot) => slot.status === "standby").length;
  const stale = liveSlots.filter((slot) => isStaleActiveSlot(slot, runtime.generatedAt)).length;
  const signalIssues = opened + neverOpened + stale;
  const matchCount = liveSlots.reduce((sum, slot) => sum + slotMatchCount(slot), 0);
  const matchSourceCount = liveSlots.filter((slot) => slotMatchCount(slot) > 0).length;
  const latestMatch = latestMatchSummary(liveSlots);
  const configuredGroups = publicGroups(config.groups).length;

  return {
    active,
    liveSources: liveSlots.length,
    monitorTone: active > 0 ? "green" : liveSlots.length > 0 ? "amber" : "warm",
    monitorMeta:
      liveSlots.length === 0
        ? standby > 0
          ? "All configured Telegram groups are on standby"
          : "No active workspace slots yet"
        : signalIssues === 0
          ? "All live sources confirmed"
          : compactParts([
              opened > 0 ? `${opened} opened` : null,
              neverOpened > 0 ? `${neverOpened} no signal` : null,
              stale > 0 ? `${stale} stale` : null,
              standby > 0 ? `${standby} standby` : null,
            ]),
    matchCount,
    matchMeta:
      matchCount > 0
        ? `${matchSourceCount} Telegram group${matchSourceCount === 1 ? "" : "s"} with matches`
        : "No matches reported yet",
    latestMatch,
    configuredGroups,
    coverageMeta:
      configuredGroups === 0
        ? "Add Telegram groups"
        : compactParts([
            configuredGroups > 0 ? `${configuredGroups} Telegram` : null,
            standby > 0 ? `${standby} standby` : null,
          ]),
  } as const;
}

function slotMatchCount(slot: SlotView): number {
  if (slot.source?.recentMatches) return slot.source.recentMatches.length;
  const metricCount = slot.source?.metrics?.matchCount;
  if (Number.isFinite(metricCount)) return Math.max(0, Number(metricCount));
  return 0;
}

function latestMatchSummary(
  slots: SlotView[],
): { atMs: number; keyword: string | null; groupName: string; text: string } | null {
  let latest: { atMs: number; keyword: string | null; groupName: string; text: string } | null = null;

  for (const slot of slots) {
    const metricAt = parseMatchTimestamp(slot.source?.metrics?.lastMatchAt ?? null);
    for (const match of slot.source?.recentMatches ?? []) {
      const text = match.text.trim();
      if (!text) continue;
      const matchAt = parseMatchTimestamp(match.at ?? match.time ?? null) ?? metricAt;
      if (matchAt && (!latest || matchAt > latest.atMs)) {
        latest = { atMs: matchAt, keyword: match.keyword, groupName: slot.name, text };
      }
    }
  }

  if (latest) return latest;

  for (const slot of slots) {
    const metricAt = parseMatchTimestamp(slot.source?.metrics?.lastMatchAt ?? null);
    if (metricAt && (!latest || metricAt > latest.atMs)) {
      latest = {
        atMs: metricAt,
        keyword: null,
        groupName: slot.name,
        text: "Match recorded. Open the source card for details.",
      };
    }
  }

  return latest;
}

function parseMatchTimestamp(value: string | number | null): number | null {
  if (typeof value === "number") {
    const timestamp = value < 1_000_000_000_000 ? value * 1000 : value;
    return Number.isFinite(timestamp) ? timestamp : null;
  }
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function compactTimeAgo(ms: number, now: number): string {
  return timeAgo(ms, now).replace(/ ago$/, "");
}

function isStaleActiveSlot(slot: SlotView, now: number): boolean {
  return slot.status === "active" && (!slot.lastHeartbeatAt || now - slot.lastHeartbeatAt > 2 * 60_000);
}

function compactParts(parts: Array<string | null>): string {
  const compact = parts.filter(Boolean);
  return compact.length > 0 ? compact.join(" · ") : "—";
}

function SystemHealthCard({ load }: { load: SystemLoadSnapshot | null }) {
  if (!load) {
    return (
      <div className="card system-card">
        <div className="system-head">
          <h3>System load</h3>
          <span className="system-pressure">Waiting</span>
        </div>
        <p className="hint">Waiting for the local helper to report CPU and memory load.</p>
      </div>
    );
  }

  const cpuPercent = clampPercent(load.cpuPercent);
  const memoryPercent = load.memoryTotalBytes
    ? clampPercent((load.memoryUsedBytes / load.memoryTotalBytes) * 100)
    : 0;
  const systemLoadPercent = clampPercent(load.loadPercent);
  const loadTone = load.pressure;
  const pressureLabel = {
    low: "Light",
    moderate: "Busy",
    high: "Heavy",
  }[loadTone];
  const verdict = systemVerdict(load, memoryPercent, loadTone);
  const statusText = systemMemoryStatusText(load.memoryStatusLevel);
  const topCpuConsumers = (load.topCpuConsumers ?? []).filter(
    (consumer) => consumer.cpuPercent > 0,
  );
  const topMemoryConsumers = (load.topMemoryConsumers ?? []).filter(
    (consumer) => consumer.memoryBytes > 0,
  );
  const cpuRows = topCpuConsumers.slice(0, 2);
  const memoryRows = topMemoryConsumers.slice(0, 2);

  return (
    <div className={`card system-card system-card-${loadTone}`}>
      <div className="system-head">
        <h3>System load</h3>
        <span className={`system-pressure pressure-${loadTone}`}>{pressureLabel}</span>
      </div>
      <div className="system-content">
        <div className="system-primary">
          <div className="system-summary system-block">
            <strong>{verdict.title}</strong>
            <span>{verdict.body}</span>
          </div>
          <div className="load-stack system-block">
            <LoadMeter
              label="System load"
              value={`${systemLoadPercent.toFixed(0)}%`}
              percent={systemLoadPercent}
              tone={loadTone}
            />
            <LoadMeter
              label="CPU total"
              value={`${cpuPercent.toFixed(0)}%`}
              percent={cpuPercent}
              tone={percentTone(cpuPercent)}
            />
            <LoadMeter
              label="Memory used"
              value={`${formatBytes(load.memoryUsedBytes)} / ${formatBytes(load.memoryTotalBytes)}`}
              percent={memoryPercent}
              tone={percentTone(memoryPercent)}
            />
          </div>
        </div>
        <div className="system-secondary">
          <div className="system-breakdown system-block" aria-label="Memory breakdown">
            <SystemFact label="Apps" value={formatBytes(load.memoryAppBytes)} />
            <SystemFact label="System" value={formatBytes(load.memoryWiredBytes)} />
            <SystemFact label="Compressed" value={formatBytes(load.memoryCompressedBytes)} />
            <SystemFact label="Free" value={formatBytes(load.memoryFreeBytes)} />
          </div>
          {(cpuRows.length > 0 || memoryRows.length > 0) && (
            <div className="system-activity system-block">
              {cpuRows.length > 0 && (
                <SystemActivityGroup
                  title="Busy cores"
                  rows={cpuRows.map((consumer) => ({
                    label: consumer.label,
                    value: formatCpuCores(consumer.cpuPercent),
                    detail: formatProcessCount(consumer.processCount),
                  }))}
                />
              )}
              {memoryRows.length > 0 && (
                <SystemActivityGroup
                  title="Memory"
                  rows={memoryRows.map((consumer) => ({
                    label: consumer.label,
                    value: formatBytes(consumer.memoryBytes),
                    detail: formatProcessCount(consumer.processCount),
                  }))}
                />
              )}
            </div>
          )}
          <div className="system-facts">
            {statusText && <span>{statusText}</span>}
            <span>Swap {formatBytes(load.swapUsedBytes)}</span>
            <span>Reclaimable {formatBytes(load.memoryReclaimableBytes)}</span>
            <span>Helper {formatBytes(load.helperMemoryBytes)}</span>
            <span>Updated {timeAgo(load.generatedAt)}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function SystemFact({ label, value }: { label: string; value: string }) {
  return (
    <div className="system-fact">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function SystemActivityGroup({
  title,
  rows,
}: {
  title: string;
  rows: { label: string; value: string; detail: string }[];
}) {
  return (
    <div className="system-activity-group">
      <div className="system-activity-title">{title}</div>
      <ul>
        {rows.map((row) => (
          <li key={`${title}-${row.label}`}>
            <span>
              <b>{row.label}</b>
              <em>{row.detail}</em>
            </span>
            <strong>{row.value}</strong>
          </li>
        ))}
      </ul>
    </div>
  );
}

function LoadMeter({
  label,
  value,
  percent,
  tone,
}: {
  label: string;
  value: string;
  percent: number;
  tone: SystemLoadSnapshot["pressure"];
}) {
  return (
    <div className="load-meter">
      <div className="load-meter-top">
        <span>{label}</span>
        <strong>{value}</strong>
      </div>
      <div className="load-track" aria-hidden="true">
        <span
          className={`load-fill pressure-${tone}`}
          style={{ width: `${clampPercent(percent)}%` }}
        />
      </div>
    </div>
  );
}

function percentTone(percent: number): SystemLoadSnapshot["pressure"] {
  if (percent >= 85) return "high";
  if (percent >= 60) return "moderate";
  return "low";
}

function formatCpuCores(percent: number): string {
  if (!Number.isFinite(percent)) return "0 cores";
  const cores = Math.max(0, percent) / 100;
  if (cores < 0.1) return "<0.1 cores";
  const value = cores >= 10 ? cores.toFixed(0) : cores.toFixed(1);
  return `${value} core${value === "1.0" ? "" : "s"}`;
}

function formatProcessCount(count: number): string {
  return `${count} process${count === 1 ? "" : "es"}`;
}

function systemVerdict(
  load: SystemLoadSnapshot,
  memoryPercent: number,
  tone: SystemLoadSnapshot["pressure"],
): { title: string; body: string } {
  const statusOk = load.memoryStatusLevel == null || load.memoryStatusLevel <= 1;

  if (load.memoryStatusLevel != null && load.memoryStatusLevel >= 3) {
    return {
      title: "Memory under pressure",
      body: "The system is tight right now. Pausing heavy apps should help.",
    };
  }
  if (load.memoryStatusLevel === 2) {
    return {
      title: "Memory getting tight",
      body: "Memory is getting busy, but the app can still monitor normally.",
    };
  }
  if (tone === "high" && statusOk) {
    return {
      title: "Heavy load, system still OK",
      body: "The machine is working hard, but memory pressure is still under control.",
    };
  }
  if (tone === "high") {
    return {
      title: "Heavy load",
      body: "The machine is working hard. Pausing heavy apps should make it smoother.",
    };
  }
  if (tone === "moderate" || memoryPercent >= 50) {
    return {
      title: "Busy but manageable",
      body: "Plenty is open, but there is still room to work.",
    };
  }
  return {
    title: "Comfortable load",
    body: "CPU and memory are in a normal range.",
  };
}

function systemMemoryStatusText(level: number | null | undefined): string | null {
  if (level == null) return null;
  if (level <= 1) return "System memory OK";
  if (level === 2) return "System memory tight";
  return "System memory critical";
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}
