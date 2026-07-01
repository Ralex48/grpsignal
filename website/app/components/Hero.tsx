"use client";

import { useEffect, useState } from "react";
import { site } from "@/lib/site";
import { localizedPath } from "@/lib/routes";
import { fmt } from "@/lib/translations";
import { useLocale } from "./LocaleProvider";
import { translations, type Locale } from "@/lib/translations";
import { Telegram, Shield, Lock, Zap } from "./Icons";

const alertIcons = {
  telegram: Telegram,
};

function AiFlow({ active, localeOverride }: { active: number; localeOverride?: Locale }) {
  const { d: contextDict } = useLocale();
  const d = localeOverride ? translations[localeOverride] : contextDict;
  const alert = d.hero.alerts[active] ?? d.hero.alerts[0];
  const ActiveIcon = alertIcons[alert.source];
  const sources = [
    { Icon: Telegram, title: "Telegram", detail: d.hero.flowSources.telegram },
  ];

  return (
    <div className="ai-flow-stage" dir="ltr" aria-label={d.a11y.localAiFlow}>
      <div className="radar ai-radar" aria-hidden="true">
        <span className="radar-ring" />
        <span className="radar-ring r2" />
        <span className="radar-ring r3" />
        <span className="radar-ring r4" />
        <span className="radar-sweep" />
        <span className="pulse" style={{ top: "20%", right: "16%" }} />
      </div>
      <div className="ai-flow-rail" aria-hidden="true">
        <span />
      </div>

      <div className="ai-source-stack">
        {sources.map(({ Icon, title, detail }) => (
          <div className="ai-source-card" key={title}>
            <Icon size={16} />
            <span>
              <b>{title}</b>
              <small>{detail}</small>
            </span>
          </div>
        ))}
      </div>

      <div className="ai-node">
        <span>AI</span>
        <b>{d.hero.aiReview}</b>
        <small>{d.hero.modelWorkflow}</small>
      </div>

      <div className="ai-result-card">
        <div className="alert-top">
          <ActiveIcon size={15} />
          <span>{alert.group}</span>
          <span className="alert-badge">{d.hero.matchBadge}</span>
        </div>
        <p className="alert-body" dir="auto">
          {alert.body.map((part, index) =>
            part.mark ? <mark key={`${part.text}-${index}`}>{part.text}</mark> : <span key={`${part.text}-${index}`}>{part.text}</span>
          )}
        </p>
        <div className="alert-meta">
          <span>{alert.matched}</span>
          <span>{alert.ago}</span>
        </div>
      </div>
    </div>
  );
}

export function Hero({ localeOverride }: { localeOverride?: Locale }) {
  const { d: contextDict, locale } = useLocale();
  const activeLocale = localeOverride ?? locale;
  const d = localeOverride ? translations[localeOverride] : contextDict;
  const days = site.pricing.trialDays;
  const [active, setActive] = useState(0);

  useEffect(() => {
    const t = setInterval(() => setActive((i) => (i + 1) % translations.en.hero.alerts.length), 4200);
    return () => clearInterval(t);
  }, []);

  return (
    <section className={`hero hero-locale-${activeLocale}`} id="top">
      <div className="container">
        <div className="hero-grid">
          <div className="hero-visual reveal" style={{ animationDelay: "0.05s" }}>
            <AiFlow active={active} localeOverride={localeOverride} />
          </div>

          <div className="hero-copy">
            <span className="eyebrow reveal" style={{ animationDelay: "0.14s" }}>
              {d.hero.eyebrow}
            </span>
            <h1 className="display reveal" style={{ animationDelay: "0.2s" }}>
              <span className="hero-title-line hero-title-brand" dir="ltr">{d.hero.title1}</span>
              <span className="hero-title-line">
                {d.hero.title2}<em>{d.hero.titleEm}</em>.
              </span>
            </h1>
            <p className="hero-lede reveal" style={{ animationDelay: "0.28s" }}>
              {d.hero.lede}
            </p>

            <div className="hero-actions reveal" style={{ animationDelay: "0.36s" }}>
              <a className="btn btn-on-dark btn-lg" href={localizedPath("earlyAccess", activeLocale)}>
                <Zap size={18} /> {fmt(d.hero.ctaStart, { days })}
              </a>
              <a className="btn btn-ghost-dark btn-lg" href="#how">{d.hero.ctaHow}</a>
            </div>

            <div className="hero-trust reveal" style={{ animationDelay: "0.44s" }}>
              <span><Shield size={16} /> {d.hero.trustCard}</span>
              <span><Lock size={16} /> {d.hero.trustLocal}</span>
              <span><Telegram size={16} /> {d.hero.trustTg}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Stat strip */}
      <div className="strip">
        <div className="container">
          <div className="strip-grid">
            {[
              { n: "< 1s", l: d.hero.stat1 },
              { n: "18", l: d.hero.stat2 },
              { n: "AI", l: d.hero.stat3 },
              { n: "0", l: d.hero.stat4 },
            ].map((s) => (
              <div key={s.l}>
                <div className="num">{s.n}</div>
                <div className="lab">{s.l}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
