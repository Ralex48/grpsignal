import { useEffect, useState } from "react";
import { activateWithLicenseKey, entitlementVerifierProblem, refreshLicenseActivation, stableLicenseDeviceId } from "../licenseActivation";
import { publicGroups, publicSlots } from "../publicSources";
import { useHelper } from "../state";
import { timeAgo, type ExtensionInstance, type LicenseConfig } from "../types";

function displayDate(value: string | null | undefined): string {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function pilotAccessMessage(license: LicenseConfig | null | undefined): string | null {
  if (!license?.pilotEndsAt) return null;
  const endsAtMs = Date.parse(license.pilotEndsAt);
  if (!Number.isFinite(endsAtMs)) return null;
  if (license.state === "upgrade_required" || endsAtMs <= Date.now()) {
    return "Free pilot ended. Monitoring is paused. Saved local reports remain available.";
  }
  const daysLeft = Math.ceil((endsAtMs - Date.now()) / 86_400_000);
  if (daysLeft <= 7) {
    return `Your free pilot ends in ${daysLeft} day${daysLeft === 1 ? "" : "s"}. Upgrade anytime to keep monitoring.`;
  }
  return `Free pilot active. Ends on ${displayDate(license.pilotEndsAt)}.`;
}

function instanceTitle(instance: ExtensionInstance): string {
  const browser = instance.browserLabel || instance.browser || "Browser";
  return `${browser} Telegram Monitor`;
}

function instanceTail(instanceId: string): string {
  return instanceId.length > 12 ? `…${instanceId.slice(-8)}` : instanceId;
}

function boolSetting(
  primary: boolean | undefined,
  fallback: boolean | undefined,
  defaultValue = false,
): boolean {
  return primary ?? fallback ?? defaultValue;
}

export default function Settings() {
  const {
    config,
    runtime,
    setApiPort,
    regenerateToken,
    restartApiServer,
    queueExtensionCommand,
    saveLicenseActivation,
    clearLicenseActivation,
    setNotice,
  } = useHelper();
  const [showToken, setShowToken] = useState(false);
  const [portInput, setPortInput] = useState("");
  const [licenseKeyInput, setLicenseKeyInput] = useState("");
  const [deviceId, setDeviceId] = useState("");
  const [licenseBusy, setLicenseBusy] = useState(false);
  const [licenseError, setLicenseError] = useState<string | null>(null);

  useEffect(() => {
    setDeviceId(config?.license?.deviceId || stableLicenseDeviceId());
  }, [config?.license?.deviceId]);

  if (!config || !runtime) return null;
  const localLicense = config.license ?? null;
  const verifierProblem = entitlementVerifierProblem();

  const port = runtime.apiServer.port || config.apiPort;
  const token = config.pairingToken;
  const masked = `${token.slice(0, 4)}…${token.slice(-4)}`;
  const firstTelegramGroup = publicGroups(config.groups)[0];
  const firstTelegramSlot = publicSlots(runtime.slots)[0];
  const exampleUrl =
    firstTelegramGroup?.url ?? "https://web.telegram.org/k/#@yourgroup";
  const exampleBrowser = firstTelegramGroup?.browser ?? firstTelegramSlot?.browser ?? "chrome";

  const healthCurl = `curl -s http://127.0.0.1:${port}/local/v1/health -H "X-GroupSignal-Token: ${token}"`;
  const heartbeatCurl = `curl -s -X POST http://127.0.0.1:${port}/local/v1/window-heartbeat \\
  -H "X-GroupSignal-Token: ${token}" -H "Content-Type: application/json" \\
  -d '{"slot":1,"source":"telegram","groupUrl":"${exampleUrl}","browser":"${exampleBrowser}","status":"alive"}'`;

  async function copy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(`${label} copied.`);
    } catch {
      setNotice("Copy failed — select and copy manually.");
    }
  }

  async function applyPort() {
    const next = Number(portInput.trim());
    if (!next) return;
    try {
      await setApiPort(next);
      setNotice("Local API port updated. If the requested port is busy, Helper uses a nearby fallback automatically.");
      setPortInput("");
    } catch (e) {
      setNotice(String(e));
    }
  }

  async function sendInstanceCommand(instance: ExtensionInstance, kind: string, value = "") {
    try {
      await queueExtensionCommand(instance.instanceId, kind, value);
    } catch (e) {
      setNotice(String(e));
    }
  }

  async function activateLicense() {
    const licenseKey = licenseKeyInput.trim();
    if (!licenseKey) {
      setNotice("Paste a grpsignal access key first.");
      return;
    }
    setLicenseBusy(true);
    setLicenseError(null);
    try {
      const activeDeviceId = deviceId || stableLicenseDeviceId();
      const record = await activateWithLicenseKey(licenseKey, activeDeviceId);
      await saveLicenseActivation(record);
      setDeviceId(activeDeviceId);
      setLicenseKeyInput("");
      setNotice("grpsignal access activated on this device.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "grpsignal access activation failed.";
      setLicenseError(message);
      setNotice(message);
    } finally {
      setLicenseBusy(false);
    }
  }

  async function refreshLicense() {
    if (!localLicense?.activationToken) {
      setNotice("Activate grpsignal access before refreshing.");
      return;
    }
    setLicenseBusy(true);
    setLicenseError(null);
    try {
      const record = await refreshLicenseActivation(localLicense);
      await saveLicenseActivation(record);
      setNotice("grpsignal access refreshed.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "grpsignal access refresh failed.";
      setLicenseError(message);
      await saveLicenseActivation({ ...localLicense, state: "locked", lastError: message });
      setNotice("grpsignal access needs attention. Activate again with the current key.");
    } finally {
      setLicenseBusy(false);
    }
  }

  async function clearLicense() {
    setLicenseBusy(true);
    try {
      await clearLicenseActivation();
      setLicenseError(null);
      setNotice("grpsignal access removed from this helper.");
    } finally {
      setLicenseBusy(false);
    }
  }

  const telegramInstances = runtime.extensionInstances.filter((instance) =>
    instance.source.toLowerCase() === "telegram"
  );

  return (
    <>
      <div className="section-head">
        <div>
          <div className="eyebrow">
            <span className="brand-dot" /> local configuration
          </div>
          <h1>Settings</h1>
          <p className="sub">Everything below lives on this device. Nothing is sent anywhere.</p>
        </div>
      </div>

      <div className="settings-stack">
        <div className="card">
          <h3>grpsignal access</h3>
          <p className="hint">
            Activate your free pilot or paid license on this device. Monitoring pauses when access
            expires; saved local reports remain available.
          </p>
          <div className="kv" style={{ marginTop: 12 }}>
            <span className="k">Device</span>
            <code>{deviceId || "Generating..."}</code>
            <button className="btn btn-ghost btn-sm" onClick={() => void copy(deviceId, "Device ID")}>
              Copy
            </button>
          </div>
          <div className="kv" style={{ marginTop: 10 }}>
            <span className="k">Access</span>
            <code>{localLicense ? `${localLicense.accessPath} · ${localLicense.state}` : "not activated"}</code>
            <button className="btn btn-ghost btn-sm" disabled={licenseBusy || !localLicense} onClick={() => void refreshLicense()}>
              Refresh
            </button>
            <button className="btn btn-ghost btn-sm" disabled={licenseBusy || !localLicense} onClick={() => void clearLicense()}>
              Clear
            </button>
          </div>
          <div className="kv" style={{ marginTop: 10 }}>
            <span className="k">Offline / period</span>
            <code>
              offline {displayDate(localLicense?.offlineUntil)} · pilot {displayDate(localLicense?.pilotEndsAt)} · period {displayDate(localLicense?.currentPeriodEnd)}
            </code>
          </div>
          <div className="kv" style={{ marginTop: 10 }}>
            <span className="k">Access key</span>
            <input
              type="password"
              placeholder="grp_..."
              value={licenseKeyInput}
              onChange={(event) => setLicenseKeyInput(event.target.value)}
              style={{ minWidth: 260, flex: "1 1 260px" }}
            />
            <button className="btn btn-signal btn-sm" disabled={licenseBusy} onClick={() => void activateLicense()}>
              Activate access
            </button>
          </div>
          {verifierProblem && (
            <p className="form-error" style={{ marginTop: 10 }}>{verifierProblem}</p>
          )}
          {(licenseError || localLicense?.lastError) && (
            <p className="form-error" style={{ marginTop: 10 }}>{licenseError || localLicense?.lastError}</p>
          )}
          {pilotAccessMessage(localLicense) && (
            <p className="hint" style={{ marginTop: 10 }}>{pilotAccessMessage(localLicense)}</p>
          )}
        </div>

        <div className="card">
          <h3>Extension pairing</h3>
          <p className="hint">
            The Telegram extension reports monitoring status to this local address. Pair once from
            the extension popup, then manage groups from Workspace. Helper tries the default port
            first and automatically uses a nearby local fallback if needed.
          </p>
          <div className="kv" style={{ marginTop: 12 }}>
            <span className="k">Local API</span>
            <code>
              127.0.0.1:{port} · {runtime.apiServer.running ? "running" : "offline"}
            </code>
            {!runtime.apiServer.running && (
              <button className="btn btn-ghost btn-sm" onClick={() => void restartApiServer()}>
                Retry
              </button>
            )}
          </div>
          {runtime.apiServer.error && (
            <div className="banner banner-danger" style={{ marginTop: 10, marginBottom: 0 }}>
              {runtime.apiServer.error}
            </div>
          )}
          <div className="kv" style={{ marginTop: 10 }}>
            <span className="k">Pairing token</span>
            <code>{showToken ? token : masked}</code>
            <button className="btn btn-ghost btn-sm" onClick={() => setShowToken((v) => !v)}>
              {showToken ? "Hide" : "Reveal"}
            </button>
            <button className="btn btn-ghost btn-sm" onClick={() => void copy(token, "Token")}>
              Copy
            </button>
            <button
              className="btn btn-warm btn-sm"
              onClick={() =>
                void regenerateToken().then(() =>
                  setNotice("New pairing token generated — old token is now rejected."),
                )
              }
            >
              Regenerate
            </button>
          </div>
          <div className="kv" style={{ marginTop: 10 }}>
            <span className="k">Change port</span>
            <input
              type="number"
              min={1024}
              max={65535}
              placeholder={String(port)}
              value={portInput}
              onChange={(e) => setPortInput(e.target.value)}
              style={{ width: 120 }}
            />
            <button className="btn btn-ghost btn-sm" onClick={() => void applyPort()}>
              Apply
            </button>
          </div>
        </div>

        <div className="card">
          <h3>Telegram extensions</h3>
          <p className="hint">
            Daily controls live here. The popup can stay as a fallback while each browser extension
            works in the background.
          </p>
          {telegramInstances.length ? (
            <div className="extension-list">
              {telegramInstances.map((instance) => {
                const signalConnected = instance.signalBot?.connected || instance.telegramConnection?.connected;
                const notificationEnabled = boolSetting(
                  instance.deliverySettings?.browserNotificationsEnabled,
                  instance.deliverySettings?.browser_notifications_enabled,
                );
                const relayEnabled = boolSetting(instance.relay?.enabled, undefined, true);
                return (
                  <section className="extension-card" key={instance.instanceId}>
                    <div className="extension-card-head">
                      <div>
                        <h4>{instanceTitle(instance)}</h4>
                        <p className="hint">
                          {instance.browser ? instance.browser.toUpperCase() : "BROWSER"} · {instanceTail(instance.instanceId)} · seen{" "}
                          {timeAgo(instance.lastSeenAtMs)}
                        </p>
                      </div>
                      <span className={`browser-badge browser-${instance.browser || "system"}`}>
                        {instance.browserLabel || instance.browser || "Browser"}
                      </span>
                    </div>

                    <div className="extension-control-grid">
                      <div className="extension-control">
                        <div>
                          <strong>Signal Bot</strong>
                          <span>
                            {signalConnected
                              ? `Connected${instance.signalBot?.label ? ` as ${instance.signalBot.label}` : ""}`
                              : "Not connected"}
                          </span>
                        </div>
                        <div className="extension-actions">
                          <button
                            className="btn btn-signal btn-sm"
                            onClick={() => void sendInstanceCommand(instance, "signal_bot_connect")}
                          >
                            Connect
                          </button>
                          <button
                            className="btn btn-ghost btn-sm"
                            onClick={() => void sendInstanceCommand(instance, "signal_bot_refresh")}
                          >
                            Refresh
                          </button>
                        </div>
                      </div>

                      <div className="extension-control">
                        <div>
                          <strong>Telegram alerts</strong>
                          <span>{relayEnabled ? "On" : "Off"}</span>
                        </div>
                        <button
                          className="btn btn-ghost btn-sm"
                          onClick={() =>
                            void sendInstanceCommand(
                              instance,
                              "set_relay_enabled",
                              relayEnabled ? "false" : "true",
                            )
                          }
                        >
                          Turn {relayEnabled ? "off" : "on"}
                        </button>
                      </div>

                      <div className="extension-control">
                        <div>
                          <strong>Browser notifications</strong>
                          <span>{notificationEnabled ? "On" : "Off"}</span>
                        </div>
                        <button
                          className="btn btn-ghost btn-sm"
                          onClick={() =>
                            void sendInstanceCommand(
                              instance,
                              "set_browser_notifications",
                              notificationEnabled ? "false" : "true",
                            )
                          }
                        >
                          Turn {notificationEnabled ? "off" : "on"}
                        </button>
                      </div>

                      <div className="extension-control">
                        <div>
                          <strong>Included</strong>
                          <span>Helper sync active</span>
                        </div>
                        <span className="hint">
                          Monitoring uses active grpsignal access above. Managed AI Reviews use your AI credits or provider keys.
                        </span>
                      </div>
                    </div>

                    <details className="extension-advanced">
                      <summary>Advanced and troubleshooting</summary>
                      <div className="extension-advanced-grid">
                        <button
                          className="btn btn-ghost btn-sm"
                          onClick={() => void sendInstanceCommand(instance, "retry_failed_delivery")}
                        >
                          Retry failed delivery
                        </button>
                        <button
                          className="btn btn-danger btn-sm"
                          onClick={() => void sendInstanceCommand(instance, "clear_extension_dashboard")}
                        >
                          Clear extension dashboard
                        </button>
                      </div>
                    </details>
                  </section>
                );
              })}
            </div>
          ) : (
            <p className="hint" style={{ marginTop: 12 }}>
              No Telegram extension has reported in yet. Connect Helper from the extension popup
              once, then this section becomes the controller.
            </p>
          )}
        </div>

        <div className="card">
          <h3>Test the local API</h3>
          <p className="hint">Health check:</p>
          <pre className="curl-block">{healthCurl}</pre>
          <button
            className="btn btn-ghost btn-sm"
            style={{ marginTop: 8 }}
            onClick={() => void copy(healthCurl, "Health curl")}
          >
            Copy
          </button>
          <p className="hint" style={{ marginTop: 14 }}>
            Send a heartbeat for Window 1 (flips it to Active for 90 seconds):
          </p>
          <pre className="curl-block">{heartbeatCurl}</pre>
          <button
            className="btn btn-ghost btn-sm"
            style={{ marginTop: 8 }}
            onClick={() => void copy(heartbeatCurl, "Heartbeat curl")}
          >
            Copy
          </button>
        </div>

        <div className="card">
          <h3>Privacy</h3>
          <p className="hint">
            The helper keeps Telegram group URLs, names, filters, and saved matches in local
            storage on this device. It binds monitoring traffic to 127.0.0.1; access checks never
            include monitored message content, and there is no hidden telemetry.
          </p>
        </div>
      </div>
    </>
  );
}
