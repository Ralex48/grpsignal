"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale } from "./LocaleProvider";
import { locales, translations, type Locale } from "@/lib/translations";
import { publicPath, type PublicPage } from "@/lib/routes";

function currentPublicPage(pathname: string): PublicPage | null {
  const parts = pathname.split("/").filter(Boolean);
  const first = parts[0];
  const withoutLocale = first === "ru" || first === "es" || first === "ar" ? parts.slice(1) : parts;
  const page = withoutLocale[0] ?? "";
  if (page === "") return "home";
  if (page === "download" || page === "pricing" || page === "faq") return page;
  return null;
}

export function LanguageSwitcher({ localeOverride }: { localeOverride?: Locale }) {
  const { locale, setLocale, d } = useLocale();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const activeLocale = localeOverride ?? locale;
  const activeDict = localeOverride ? translations[localeOverride] : d;
  const activeLabel = locales.find((item) => item.code === activeLocale)?.label ?? activeLocale;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const changeLocale = (next: Locale) => {
    setLocale(next);
    setOpen(false);
    const page = currentPublicPage(window.location.pathname);
    if (page) window.location.href = publicPath(page, next);
  };

  return (
    <div className={`lang-switch ${open ? "open" : ""}`} title={activeDict.a11y.language} ref={rootRef}>
      <button
        className="lang-switch-trigger"
        type="button"
        aria-label={activeDict.a11y.language}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="10" />
          <path d="M2 12h20" />
          <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10Z" />
        </svg>
        <span>{activeLabel}</span>
        <svg className="lang-caret" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m4 6 4 4 4-4" />
        </svg>
      </button>
      {open && (
        <div className="lang-menu" role="menu" aria-label={activeDict.a11y.language}>
          {locales.map((item) => (
            <button
              className={`lang-menu-item ${item.code === activeLocale ? "active" : ""}`}
              key={item.code}
              type="button"
              role="menuitemradio"
              aria-checked={item.code === activeLocale}
              onClick={() => changeLocale(item.code)}
            >
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
