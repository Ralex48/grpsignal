import {
  DEFAULT_MAX_DEVICES,
  accessLimits,
  badRequest,
  errorMessage,
  freePilotEndsAt,
  json,
  normalizeLicenseState,
  requireUser,
  stateAllowsActivation,
  type LicenseRecord,
} from "../_shared/license.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return json({ ok: true });
  if (req.method !== "POST") return badRequest("Method not allowed.", 405);

  try {
    const { supabase, user } = await requireUser(req);
    const { data: licenses, error: licenseReadError } = await supabase
      .from("licenses")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false });
    if (licenseReadError) throw licenseReadError;

    let license: LicenseRecord | null = null;
    let expiredPilot: LicenseRecord | null = null;
    let latestState = "not_found";
    for (const candidate of licenses ?? []) {
      const normalized = await normalizeLicenseState(supabase, candidate);
      latestState = String(normalized.state ?? latestState);
      if (stateAllowsActivation(normalized.state)) {
        license = normalized;
        break;
      }
      if (normalized.access_path === "free" && normalized.state === "upgrade_required") {
        expiredPilot = normalized;
      }
    }

    if (!license && expiredPilot) {
      return json({
        ok: false,
        error: "upgrade_required",
        state: "upgrade_required",
        accessPath: "free",
      }, 403);
    }

    if (!license) {
      const { data: created, error: createError } = await supabase
        .from("licenses")
        .insert({
          user_id: user.id,
          access_path: "free",
          state: "free_sandbox",
          pilot_ends_at: freePilotEndsAt(),
          max_devices: DEFAULT_MAX_DEVICES,
        })
        .select("*")
        .single();
      if (createError) throw createError;
      license = await normalizeLicenseState(supabase, created);
    }

    if (!stateAllowsActivation(license.state)) {
      return json({
        ok: false,
        error: "No active license is available for activation.",
        state: latestState,
        accessPath: license.access_path ?? "free",
      }, 403);
    }

    if (license.access_path === "free" && license.state === "free_sandbox") {
      const pilotEndsAt = typeof license.pilot_ends_at === "string" ? license.pilot_ends_at : null;
      const limits = {
        ...accessLimits("free", "free_sandbox"),
        pilot_ends_at: pilotEndsAt,
      };
      const { error: entitlementError } = await supabase.from("entitlements").upsert({
        user_id: user.id,
        tier: "free_sandbox",
        status: "active",
        limits,
        expires_at: pilotEndsAt,
      }, { onConflict: "user_id,tier" });
      if (entitlementError) throw entitlementError;
    }

    return json({
      ok: true,
      licenseId: license.id,
      state: license.state,
      accessPath: license.access_path ?? "free",
      pilotEndsAt: license.pilot_ends_at ?? null,
      maxDevices: license.max_devices ?? 2,
    });
  } catch (error) {
    return badRequest(errorMessage(error, "Pilot access activation failed."), 500);
  }
});
