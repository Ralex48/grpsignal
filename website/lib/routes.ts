import type { Locale } from "./translations";

export type PublicPage = "home" | "download" | "pricing" | "faq";

const publicPaths: Record<PublicPage, string> = {
  home: "/",
  download: "/download/",
  pricing: "/pricing/",
  faq: "/faq/",
};

export function publicPath(page: PublicPage, locale: Locale = "en") {
  const path = publicPaths[page];
  if (locale === "en") return path;
  return path === "/" ? `/${locale}/` : `/${locale}${path}`;
}
