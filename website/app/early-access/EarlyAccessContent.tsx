"use client";

import { dirFor, translations, type Locale } from "@/lib/translations";
import { useEffect } from "react";
import { Nav } from "../components/Nav";
import { Footer } from "../components/Footer";
import { EarlyAccessRequest } from "../components/EarlyAccessRequest";
import { useLocale } from "../components/LocaleProvider";

export function EarlyAccessContent({ localeOverride }: { localeOverride?: Locale }) {
  const { d: contextDict, locale, setLocale } = useLocale();
  const activeLocale = localeOverride ?? locale;
  const d = localeOverride ? translations[localeOverride] : contextDict;

  useEffect(() => {
    if (!localeOverride) return;
    setLocale(localeOverride);
    document.documentElement.lang = localeOverride;
    document.documentElement.dir = dirFor(localeOverride);
    try {
      localStorage.setItem("gs-locale", localeOverride);
    } catch {}
  }, [localeOverride, setLocale]);

  return (
    <>
      <Nav active="home" localeOverride={localeOverride} />
      <main>
        <section className="section page-hero">
          <div className="container">
            <span className="eyebrow">{d.access.eyebrow}</span>
            <h1 className="display">{d.access.title}</h1>
            <p className="lede">{d.access.lede}</p>
          </div>
        </section>
        <section className="section section--tight">
          <div className="container access-wrap">
            <div className="note-card">
              <h2>{d.access.formTitle}</h2>
              <p>{d.access.formHelp}</p>
              <p>{d.common.deletion}</p>
            </div>
            <EarlyAccessRequest localeOverride={localeOverride ?? activeLocale} />
          </div>
        </section>
      </main>
      <Footer localeOverride={localeOverride} />
    </>
  );
}
