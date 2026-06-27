import { useState } from "react";
import PrivacyFooter from "./components/PrivacyFooter";
import Assistant from "./sections/Assistant";
import Dashboard from "./sections/Dashboard";
import Reports from "./sections/Reports";
import Settings from "./sections/Settings";
import Workspace from "./sections/Workspace";
import { useHelper } from "./state";

const TABS = ["Dashboard", "Workspace", "Reports", "AI Assistance", "Settings"] as const;
type Tab = (typeof TABS)[number];

function apiChipText(runtime: NonNullable<ReturnType<typeof useHelper>["runtime"]>): string {
  if (runtime.apiServer.running) return `api :${runtime.apiServer.port}`;
  const error = runtime.apiServer.error?.toLowerCase() ?? "";
  if (error.includes("already in use")) return "api port busy";
  return "api offline";
}

export default function App() {
  const { ready, config, runtime, notice, approvePairing, denyPairing } = useHelper();
  const [tab, setTab] = useState<Tab>("Dashboard");
  const pairing = runtime?.pendingPairing ?? null;

  if (!ready || !config) {
    return <div className="main" style={{ paddingTop: 80, textAlign: "center" }}>Loading…</div>;
  }

  return (
    <>
      <header className="topbar">
        <div className="brand">
          <span className="brand-dot" />
          <span className="brand-name">grpsignal</span>
          <span className="brand-suffix">Workspace Helper</span>
        </div>
        <nav className="nav">
          {TABS.map((t) => (
            <button key={t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>
              {t}
            </button>
          ))}
        </nav>
        <div className="topbar-right">
          {runtime && (
            <span
              className={`api-chip${runtime.apiServer.running ? "" : " down"}`}
              title={runtime.apiServer.error ?? undefined}
            >
              <span className="dot" />
              {apiChipText(runtime)}
            </span>
          )}
        </div>
      </header>

      {pairing && (
        <div className="pairing-banner" role="alertdialog" aria-label="Connection request">
          <span>
            <strong>{pairing.name}</strong> wants to connect.
          </span>
          <button className="btn btn-signal btn-sm" onClick={() => void approvePairing(pairing.id)}>
            Allow
          </button>
          <button className="btn btn-ghost btn-sm" onClick={() => void denyPairing(pairing.id)}>
            Deny
          </button>
        </div>
      )}
      <main className="main">
        {tab === "Dashboard" && <Dashboard goWorkspace={() => setTab("Workspace")} />}
        {tab === "Workspace" && <Workspace />}
        {tab === "Reports" && <Reports />}
        {tab === "AI Assistance" && <Assistant />}
        {tab === "Settings" && <Settings />}
      </main>

      <PrivacyFooter />
      {notice && <div className="toast">{notice}</div>}
    </>
  );
}
