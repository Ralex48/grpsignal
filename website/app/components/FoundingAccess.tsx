"use client";

import { useEffect, useState } from "react";
import type { AccessPath, PaymentProvider } from "@/lib/license";
import { localizedPath } from "@/lib/routes";
import { site } from "@/lib/site";
import { getSupabaseClient } from "@/lib/supabase";
import { translations, type Locale } from "@/lib/translations";
import { useAuth } from "./AuthProvider";
import { useLocale } from "./LocaleProvider";
import { Check, Zap } from "./Icons";
import { PayPalMark } from "./PayPalMark";

type PaidAccessPath = Exclude<AccessPath, "free">;

const checkoutLockStates = new Set(["active_paid", "trial_limited", "pending_payment", "past_due_grace"]);
const fallbackSold = site.pricing.lifetime.soldOffset;
const foundingTiers = site.pricing.lifetime.tiers;
const pilotRelease = site.pricing.pilotRelease;

type FundingStatus = {
  sold: number;
  tierIndex: number;
  limit: number;
  amount: string;
  remaining: number;
  progressPercent: number;
  nextAmount: string | null;
  soldOut: boolean;
};

function enabledPaymentProviders() {
  const raw = process.env.NEXT_PUBLIC_PAYMENT_PROVIDERS ?? "paypal";
  const providers = raw
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter((value): value is PaymentProvider => value === "paypal" || value === "stripe");
  return new Set<PaymentProvider>(providers.length ? providers : ["paypal"]);
}

function localFundingStatus(sold = fallbackSold): FundingStatus {
  const tierIndex = foundingTiers.findIndex((tier) => sold < tier.seats);
  const resolvedIndex = tierIndex === -1 ? foundingTiers.length - 1 : tierIndex;
  const tier = foundingTiers[resolvedIndex];
  return {
    sold,
    tierIndex: resolvedIndex,
    limit: tier.seats,
    amount: `${tier.price}.00`,
    remaining: Math.max(tier.seats - sold, 0),
    progressPercent: Math.min(100, Math.round((sold / tier.seats) * 100)),
    nextAmount: resolvedIndex < foundingTiers.length - 1 ? `${foundingTiers[resolvedIndex + 1].price}.00` : null,
    soldOut: tierIndex === -1,
  };
}

