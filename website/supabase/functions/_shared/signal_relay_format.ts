export type SignalRelayJsonObject = Record<string, unknown>;

const TELEGRAM_SAFE_MESSAGE_LIMIT = 3900;

export function textValue(value: unknown) {
  return String(value ?? "").trim();
}

export function stripLoneSurrogates(value: unknown) {
  const text = textValue(value);
  let output = "";
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        output += text[index] + text[index + 1];
        index += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    output += text[index];
  }
  return output;
}

export function safeHttpUrl(value: unknown) {
  const url = textValue(value);
  return /^https?:\/\//i.test(url) ? url : "";
}

export function trimText(value: unknown, maxLength = 1200) {
  const text = stripLoneSurrogates(value).replace(/\s+/g, " ");
  const chars = Array.from(text);
  if (chars.length <= maxLength) return text;
  return `${chars.slice(0, Math.max(0, maxLength - 3)).join("").trim()}...`;
}

export function telegramSafeText(value: unknown) {
  const text = stripLoneSurrogates(value);
  const chars = Array.from(text);
  if (chars.length <= TELEGRAM_SAFE_MESSAGE_LIMIT) return text;
  return `${chars.slice(0, TELEGRAM_SAFE_MESSAGE_LIMIT - 3).join("").trim()}...`;
}

function displayTimeZone() {
  return Deno.env.get("SIGNAL_RELAY_DISPLAY_TIME_ZONE") ??
    Deno.env.get("GROUPALERT_DISPLAY_TIME_ZONE") ??
    "Asia/Tbilisi";
}

export function formatLocalTime(value: unknown) {
  const date = new Date(textValue(value) || Date.now());
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
  try {
    return new Intl.DateTimeFormat("en-GB", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: displayTimeZone(),
    }).format(safeDate);
  } catch {
    return safeDate.toISOString();
  }
}

function isRecord(value: unknown): value is SignalRelayJsonObject {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function alertMessage(alert: SignalRelayJsonObject) {
  const match = isRecord(alert.match) ? alert.match : {};
  const payload = isRecord(match.payload) ? match.payload : {};
  const messageLink = safeHttpUrl(payload.public_message_link) || safeHttpUrl(payload.message_link);
  const ownerLink = safeHttpUrl(payload.owner_public_link) || safeHttpUrl(payload.owner_link);
  const lines = [
    "GroupSignal",
    trimText(match.group_title || match.monitor_hash || "Telegram", 120),
    `Keyword: ${trimText(match.matched_keyword || "keyword", 80)}`,
    "",
    trimText(match.text || "(no text preview)"),
    "",
  ];
  if (messageLink) lines.push(`Open message: ${messageLink}`);
  if (ownerLink) lines.push(`Open profile: ${ownerLink}`);
  lines.push(`Detected: ${formatLocalTime(match.observed_at || alert.created_at)}`);
  return telegramSafeText(lines.join("\n"));
}
