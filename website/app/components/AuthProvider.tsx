"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  getSupabaseClient,
  isSupabaseConfigured,
  type Entitlement,
  type License,
  type LicenseActivation,
  type PaymentOrder,
  type Profile,
  type SandboxRequest,
  type Session,
  type Subscription,
  type User,
} from "@/lib/supabase";
import { authCallbackUrl } from "@/lib/authRedirect";
import type { AccessPath, PaymentProvider } from "@/lib/license";
import type { Locale } from "@/lib/translations";

type AuthContextValue = {
  configured: boolean;
  loading: boolean;
  statusLoading: boolean;
  session: Session | null;
  user: User | null;
  profile: Profile | null;
  request: SandboxRequest | null;
  entitlements: Entitlement[];
  licenses: License[];
  subscriptions: Subscription[];
  paymentOrders: PaymentOrder[];
  activations: LicenseActivation[];
  generatedLicenseKey: string | null;
  error: string | null;
  signInWithGoogle: (nextPath?: string, locale?: Locale) => Promise<void>;
  signInWithMagicLink: (email: string, nextPath?: string, locale?: Locale) => Promise<void>;
  signOut: () => Promise<void>;
  refreshAccountStatus: () => Promise<void>;
  activatePilotAccess: () => Promise<void>;
  createCheckout: (provider: PaymentProvider, accessPath: Exclude<AccessPath, "free">) => Promise<string>;
  capturePayPalOrder: (orderId: string) => Promise<void>;
  createCustomerPortal: () => Promise<string>;
  rotateLicenseKey: () => Promise<"generated" | "rotated">;
  createActivationTicket: () => Promise<{ activationUrl: string; expiresAt: string; state: string; accessPath: string }>;
  revokeDevice: (activationId: string) => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const configured = isSupabaseConfigured();
  const [loading, setLoading] = useState(configured);
  const [statusLoading, setStatusLoading] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [request, setRequest] = useState<SandboxRequest | null>(null);
  const [entitlements, setEntitlements] = useState<Entitlement[]>([]);
  const [licenses, setLicenses] = useState<License[]>([]);
  const [subscriptions, setSubscriptions] = useState<Subscription[]>([]);
  const [paymentOrders, setPaymentOrders] = useState<PaymentOrder[]>([]);
  const [activations, setActivations] = useState<LicenseActivation[]>([]);
  const [generatedLicenseKey, setGeneratedLicenseKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refreshAccountStatus = useCallback(async () => {
    const supabase = getSupabaseClient();
    const currentUser = user;
    if (!supabase || !currentUser) {
      setProfile(null);
      setRequest(null);
      setEntitlements([]);
      setLicenses([]);
      setSubscriptions([]);
      setPaymentOrders([]);
      setActivations([]);
      return;
    }

    setStatusLoading(true);
    setError(null);
    try {
      const [profileResult, requestResult, entitlementResult, licenseResult, subscriptionResult, paymentOrderResult, activationResult] = await Promise.all([
        supabase.from("profiles").select("*").eq("id", currentUser.id).maybeSingle(),
        supabase.from("sandbox_requests").select("*").eq("user_id", currentUser.id).maybeSingle(),
        supabase.from("entitlements").select("*").eq("user_id", currentUser.id),
        supabase.from("licenses").select("*").eq("user_id", currentUser.id).order("created_at", { ascending: false }),
        supabase.from("subscriptions").select("*").eq("user_id", currentUser.id).order("created_at", { ascending: false }),
        supabase.from("payment_orders").select("*").eq("user_id", currentUser.id).order("created_at", { ascending: false }),
        supabase.from("license_activations").select("*").is("revoked_at", null).order("created_at", { ascending: false }),
      ]);

      if (profileResult.error) throw profileResult.error;
      if (requestResult.error) throw requestResult.error;
      if (entitlementResult.error) throw entitlementResult.error;
      if (licenseResult.error) throw licenseResult.error;
      if (subscriptionResult.error) throw subscriptionResult.error;
      if (paymentOrderResult.error) throw paymentOrderResult.error;
      if (activationResult.error) throw activationResult.error;

      setProfile(profileResult.data);
      setRequest(requestResult.data);
      setEntitlements(entitlementResult.data ?? []);
      setLicenses(licenseResult.data ?? []);
      setSubscriptions(subscriptionResult.data ?? []);
      setPaymentOrders(paymentOrderResult.data ?? []);
      setActivations(activationResult.data ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load account status.");
    } finally {
      setStatusLoading(false);
    }
  }, [user]);

  useEffect(() => {
    const supabase = getSupabaseClient();
    if (!supabase) {
      setLoading(false);
      return;
    }

    let live = true;
    supabase.auth.getSession().then(({ data, error: sessionError }) => {
      if (!live) return;
      if (sessionError) setError(sessionError.message);
      setSession(data.session);
      setUser(data.session?.user ?? null);
      setLoading(false);
    });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setUser(nextSession?.user ?? null);
    });

    return () => {
      live = false;
      listener.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    void refreshAccountStatus();
  }, [refreshAccountStatus]);

  const signInWithGoogle = useCallback(async (nextPath?: string, locale?: Locale) => {
    const supabase = getSupabaseClient();
    if (!supabase) {
      setError("Supabase is not configured.");
      return;
    }
    setError(null);
    const { error: signInError } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: authCallbackUrl(nextPath, locale),
      },
    });
    if (signInError) setError(signInError.message);
  }, []);

  const signInWithMagicLink = useCallback(async (email: string, nextPath?: string, locale?: Locale) => {
    const supabase = getSupabaseClient();
    if (!supabase) {
      setError("Supabase is not configured.");
      return;
    }
    setError(null);
    const { error: signInError } = await supabase.auth.signInWithOtp({
      email,
      options: {
        emailRedirectTo: authCallbackUrl(nextPath, locale),
      },
    });
    if (signInError) throw signInError;
  }, []);

  const signOut = useCallback(async () => {
    const supabase = getSupabaseClient();
    if (!supabase) return;
    await supabase.auth.signOut();
    setSession(null);
    setUser(null);
    setProfile(null);
    setRequest(null);
    setEntitlements([]);
    setLicenses([]);
    setSubscriptions([]);
    setPaymentOrders([]);
    setActivations([]);
    setGeneratedLicenseKey(null);
  }, []);

  const activatePilotAccess = useCallback(async () => {
    const supabase = getSupabaseClient();
    if (!supabase || !user) throw new Error("Sign in before activating pilot access.");

    setError(null);
    const { data, error: invokeError } = await supabase.functions.invoke("create-pilot-license", {
      body: {},
    });
    if (invokeError) throw invokeError;
    if (data?.ok === false) {
      throw new Error(data.error ?? "Pilot access activation failed.");
    }
    await refreshAccountStatus();
  }, [refreshAccountStatus, user]);

  const createCheckout = useCallback(
    async (provider: PaymentProvider, accessPath: Exclude<AccessPath, "free">) => {
      const supabase = getSupabaseClient();
      if (!supabase || !user) throw new Error("Sign in before checkout.");
      setError(null);
      const { data, error: invokeError } = await supabase.functions.invoke("create-checkout", {
        body: { provider, accessPath },
      });
      if (invokeError) throw invokeError;
      if (!data?.checkoutUrl) throw new Error(data?.error ?? "Checkout URL was not returned.");
      await refreshAccountStatus();
      return String(data.checkoutUrl);
    },
    [refreshAccountStatus, user]
  );

  const capturePayPalOrder = useCallback(
    async (orderId: string) => {
      const supabase = getSupabaseClient();
      if (!supabase || !user) throw new Error("Sign in before confirming PayPal payment.");
      setError(null);
      const { data, error: invokeError } = await supabase.functions.invoke("capture-paypal-order", {
        body: { orderId },
      });
      if (invokeError) throw invokeError;
      if (data?.ok === false) throw new Error(data.error ?? "PayPal order capture failed.");
      await refreshAccountStatus();
    },
    [refreshAccountStatus, user]
  );

  const rotateLicenseKey = useCallback(async () => {
    const supabase = getSupabaseClient();
    if (!supabase || !user) throw new Error("Sign in before rotating a license key.");
    setError(null);
    const { data, error: invokeError } = await supabase.functions.invoke("rotate-license-key", {
      body: {},
    });
    if (invokeError) throw invokeError;
    if (!data?.licenseKey) throw new Error(data?.error ?? "License key was not returned.");
    setGeneratedLicenseKey(String(data.licenseKey));
    await refreshAccountStatus();
    return data.mode === "rotated" ? "rotated" : "generated";
  }, [refreshAccountStatus, user]);

  const createActivationTicket = useCallback(async () => {
    const supabase = getSupabaseClient();
    if (!supabase || !user) throw new Error("Sign in before activating Helper.");
    setError(null);
    const { data, error: invokeError } = await supabase.functions.invoke("create-activation-ticket", {
      body: {},
    });
    if (invokeError) throw invokeError;
    if (data?.ok === false || !data?.activationUrl) {
      throw new Error(data?.error ?? "Activation link was not returned.");
    }
    return {
      activationUrl: String(data.activationUrl),
      expiresAt: String(data.expiresAt ?? ""),
      state: String(data.state ?? ""),
      accessPath: String(data.accessPath ?? ""),
    };
  }, [user]);

  const createCustomerPortal = useCallback(async () => {
    const supabase = getSupabaseClient();
    if (!supabase || !user) throw new Error("Sign in before managing billing.");
    setError(null);
    const { data, error: invokeError } = await supabase.functions.invoke("create-portal", {
      body: {},
    });
    if (invokeError) throw invokeError;
    if (!data?.portalUrl) throw new Error(data?.error ?? "Billing portal URL was not returned.");
    return String(data.portalUrl);
  }, [user]);

  const revokeDevice = useCallback(
    async (activationId: string) => {
      const supabase = getSupabaseClient();
      if (!supabase || !user) throw new Error("Sign in before revoking a device.");
      setError(null);
      const { data, error: invokeError } = await supabase.functions.invoke("revoke-device", {
        body: { activationId },
      });
      if (invokeError) throw invokeError;
      if (data?.ok === false) throw new Error(data.error ?? "Device revocation failed.");
      await refreshAccountStatus();
    },
    [refreshAccountStatus, user]
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      configured,
      loading,
      statusLoading,
      session,
      user,
      profile,
      request,
      entitlements,
      licenses,
      subscriptions,
      paymentOrders,
      activations,
      generatedLicenseKey,
      error,
      signInWithGoogle,
      signInWithMagicLink,
      signOut,
      refreshAccountStatus,
      activatePilotAccess,
      createCheckout,
      capturePayPalOrder,
      createCustomerPortal,
      rotateLicenseKey,
      createActivationTicket,
      revokeDevice,
    }),
    [
      configured,
      loading,
      statusLoading,
      session,
      user,
      profile,
      request,
      entitlements,
      licenses,
      subscriptions,
      paymentOrders,
      activations,
      generatedLicenseKey,
      error,
      signInWithGoogle,
      signInWithMagicLink,
      signOut,
      refreshAccountStatus,
      activatePilotAccess,
      createCheckout,
      capturePayPalOrder,
      createCustomerPortal,
      rotateLicenseKey,
      createActivationTicket,
      revokeDevice,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