function formatUsdAmount(amount: string) {
  const value = Number(amount);
  if (!Number.isFinite(value)) return `$${amount}`;
  return `$${value.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

export function FoundingAccess({ localeOverride }: { localeOverride?: Locale }) {
  const { d: contextDict, locale } = useLocale();
  const activeLocale = localeOverride ?? locale;
  const d = localeOverride ? translations[localeOverride] : contextDict;
  const { configured, loading, statusLoading, user, licenses, createCheckout } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [funding, setFunding] = useState<FundingStatus>(() => localFundingStatus());
  const providers = enabledPaymentProviders();
  const paypalEnabled = providers.has("paypal");
  const stripeEnabled = providers.has("stripe");
  const hasPaidCheckoutLock = licenses.some((license) => (
    license.access_path !== "free" && checkoutLockStates.has(license.state)
  ));
  const checkoutStatusPending = configured && (loading || (Boolean(user) && statusLoading));
  const topPaths = d.pricingPage.paths.filter((path) => path.accessPath !== "lifetime");
  const lifetimePath = d.pricingPage.paths.find((path) => path.accessPath === "lifetime");
  const fundingLabel = `${funding.sold} / ${funding.limit}`;
  const currentLifetimePrice = formatUsdAmount(funding.amount);
  const nextLifetimePrice = funding.nextAmount ? formatUsdAmount(funding.nextAmount) : null;
  const fundingProgressClass = funding.progressPercent >= 85
    ? "danger"
    : funding.progressPercent >= 65
      ? "warning"
      : "";

  useEffect(() => {
    const supabase = getSupabaseClient();
    if (!supabase) return;

    let cancelled = false;
    void supabase.functions.invoke("founding-status")
      .then(({ data }) => {
        if (cancelled || !data || data.ok === false) return;
        setFunding({
          sold: Number(data.sold ?? fallbackSold),
          tierIndex: Number(data.tierIndex ?? 0),
          limit: Number(data.limit ?? foundingTiers[0].seats),
          amount: String(data.amount ?? `${foundingTiers[0].price}.00`),
          remaining: Number(data.remaining ?? foundingTiers[0].seats - fallbackSold),
          progressPercent: Number(data.progressPercent ?? Math.round((fallbackSold / foundingTiers[0].seats) * 100)),
          nextAmount: data.nextAmount ? String(data.nextAmount) : null,
          soldOut: Boolean(data.soldOut),
        });
      })
      .catch(() => {
        if (!cancelled) setFunding(localFundingStatus());
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const startCheckout = async (provider: PaymentProvider, accessPath: PaidAccessPath) => {
    if (checkoutStatusPending || hasPaidCheckoutLock) {
      setError(null);
      return;
    }
    if (!configured || !user) {
      window.location.href = localizedPath("login", activeLocale);
      return;
    }
    setBusy(`${provider}:${accessPath}`);
    setError(null);
    try {
      const url = await createCheckout(provider, accessPath);
      window.location.href = url;
    } catch (err) {
      setError(d.pricingPage.checkoutError);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="section" id="pricing">
      <div className="container">
        <div className="section-head" style={{ textAlign: "center", margin: "0 auto" }}>
          <span className="eyebrow">{d.pricingPage.eyebrow}</span>
          <h2 className="display">{d.pricingPage.title}</h2>
          {d.pricingPage.lede && <p className="lede" style={{ margin: "20px auto 0" }}>{d.pricingPage.lede}</p>}
        </div>

        {error && <p className="form-error" style={{ textAlign: "center", marginTop: 24 }}>{error}</p>}

        {hasPaidCheckoutLock && (
          <div className="pricing-account-notice" role="status">
            <div>
              <b>{d.pricingPage.activeAccountTitle}</b>
              <p>{d.pricingPage.activeAccountBody}</p>
            </div>
            <a className="btn btn-ghost" href={localizedPath("account", activeLocale)}>{d.pricingPage.activeAccountCta}</a>
          </div>
        )}

        <div className="pricing-path-grid">
          {topPaths.map((path) => {
            const accessPath = path.accessPath;
            const isFree = accessPath === "free";
            return (
              <article className={`plan pricing-path-card ${pilotRelease ? (isFree ? "featured" : "") : (accessPath === "annual" ? "featured" : "")}`} key={accessPath}>
                <h3>{path.title}</h3>
                <div className="amount">{path.price}</div>
                <p className="sub">{path.body}</p>

                <ul>
                  {path.points.map((point) => (
                    <li key={point}>
                      <Check size={18} /> <span>{point}</span>
                    </li>
                  ))}
                </ul>

                <div className="pricing-card-action">
                  {pilotRelease ? (
                    isFree ? (
                      <a className="btn btn-signal btn-lg" href={localizedPath("earlyAccess", activeLocale)}>
                        <Zap size={18} /> {path.cta}
                      </a>
                    ) : (
                      <p className="price-note" style={{ textAlign: "start", marginTop: 0 }}>
                        {d.pricingPage.stableReleaseNote}
                      </p>
                    )
                  ) : checkoutStatusPending ? (
                    <p className="price-note" style={{ textAlign: "start", marginTop: 0 }}>
                      {d.pricingPage.checkingAccount}
                    </p>
                  ) : isFree ? (
                    hasPaidCheckoutLock ? (
                      <a className="btn btn-ghost btn-lg" href={localizedPath("account", activeLocale)}>{d.pricingPage.activeAccountCta}</a>
                    ) : (
                      <a className="btn btn-signal btn-lg" href={localizedPath("earlyAccess", activeLocale)}>
                        <Zap size={18} /> {path.cta}
                      </a>
                    )
                  ) : hasPaidCheckoutLock ? (
                    <a className="btn btn-ghost btn-lg" href={localizedPath("account", activeLocale)}>{d.pricingPage.activeAccountCta}</a>
                  ) : (
                    <div className="checkout-actions">
                      {paypalEnabled && (
                        <button
                          className="btn btn-signal btn-lg"
                          type="button"
                          disabled={busy === `paypal:${accessPath}`}
                          onClick={() => void startCheckout("paypal", accessPath as PaidAccessPath)}
                        >
                          <Zap size={18} /> {path.cta}
                        </button>
                      )}
                      {stripeEnabled && (
                        <button
                          className="btn btn-ghost btn-lg"
                          type="button"
                          disabled={busy === `stripe:${accessPath}`}
                          onClick={() => void startCheckout("stripe", accessPath as PaidAccessPath)}
                        >
                          {d.pricingPage.providerStripe}
                        </button>
                      )}
                      {!paypalEnabled && !stripeEnabled && (
                        <p className="price-note" style={{ textAlign: "start", marginTop: 0 }}>
                          {d.pricingPage.checkoutUnavailable}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>

        {lifetimePath && (
          <article className="plan pricing-funding-card">
            <div className="pricing-funding-copy">
              <span className="pricing-funding-kicker">{d.pricingPage.fundingEyebrow}</span>
              <h3>{lifetimePath.title}</h3>
              <div className="amount">{currentLifetimePrice} <sub>{d.pricingPage.once}</sub></div>
              <p className="sub">{lifetimePath.body}</p>

              <div className="founding-progress" aria-label={d.pricingPage.fundingProgressLabel}>
                <div className="founding-progress-head">
                  <span>{d.pricingPage.fundingProgressLabel}</span>
                  <b>{fundingLabel}</b>
                </div>
                <div className={`founding-progress-track ${fundingProgressClass}`}>
                  <span style={{ width: `${funding.progressPercent}%` }} />
                </div>
                <p>
                  {nextLifetimePrice
                    ? d.pricingPage.fundingNext.replace("{remaining}", String(funding.remaining)).replace("{nextPrice}", nextLifetimePrice)
                    : d.pricingPage.fundingLast.replace("{remaining}", String(funding.remaining))}
                </p>
              </div>

              <div className="funding-tier-grid" aria-label={d.pricingPage.fundingTiersLabel}>
                {foundingTiers.map((tier, index) => (
                  <div className={`funding-tier ${index === funding.tierIndex ? "active" : ""}`} key={`${tier.seats}-${tier.price}`}>
                    <b>${tier.price}</b>
                    <span>{d.pricingPage.fundingTierLabels[index] ?? d.pricingPage.fundingTierSeats.replace("{limit}", String(tier.seats))}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="pricing-funding-side">
              {paypalEnabled && !hasPaidCheckoutLock && (
                <div className="pricing-provider-note pricing-provider-note--funding" role="note">
                  <PayPalMark label="PayPal" showText={false} />
                  <span>{d.pricingPage.paymentNote}</span>
                </div>
              )}

              <ul>
                {lifetimePath.points.map((point) => (
                  <li key={point}>
                    <Check size={18} /> <span>{point}</span>
                  </li>
                ))}
              </ul>

              <div className="pricing-card-action">
                {checkoutStatusPending ? (
                  <p className="price-note" style={{ textAlign: "start", marginTop: 0 }}>
                    {d.pricingPage.checkingAccount}
                  </p>
                ) : hasPaidCheckoutLock ? (
                  <a className="btn btn-ghost btn-lg" href={localizedPath("account", activeLocale)}>{d.pricingPage.activeAccountCta}</a>
                ) : funding.soldOut ? (
                  <button className="btn btn-ghost btn-lg" type="button" disabled>
                    {d.pricingPage.fundingSoldOut}
                  </button>
                ) : paypalEnabled ? (
                  <button
                    className="btn btn-signal btn-lg"
                    type="button"
                    disabled={busy === "paypal:lifetime"}
                    onClick={() => void startCheckout("paypal", "lifetime")}
                  >
                    <Zap size={18} /> {lifetimePath.cta}
                  </button>
                ) : stripeEnabled ? (
                  <button
                    className="btn btn-ghost btn-lg"
                    type="button"
                    disabled={busy === "stripe:lifetime"}
                    onClick={() => void startCheckout("stripe", "lifetime")}
                  >
                    {d.pricingPage.providerStripe}
                  </button>
                ) : (
                  <p className="price-note" style={{ textAlign: "start", marginTop: 0 }}>
                    {d.pricingPage.checkoutUnavailable}
                  </p>
                )}
              </div>
            </div>
          </article>
        )}
      </div>
    </section>
  );
}
