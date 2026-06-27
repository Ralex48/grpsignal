import { DEFAULT_MAX_DEVICES, OFFLINE_GRACE_DAYS, TRIAL_DAYS } from "./license";

const foundingLifetimeSoldOffset = Number(process.env.NEXT_PUBLIC_FOUNDING_LIFETIME_SOLD_OFFSET ?? 7);

/**
 * Shared public site configuration. Keep release delivery links and backend
 * secrets out of this file.
 */

export const site = {
  brand: "grpsignal",
  domain: "grpsignal.com",
  url: "https://grpsignal.com",
  tagline: "Local-first AI-assisted source watching",
  description:
    "grpsignal watches your chosen sources locally, in your own environment, with AI assistance to improve search - fully under your control.",

  support: {
    email: "hello@grpsignal.com",
  },

  pricing: {
    pilotRelease: true,
    currency: "$",
    trialDays: TRIAL_DAYS,
    offlineGraceDays: OFFLINE_GRACE_DAYS,
    maxDevices: DEFAULT_MAX_DEVICES,
    sandbox: {
      sources: 1,
      searches: 5,
    },
    monthly: { perMonth: 5, label: "$5", period: "/mo" },
    annual: {
      perMonth: 1.99,
      perYear: 23.88,
      label: "$1.99",
      period: "/mo",
      billedNote: "7-day limited trial, then $23.88/year",
      savePct: 60,
    },
    lifetime: {
      price: 48,
      label: "$48",
      period: "once",
      billedNote: "founding lifetime license for the core local app",
      soldOffset: Number.isFinite(foundingLifetimeSoldOffset) ? Math.max(0, Math.floor(foundingLifetimeSoldOffset)) : 7,
      tiers: [
        { seats: 50, price: 48 },
        { seats: 100, price: 72 },
        { seats: 200, price: 99 },
      ],
    },
  },
} as const;

export type Site = typeof site;
