"use client";

import { SubHeader } from "@/app/components/SubHeader";
import { Footer } from "@/app/components/Footer";
import { useLocale } from "@/app/components/LocaleProvider";
import { fmt } from "@/lib/translations";
import { site } from "@/lib/site";

export function TermsContent() {
  const { d } = useLocale();
  const vars = {
    annual: site.pricing.annual.label,
    annualNote: site.pricing.annual.billedNote,
    brand: site.brand,
    days: site.pricing.trialDays,
    monthly: site.pricing.monthly.label,
    pct: site.pricing.annual.savePct,
  };

  return (
    <>
      <SubHeader />
      <main className="section">
        <div className="container prose">
          <span className="eyebrow">{d.legal.terms.eyebrow}</span>
          <h1 className="display" style={{ marginTop: 14 }}>{d.legal.terms.title}</h1>

          {d.legal.terms.sections.map((section) => (
            <section key={section.h}>
              <h2>{section.h}</h2>
              {section.paragraphs.map((paragraph) => (
                <p key={paragraph}>{fmt(paragraph, vars)}</p>
              ))}
              {section.bullets.length > 0 && (
                <ul>
                  {section.bullets.map((bullet) => (
                    <li key={bullet}>{fmt(bullet, vars)}</li>
                  ))}
                </ul>
              )}
            </section>
          ))}

          <h2>{d.legal.terms.contact}</h2>
          <p><a href={`mailto:${site.support.email}`}>{site.support.email}</a></p>
        </div>
      </main>
      <Footer />
    </>
  );
}
