import { useMemo } from "react";
import { publicSlots } from "../publicSources";
import { useHelper } from "../state";
import type { ReaderHealth, SourceDiagnosticsEnvelope, SourceDiagnosticsSummary, SlotView } from "../types";
import { timeAgo } from "../types";

type DetailRecord = Record<string, unknown>;

function asRecord(value: unknown): DetailRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? value as DetailRecord : {};
}

function textValue(value: unknown, fallback = "-"): string {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return value ? "yes" : "no";
  return fallback;
}

function numberValue(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return 0;
}

function diagnosticsForSlot(slot: SlotView): SourceDiagnosticsEnvelope | null {
  return slot.source?.diagnostics ?? null;
}

function summaryForDiagnostics(diagnostics: SourceDiagnosticsEnvelope | null): SourceDiagnosticsSummary {
  return diagnostics?.diagnosticsSummary ?? {};
}

function commonCounters(summary: SourceDiagnosticsSummary): DetailRecord {
  return asRecord(summary.commonCounters);
}

function sourceStatusCounters(summary: SourceDiagnosticsSummary): DetailRecord {
  return asRecord(commonCounters(summary).sourceStatus);
}

function notificationCounters(summary: SourceDiagnosticsSummary): DetailRecord {
  return asRecord(commonCounters(summary).notifications);
}

function connectorSpecific(summary: SourceDiagnosticsSummary): DetailRecord {
  const sourceSpecific = asRecord(summary.sourceSpecific);
  return asRecord(sourceSpecific.telegram ?? sourceSpecific.connector ?? sourceSpecific.source ?? sourceSpecific);
}

function linkCounters(summary: SourceDiagnosticsSummary): DetailRecord {
  return asRecord(connectorSpecific(summary).linkLifecycle);
}

function keywordCounters(summary: SourceDiagnosticsSummary): DetailRecord {
  return asRecord(connectorSpecific(summary).keywordAttribution);
}

function formatEventTime(value: unknown, now: number): string {
  const ms = numberValue(value);
  return ms > 0 ? timeAgo(ms, now) : "recently";
}

function technicalJson(value: unknown): string {
  return JSON.stringify(value ?? {}, null, 2);
}

function readerHealthText(health: ReaderHealth | null | undefined): string {
  if (!health) return "No reader health received yet.";
  const state = textValue(health.readerState, "unknown");
  const reason = textValue(health.extractorFailureReason, "none");
  const readable = numberValue(health.readableMessageCount);
  const containers = numberValue(health.messageContainerCount);
  return `${state} · ${reason} · readable ${readable}/${containers}`;
}

export default function Troubleshooting() {
  const { runtime } = useHelper();
  const now = runtime?.generatedAt ?? Date.now();
  const diagnosticSlots = useMemo(
    () => publicSlots(runtime?.slots ?? []).filter((slot) => diagnosticsForSlot(slot)),
    [runtime?.slots],
  );

  const totals = diagnosticSlots.reduce(
    (acc, slot) => {
      const summary = summaryForDiagnostics(diagnosticsForSlot(slot));
      const links = linkCounters(summary);
      const notifications = notificationCounters(summary);
      acc.matches += numberValue(links.match_total ?? commonCounters(summary).matches);
      acc.pending += numberValue(links.post_url_pending_initial);
      acc.repaired += numberValue(links.link_repaired_later);
      acc.sent += numberValue(notifications.sent);
      return acc;
    },
    { matches: 0, pending: 0, repaired: 0, sent: 0 },
  );

  return (
    <>
      <div className="section-head">
        <div>
          <div className="eyebrow">
            <span className="brand-dot" /> support
          </div>
          <h1>Support</h1>
          <p className="sub">
            Current Telegram monitoring health and local diagnostics. Technical details stay collapsed unless you need them.
          </p>
        </div>
      </div>

      <div className="grid grid-4">
        <TroubleStat value={diagnosticSlots.length} label="Telegram groups reporting" />
        <TroubleStat value={totals.matches} label="matches measured" />
        <TroubleStat value={totals.pending} label="links pending" />
        <TroubleStat value={totals.repaired} label="links repaired" />
        <TroubleStat value={totals.sent} label="notifications sent" />
      </div>

      {diagnosticSlots.length === 0 ? (
        <section className="card trouble-empty">
          <h3>No local diagnostics yet</h3>
          <p className="hint">Start monitoring a Telegram group. The next local status update will appear here.</p>
        </section>
      ) : (
        <div className="trouble-stack">
          {diagnosticSlots.map((slot) => (
            <TroubleSourceCard key={slot.groupId} slot={slot} now={now} />
          ))}
        </div>
      )}
    </>
  );
}

