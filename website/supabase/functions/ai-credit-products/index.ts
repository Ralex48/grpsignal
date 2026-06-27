import { adminClient } from "../_shared/license.ts";
import { listActiveProducts, managedAiCreditsEnabled, noStoreJson } from "../_shared/ai_credits.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return noStoreJson({ ok: true });
  if (req.method !== "GET") return noStoreJson({ ok: false, error: "Method not allowed." }, 405);

  try {
    const supabase = adminClient();
    const { products, pricingVersion } = await listActiveProducts(supabase);
    return noStoreJson({
      ok: true,
      enabled: managedAiCreditsEnabled(),
      pricingVersion,
      updatedAt: pricingVersion,
      products,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "AI Review products could not be loaded.";
    return noStoreJson({ ok: false, error: message }, 500);
  }
});
