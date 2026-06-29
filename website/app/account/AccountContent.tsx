"use client";

import { useEffect, useMemo, useState } from "react";
import { site } from "@/lib/site";
import type { AccessPath, LicenseState } from "@/lib/license";
import { fmt } from "@/lib/translations";
import { Nav } from "../components/Nav";
import { Footer } from "../components/Footer";
import { useAuth } from "../components/AuthProvider";
import { useLocale } from "../components/LocaleProvider";

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="account-row">
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
}

function fmtDate(value: string | null | undefined) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function isFutureDate(value: string | null | undefined) {
  if (!value) return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && timestamp > Date.now();
}

const HELPER_DEFAULT_PORT = 17872;
const HELPER_FALLBACK_PORT_END = 17876;

function isValidHelperPort(value: number) {
  return Number.isInteger(value) && value >= 1024 && value <= 65535;
}

function helperPortHintFromParams(params: URLSearchParams) {
  const port = Number(params.get("helperPort"));
  return isValidHelperPort(port) ? port : null;
}

function helperActivationPorts(hintedPort: number | null) {
  const ports = [HELPER_DEFAULT_PORT];
  if (hintedPort && !ports.includes(hintedPort)) ports.unshift(hintedPort);
  for (let port = HELPER_DEFAULT_PORT + 1; port <= HELPER_FALLBACK_PORT_END; port += 1) {
    if (!ports.includes(port)) ports.push(port);
  }
  return ports;
}

