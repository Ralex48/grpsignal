import type { Locale } from "./translations";

export type PublicPage = "home" | "download" | "pricing" | "faq";
export type LocalizedPage = PublicPage | "login" | "account" | "earlyAccess" | "authCallback";

const localizedPaths: Record<LocalizedPage, string> = {
  home: "/",
  download: "/download/",
  pricing: "/pricing/",
  faq: "/faq/",
  login: "/login/",
  account: "/account/",
  earlyAccess: "/early-access/",
  authCallback: "/auth/callback/",
};

const prefixedLocales = new Set<Locale>(["ru", "es", "ar"]);

export function localeFromPathname(pathname: string): Locale {
  const first = pathname.split("/").filter(Boolean)[0] as Locale | undefined;
  return first && prefixedLocales.has(first) ? first : "en";
}

export function stripLocalePrefix(pathname: string) {
  const parts = pathname.split("/").filter(Boolean);
  if (prefixedLocales.has(parts[0] as Locale)) parts.shift();
  return `/${parts.join("/")}${pathname.endsWith("/") && parts.length ? "/" : ""}`;
}

export function localizedPath(page: LocalizedPage, locale: Locale = "en") {
  const path = localizedPaths[page];
  if (locale === "en") return path;
  return path === "/" ? `/${locale}/` : `/${locale}${path}`;
}

export function publicPath(page: PublicPage, locale: Locale = "en") {
  return localizedPath(page, locale);
}
