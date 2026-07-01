"use client";

import { site } from "@/lib/site";
import { dirFor, translations, type Locale } from "@/lib/translations";
import { localizedPath, publicPath } from "@/lib/routes";
import { useEffect, useLayoutEffect, useState } from "react";
import type { ReactNode } from "react";
import { useAuth } from "./AuthProvider";
import { useLocale } from "./LocaleProvider";
import { Nav } from "./Nav";
import { Footer } from "./Footer";
import { Hero } from "./Hero";
import { LiveDemo } from "./LiveDemo";
import { FoundingAccess } from "./FoundingAccess";
import { Faq } from "./Faq";
import { Reveal } from "./Reveal";
import { Check, Globe, Lock, Shield, Sliders, Zap } from "./Icons";

function Shell({
  active,
  children,
  locale = "en",
}: {
  active: "home" | "download" | "pricing" | "faq";
  children: ReactNode;
  locale?: Locale;
}) {
  const { setLocale } = useLocale();
  useLayoutEffect(() => {
    setLocale(locale);
    document.documentElement.lang = locale;
    document.documentElement.dir = dirFor(locale);
    try {
      localStorage.setItem("gs-locale", locale);
    } catch {}
  }, [locale, setLocale]);

  return (
    <>
      <Nav active={active} localeOverride={locale} />
      <main>{children}</main>
      <Footer localeOverride={locale} />
    </>
  );
}

function AccessStatusCallout({ locale = "en" }: { locale?: Locale }) {
  const d = translations[locale];
  const { configured, loading, user, entitlements, licenses, statusLoading } = useAuth();
  const activeEntitlement = entitlements.find((e) => e.status === "active");
  const activeLicense = licenses.find((license) =>
    license.state === "active_paid" ||
    license.state === "trial_limited" ||
    (license.state === "free_sandbox" && (!license.pilot_ends_at || Date.parse(license.pilot_ends_at) > Date.now()))
  );

  if (!configured) {
    return (
      <div className="status-card">
        <h3>{d.common.notConfigured}</h3>
        <p>{d.common.notConfiguredBody}</p>
        <a className="btn btn-ghost" href={`mailto:${site.support.email}`}>{d.common.supportEmail}</a>
      </div>
    );
  }

  if (loading || statusLoading) {
    return (
      <div className="status-card">
        <h3>{d.common.loading}</h3>
        <p>{d.common.supportManual}</p>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="status-card">
        <h3>{d.nav.earlyAccess}</h3>
        <p>{d.common.supportManual}</p>
        <a className="btn btn-signal" href={`${localizedPath("login", locale)}?next=${encodeURIComponent(localizedPath("earlyAccess", locale))}`}>{d.common.goLogin}</a>
      </div>
    );
  }

  if (activeLicense || activeEntitlement) {
    return (
      <div className="status-card status-card--ok">
        <h3>{d.access.entitledTitle}</h3>
        <p>{d.common.approvedCopy}</p>
        <a className="btn btn-ghost" href={localizedPath("account", locale)}>{d.common.openAccount}</a>
      </div>
    );
  }

  return (
    <div className="status-card">
      <h3>{d.access.activationTitle}</h3>
      <p>{d.access.noRequestBody}</p>
      <a className="btn btn-signal" href={localizedPath("earlyAccess", locale)}>{d.common.requestSandbox}</a>
    </div>
  );
}