async function sendActivationToLocalHelper(activationUrl: string, hintedPort: number | null) {
  for (const port of helperActivationPorts(hintedPort)) {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 1400);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/local/v1/activation-ticket`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ activationUrl }),
        signal: controller.signal,
      });
      if (response.ok) return true;
    } catch {
      // Try the next local Helper fallback port.
    } finally {
      window.clearTimeout(timeout);
    }
  }
  return false;
}

function labelFor<T extends string>(value: T | null | undefined, labels: Partial<Record<T, string>>, fallback = "-") {
  if (!value) return fallback;
  return labels[value] ?? value.replaceAll("_", " ");
}

function stripeUiEnabled() {
  return (process.env.NEXT_PUBLIC_PAYMENT_PROVIDERS ?? "paypal")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .includes("stripe");
}

export function AccountContent() {
  const { d } = useLocale();
  const {
    configured,
    loading,
    statusLoading,
    user,
    profile,
    request,
    entitlements,
    licenses,
    subscriptions,
    paymentOrders,
    activations,
    generatedLicenseKey,
    createCustomerPortal,
    rotateLicenseKey,
    createActivationTicket,
    revokeDevice,
    signOut,
  } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [showHelperFallback, setShowHelperFallback] = useState(false);
  const [autoHelperActivationAttempted, setAutoHelperActivationAttempted] = useState(false);
  const helperActivationIntent = useMemo(() => {
    if (typeof window === "undefined") return { requested: false, helperPort: null as number | null };
    const params = new URLSearchParams(window.location.search);
    return {
      requested: params.get("activateHelper") === "1",
      helperPort: helperPortHintFromParams(params),
    };
  }, []);

  const activeEntitlement = entitlements.find((item) => item.status === "active");
  const license = licenses[0] ?? null;
  const subscription = license ? subscriptions.find((item) => item.license_id === license.id) ?? subscriptions[0] ?? null : subscriptions[0] ?? null;
  const paymentOrder = license ? paymentOrders.find((item) => item.license_id === license.id) ?? paymentOrders[0] ?? null : paymentOrders[0] ?? null;
  const lifetimeLicenseActive = license?.access_path === "lifetime" && license.state === "active_paid";
  const paidLicenseActive = license?.state === "active_paid";
  const freePilotActive = license?.state === "free_sandbox" && isFutureDate(license.pilot_ends_at);
  const accountAccessActive = freePilotActive ||
    license?.state === "trial_limited" ||
    license?.state === "past_due_grace" ||
    paidLicenseActive ||
    (Boolean(activeEntitlement) && !license);
  const requestStatus = request?.status
    ? labelFor(request.status, d.account.requestStatuses)
    : accountAccessActive
      ? d.account.requestNotRequired
      : d.account.none;
  const providerStatus = lifetimeLicenseActive && paymentOrder
    ? `${labelFor(paymentOrder.provider, d.account.providers)} · ${labelFor(paymentOrder.provider_status, d.account.providerStatuses)}`
    : subscription
    ? `${labelFor(subscription.provider, d.account.providers)} · ${labelFor(subscription.provider_status, d.account.providerStatuses)}`
    : paymentOrder
      ? `${labelFor(paymentOrder.provider, d.account.providers)} · ${labelFor(paymentOrder.provider_status, d.account.providerStatuses)}`
      : "-";
  const nextBilling = lifetimeLicenseActive ? null : subscription?.next_billing_at ?? license?.current_period_end;
  const hasStoredLicenseKey = Boolean(license?.license_key_hash);
  const helperCanActivate = accountAccessActive && Boolean(license);
  const maxDeviceCount = Math.max(1, Number(license?.max_devices ?? 2) || 2);
  const activeDeviceCount = activations.length;
  const deviceUsage = license
    ? fmt(d.account.deviceUsage, { used: activeDeviceCount, max: maxDeviceCount })
    : d.account.deviceUsageUnavailable;
  const deviceLimitHint = fmt(d.account.deviceLimitHint, { max: maxDeviceCount });

  let next = d.account.noRequestNext;
  if (paidLicenseActive) next = d.account.paidActiveBody;
  else if (freePilotActive) next = d.account.pilotActiveBody.replace("{date}", fmtDate(license?.pilot_ends_at));
  else if (license?.state === "upgrade_required") next = d.account.pilotExpiredBody;
  else if (accountAccessActive) next = d.account.approvedNext;
  else if (request?.status === "pending") next = d.account.pendingNext;
  else if (request?.status === "denied") next = d.account.deniedNext;

  const rotate = async () => {
    setBusy("rotate");
    setNotice(null);
    setActionError(null);
    try {
      const mode = await rotateLicenseKey();
      setNotice(mode === "generated" ? d.account.keyGenerated : d.account.keyRotated);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not rotate license key.");
    } finally {
      setBusy(null);
    }
  };

  const copyKey = async () => {
    if (!generatedLicenseKey) return;
    await navigator.clipboard.writeText(generatedLicenseKey);
    setNotice(d.account.keyCopied);
  };

  const manageStripe = async () => {
    setBusy("stripe-portal");
    setNotice(null);
    setActionError(null);
    try {
      const url = await createCustomerPortal();
      window.location.href = url;
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not open billing portal.");
    } finally {
      setBusy(null);
    }
  };

  const revoke = async (activationId: string) => {
    setBusy(activationId);
    setNotice(null);
    setActionError(null);
    try {
      await revokeDevice(activationId);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not revoke device.");
    } finally {
      setBusy(null);
    }
  };

  const activateHelper = async () => {
    setBusy("helper-activation");
    setNotice(null);
    setActionError(null);
    setShowHelperFallback(false);
    try {
      const link = await createActivationTicket();
      const sentToRunningHelper = await sendActivationToLocalHelper(link.activationUrl, helperActivationIntent.helperPort);
      if (sentToRunningHelper) {
        setNotice(d.account.helperActivationSent);
      } else {
        window.location.href = link.activationUrl;
        setShowHelperFallback(true);
        setNotice(d.account.helperActivationOpened);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not create a Helper activation link.");
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    if (
      !helperActivationIntent.requested ||
      autoHelperActivationAttempted ||
      busy ||
      !helperCanActivate
    ) {
      return;
    }
    setAutoHelperActivationAttempted(true);
    void activateHelper();
  });

  return (
    <>
      <Nav />
      <main className="section">
        <div className="container account-layout">
          <div>
            <span className="eyebrow">{d.account.eyebrow}</span>
            <h1 className="display" style={{ marginTop: 14 }}>{d.account.title}</h1>
            <p className="lede" style={{ marginTop: 18 }}>{d.account.lede}</p>
          </div>

          <div className="note-card">
            {!configured ? (
              <>
                <h3>{d.common.notConfigured}</h3>
                <p>{d.common.notConfiguredBody}</p>
              </>
            ) : loading || statusLoading ? (
              <p>{d.common.loading}</p>
            ) : !user ? (
              <div className="account-signed-out">
                <h3>{d.account.signedOut}</h3>
                <p>{d.account.signedOutBody}</p>
                <a className="btn btn-signal" href="/login/">{d.common.goLogin}</a>
              </div>
            ) : (
              <>
                <div className="account-list">
                  <Row label={d.account.email} value={profile?.email ?? user.email ?? "-"} />
                  <Row label={d.account.requestStatus} value={requestStatus} />
                  <Row label={d.account.accessPath} value={labelFor<AccessPath>(license?.access_path, d.account.accessPaths, d.account.noLicense)} />
                  <Row label={d.account.licenseState} value={labelFor<LicenseState>(license?.state, d.account.licenseStates, d.account.noEntitlement)} />
                  <Row label={d.account.pilotEnd} value={fmtDate(license?.pilot_ends_at ?? activeEntitlement?.expires_at)} />
                  <Row label={d.account.trialEnd} value={fmtDate(license?.trial_ends_at)} />
                  <Row label={d.account.nextBilling} value={fmtDate(nextBilling)} />
                  <Row label={d.account.provider} value={providerStatus} />
                  <Row label={d.account.graceEnd} value={fmtDate(license?.grace_ends_at)} />
                  <Row label={d.account.supportUntil} value={fmtDate(license?.support_until)} />
                </div>

                <section className="status-card" style={{ marginTop: 22 }}>
                  <div className="account-section-head">
                    <div>
                      <h3>{d.account.helperActivation}</h3>
                      <p className="price-note">
                        {helperCanActivate ? d.account.helperActivationBody : d.account.helperActivationUnavailable}
                      </p>
                    </div>
                    <div className="account-section-actions">
                      <a className="btn btn-ghost btn-sm" href="/download/">{d.account.downloadHelper}</a>
                      <button
                        className="btn btn-signal btn-sm"
                        type="button"
                        disabled={busy === "helper-activation" || !helperCanActivate}
                        onClick={() => void activateHelper()}
                      >
                        {busy === "helper-activation" ? d.account.helperActivating : d.account.activateHelper}
                      </button>
                    </div>
                  </div>
                  {showHelperFallback && (
                    <p className="price-note" style={{ textAlign: "start", marginTop: 6 }}>{d.account.helperActivationFallback}</p>
                  )}
                </section>

                <section className="status-card" style={{ marginTop: 22 }}>
                  <h3>{d.account.licenseKey}</h3>
                  {generatedLicenseKey ? (
                    <>
                      <div className="license-key-box">
                        <code>{generatedLicenseKey}</code>
                        <button className="btn btn-ghost btn-sm" type="button" onClick={() => void copyKey()}>
                          {d.account.copyKey}
                        </button>
                      </div>
                      <p className="price-note" style={{ textAlign: "start", marginTop: 12 }}>{d.account.keyOneTime}</p>
                    </>
                  ) : (
                    <p>{hasStoredLicenseKey ? d.account.keyExists : d.account.noLicenseKey}</p>
                  )}
                  {hasStoredLicenseKey && (
                    <p className="price-note" style={{ textAlign: "start", marginTop: 12 }}>{d.account.rotationWarning}</p>
                  )}
                  <button className="btn btn-signal" type="button" disabled={busy === "rotate"} onClick={() => void rotate()}>
                    {hasStoredLicenseKey ? d.account.rotateKey : d.account.generateKey}
                  </button>
                </section>

                <section className="status-card" style={{ marginTop: 22 }}>
                  <div className="account-section-head">
                    <div>
                      <h3>{d.account.devices}</h3>
                      <p className="price-note">{deviceUsage}</p>
                    </div>
                  </div>
                  {activations.length ? (
                    <div className="device-list">
                      {activations.map((activation) => (
                        <div className="device-row" key={activation.id}>
                          <span>
                            <b>{activation.device_name || activation.device_id}</b>
                            {activation.device_name && <small>{activation.device_id}</small>}
                            <small>{fmtDate(activation.last_seen_at ?? activation.created_at)}</small>
                          </span>
                          <button
                            className="btn btn-ghost btn-sm"
                            type="button"
                            disabled={busy === activation.id}
                            onClick={() => void revoke(activation.id)}
                          >
                            {d.account.revokeDevice}
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p>{d.account.noDevices}</p>
                  )}
                  {license && (
                    <p className="price-note" style={{ textAlign: "start", marginTop: 14 }}>{deviceLimitHint}</p>
                  )}
                </section>

                {stripeUiEnabled() && subscription?.provider === "stripe" && (
                  <button
                    className="btn btn-ghost"
                    type="button"
                    disabled={busy === "stripe-portal"}
                    onClick={() => void manageStripe()}
                  >
                    {d.account.manageStripe}
                  </button>
                )}

                {(subscription?.provider === "paypal" || paymentOrder?.provider === "paypal") && (
                  <p className="price-note" style={{ textAlign: "start" }}>{d.account.managePaypal}</p>
                )}

                {notice && <p className="form-success">{notice}</p>}
                {actionError && <p className="form-error">{actionError}</p>}

                <div className="status-card" style={{ marginTop: 22 }}>
                  <h3>{paidLicenseActive ? d.account.paidActiveTitle : accountAccessActive ? d.access.entitledTitle : d.account.nextSteps}</h3>
                  <p>{paidLicenseActive ? d.account.paidActiveBody : accountAccessActive ? d.common.approvedCopy : next}</p>
                </div>

                <div className="hero-actions" style={{ justifyContent: "flex-start" }}>
                  {!request && !accountAccessActive && <a className="btn btn-signal" href="/early-access/">{d.common.requestSandbox}</a>}
                  <a className="btn btn-ghost" href="/pricing/">{d.nav.pricing}</a>
                  <a className="btn btn-ghost" href={`mailto:${site.support.email}`}>{d.common.supportEmail}</a>
                  <button className="btn btn-ghost" type="button" onClick={() => void signOut()}>{d.common.signOut}</button>
                </div>

                <p className="price-note" style={{ textAlign: "start" }}>{d.common.deletion}</p>
              </>
            )}
          </div>
        </div>
      </main>
      <Footer />
    </>
  );
}
