import {
  activateLicenseForDevice,
  activationStatusPayload,
  badRequest,
  errorMessage,
  json,
  normalizeDeviceName,
  normalizeLicenseState,
  sha256Hex,
  stateAllowsActivation,
  adminClient,
} from "../_shared/license.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return json({ ok: true });
  if (req.method !== "POST") return badRequest("Method not allowed.", 405);

  try {
    const body = await req.json().catch(() => ({}));
    const ticket = String(body.ticket ?? "").trim();
    const deviceId = String(body.deviceId ?? body.device_id ?? "").trim();
    const deviceName = normalizeDeviceName(body.deviceName ?? body.device_name);
    if (!ticket.startsWith("gst_") || ticket.length < 24 || ticket.length > 140) {
      return badRequest("Activation ticket is not valid.", 403);
    }
    if (!deviceId || deviceId.length < 8 || deviceId.length > 120) {
      return badRequest("A stable device_id is required.");
    }

    const supabase = adminClient();
    const now = new Date().toISOString();
    const ticketHash = await sha256Hex(ticket);
    const { data: ticketRow, error: ticketError } = await supabase
      .from("activation_tickets")
      .update({
        used_at: now,
        used_device_id: deviceId,
        used_device_name: deviceName,
      })
      .eq("ticket_hash", ticketHash)
      .is("used_at", null)
      .gt("expires_at", now)
      .select("*, licenses(*)")
      .maybeSingle();
    if (ticketError) throw ticketError;
    if (!ticketRow) return badRequest("Activation ticket is invalid, expired, or already used.", 403);

    const row = ticketRow as Record<string, unknown> & {
      licenses?: Record<string, unknown> | Array<Record<string, unknown>> | null;
    };
    const license = Array.isArray(row.licenses) ? row.licenses[0] : row.licenses;
    if (!license || license.id !== row.license_id || license.user_id !== row.user_id) {
      return badRequest("Activation ticket is not valid.", 403);
    }

    const normalized = await normalizeLicenseState(supabase, license);
    if (!stateAllowsActivation(normalized.state)) {
      return json({
        ok: false,
        error: normalized.state === "upgrade_required" ? "upgrade_required" : "License is not active.",
        state: normalized.state,
      }, 403);
    }

    const activated = await activateLicenseForDevice(supabase, normalized, deviceId, deviceName);
    return json(await activationStatusPayload(activated.license, activated.activation, activated.activationToken));
  } catch (error) {
    const status = typeof error === "object" && error && "status" in error && typeof error.status === "number" ? error.status : 500;
    const state = typeof error === "object" && error && "state" in error && typeof error.state === "string" ? { state: error.state } : {};
    return json({ ok: false, error: errorMessage(error, "Activation ticket redemption failed."), ...state }, status);
  }
});
