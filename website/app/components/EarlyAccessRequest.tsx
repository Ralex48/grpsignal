"use client";

import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { site } from "@/lib/site";
import { localizedPath } from "@/lib/routes";
import { translations, type Locale } from "@/lib/translations";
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

export function EarlyAccessRequest({ localeOverride }: { localeOverride?: Locale }) {
  const { d: contextDict, locale } = useLocale();
  const activeLocale = localeOverride ?? locale;
  const d = localeOverride ? translations[localeOverride] : contextDict;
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
      setError(err instanceof Error && err.message === "upgrade_required"
        ? d.access.upgradeRequired
        : d.access.activationError);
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
        cta={<a className="btn btn-signal" href={`${localizedPath("login", activeLocale)}?next=${encodeURIComponent(localizedPath("earlyAccess", activeLocale))}`}>{d.common.goLogin}</a>}
      />
    );
  }

  if (activeLicense || activeEntitlement) {
    return (
      <StateCard
        title={d.access.entitledTitle}
        body={d.common.approvedCopy}
        cta={<a className="btn btn-ghost" href={localizedPath("account", activeLocale)}>{d.common.openAccount}</a>}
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
