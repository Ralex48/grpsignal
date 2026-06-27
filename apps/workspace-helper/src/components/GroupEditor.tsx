import { useState } from "react";
import { useHelper } from "../state";
import type { BrowserId, Group } from "../types";

const WORKSPACE_BROWSERS: BrowserId[] = ["chrome", "edge", "firefox"];
const BROWSER_LABELS: Record<BrowserId, string> = {
  system: "System",
  chrome: "Chrome",
  edge: "Edge",
  firefox: "Firefox",
  brave: "Brave",
};

export default function GroupEditor({
  editing,
  onDone,
}: {
  editing: Group | null;
  onDone: () => void;
}) {
  const { browsers, saveGroup, setNotice } = useHelper();
  const installedWorkspaceBrowsers = WORKSPACE_BROWSERS.filter((id) =>
    browsers.some((browser) => browser.browser === id && browser.installed),
  );
  const initialBrowser =
    editing?.browser && WORKSPACE_BROWSERS.includes(editing.browser)
      ? editing.browser
      : installedWorkspaceBrowsers[0] ?? "chrome";
  const [name, setName] = useState(editing?.name ?? "");
  const [url, setUrl] = useState(editing?.url ?? "");
  const [browser, setBrowser] = useState<BrowserId>(initialBrowser);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await saveGroup({ id: editing?.id, name, url, browser });
      setName("");
      setUrl("");
      setNotice(editing ? "Group updated." : "Group added.");
      onDone();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card group-editor-card">
      <div className="group-editor-head">
        <h3>{editing ? `Edit “${editing.name}”` : "Add a Telegram group"}</h3>
        <p className="hint">
          Paste a Telegram Web group URL. It is stored on this device only.
        </p>
      </div>
      <div className="group-editor-form">
        <div className="field">
          <label htmlFor="g-name">Display name</label>
          <input
            id="g-name"
            type="text"
            placeholder="e.g. NYC Apartments"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="field group-url-field">
          <label htmlFor="g-url">Group URL</label>
          <input
            id="g-url"
            type="url"
            placeholder="Paste Telegram Web group URL"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </div>
        <div className="field compact">
          <label htmlFor="g-browser">Browser</label>
          <select
            id="g-browser"
            value={browser}
            onChange={(e) => setBrowser(e.target.value as BrowserId)}
          >
            {WORKSPACE_BROWSERS.map((id) => {
              const info = browsers.find((browser) => browser.browser === id);
              const installed = info?.installed ?? false;
              return (
                <option key={id} value={id} disabled={!installed}>
                  {BROWSER_LABELS[id]}{installed ? "" : " (not installed)"}
                </option>
              );
            })}
          </select>
        </div>
        <div className="group-form-actions">
          <button
            className="btn btn-signal"
            disabled={busy || !url.trim()}
            onClick={() => void submit()}
          >
            {editing ? "Save changes" : "Add group"}
          </button>
          {editing && (
            <button className="btn btn-ghost" onClick={onDone}>
              Cancel
            </button>
          )}
        </div>
      </div>
      {error && (
        <p className="form-error">
          {error}
        </p>
      )}
    </div>
  );
}
