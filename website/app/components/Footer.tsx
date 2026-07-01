"use client";

import { site } from "@/lib/site";
import { localizedPath, publicPath, type PublicPage } from "@/lib/routes";
import { translations, type Locale } from "@/lib/translations";
import { Logo } from "./Logo";
import { useLocale } from "./LocaleProvider";

export function Footer({ localeOverride }: { localeOverride?: Locale }) {
  const { d: contextDict, locale } = useLocale();
  const activeLocale = localeOverride ?? locale;
  const d = localeOverride ? translations[localeOverride] : contextDict;
  const path = (page: PublicPage) => publicPath(page, activeLocale);
  const privacyUrl = `${site.url}/privacy/`;
  const year = 2026; // static to keep build deterministic
  return (
    <footer className="footer">
      <div className="container">
        <div className="footer-grid">
          <div>
            <Logo />
            <p className="blurb">{d.footer.blurb}</p>
          </div>
          <div>
            <h4>{d.footer.product}</h4>
            <ul>
              <li><a href={path("home")}>{d.nav.home}</a></li>
              <li><a href={path("pricing")}>{d.nav.pricing}</a></li>
              <li><a href={path("faq")}>{d.nav.faq}</a></li>
              <li><a href={path("download")}>{d.nav.download}</a></li>
              <li><a href={localizedPath("earlyAccess", activeLocale)}>{d.nav.earlyAccess}</a></li>
            </ul>
          </div>
          <div>
            <h4>{d.footer.trust}</h4>
            <ul>
              <li><a href={privacyUrl} rel="privacy-policy">{d.footer.policy}</a></li>
              <li><a href="/terms/">{d.footer.terms}</a></li>
              <li><a href={path("faq")}>{d.nav.faq}</a></li>
            </ul>
          </div>
          <div>
            <h4>{d.footer.contact}</h4>
            <ul>
              <li><a href={`mailto:${site.support.email}`}>{site.support.email}</a></li>
              <li><a href="/support/">{d.common.supportEmail}</a></li>
            </ul>
          </div>
        </div>
        <div className="footer-bot">
          <span>© {year} {site.brand}. {site.domain}</span>
          <span style={{ fontFamily: "var(--font-mono)", fontSize: "0.78rem" }}>
            {d.footer.bottomNote}
          </span>
        </div>
      </div>
    </footer>
  );
}
