"use client";

import { useRef, useState } from "react";
import { site } from "@/lib/site";
import { fmt } from "@/lib/translations";
import { useLocale } from "./LocaleProvider";
import { translations, type Locale } from "@/lib/translations";

function Item({ q, a }: { q: string; a: string }) {
  const [open, setOpen] = useState(false);
  const inner = useRef<HTMLDivElement>(null);
  return (
    <div className={`faq-item ${open ? "open" : ""}`}>
      <button className="faq-q" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {q}
        <span className="pm" aria-hidden="true" />
      </button>
      <div
        className="faq-a"
        style={{ maxHeight: open ? inner.current?.scrollHeight ?? 600 : 0 }}
      >
        <div className="faq-a-inner" ref={inner}>{a}</div>
      </div>
    </div>
  );
}

export function Faq({
  localeOverride,
  showHeader = true,
}: {
  localeOverride?: Locale;
  showHeader?: boolean;
}) {
  const { d: contextDict } = useLocale();
  const d = localeOverride ? translations[localeOverride] : contextDict;
  const vars = { days: site.pricing.trialDays, pct: site.pricing.annual.savePct };
  return (
    <section className="section" id="faq">
      <div className="container">
        {showHeader && (
          <div className="section-head" style={{ textAlign: "center", margin: "0 auto 44px" }}>
            <span className="eyebrow">{d.faq.eyebrow}</span>
            <h2 className="display">{d.faq.title}</h2>
          </div>
        )}
        <div className="faq">
          {d.faq.items.map((f) => (
            <Item key={f.q} q={f.q} a={fmt(f.a, vars)} />
          ))}
        </div>
      </div>
    </section>
  );
}
