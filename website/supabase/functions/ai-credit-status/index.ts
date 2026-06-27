import { managedAiCreditsEnabled, noStoreJson, objectValue, resolveCreditSubject, ensureAiCreditStatus } from "../_shared/ai_credits.ts";

async function statusBody(req: Request) {
  if (req.method === "GET") {
    const url = new URL(req.url);
    return {
      licenseId: url.searchParams.get("licenseId") ?? url.searchParams.get("license_id") ?? undefined,
    };
  }
  return objectValue(await req.json().catch(() => ({})));
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return noStoreJson({ ok: true });
  if (req.method !== "GET" && req.method !== "POST") {
    return noStoreJson({ ok: false, error: "Method not allowed." }, 405);
  }

  try {
    const body = await statusBody(req);
    const subject = await resolveCreditSubject(req, body);
    const status = await ensureAiCreditStatus(subject);
    return noStoreJson({
      ok: true,
      enabled: managedAiCreditsEnabled(),
      authMode: subject.authMode,
      licenseId: subject.licenseId,
      activationId: subject.activationId,
      state: subject.license.state ?? null,
      accessPath: subject.license.access_path ?? null,
      balance: status.balance,
      updatedAt: status.updatedAt,
      grants: status.grants,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "AI Review credit status could not be loaded.";
    return noStoreJson({ ok: false, error: message }, 500);
  }
});
