import { badRequest, ensureLicense, json, randomToken, requireUser, sha256Hex } from "../_shared/license.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return json({ ok: true });
  if (req.method !== "POST") return badRequest("Method not allowed.", 405);

  try {
    const { supabase, user } = await requireUser(req);
    const license = await ensureLicense(supabase, user.id, "free");
    const mode = license.license_key_hash ? "rotated" : "generated";
    const licenseKey = randomToken("grp");
    const licenseHash = await sha256Hex(licenseKey);
    const now = new Date().toISOString();

    const { data: updated, error: updateError } = await supabase
      .from("licenses")
      .update({ license_key_hash: licenseHash })
      .eq("id", license.id)
      .eq("user_id", user.id)
      .select("*")
      .single();
    if (updateError) throw updateError;

    const { error: revokeError } = await supabase
      .from("license_activations")
      .update({ revoked_at: now })
      .eq("license_id", license.id)
      .is("revoked_at", null);
    if (revokeError) throw revokeError;

    return json({
      ok: true,
      mode,
      licenseKey,
      license: updated,
      activationsRevoked: true,
    });
  } catch (error) {
    return badRequest(error instanceof Error ? error.message : "License key rotation failed.", 500);
  }
});
