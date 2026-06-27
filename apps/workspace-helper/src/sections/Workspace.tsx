import { useState } from "react";
import GroupEditor from "../components/GroupEditor";
import SlotCard from "../components/SlotCard";
import { useSlotReorder } from "../hooks/useSlotReorder";
import { publicSlots } from "../publicSources";
import { useHelper } from "../state";
import type { Group } from "../types";

export default function Workspace() {
  const {
    config,
    runtime,
    openWorkspace,
    restoreWorkspace,
    refresh,
    setStandby,
    reorderSlots,
    setNotice,
  } = useHelper();
  const [editing, setEditing] = useState<Group | null>(null);
  const [adding, setAdding] = useState(false);
  const [workspaceAction, setWorkspaceAction] = useState<"open" | "restore" | null>(null);

  const editorOpen = adding || editing !== null;
  const allSlots = runtime?.slots ?? [];
  const slots = publicSlots(allSlots);
  const activeSlots = slots.filter((s) => !s.standby);
  const standbySlots = slots.filter((s) => s.standby);
  const slotReorder = useSlotReorder({
    activeSlots: allSlots.filter((s) => !s.standby),
    standbySlots: allSlots.filter((s) => s.standby),
    reorderSlots,
    setNotice,
  });

  if (!config || !runtime) return null;
  async function run(
    fn: () => Promise<{
      launched: number[];
      focusedExisting: number[];
      skippedActive: number[];
      errors: { slot: number; error: string }[];
    }>,
    verb: string,
    action: "open" | "restore",
  ) {
    if (workspaceAction) return;
    setWorkspaceAction(action);
    try {
      const report = await fn();
      const opened = report.launched.length
        ? `${verb} ${report.launched.length} window${report.launched.length === 1 ? "" : "s"}.`
        : "";
      const focusedCount = report.focusedExisting.length;
      const focused = focusedCount
        ? `Focused ${focusedCount} already-open window${focusedCount === 1 ? "" : "s"}.`
        : "";
      const skipped = report.skippedActive.length
        ? ` ${report.skippedActive.length} already running — left untouched.`
        : "";
      const failed = report.errors.length
        ? ` ${report.errors.length} failed: ${report.errors.map((e) => `window ${e.slot} (${e.error})`).join("; ")}`
        : "";
      setNotice(
        opened || focused
          ? `${[opened, focused].filter(Boolean).join(" ")}${skipped}${failed}`
          : `Nothing to ${verb.toLowerCase()}.${skipped}${failed}`,
      );
    } catch (e) {
      setNotice(`${verb} failed: ${String(e)}`);
    } finally {
      setWorkspaceAction(null);
    }
  }

  return (
    <>
      <div className="section-head">
        <div>
          <div className="eyebrow">
            <span className="brand-dot" /> Telegram monitoring
          </div>
          <h1>Workspace</h1>
          <p className="sub">
            {activeSlots.length} Telegram group{activeSlots.length === 1 ? "" : "s"} in workspace ·{" "}
            {standbySlots.length} on standby · Chrome, Edge, Firefox.
          </p>
        </div>
        <div className="head-actions">
          <button
            className="btn btn-signal"
            disabled={workspaceAction !== null}
            onClick={() => void run(openWorkspace, "Opened", "open")}
          >
            {workspaceAction === "open" ? "Opening..." : "Open workspace"}
          </button>
          <button
            className="btn btn-ghost"
            disabled={workspaceAction !== null}
            onClick={() => void run(restoreWorkspace, "Restored", "restore")}
          >
            {workspaceAction === "restore" ? "Restoring..." : "Restore workspace"}
          </button>
          <button className="btn btn-ghost" onClick={() => void refresh()}>
            Refresh
          </button>
          <button
            className={editorOpen ? "btn btn-warm" : "btn btn-ghost"}
            onClick={() => {
              if (editorOpen) {
                setAdding(false);
                setEditing(null);
              } else {
                setAdding(true);
              }
            }}
          >
            {editorOpen ? "Close form" : "+ Add Telegram group"}
          </button>
        </div>
      </div>

      {!runtime.apiServer.running && (
        <div className="banner banner-danger">
          {runtime.apiServer.error ??
            "Local API offline — extension status will not arrive. Check Settings."}
        </div>
      )}

      {editorOpen && (
        <GroupEditor
          key={editing?.id ?? "new"}
          editing={editing}
          onDone={() => {
            setEditing(null);
            setAdding(false);
          }}
        />
      )}

      <div className="slot-flow">
        {activeSlots.length === 0 && standbySlots.length === 0 ? (
          <div className="card" style={{ textAlign: "center", padding: 40 }}>
            <h3>No groups yet</h3>
            <p className="hint">Use “+ Add Telegram group” above to build your workspace.</p>
          </div>
        ) : (
          <div className="slot-grid">
            {activeSlots.map((view) => (
              <SlotCard
                key={view.groupId}
                view={view}
                reorder={slotReorder.propsForSlot(view)}
                onEdit={() => {
                  setAdding(false);
                  setEditing(config.groups.find((g) => g.id === view.groupId) ?? null);
                }}
              />
            ))}
          </div>
        )}
      </div>

      {standbySlots.length > 0 && (
        <div className="standby-dock">
          <h3>Standby</h3>
          <div className="standby-list">
            {standbySlots.map((view) => (
              <div className="standby-row" key={view.groupId}>
                <span className="slot-num">Window {view.slot}</span>
                <span className="name">{view.name}</span>
                <span className="url">{view.url}</span>
                <button
                  className="btn btn-ghost btn-sm"
                  onClick={() =>
                    void setStandby(view.groupId, false).catch((e) => setNotice(String(e)))
                  }
                >
                  Activate
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
