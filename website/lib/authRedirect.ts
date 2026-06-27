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
  if (value.startsWith("/auth/callback")) return "";
  return value;
}

export function authCallbackUrl(nextPath?: string | null) {
  const fallbackOrigin =
    typeof window !== "undefined" ? window.location.origin : "https://grpsignal.com";
  const origin = configuredRedirectOrigin
    ? normalizeOrigin(configuredRedirectOrigin)
    : fallbackOrigin;

  const url = new URL(`${origin}/auth/callback/`);
  const safeNext = safeNextPath(nextPath);
  if (safeNext) url.searchParams.set("next", safeNext);
  return url.toString();
}
