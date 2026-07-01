export type AccessPath = "free" | "monthly" | "annual" | "lifetime";

export type LicenseState =
  | "free_sandbox"
  | "trial_limited"
  | "pending_payment"
  | "active_paid"
  | "past_due_grace"
  | "canceled"
  | "locked"
  | "upgrade_required";

export type PaymentProvider = "stripe" | "paypal";

export type SubscriptionPlan = "monthly" | "annual";

export type LicenseLimits = {
  telegram_monitoring: boolean;
  reports: boolean;
  exports: boolean;
  ai_review: boolean;
  local_ai_connection: boolean;
  signal_bot: boolean;
  max_devices: number;
  max_sources: number;
  max_matches: number;
  sources: number;
  searches: number;
  sourceMode: "single_source" | "multi_source";
  csvPdfExports: boolean;
  localDashboard: boolean;
  cloudStorage: boolean;
  hostedAi: boolean;
  teamSeats: number;
};

export const TRIAL_DAYS = 7;
export const OFFLINE_GRACE_DAYS = 7;
export const DEFAULT_MAX_DEVICES = 2;

export const accessPaths: Record<
  AccessPath,
  {
    label: string;
    priceLabel: string;
    description: string;
    limits: LicenseLimits;
  }
> = {
  free: {
    label: "Start Free",
    priceLabel: "$0",
    description: "Limited sandbox access with no payment method.",
    limits: {
      telegram_monitoring: true,
      reports: true,
      exports: true,
      ai_review: false,
      local_ai_connection: true,
      signal_bot: true,
      max_devices: DEFAULT_MAX_DEVICES,
      max_sources: 1,
      max_matches: 5000,
      sources: 1,
      searches: 5,
      sourceMode: "single_source",
      csvPdfExports: true,
      localDashboard: true,
      cloudStorage: false,
      hostedAi: false,
      teamSeats: 1,
    },
  },
  monthly: {
    label: "Monthly Subscription",
    priceLabel: "$5/month",
    description: "Paid local app limits after confirmed payment.",
    limits: {
      telegram_monitoring: true,
      reports: true,
      exports: true,
      ai_review: false,
      local_ai_connection: true,
      signal_bot: true,
      max_devices: DEFAULT_MAX_DEVICES,
      max_sources: 8,
      max_matches: 50000,
      sources: 8,
      searches: 500,
      sourceMode: "multi_source",
      csvPdfExports: true,
      localDashboard: true,
      cloudStorage: false,
      hostedAi: false,
      teamSeats: 1,
    },
  },
  annual: {
    label: "Annual Subscription",
    priceLabel: "$1.99/month billed yearly",
    description: `${TRIAL_DAYS}-day limited trial, then paid annual access.`,
    limits: {
      telegram_monitoring: true,
      reports: true,
      exports: true,
      ai_review: false,
      local_ai_connection: true,
      signal_bot: true,
      max_devices: DEFAULT_MAX_DEVICES,
      max_sources: 8,
      max_matches: 50000,
      sources: 8,
      searches: 500,
      sourceMode: "multi_source",
      csvPdfExports: true,
      localDashboard: true,
      cloudStorage: false,
      hostedAi: false,
      teamSeats: 1,
    },
  },
  lifetime: {
    label: "Founding / Lifetime Access",
    priceLabel: "$48 once",
    description: "Lifetime core local app license after confirmed one-time payment.",
    limits: {
      telegram_monitoring: true,
      reports: true,
      exports: true,
      ai_review: false,
      local_ai_connection: true,
      signal_bot: true,
      max_devices: DEFAULT_MAX_DEVICES,
      max_sources: 8,
      max_matches: 50000,
      sources: 8,
      searches: 500,
      sourceMode: "multi_source",
      csvPdfExports: true,
      localDashboard: true,
      cloudStorage: false,
      hostedAi: false,
      teamSeats: 1,
    },
  },
};

export const lifetimeScope = {
  includes: [
    "One-person license for the core local grpsignal desktop helper.",
    "Telegram monitoring workflow available in the local app.",
    "Local dashboard, reports, and CSV/PDF exports included in the core app.",
    "Core local app updates during the founding support period.",
  ],
  excludes: [
    "Unlimited cloud storage or hosted backup.",
    "Hosted AI usage or third-party AI provider fees.",
    "Future team seats, managed setup, or premium cloud services.",
    "Third-party platform costs or paid API access.",
  ],
};

export function limitsForState(accessPath: AccessPath, state: LicenseState): LicenseLimits {
  if (state === "active_paid" || state === "past_due_grace") return accessPaths[accessPath].limits;
  if (state === "locked" || state === "pending_payment" || state === "upgrade_required") {
    return {
      ...accessPaths.free.limits,
      telegram_monitoring: false,
      local_ai_connection: false,
      signal_bot: false,
    };
  }
  return accessPaths.free.limits;
}

export function isLicenseUsable(state: LicenseState): boolean {
  return state === "free_sandbox" || state === "trial_limited" || state === "active_paid" || state === "past_due_grace";
}
