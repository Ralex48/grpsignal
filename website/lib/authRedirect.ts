import { localeFromPathname, localizedPath } from "./routes";
import type { Locale } from "./translations";

const configuredRedirectOrigin = process.env.NEXT_PUBLIC_AUTH_REDIRECT_ORIGIN?.trim();

function normalizeOrigin(value: string) {
  try {
    return new URL(value).origin;
  } catch {
    return value.replace(/\/+$/, "");
  }
}

export function safeNextPath(value?: string | null) {
  if (!value) return "";
  if (!value.startsWith("/") || value.startsWith("//")) return "";
  if (/^\/(?:(?:ru|es|ar)\/)?auth\/callback(?:\/|$)/.test(value)) return "";
  return value;
}

export function authCallbackUrl(nextPath?: string | null, locale?: Locale) {
  const fallbackOrigin =
    typeof window !== "undefined" ? window.location.origin : "https://grpsignal.com";
  const origin = configuredRedirectOrigin
    ? normalizeOrigin(configuredRedirectOrigin)
    : fallbackOrigin;
  const activeLocale =
    locale ?? (typeof window !== "undefined" ? localeFromPathname(window.location.pathname) : "en");

  const url = new URL(`${origin}${localizedPath("authCallback", activeLocale)}`);
  const safeNext = safeNextPath(nextPath);
  if (safeNext) url.searchParams.set("next", safeNext);
  return url.toString();
}
