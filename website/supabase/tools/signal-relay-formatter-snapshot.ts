import { alertMessage } from "../functions/_shared/signal_relay_format.ts";

Deno.env.set("SIGNAL_RELAY_DISPLAY_TIME_ZONE", "UTC");

function assertEquals(name: string, actual: unknown, expected: unknown) {
  if (actual !== expected) {
    throw new Error(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function assert(name: string, condition: boolean) {
  if (!condition) throw new Error(`${name}: assertion failed`);
}

const alert = {
  alert_id: "telegram:chat-a:message-1",
  created_at: "2026-06-30T08:15:00.000Z",
  match: {
    group_title: "Rent Leads NYC",
    monitor_hash: "hash_rent_leads",
    matched_keyword: "urgent rent",
    text: "Need   2 bedroom\nnear park ASAP",
    observed_at: "2026-06-30T08:15:00.000Z",
    payload: {
      public_message_link: "https://example.com/message/123",
      message_link: "https://fallback.example.com/message/123",
      owner_public_link: "https://example.com/profile/abc",
      owner_link: "https://fallback.example.com/profile/abc",
    },
  },
};

const expected = [
  "GroupSignal",
  "Rent Leads NYC",
  "Keyword: urgent rent",
  "",
  "Need 2 bedroom near park ASAP",
  "",
  "Open message: https://example.com/message/123",
  "Open profile: https://example.com/profile/abc",
  "Detected: 30 Jun 2026, 08:15",
].join("\n");

assertEquals("alert message snapshot", alertMessage(alert), expected);

const longAlert = {
  ...alert,
  match: {
    ...alert.match,
    text: "x".repeat(5000),
  },
};
const longMessage = alertMessage(longAlert);
assert("long message remains under Telegram safe limit", Array.from(longMessage).length <= 3900);
assert("long message truncates with ellipsis", longMessage.includes("..."));

console.log("Signal relay formatter snapshot passed.");
