import { adminClient, badRequest, json } from "../_shared/license.ts";
import { foundingStatus } from "../_shared/founding.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return json({ ok: true });
  if (req.method !== "GET" && req.method !== "POST") return badRequest("Method not allowed.", 405);

  try {
    const status = await foundingStatus(adminClient());
    return json({ ok: true, ...status });
  } catch (error) {
    return badRequest(error instanceof Error ? error.message : "Founding status failed.", 500);
  }
});
