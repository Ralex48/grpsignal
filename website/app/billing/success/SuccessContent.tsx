"use client";

import { useEffect, useState } from "react";
import { SubHeader } from "@/app/components/SubHeader";
import { Footer } from "@/app/components/Footer";
import { Check } from "@/app/components/Icons";
import { useLocale } from "@/app/components/LocaleProvider";
import { useAuth } from "@/app/components/AuthProvider";
import { localizedPath } from "@/lib/routes";
import { site } from "@/lib/site";

export function SuccessContent() {
  const { d, locale } = useLocale();
  const { configured, loading, user, capturePayPalOrder } = useAuth();
  const [captureState, setCaptureState] = useState<"idle" | "capturing" | "done" | "error" | "signin">("idle");
  const [captureError, setCaptureError] = useState<string | null>(null);

  useEffect(() => {
    if (!configured || loading || captureState !== "idle") return;
    const params = new URLSearchParams(window.location.search);
    const provider = params.get("provider");
    const accessPath = params.get("access_path");
    const orderId = params.get("token") ?? params.get("order_id");
    if (provider !== "paypal" || accessPath !== "lifetime" || !orderId) return;
    if (!user) {
      setCaptureState("signin");
      return;
    }

    setCaptureState("capturing");
    void capturePayPalOrder(orderId)
      .then(() => {
        setCaptureState("done");
      })
      .catch((error) => {
        setCaptureError(d.billing.captureError);
        setCaptureState("error");
      });
  }, [capturePayPalOrder, captureState, configured, d.billing.captureError, loading, user]);

  const captureMessage =
    captureState === "capturing" ? d.billing.capturePending :
    captureState === "done" ? d.billing.captureDone :
    captureState === "signin" ? d.billing.captureSignIn :
    captureState === "error" ? captureError ?? d.billing.captureError :
    null;

  return (
    <>
      <SubHeader />
      <main className="section">
        <div className="container center-stage">
          <div style={{ maxWidth: 540 }}>
            <span className="big-tick"><Check size={36} /></span>
            <h1 className="display">{d.billing.successTitle}</h1>
            <p className="lede" style={{ margin: "18px auto 0" }}>{d.billing.successLede}</p>
            {captureMessage && (
              <p className={captureState === "error" ? "form-error" : "form-success"} style={{ marginTop: 18 }}>
                {captureMessage}
              </p>
            )}

            <div className="note-card" style={{ textAlign: "start", marginTop: 28 }}>
              <ol style={{ paddingInlineStart: 20, display: "grid", gap: 12, color: "var(--ink-2)" }}>
                {d.billing.successSteps.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ol>
            </div>

            <div className="hero-actions" style={{ justifyContent: "center", marginTop: 28 }}>
              <a className="btn btn-signal" href={localizedPath("account", locale)}>{d.billing.howBtn}</a>
              <a className="btn btn-ghost" href={localizedPath("account", locale)}>{d.nav.account}</a>
              <a className="btn btn-ghost" href={`mailto:${site.support.email}`}>{d.billing.helpBtn}</a>
            </div>
          </div>
        </div>
      </main>
      <Footer />
    </>
  );
}
