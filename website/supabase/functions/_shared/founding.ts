export type FoundingTier = {
  limit: number;
  amount: string;
};

export const FOUNDING_TIERS: FoundingTier[] = [
  { limit: 50, amount: "48.00" },
  { limit: 100, amount: "72.00" },
  { limit: 200, amount: "99.00" },
];

function parseOffset(value: string | undefined) {
  const parsed = Number(value ?? "7");
  if (!Number.isFinite(parsed)) return 7;
  return Math.max(0, Math.floor(parsed));
}

export function foundingSoldOffset() {
  return parseOffset(Deno.env.get("FOUNDING_LIFETIME_SOLD_OFFSET") ?? Deno.env.get("NEXT_PUBLIC_FOUNDING_LIFETIME_SOLD_OFFSET"));
}

export function amountCents(amount: string) {
  return Number(amount.replace(".", ""));
}

export function tierForSoldCount(sold: number) {
  const tierIndex = FOUNDING_TIERS.findIndex((tier) => sold < tier.limit);
  const lastTier = FOUNDING_TIERS[FOUNDING_TIERS.length - 1];
  const activeTier = tierIndex === -1 ? lastTier : FOUNDING_TIERS[tierIndex];
  const soldOut = tierIndex === -1;
  const progressPercent = activeTier.limit > 0 ? Math.min(100, Math.round((sold / activeTier.limit) * 100)) : 100;
  return {
    tierIndex: tierIndex === -1 ? FOUNDING_TIERS.length - 1 : tierIndex,
    tier: activeTier,
    nextTier: tierIndex >= 0 && tierIndex < FOUNDING_TIERS.length - 1 ? FOUNDING_TIERS[tierIndex + 1] : null,
    soldOut,
    remaining: Math.max(activeTier.limit - sold, 0),
    progressPercent,
  };
}

export async function completedLifetimeCount(supabase: any) {
  const { count, error } = await supabase
    .from("payment_orders")
    .select("id", { count: "exact", head: true })
    .eq("provider", "paypal")
    .eq("access_path", "lifetime")
    .eq("provider_status", "completed");
  if (error) throw error;
  return count ?? 0;
}

export async function foundingStatus(supabase: Parameters<typeof completedLifetimeCount>[0]) {
  const completedCount = await completedLifetimeCount(supabase);
  const soldOffset = foundingSoldOffset();
  const sold = completedCount + soldOffset;
  const active = tierForSoldCount(sold);
  return {
    sold,
    completedCount,
    soldOffset,
    tiers: FOUNDING_TIERS,
    tierIndex: active.tierIndex,
    limit: active.tier.limit,
    amount: active.tier.amount,
    amountCents: amountCents(active.tier.amount),
    remaining: active.remaining,
    progressPercent: active.progressPercent,
    nextAmount: active.nextTier?.amount ?? null,
    soldOut: active.soldOut,
  };
}
