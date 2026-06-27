import {
  badRequest,
  errorMessage,
  json,
  normalizeLicenseState,
  randomToken,
  requireUser,
  sha256Hex,
  stateAllowsActivation,
} from "../_shared/license.ts";

function ticketTtlMinutes() {
  const configured = Number(Deno.env.get("ACTIVATION_TICKET_TTL_MINUTES") ?? "10");
  if (!Number.isFinite(configured) || configured < 1) return 10;
  return Math.min(configured, 60);
}

function addMinutes(date: Date, minutes: number) {
  return new Date(date.getTime() + minutes * 60 * 1000).toISOString();
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return json({ ok: true });
  if (req.method !== "POST") return badRequest("Method not allowed.", 405);

  try {
    const { supabase, user } = await requireUser(req);
    const { data: licenses, error: licenseError } = await supabase
      .from("licenses")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false });
    if (licenseError) throw licenseError;

    let latestState: string | null = null;
    let activeLicense: Record<string, unknown> | null = null;
    for (const candidate of licenses ?? []) {
      const normalized = await normalizeLicenseState(supabase, candidate);
      latestState ??= normalized.state;
      if (stateAllowsActivation(normalized.state)) {
        activeLicense = normalized;
        break;
      }
    }

    if (!activeLicense) {
      return json({
        ok: false,
        error: latestState === "upgrade_required" ? "upgrade_required" : "No active license is available for activation.",
        state: latestState ?? "not_found",
      }, 403);
    }

    const ticket = randomToken("gst");
    const ticketHash = await sha256Hex(ticket);
    const now = new Date();
    const expiresAt = addMinutes(now, ticketTtlMinutes());
    const { error: insertError } = await supabase.from("activation_tickets").insert({
      user_id: user.id,
      license_id: activeLicense.id,
      ticket_hash: ticketHash,
      expires_at: expiresAt,
    });
    if (insertError) throw insertError;

    return json({
      ok: true,
      ticket,
      expiresAt,
      activationUrl: `grpsignal://activate?ticket=${encodeURIComponent(ticket)}`,
      licenseId: activeLicense.id,
      state: activeLicense.state,
      accessPath: activeLicense.access_path ?? "free",
    });
  } catch (error) {
    return badRequest(errorMessage(error, "Activation ticket creation failed."), 500);
  }
});
