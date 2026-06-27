import {
  activateLicenseForDevice,
  activationStatusPayload,
  badRequest,
  errorMessage,
  json,
  normalizeDeviceName,
  sha256Hex,
  adminClient,
} from "../_shared/license.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return json({ ok: true });
  if (req.method !== "POST") return badRequest("Method not allowed.", 405);

  try {
    const body = await req.json().catch(() => ({}));
    const licenseKey = String(body.licenseKey ?? body.license_key ?? "").trim();
    const deviceId = String(body.deviceId ?? body.device_id ?? "").trim();
    const deviceName = normalizeDeviceName(body.deviceName ?? body.device_name);
    if (!licenseKey || licenseKey.length < 12) return badRequest("A valid license key is required.");
    if (!deviceId || deviceId.length < 8 || deviceId.length > 120) return badRequest("A stable device_id is required.");

    const supabase = adminClient();
    const licenseHash = await sha256Hex(licenseKey);
    const { data: license, error: licenseError } = await supabase
      .from("licenses")
      .select("*")
      .eq("license_key_hash", licenseHash)
      .maybeSingle();
    if (licenseError) throw licenseError;
    if (!license) return badRequest("License is not active.", 403);
    const activated = await activateLicenseForDevice(supabase, license, deviceId, deviceName);
    return json(await activationStatusPayload(activated.license, activated.activation, activated.activationToken));
  } catch (error) {
    const status = typeof error === "object" && error && "status" in error && typeof error.status === "number" ? error.status : 500;
    const state = typeof error === "object" && error && "state" in error && typeof error.state === "string" ? { state: error.state } : {};
    return json({ ok: false, error: errorMessage(error, "License activation failed."), ...state }, status);
  }
});
