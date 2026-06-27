"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { translations, dirFor, type Dict, type Locale } from "@/lib/translations";

type Ctx = { locale: Locale; setLocale: (l: Locale) => void; d: Dict };

const LocaleCtx = createContext<Ctx>({ locale: "en", setLocale: () => {}, d: translations.en });

export function useLocale() {
  return useContext(LocaleCtx);
}

/** Holds the active locale; persists it and keeps <html lang/dir> in sync. */
export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, setLocale] = useState<Locale>("en");

  // Pick up the persisted choice after hydration (initial SSG HTML is English).
  useEffect(() => {
    try {
      const routeLocale = window.location.pathname.split("/").filter(Boolean)[0] as Locale | undefined;
      if (routeLocale && routeLocale in translations) {
        setLocale(routeLocale);
        return;
      }
      const saved = localStorage.getItem("gs-locale") as Locale | null;
      if (saved && saved in translations) setLocale(saved);
    } catch {}
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = dirFor(locale);
    try {
      localStorage.setItem("gs-locale", locale);
    } catch {}
  }, [locale]);

  return (
    <LocaleCtx.Provider value={{ locale, setLocale, d: translations[locale] }}>
      {children}
    </LocaleCtx.Provider>
  );
}
