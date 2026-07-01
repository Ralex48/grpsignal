"use client";

import Link from "next/link";
import { localizedPath, publicPath } from "@/lib/routes";
import { Logo } from "./Logo";
import { LanguageSwitcher } from "./LanguageSwitcher";
import { useLocale } from "./LocaleProvider";

/** Minimal header for billing / legal pages. */
export function SubHeader() {
  const { d, locale } = useLocale();
  return (
    <header className="nav scrolled">
      <div className="container nav-inner">
        <Link href={publicPath("home", locale)} aria-label={d.a11y.home}><Logo /></Link>
        <div className="nav-cta">
          <LanguageSwitcher />
          <a className="btn btn-ghost" href={localizedPath("earlyAccess", locale)}>{d.nav.get}</a>
        </div>
      </div>
    </header>
  );
}
