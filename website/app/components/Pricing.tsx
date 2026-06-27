"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { site } from "@/lib/site";
import { fmt } from "@/lib/translations";
import { useLocale } from "./LocaleProvider";
import { Check } from "./Icons";

export function Pricing() {
  const [annual, setAnnual] = useState(true);
  const { d, locale } = useLocale();
  const p = site.pricing;
  const vars = { days: p.trialDays, pct: p.annual.savePct };

  // Slider tracks the active button's real geometry (labels differ in width).
  const monthlyRef = useRef<HTMLButtonElement>(null);
  const annualRef = useRef<HTMLButtonElement>(null);
  const [slider, setSlider] = useState<{ left: number; width: number }>({ left: 0, width: 0 });

  useLayoutEffect(() => {
    const measure = () => {
      const el = annual ? annualRef.current : monthlyRef.current;
      if (el) setSlider({ left: el.offsetLeft, width: el.offsetWidth });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [annual, locale]);

  return (
    <section className="section" id="pricing">
      <div className="container">
        <div className="section-head" style={{ textAlign: "center", margin: "0 auto" }}>
          <span className="eyebrow">{d.pricing.eyebrow}</span>
          <h2 className="display">{d.pricing.title}</h2>
          <p className="lede" style={{ margin: "20px auto 0" }}>
            {fmt(d.pricing.lede, vars)}
          </p>
        </div>

        {/* Toggle */}
        <div style={{ display: "flex", justifyContent: "center", marginTop: 36 }}>
          <div className="toggle-host">
            <div className="price-toggle" role="tablist" aria-label={d.a11y.billingPeriod}>
              <span className="slider" style={{ left: slider.left, width: slider.width }} />
              <button ref={monthlyRef} role="tab" aria-selected={!annual} className={!annual ? "on" : ""} onClick={() => setAnnual(false)}>
                {d.pricing.monthly}
              </button>
              <button ref={annualRef} role="tab" aria-selected={annual} className={annual ? "on" : ""} onClick={() => setAnnual(true)}>
                {d.pricing.annual} <span className="save-flag" style={{ marginInlineStart: 6 }}>−{p.annual.savePct}%</span>
              </button>
            </div>
          </div>
        </div>

        {/* Single plan card */}
        <div style={{ maxWidth: 480, margin: "40px auto 0" }}>
          <div className="plan featured">
            <span className="tag">{d.pricing.tag}</span>
            <h3>{d.pricing.plan}</h3>
            <div className="amount">
              {annual ? p.annual.label : p.monthly.label}
              <sub>&nbsp;{d.pricing.perMo}</sub>
            </div>
            <p className="sub">
              {annual ? fmt(d.pricing.subAnnual, vars) : d.pricing.subMonthly}
            </p>

            <ul>
              {d.pricing.features.map((f) => (
                <li key={f}>
                  <Check size={18} /> <span>{f}</span>
                </li>
              ))}
            </ul>

            <a className="btn btn-signal btn-lg" href="#install">
              {fmt(annual ? d.pricing.ctaAnnual : d.pricing.ctaMonthly, vars)}
            </a>
            <p className="price-note" style={{ marginTop: 16 }}>
              {fmt(annual ? d.pricing.noteAnnual : d.pricing.noteMonthly, vars)}
            </p>
          </div>
        </div>

        <p className="price-note">{d.pricing.compareNote}</p>
      </div>
    </section>
  );
}
