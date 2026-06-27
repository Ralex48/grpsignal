"use client";

import { createClient, type Session, type SupabaseClient, type User } from "@supabase/supabase-js";
import type { AccessPath, LicenseState, PaymentProvider, SubscriptionPlan } from "./license";

export type Profile = {
  id: string;
  email: string;
  locale: string | null;
  created_at: string;
  updated_at: string;
};

export type SandboxRequest = {
  id: string;
  user_id: string;
  email: string;
  status: "pending" | "approved" | "denied";
  country: string | null;
  city: string | null;
  expected_use_case: string | null;
  source_types: string[] | null;
  referrer: string | null;
  review_reason: string | null;
  approved_by: string | null;
  created_at: string;
  updated_at: string;
  reviewed_at: string | null;
};

export type Entitlement = {
  id: string;
  user_id: string;
  tier: "free_sandbox" | "founding_lifetime" | "subscription";
  status: "active" | "inactive";
  limits: Record<string, unknown>;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
};

export type License = {
  id: string;
  user_id: string;
  license_key_hash: string | null;
  access_path: AccessPath;
  state: LicenseState;
  max_devices: number;
  trial_ends_at: string | null;
  paid_started_at: string | null;
  current_period_end: string | null;
  grace_ends_at: string | null;
  pilot_ends_at: string | null;
  support_until: string | null;
  created_at: string;
  updated_at: string;
};

export type Subscription = {
  id: string;
  user_id: string;
  license_id: string;
  provider: PaymentProvider;
  provider_customer_id: string | null;
  provider_subscription_id: string | null;
  provider_order_id: string | null;
  provider_plan_id: string | null;
  plan: SubscriptionPlan;
  provider_status: string;
  next_billing_at: string | null;
  created_at: string;
  updated_at: string;
};

export type PaymentOrder = {
  id: string;
  user_id: string;
  license_id: string;
  provider: PaymentProvider;
  provider_customer_id: string | null;
  provider_subscription_id: string | null;
  provider_order_id: string;
  provider_event_id: string | null;
  access_path: Exclude<AccessPath, "free">;
  provider_status: string;
  amount_cents: number | null;
  currency: string;
  captured_at: string | null;
  payload_json: Record<string, unknown>;
  created_at: string;
  updated_at: string;
};

export type LicenseActivation = {
  id: string;
  license_id: string;
  device_id: string;
  device_name: string | null;
  activation_token_hash: string;
  last_seen_at: string | null;
  revoked_at: string | null;
  created_at: string;
};

export type Database = {
  public: {
    Tables: {
      profiles: {
        Row: Profile;
        Insert: Pick<Profile, "id" | "email"> & Partial<Profile>;
        Update: Partial<Pick<Profile, "locale">>;
        Relationships: [];
      };
      sandbox_requests: {
        Row: SandboxRequest;
        Insert: {
          user_id: string;
          email: string;
          country?: string | null;
          city?: string | null;
          expected_use_case?: string | null;
          source_types?: string[];
          referrer?: string | null;
        };
        Update: never;
        Relationships: [];
      };
      entitlements: {
        Row: Entitlement;
        Insert: never;
        Update: never;
        Relationships: [];
      };
      licenses: {
        Row: License;
        Insert: never;
        Update: never;
        Relationships: [];
      };
      subscriptions: {
        Row: Subscription;
        Insert: never;
        Update: never;
        Relationships: [];
      };
      payment_orders: {
        Row: PaymentOrder;
        Insert: never;
        Update: never;
        Relationships: [];
      };
      license_activations: {
        Row: LicenseActivation;
        Insert: never;
        Update: never;
        Relationships: [];
      };
    };
  };
};

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const publicKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

let browserClient: SupabaseClient | null = null;

export function isSupabaseConfigured() {
  return Boolean(url && publicKey);
}

export function getSupabaseClient() {
  if (!isSupabaseConfigured()) return null;
  if (!browserClient) {
    browserClient = createClient(url!, publicKey!, {
      auth: {
        autoRefreshToken: true,
        detectSessionInUrl: false,
        flowType: "implicit",
        persistSession: true,
      },
    });
  }
  return browserClient;
}

export type { Session, User };