export function HomePage({ locale = "en" }: { locale?: Locale }) {
  const d = translations[locale];
  const valueIcons = [Lock, Shield, Sliders, Globe];

  return (
    <Shell active="home" locale={locale}>
      <Hero localeOverride={locale} />
      <LiveDemo localeOverride={locale} />

      <section className="section" id="how">
        <div className="container">
          <Reveal className="section-head">
            <span className="eyebrow">{d.home.howEyebrow}</span>
            <h2 className="display">{d.home.howTitle}</h2>
            <p className="lede">{d.home.howLede}</p>
          </Reveal>
          <div className="steps" style={{ marginTop: 48 }}>
            {d.home.howSteps.map((step, index) => (
              <Reveal key={step.h} className="step" delay={((index % 3) + 1) as 1 | 2 | 3}>
                <span className="bar" aria-hidden="true" />
                <h3>{step.h}</h3>
                <p>{step.p}</p>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      <section className="section section--tight" style={{ background: "var(--paper-2)" }}>
        <div className="container">
          <Reveal className="section-head">
            <span className="eyebrow">{d.home.valueEyebrow}</span>
            <h2 className="display">{d.home.valueTitle}</h2>
          </Reveal>
          <div className="grid grid-4" style={{ marginTop: 40 }}>
            {d.home.valueCards.map((card, index) => {
              const Icon = valueIcons[index % valueIcons.length];
              return (
                <Reveal key={card.h} className="card" delay={((index % 3) + 1) as 1 | 2 | 3}>
                  <span className="ic"><Icon size={22} /></span>
                  <h3>{card.h}</h3>
                  <p>{card.p}</p>
                </Reveal>
              );
            })}
          </div>
        </div>
      </section>

      <section className="section">
        <div className="container">
          <div className="split">
            <Reveal>
              <span className="eyebrow">{d.nav.privacy}</span>
              <h2 className="display" style={{ marginTop: 18 }}>{d.home.privacyTitle}</h2>
              <p className="lede" style={{ marginTop: 20 }}>{d.home.privacyLede}</p>
              <div className="hero-actions" style={{ justifyContent: "flex-start" }}>
                <a className="btn btn-ghost" href={publicPath("faq", locale)}>{d.nav.faq}</a>
              </div>
            </Reveal>
            <Reveal delay={2}>
              <div className="panel-dark">
                <span className="eyebrow" style={{ color: "var(--signal-bright)" }}>{d.home.aiTitle}</span>
                <p className="lede" style={{ marginTop: 20 }}>{d.home.aiLede}</p>
                <ul className="checklist">
                  {d.home.aiChecklist.map((item) => (
                    <li key={item}>
                      <span className="tick"><Check size={15} /></span>
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </Reveal>
          </div>
        </div>
      </section>

      <section className="section section--tight">
        <div className="container">
          <Reveal>
            <div className="cta-band">
              <span className="eyebrow" style={{ color: "var(--signal-bright)" }}>{d.home.ctaEyebrow}</span>
              <h2 className="display" style={{ marginTop: 16 }}>{d.home.ctaTitle}</h2>
              <p className="lede">{d.home.ctaLede}</p>
              <div className="hero-actions">
                <a className="btn btn-on-dark btn-lg" href={localizedPath("earlyAccess", locale)}><Zap size={18} /> {d.hero.ctaStart}</a>
                <a className="btn btn-ghost-dark btn-lg" href={publicPath("pricing", locale)}>{d.nav.seePricing}</a>
              </div>
            </div>
          </Reveal>
        </div>
      </section>
    </Shell>
  );
}

export function DownloadPage({ locale = "en" }: { locale?: Locale }) {
  const d = translations[locale];
  const [detectedPlatform, setDetectedPlatform] = useState<string | null>(null);

  useEffect(() => {
    const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
    const platform = `${nav.userAgentData?.platform ?? ""} ${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`.toLowerCase();

    if (platform.includes("mac") || platform.includes("darwin")) {
      setDetectedPlatform("macOS");
    } else if (platform.includes("win")) {
      setDetectedPlatform("Windows");
    } else if (platform.includes("linux") || platform.includes("x11")) {
      setDetectedPlatform("Linux");
    }
  }, []);

  return (
    <Shell active="download" locale={locale}>
      <section className="section download-hero">
        <div className="container">
          <span className="download-kicker">{d.download.eyebrow}</span>
          <h1 className="display">{d.download.title}</h1>
          <p className="lede">{d.download.lede}</p>
          <p className="platform-detect-note">
            {detectedPlatform ? (
              <>
                {d.download.detectPrefix}: <b>{detectedPlatform}</b>
              </>
            ) : (
              d.download.detectUnknown
            )}
          </p>
        </div>
      </section>

      <section className="section section--tight">
        <div className="container">
          <div className="grid grid-3">
            {d.download.cards.map((card) => {
              const isDetected = detectedPlatform === card.h;
              const isExternal = "external" in card && card.external;
              return (
                <div className={`card platform-card ${isDetected ? "detected-platform" : ""}`} key={card.h}>
                  <span className={`tag ${card.badge === "Launch build" || isExternal ? "tag-ok" : ""}`}>
                    {isDetected ? d.download.detectPrefix : card.badge}
                  </span>
                  <span className="ic"><Globe size={22} /></span>
                  <h3>{card.h}</h3>
                  <p>{card.p}</p>
                  {"href" in card && card.href ? (
                    <div className="platform-card-actions">
                      <a
                        className="btn btn-signal"
                        href={card.href}
                        download={isExternal ? undefined : true}
                        target={isExternal ? "_blank" : undefined}
                        rel={isExternal ? "noopener noreferrer" : undefined}
                      >
                        {card.cta}
                      </a>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
          <div className="status-card" style={{ marginTop: 28 }}>
            <h2>{d.download.setupTitle}</h2>
            <p>{d.download.setupBody}</p>
            <div className="browser-extension-actions">
              {d.download.browserExtensions.map((extension) => (
                extension.href ? (
                  <a
                    className="browser-extension-button"
                    href={extension.href}
                    key={extension.name}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <span className="browser-extension-name">{extension.name}</span>
                    <span className="browser-extension-cta">{extension.cta}</span>
                    <span className="browser-extension-meta">{extension.meta}</span>
                  </a>
                ) : (
                  <span
                    className="browser-extension-button browser-extension-button--disabled"
                    key={extension.name}
                    aria-disabled="true"
                  >
                    <span className="browser-extension-name">{extension.name}</span>
                    <span className="browser-extension-cta">{extension.cta}</span>
                    <span className="browser-extension-meta">{extension.meta}</span>
                  </span>
                )
              ))}
            </div>
            <ul className="checklist" style={{ marginTop: 18 }}>
              {d.download.setupItems.map((item) => (
                <li key={item}>
                  <span className="tick"><Check size={15} /></span>
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="download-lower-grid">
            <AccessStatusCallout locale={locale} />
            <div className="version-history">
              <h2>{d.download.versionTitle}</h2>
              <div className="version-table-wrap">
                <table className="version-table">
                  <thead>
                    <tr>
                      {d.download.versionColumns.map((column) => (
                        <th key={column}>{column}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {d.download.versions.map((item) => (
                      <tr key={item.version}>
                        <td>{item.version}</td>
                        <td>{item.published}</td>
                        <td>{item.notes}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      </section>
    </Shell>
  );
}

export function PricingPage({ locale = "en" }: { locale?: Locale }) {
  return (
    <Shell active="pricing" locale={locale}>
      <FoundingAccess localeOverride={locale} />
    </Shell>
  );
}

export function FaqPage({ locale = "en" }: { locale?: Locale }) {
  const d = translations[locale];
  return (
    <Shell active="faq" locale={locale}>
      <section className="section page-hero">
        <div className="container">
          <span className="eyebrow">{d.faq.eyebrow}</span>
          <h1 className="display">{d.faq.title}</h1>
        </div>
      </section>
      <Faq localeOverride={locale} showHeader={false} />
      <section className="section section--tight">
        <div className="container">
          <AccessStatusCallout locale={locale} />
        </div>
      </section>
    </Shell>
  );
}
