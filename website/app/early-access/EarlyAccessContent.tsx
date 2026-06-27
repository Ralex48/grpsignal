"use client";

import { Nav } from "../components/Nav";
import { Footer } from "../components/Footer";
import { EarlyAccessRequest } from "../components/EarlyAccessRequest";
import { useLocale } from "../components/LocaleProvider";

export function EarlyAccessContent() {
  const { d } = useLocale();
  return (
    <>
      <Nav active="home" />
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
            <EarlyAccessRequest />
          </div>
        </section>
      </main>
      <Footer />
    </>
  );
}
