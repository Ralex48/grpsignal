import { badRequest, json, requireUser } from "../_shared/license.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return json({ ok: true });
  if (req.method !== "POST") return badRequest("Method not allowed.", 405);

  try {
    const { supabase, user } = await requireUser(req);
    const body = await req.json().catch(() => ({}));
    const activationId = String(body.activationId ?? body.activation_id ?? "").trim();
    if (!activationId) return badRequest("activationId is required.");

    const { data: activation, error: readError } = await supabase
      .from("license_activations")
      .select("id, licenses(user_id)")
      .eq("id", activationId)
      .maybeSingle();
    if (readError) throw readError;
    const activationRecord = activation as {
      licenses?: { user_id?: string | null } | Array<{ user_id?: string | null }> | null;
    } | null;
    const licenseRef = Array.isArray(activationRecord?.licenses)
      ? activationRecord?.licenses[0]
      : activationRecord?.licenses;
    if (!activation || licenseRef?.user_id !== user.id) return badRequest("Device activation not found.", 404);

    const { error } = await supabase
      .from("license_activations")
      .update({ revoked_at: new Date().toISOString() })
      .eq("id", activationId);
    if (error) throw error;
    return json({ ok: true });
  } catch (error) {
    return badRequest(error instanceof Error ? error.message : "Device revocation failed.", 500);
  }
});
