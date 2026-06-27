"use client";

import { useEffect, useState } from "react";
import { Logo } from "./Logo";
import { LanguageSwitcher } from "./LanguageSwitcher";
import { useLocale } from "./LocaleProvider";
import { publicPath, type PublicPage } from "@/lib/routes";
import { translations, type Locale } from "@/lib/translations";

export function Nav({
  active,
  localeOverride,
}: {
  active?: PublicPage;
  localeOverride?: Locale;
}) {
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  const { d: contextDict, locale } = useLocale();
  const activeLocale = localeOverride ?? locale;
  const d = localeOverride ? translations[localeOverride] : contextDict;

  const links = [
    { page: "home" as const, href: publicPath("home", activeLocale), label: d.nav.home },
    { page: "pricing" as const, href: publicPath("pricing", activeLocale), label: d.nav.pricing },
    { page: "faq" as const, href: publicPath("faq", activeLocale), label: d.nav.faq },
    { page: "download" as const, href: publicPath("download", activeLocale), label: d.nav.download },
  ];

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    document.body.style.overflow = open ? "hidden" : "";
  }, [open]);

  return (
    <header className={`nav ${scrolled ? "scrolled" : ""} ${open ? "menu-open" : ""}`}>
      <div className="container nav-inner">
        <a href={publicPath("home", activeLocale)} aria-label={d.a11y.home}><Logo /></a>

        <nav className="nav-links" aria-label={d.a11y.primaryNav}>
          {links.map((l) => (
            <a key={l.href} href={l.href} className={active === l.page ? "active" : undefined}>
              {l.label}
            </a>
          ))}
        </nav>

        <div className="nav-cta">
          <LanguageSwitcher localeOverride={localeOverride} />
          <button
            className="btn nav-burger btn-ghost"
            aria-label={d.a11y.menu}
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            style={{ padding: "10px 12px" }}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              {open ? <><line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" /></> : <><line x1="3" y1="7" x2="21" y2="7" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="17" x2="21" y2="17" /></>}
            </svg>
          </button>
        </div>
      </div>

      <div className={`mobile-menu ${open ? "open" : ""}`}>
        {links.map((l) => (
          <a key={l.href} href={l.href} onClick={() => setOpen(false)}>{l.label}</a>
        ))}
      </div>
    </header>
  );
}