function TroubleStat({ value, label }: { value: string | number; label: string }) {
  return (
    <div className="card trouble-stat">
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
}

function TroubleSourceCard({ slot, now }: { slot: SlotView; now: number }) {
  const diagnostics = diagnosticsForSlot(slot);
  const summary = summaryForDiagnostics(diagnostics);
  const common = commonCounters(summary);
  const notifications = notificationCounters(summary);
  const sourceStatus = sourceStatusCounters(summary);
  const links = linkCounters(summary);
  const keywords = keywordCounters(summary);
  const events = (diagnostics?.recentEvents ?? []).slice(-10);
  const readerHealth = diagnostics?.readerHealth ?? null;
  const status = textValue(summary.status || summary.lifecycle, slot.status);
  const sessionId = textValue(diagnostics?.diagnosticsSessionId || summary.sessionId);

  return (
    <section className="card trouble-source-card">
      <div className="trouble-source-head">
        <div>
          <div className="eyebrow">Telegram · {slot.browser}</div>
          <h3>{slot.name}</h3>
          <p className="hint">
            Session {sessionId} · {textValue(summary.timerProfileLabel, "timer profile unknown")}
          </p>
        </div>
        <span className={`trouble-status trouble-status-${status.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}>
          {status}
        </span>
      </div>

      <div className="trouble-metrics">
        <Metric label="matches" value={numberValue(links.match_total ?? common.matches)} />
        <Metric label="links immediate" value={numberValue(links.link_present_initial)} />
        <Metric label="links pending" value={numberValue(links.post_url_pending_initial)} />
        <Metric label="links repaired" value={numberValue(links.link_repaired_later)} />
        <Metric label="missing 30s" value={numberValue(links.link_still_missing_after_30s)} />
        <Metric label="missing 60s" value={numberValue(links.link_still_missing_after_60s)} />
        <Metric label="sent" value={numberValue(notifications.sent)} />
        <Metric label="skipped link" value={numberValue(notifications.skippedMissingUrl)} />
      </div>

      <div className="trouble-subgrid">
        <div>
          <h4>Reader</h4>
          <p className="hint">{readerHealthText(readerHealth)}</p>
        </div>
        <div>
          <h4>Source sync</h4>
          <p className="hint">
            Attempts {numberValue(sourceStatus.attempts)} · OK {numberValue(sourceStatus.ok)} · Failed {numberValue(sourceStatus.failed)}
          </p>
        </div>
        <div>
          <h4>Keyword attribution</h4>
          <p className="hint">
            Multi-keyword {numberValue(keywords.multi_keyword_match_count)} · Primary selected {numberValue(keywords.primary_keyword_selected_count)}
          </p>
        </div>
        <div>
          <h4>Notifications</h4>
          <p className="hint">
            Sent {numberValue(notifications.sent)} · skipped missing link {numberValue(notifications.skippedMissingUrl)}
          </p>
        </div>
      </div>

      <div className="trouble-events">
        <h4>Recent events</h4>
        {events.length ? (
          <ul>
            {events.map((event, index) => (
              <li key={`${event.atMs ?? "event"}-${index}`}>
                <span>{formatEventTime(event.atMs, now)}</span>
                <strong>{textValue(event.kind, "event")}</strong>
                <em>{textValue(event.category, "unknown")}</em>
              </li>
            ))}
          </ul>
        ) : (
          <p className="hint">No recent diagnostics events.</p>
        )}
      </div>

      <details className="trouble-technical">
        <summary>Show technical details</summary>
        <pre>{technicalJson({ summary, readerHealth, recentEvents: events })}</pre>
      </details>
    </section>
  );
}

function Metric({ label, value }: { label: string; value: number }) {
  return (
    <div className="trouble-metric">
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
}
