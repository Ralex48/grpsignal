(function groupAlertKeywordFilterConfig(root) {
  "use strict";

  const MAX_KEYWORD_TERMS = 200;
  const CURRENCY_PATTERN = [
    "\\$",
    "€",
    "£",
    "₾",
    "usd",
    "dollars?",
    "bucks?",
    "gel",
    "lari",
    "laris",
    "eur",
    "euros?",
    "gbp",
    "pounds?",
    "rub",
    "rubles?",
    "руб(?:\\.|лей|ля|ль)?",
    "лари",
  ].join("|");
  const PRICE_CONTEXT_BEFORE_PATTERN = [
    "price",
    "cost",
    "asking",
    "ask",
    "only",
    "for",
    "under",
    "below",
    "up\\s*to",
    "less\\s*than",
    "from",
    "cash",
    "fixed",
    "firm",
    "obo",
    "цена",
    "стоимость",
    "стоит",
    "за",
    "фаси",
    "ценою",
  ].join("|");
  const PRICE_CONTEXT_AFTER_PATTERN = [
    "cash",
    "fixed",
    "firm",
    "obo",
    "negotiable",
    "торг",
    "договор",
  ].join("|");
  const NON_PRICE_UNIT_PATTERN = [
    "%",
    "gb",
    "gib",
    "mb",
    "tb",
    "ram",
    "ssd",
    "hdd",
    "kg",
    "kgs",
    "g",
    "gr",
    "gram",
    "grams",
    "cm",
    "mm",
    "m",
    "m2",
    "m²",
    "sqm",
    "inch",
    "inches",
    "hz",
    "mah",
    "w",
    "kw",
    "v",
    "mp",
    "months?",
    "years?",
    "yrs?",
    "days?",
    "pcs?",
    "pieces?",
    "tickets?",
    "members?",
    "subscribers?",
    "online",
    "кг",
    "гб",
    "мб",
    "см",
    "мм",
    "м2",
    "м²",
    "шт",
    "штук",
    "месяц(?:а|ев)?",
    "лет",
    "дн(?:я|ей)?",
  ].join("|");
  const NON_ITEM_PRICE_CONTEXT_PATTERN = [
    "deposit",
    "fee",
    "fees",
    "salary",
    "income",
    "wage",
    "wages",
    "commission",
    "commissions",
    "model",
  ].join("|");
  const CURRENCY_RE = new RegExp(`(?:${CURRENCY_PATTERN})`, "iu");
  const PRICE_CONTEXT_BEFORE_RE = new RegExp(`(?:${PRICE_CONTEXT_BEFORE_PATTERN})\\s*(?:[:=\\-–—]|$)?\\s*$`, "iu");
  const PRICE_CONTEXT_AFTER_RE = new RegExp(`^\\s*(?:${CURRENCY_PATTERN}|${PRICE_CONTEXT_AFTER_PATTERN})\\b`, "iu");
  const NON_PRICE_UNIT_AFTER_RE = new RegExp(`^\\s*(?:${NON_PRICE_UNIT_PATTERN})\\b`, "iu");
  const NON_ITEM_PRICE_CONTEXT_BEFORE_RE = new RegExp(`(?:${NON_ITEM_PRICE_CONTEXT_PATTERN})\\s*(?:[:=+\\-–—]|$)?\\s*$`, "iu");
  const NON_ITEM_PRICE_CONTEXT_AFTER_RE = new RegExp(`^\\s*(?:${NON_ITEM_PRICE_CONTEXT_PATTERN})\\b`, "iu");
  const NUMBER_RE = /(?:[$€£₾]\s*)?\b\d(?:[\d\s'\u2019.,]*\d)?(?:\s*[kк])?\b(?:\s*(?:[$€£₾]|usd|dollars?|bucks?|gel|lari|laris|eur|euros?|gbp|pounds?|rub|rubles?|руб(?:\.|лей|ля|ль)?|лари))?/giu;
  const WORD_VALUES = {
    zero: 0,
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
    eleven: 11,
    twelve: 12,
    thirteen: 13,
    fourteen: 14,
    fifteen: 15,
    sixteen: 16,
    seventeen: 17,
    eighteen: 18,
    nineteen: 19,
    twenty: 20,
    thirty: 30,
    forty: 40,
    fifty: 50,
    sixty: 60,
    seventy: 70,
    eighty: 80,
    ninety: 90,
  };
  const WORD_SCALES = {
    hundred: 100,
    thousand: 1000,
    grand: 1000,
    million: 1000000,
  };

  function normalizeKeywordMatchMode(value) {
    return String(value || "").toLowerCase() === "all" ? "all" : "any";
  }

  function normalizeKeywordScope(value) {
    const scope = String(value || "").trim().toLowerCase();
    if (/^#@[a-z0-9_]{3,64}$/.test(scope)) return scope;
    if (/^#-\d{3,32}$/.test(scope)) return scope;
    return "";
  }

  function normalizeTermList(value, limit = MAX_KEYWORD_TERMS) {
    return String(value || "")
      .split(/[,\n;]+/)
      .map((term) => term.trim())
      .filter((term) => term && !/^(undefined|null)$/i.test(term))
      .slice(0, Math.max(0, Number(limit) || MAX_KEYWORD_TERMS));
  }

  function numericPriceValue(value) {
    let compact = String(value ?? "")
      .replace(/[\s'\u2019]/g, "")
      .trim();
    compact = compact.replace(new RegExp(`^(?:${CURRENCY_PATTERN})`, "iu"), "");
    compact = compact.replace(new RegExp(`(?:${CURRENCY_PATTERN})$`, "iu"), "");
    const hasKScale = /[kк]$/i.test(compact);
    compact = compact.replace(/[kк]$/i, "");
    const commaIndex = compact.lastIndexOf(",");
    const dotIndex = compact.lastIndexOf(".");
    if (commaIndex >= 0 && dotIndex >= 0) {
      const decimalSeparator = commaIndex > dotIndex ? "," : ".";
      const thousandsSeparator = decimalSeparator === "," ? "." : ",";
      compact = compact
        .replace(new RegExp(`\\${thousandsSeparator}`, "g"), "")
        .replace(decimalSeparator, ".");
    } else if (commaIndex >= 0) {
      compact = /,\d{3}$/.test(compact) ? compact.replace(/,/g, "") : compact.replace(",", ".");
    } else if (dotIndex >= 0 && /\.\d{3}$/.test(compact)) {
      compact = compact.replace(/\./g, "");
    }
    const parsed = Number.parseFloat(compact);
    if (!Number.isFinite(parsed)) return null;
    return hasKScale ? parsed * 1000 : parsed;
  }

  function normalizePriceBound(value) {
    if (value === null || value === undefined || value === "") return "";
    const numberValue = numericPriceValue(value);
    if (numberValue === null || numberValue < 0) return "";
    return String(Math.round(numberValue));
  }

  function normalizePriceRange(value = {}) {
    let min = normalizePriceBound(value.min ?? value.price_min ?? value.priceMin);
    let max = normalizePriceBound(value.max ?? value.price_max ?? value.priceMax);
    if (min && max && Number(min) > Number(max)) {
      const originalMin = min;
      min = max;
      max = originalMin;
    }
    return { min, max };
  }

  function normalizeRuntimePriceRange(value = {}) {
    let min = numericPriceValue(value.min ?? value.price_min ?? value.priceMin);
    let max = numericPriceValue(value.max ?? value.price_max ?? value.priceMax);
    min = min !== null && min >= 0 ? min : null;
    max = max !== null && max >= 0 ? max : null;
    if (min !== null && max !== null && min > max) {
      const originalMin = min;
      min = max;
      max = originalMin;
    }
    return {
      min,
      max,
      active: min !== null || max !== null,
    };
  }

  function immediateBefore(text, start, length = 36) {
    return text.slice(Math.max(0, start - length), start);
  }

  function immediateAfter(text, end, length = 36) {
    return text.slice(end, Math.min(text.length, end + length));
  }

  function isYearLike(value) {
    return Number.isInteger(value) && value >= 1900 && value <= 2099;
  }

  function hasRangeAfter(text, end) {
    return /^\s*(?:-|–|—|to)\s*\d/i.test(immediateAfter(text, end, 16));
  }

  function isLineEndPrice(text, end) {
    return /^[\s.,;:!?)]*(?:$|\n)/.test(immediateAfter(text, end, 24));
  }

  function hasPriceContextBefore(text, start) {
    return PRICE_CONTEXT_BEFORE_RE.test(immediateBefore(text, start));
  }

  function hasPriceContextAfter(text, end) {
    return PRICE_CONTEXT_AFTER_RE.test(immediateAfter(text, end));
  }

  function isObviousNonPrice(text, start, end, value, hasStrongSignal) {
    const before = immediateBefore(text, start, 10);
    const after = immediateAfter(text, end, 24);
    if (NON_PRICE_UNIT_AFTER_RE.test(after)) return true;
    if (NON_ITEM_PRICE_CONTEXT_BEFORE_RE.test(immediateBefore(text, start))) return true;
    if (NON_ITEM_PRICE_CONTEXT_AFTER_RE.test(after)) return true;
    if (/%\s*$/.test(before)) return true;
    if (!hasStrongSignal && isYearLike(value)) return true;
    if (!hasStrongSignal && String(Math.round(value)).replace(/\D/g, "").length >= 7) return true;
    return false;
  }

  function numberCandidateReason(text, match, value) {
    const raw = match[0] || "";
    const start = match.index || 0;
    const end = start + raw.length;
    const hasCurrency = CURRENCY_RE.test(raw);
    const contextBefore = hasPriceContextBefore(text, start);
    const contextAfter = hasPriceContextAfter(text, end);
    const rangeAfter = hasRangeAfter(text, end);
    const lineEnd = isLineEndPrice(text, end);
    const hasStrongSignal = hasCurrency || contextBefore || contextAfter;
    const hasScaleSuffix = /[kк]\s*(?:$|(?:usd|dollars?|bucks?|gel|lari|laris|eur|euros?|gbp|pounds?|rub|rubles?|руб(?:\.|лей|ля|ль)?|лари)$)/iu.test(raw.trim());
    if (isObviousNonPrice(text, start, end, value, hasStrongSignal)) return null;
    if (hasScaleSuffix && !hasStrongSignal) return null;
    if (hasCurrency) return "currency";
    if (contextBefore) return "price_context_before";
    if (contextAfter) return "price_context_after";
    if (rangeAfter && value >= 10 && !isYearLike(value)) return "range_start";
    if (lineEnd && value >= 10 && !isYearLike(value)) return "line_end";
    return null;
  }

  function parseEnglishNumberWords(words) {
    let total = 0;
    let current = 0;
    let hasScale = false;
    for (const word of words) {
      if (word === "and") continue;
      if (Object.prototype.hasOwnProperty.call(WORD_VALUES, word)) {
        current += WORD_VALUES[word];
        continue;
      }
      const scale = WORD_SCALES[word];
      if (!scale) return null;
      hasScale = true;
      if (scale === 100) {
        current = Math.max(1, current) * 100;
        continue;
      }
      total += Math.max(1, current) * scale;
      current = 0;
    }
    const value = total + current;
    return value > 0 ? { value, hasScale } : null;
  }

  function extractWordPriceCandidates(text) {
    const tokens = [];
    const tokenRe = /\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|grand|million|and)\b/giu;
    for (const match of text.matchAll(tokenRe)) {
      tokens.push({ word: match[0].toLowerCase(), start: match.index || 0, end: (match.index || 0) + match[0].length });
    }
    const candidates = [];
    let index = 0;
    while (index < tokens.length) {
      const group = [tokens[index]];
      index += 1;
      while (index < tokens.length && /^[\s-]+$/.test(text.slice(group[group.length - 1].end, tokens[index].start))) {
        group.push(tokens[index]);
        index += 1;
      }
      const parsed = parseEnglishNumberWords(group.map((token) => token.word));
      if (!parsed) continue;
      const start = group[0].start;
      const end = group[group.length - 1].end;
      const strongSignal = hasPriceContextBefore(text, start) || hasPriceContextAfter(text, end);
      if (!parsed.hasScale && !strongSignal) continue;
      if (isObviousNonPrice(text, start, end, parsed.value, strongSignal)) continue;
      candidates.push({
        value: parsed.value,
        raw: text.slice(start, end),
        start,
        end,
        reason: strongSignal ? "word_price_context" : "word_price_scale",
      });
    }
    return candidates;
  }

  function extractPriceCandidates(text) {
    const source = String(text || "");
    const candidates = [];
    for (const match of source.matchAll(NUMBER_RE)) {
      const raw = match[0] || "";
      const start = match.index || 0;
      const value = numericPriceValue(raw);
      if (value === null || value <= 0) continue;
      const reason = numberCandidateReason(source, match, value);
      if (!reason) continue;
      candidates.push({
        value,
        raw: raw.trim(),
        start,
        end: start + raw.length,
        reason,
      });
    }
    candidates.push(...extractWordPriceCandidates(source));
    candidates.sort((left, right) => left.start - right.start || left.end - right.end);
    return candidates;
  }

  function extractPriceValues(text) {
    const seen = new Set();
    const values = [];
    for (const candidate of extractPriceCandidates(text)) {
      const rounded = Math.round(candidate.value);
      if (!Number.isFinite(rounded) || rounded <= 0 || seen.has(rounded)) continue;
      seen.add(rounded);
      values.push(rounded);
    }
    return values;
  }

  function priceMatchesRange(text, range = {}) {
    return priceRangeDecision(text, range).matched;
  }

  function priceRangeDecision(text, range = {}) {
    const normalized = normalizeRuntimePriceRange(range);
    if (!normalized.active) return { matched: true, decision: "inactive", values: [] };
    const values = extractPriceValues(text);
    if (!values.length) return { matched: true, decision: "unknown", values: [] };
    const matched = values.some((price) =>
      (normalized.min === null || price >= normalized.min) &&
      (normalized.max === null || price <= normalized.max)
    );
    return {
      matched,
      decision: matched ? "in_range" : "out_of_range",
      values,
    };
  }

  const api = {
    MAX_KEYWORD_TERMS,
    normalizeKeywordMatchMode,
    normalizeKeywordScope,
    normalizeTermList,
    numericPriceValue,
    normalizePriceBound,
    normalizePriceRange,
    normalizeRuntimePriceRange,
    extractPriceCandidates,
    extractPriceValues,
    priceMatchesRange,
    priceRangeDecision,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  root.GroupAlertKeywordFilterConfig = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
