"use client";

import { SubHeader } from "@/app/components/SubHeader";
import { Footer } from "@/app/components/Footer";
import { useLocale } from "@/app/components/LocaleProvider";
import { localizedPath } from "@/lib/routes";
import { site } from "@/lib/site";

export function CancelContent() {
  const { d, locale } = useLocale();
  return (
    <>
      <SubHeader />
      <main className="section">
        <div className="container center-stage">
          <div style={{ maxWidth: 540 }}>
            <span className="big-tick warn" aria-hidden="true">
              <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                <circle cx="12" cy="12" r="9" /><path d="M12 8v5" /><path d="M12 16h.01" />
              </svg>
            </span>
            <h1 className="display">{d.billing.cancelTitle}</h1>
            <p className="lede" style={{ margin: "18px auto 0" }}>{d.billing.cancelLede}</p>

            <div className="hero-actions" style={{ justifyContent: "center", marginTop: 28 }}>
              <a className="btn btn-signal" href={localizedPath("pricing", locale)}>{d.billing.backPricing}</a>
              <a className="btn btn-ghost" href={localizedPath("earlyAccess", locale)}>{d.nav.earlyAccess}</a>
              <a className="btn btn-ghost" href={`mailto:${site.support.email}`}>{d.billing.askBtn}</a>
            </div>
            <p className="price-note" style={{ marginTop: 22 }}>{d.billing.changedMind}</p>
          </div>
        </div>
      </main>
      <Footer />
    </>
  );
}
