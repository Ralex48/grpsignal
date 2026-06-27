"use client";

import { SubHeader } from "@/app/components/SubHeader";
import { Footer } from "@/app/components/Footer";
import { useLocale } from "@/app/components/LocaleProvider";
import { fmt } from "@/lib/translations";
import { site } from "@/lib/site";

export function PrivacyContent() {
  const { d } = useLocale();
  const vars = { brand: site.brand };

  return (
    <>
      <SubHeader />
      <main className="section">
        <div className="container prose">
          <span className="eyebrow">{d.legal.privacy.eyebrow}</span>
          <h1 className="display" style={{ marginTop: 14 }}>{d.legal.privacy.title}</h1>

          {d.legal.privacy.sections.map((section) => (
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

          <h2>{d.footer.contact}</h2>
          <p>{d.legal.privacy.contact} <a href={`mailto:${site.support.email}`}>{site.support.email}</a></p>
        </div>
      </main>
      <Footer />
    </>
  );
}
