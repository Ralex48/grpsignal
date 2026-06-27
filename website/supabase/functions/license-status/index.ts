import {
  activationStatusPayload,
  badRequest,
  errorMessage,
  json,
  normalizeLicenseState,
  sha256Hex,
  adminClient,
} from "../_shared/license.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return json({ ok: true });
  if (req.method !== "POST") return badRequest("Method not allowed.", 405);

  try {
    const body = await req.json().catch(() => ({}));
    const activationToken = String(body.activationToken ?? body.activation_token ?? "").trim();
    if (!activationToken) return badRequest("Activation token is required.", 401);

    const supabase = adminClient();
    const tokenHash = await sha256Hex(activationToken);
    const { data: activation, error } = await supabase
      .from("license_activations")
      .select("*, licenses(*)")
      .eq("activation_token_hash", tokenHash)
      .maybeSingle();
    if (error) throw error;
    if (!activation || activation.revoked_at) return badRequest("Activation is not valid.", 403);

    const license = await normalizeLicenseState(supabase, activation.licenses);
    const state = license.state;

    await supabase
      .from("license_activations")
      .update({ last_seen_at: new Date().toISOString() })
      .eq("id", activation.id);

    return json(await activationStatusPayload({ ...license, state }, activation));
  } catch (error) {
    return badRequest(errorMessage(error, "License status failed."), 500);
  }
});
