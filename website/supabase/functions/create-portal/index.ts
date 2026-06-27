import { badRequest, json, requireUser } from "../_shared/license.ts";

function env(name: string) {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

function siteUrl() {
  return (Deno.env.get("SITE_URL") ?? "https://grpsignal.com").replace(/\/+$/, "");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return json({ ok: true });
  if (req.method !== "POST") return badRequest("Method not allowed.", 405);

  try {
    const { supabase, user } = await requireUser(req);
    const { data: subscription, error } = await supabase
      .from("subscriptions")
      .select("*")
      .eq("user_id", user.id)
      .eq("provider", "stripe")
      .not("provider_customer_id", "is", null)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    if (!subscription?.provider_customer_id) return badRequest("No Stripe customer is linked to this account.", 404);

    const body = new URLSearchParams({
      customer: subscription.provider_customer_id,
      return_url: `${siteUrl()}/account/`,
    });
    const response = await fetch("https://api.stripe.com/v1/billing_portal/sessions", {
      method: "POST",
      headers: {
        authorization: `Bearer ${env("STRIPE_SECRET_KEY")}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload?.error?.message ?? "Stripe portal creation failed.");

    return json({ ok: true, portalUrl: payload.url });
  } catch (error) {
    return badRequest(error instanceof Error ? error.message : "Billing portal failed.", 500);
  }
});
