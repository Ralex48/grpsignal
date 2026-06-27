import type { GroupSourceId, MatchItem } from "./types";

export function displayKeywordForMatch(
  match: MatchItem,
  sourceKind: GroupSourceId,
  configuredKeywords: string[] = [],
): string {
  void sourceKind;
  const stored = normalizeKeyword(match.keyword);
  if (stored) return stored;
  const candidates = configuredKeywords;
  const matchedTerm =
    candidates.find((term) => keywordTermAppearsExactly(match.text, term)) ||
    candidates.find((term) => keywordTermMatchesText(match.text, term));
  return normalizeKeyword(matchedTerm || candidates[0]) || "match";
}

function normalizeKeyword(keyword: string | null | undefined): string {
  return (keyword ?? "").trim().toLowerCase();
}

function normalizeKeywordSearchText(value: string | null | undefined): string {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function keywordSearchTokens(value: string | null | undefined): string[] {
  const normalized = normalizeKeywordSearchText(value);
  return normalized ? normalized.split(" ") : [];
}

function hebrewKeywordTokenVariants(token: string): string[] {
  const text = normalizeKeywordSearchText(token);
  if (!/^[\u0590-\u05ff]{3,}$/.test(text)) return text ? [text] : [];
  const variants = new Set([text]);
  if (text.endsWith("ה") && text.length >= 4) {
    const base = text.slice(0, -1);
    variants.add(`${base}ת`);
    variants.add(`${base}ות`);
  }
  if (text.endsWith("ות") && text.length >= 5) {
    const base = text.slice(0, -2);
    variants.add(`${base}ה`);
    variants.add(`${base}ת`);
  }
  return Array.from(variants).filter(Boolean);
}

function hebrewTokenForms(token: string): string[] {
  const text = normalizeKeywordSearchText(token);
  if (!/^[\u0590-\u05ff]{3,}$/.test(text)) return text ? [text] : [];
  const forms = new Set([text]);
  const prefixes = new Set(["ו", "ב", "ל", "כ", "ה", "מ"]);
  let cursor = text;
  for (let i = 0; i < 2; i += 1) {
    const prefix = cursor[0] || "";
    const next = cursor.slice(1);
    if (!prefixes.has(prefix) || next.length < 3) break;
    forms.add(next);
    cursor = next;
  }
  return Array.from(forms).filter(Boolean);
}

function keywordTokenMatches(textToken: string, termToken: string): boolean {
  const textForms = hebrewTokenForms(textToken);
  const termForms = new Set<string>();
  hebrewTokenForms(termToken).forEach((form) => {
    hebrewKeywordTokenVariants(form).forEach((variant) => termForms.add(variant));
  });
  return textForms.some((text) => termForms.has(text));
}

function keywordTermMatchesText(text: string, term: string): boolean {
  const textTokens = keywordSearchTokens(text);
  const termTokens = keywordSearchTokens(term);
  if (!textTokens.length || !termTokens.length || termTokens.length > textTokens.length) return false;

  for (let index = 0; index <= textTokens.length - termTokens.length; index += 1) {
    const matched = termTokens.every((termToken, offset) =>
      keywordTokenMatches(textTokens[index + offset], termToken),
    );
    if (matched) return true;
  }

  return false;
}

function keywordTermAppearsExactly(text: string, term: string): boolean {
  const textTokens = keywordSearchTokens(text);
  const termTokens = keywordSearchTokens(term);
  if (!textTokens.length || !termTokens.length || termTokens.length > textTokens.length) return false;

  for (let index = 0; index <= textTokens.length - termTokens.length; index += 1) {
    const matched = termTokens.every((termToken, offset) => textTokens[index + offset] === termToken);
    if (matched) return true;
  }

  return false;
}
