"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { site } from "@/lib/site";
import { useAuth } from "./AuthProvider";
import { useLocale } from "./LocaleProvider";

function StateCard({
  title,
  body,
  cta,
}: {
  title: string;
  body: string;
  cta?: ReactNode;
}) {
  return (
    <div className="status-card">
      <h3>{title}</h3>
      <p>{body}</p>
      {cta}
    </div>
  );
}

export function EarlyAccessRequest() {
  const { d } = useLocale();
  const {
    configured,
    loading,
    statusLoading,
    user,
    entitlements,
    licenses,
    activatePilotAccess,
  } = useAuth();
  const [activating, setActivating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attemptedActivation = useRef(false);
  const continuedToHelperActivation = useRef(false);
  const helperActivationQuery = useMemo(() => {
    if (typeof window === "undefined") return "";
    const source = new URLSearchParams(window.location.search);
    if (source.get("activateHelper") !== "1") return "";
    const target = new URLSearchParams({ activateHelper: "1" });
    const helperPort = Number(source.get("helperPort"));
    if (Number.isInteger(helperPort) && helperPort >= 1024 && helperPort <= 65535) {
      target.set("helperPort", String(helperPort));
    }
    return `?${target.toString()}`;
  }, []);

  const activeEntitlement = entitlements.find((e) => e.status === "active");
  const activeLicense = licenses.find((license) =>
    license.state === "active_paid" ||
    license.state === "trial_limited" ||
    (license.state === "free_sandbox" && (!license.pilot_ends_at || Date.parse(license.pilot_ends_at) > Date.now()))
  );

  const activate = async () => {
    attemptedActivation.current = true;
    setActivating(true);
    setError(null);
    try {
      await activatePilotAccess();
    } catch (err) {
      const message = err instanceof Error ? err.message : d.access.activationError;
      setError(message === "upgrade_required" ? d.access.upgradeRequired : message);
    } finally {
      setActivating(false);
    }
  };

  useEffect(() => {
    if (
      configured &&
      !loading &&
      !statusLoading &&
      user &&
      !activeLicense &&
      !activeEntitlement &&
      !attemptedActivation.current
    ) {
      void activate();
    }
  });

  useEffect(() => {
    if (
      helperActivationQuery &&
      (activeLicense || activeEntitlement) &&
      !continuedToHelperActivation.current
    ) {
      continuedToHelperActivation.current = true;
      window.location.href = `/account/${helperActivationQuery}`;
    }
  });

  if (!configured) {
    return (
      <StateCard
        title={d.common.notConfigured}
        body={d.common.notConfiguredBody}
        cta={<a className="btn btn-ghost" href={`mailto:${site.support.email}`}>{d.common.supportEmail}</a>}
      />
    );
  }

  if (loading || statusLoading) {
    return <StateCard title={d.common.loading} body={d.access.activationBody} />;
  }

  if (!user) {
    return (
      <StateCard
        title={d.login.title}
        body={d.login.lede}
        cta={<a className="btn btn-signal" href={`/login/?next=${encodeURIComponent(`/early-access/${helperActivationQuery}`)}`}>{d.common.goLogin}</a>}
      />
    );
  }

  if (activeLicense || activeEntitlement) {
    return (
      <StateCard
        title={d.access.entitledTitle}
        body={d.common.approvedCopy}
        cta={<a className="btn btn-ghost" href={`/account/${helperActivationQuery}`}>{d.common.openAccount}</a>}
      />
    );
  }

  return (
    <div className="status-card">
      <h3>{activating ? d.access.activatingTitle : d.access.activationTitle}</h3>
      <p>{d.access.activationBody}</p>
      {error && <p className="form-error">{error}</p>}
      <button className="btn btn-signal btn-lg" type="button" onClick={() => void activate()} disabled={activating}>
        {activating ? d.access.activating : d.access.activate}
      </button>
    </div>
  );
}
