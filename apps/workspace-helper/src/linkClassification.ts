import type { GroupSourceId } from "./types";

export type LinkClassificationKind =
  | "exactPost"
  | "mediaFallback"
  | "sourceFallback"
  | "external"
  | "generic"
  | "missing";

export type LinkClassification = {
  kind: LinkClassificationKind;
  href: string | null;
  label: string;
  title: string;
};

export function classifyMatchLink(
  sourceKind: GroupSourceId | string | null | undefined,
  link: string | null | undefined,
): LinkClassification {
  const href = normalizeHref(link);
  if (!href) {
    return {
      kind: "missing",
      href: null,
      label: "No link",
      title: "No openable link is available for this match.",
    };
  }

  return {
    kind: sourceKind === "telegram" ? "exactPost" : "generic",
    href,
    label: sourceKind === "telegram" ? "Open message" : "Open",
    title: sourceKind === "telegram" ? "Open this Telegram message." : "Open this match.",
  };
}

function normalizeHref(link: string | null | undefined): string | null {
  const href = String(link ?? "").trim();
  return href ? href : null;
}
