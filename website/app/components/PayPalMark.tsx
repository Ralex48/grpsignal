"use client";

import { useEffect, useMemo, useState } from "react";

type PayPalNamespace = {
  FUNDING?: { PAYPAL?: string };
  Marks?: (options?: { fundingSource?: string }) => {
    isEligible?: () => boolean;
    render: (selector: string) => Promise<void> | void;
  };
};

declare global {
  interface Window {
    paypal?: PayPalNamespace;
  }
}

let paypalSdkPromise: Promise<void> | null = null;

function loadPayPalSdk(clientId: string) {
  if (typeof window === "undefined") return Promise.resolve();
  if (window.paypal?.Marks) return Promise.resolve();
  if (paypalSdkPromise) return paypalSdkPromise;

  paypalSdkPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>("script[data-grpsignal-paypal-sdk]");
    if (existing) {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener("error", () => reject(new Error("PayPal SDK failed to load.")), { once: true });
      return;
    }

    const script = document.createElement("script");
    const params = new URLSearchParams({
      "client-id": clientId,
      components: "buttons,funding-eligibility,marks",
      currency: "USD",
    });
    script.src = `https://www.paypal.com/sdk/js?${params.toString()}`;
    script.async = true;
    script.dataset.grpsignalPaypalSdk = "true";
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("PayPal SDK failed to load."));
    document.head.appendChild(script);
  });

  return paypalSdkPromise;
}

export function PayPalMark({ label, showText = true }: { label: string; showText?: boolean }) {
  const markId = useMemo(() => `paypal-mark-${Math.random().toString(36).slice(2)}`, []);
  const [sdkRendered, setSdkRendered] = useState(false);

  useEffect(() => {
    const clientId = process.env.NEXT_PUBLIC_PAYPAL_CLIENT_ID;
    if (!clientId) return;

    let cancelled = false;
    void loadPayPalSdk(clientId)
      .then(async () => {
        if (cancelled || !window.paypal?.Marks) return;
        const fundingSource = window.paypal.FUNDING?.PAYPAL;
        const mark = window.paypal.Marks({ fundingSource });
        if (mark.isEligible && !mark.isEligible()) return;
        await mark.render(`#${markId}`);
        if (!cancelled) setSdkRendered(true);
      })
      .catch(() => {
        if (!cancelled) setSdkRendered(false);
      });

    return () => {
      cancelled = true;
    };
  }, [markId]);

  return (
    <span className="paypal-payment-mark" aria-label={label}>
      <span className="paypal-sdk-mark" id={markId} aria-hidden={!sdkRendered} />
      {!sdkRendered && (
        <span className="paypal-fallback-mark" aria-hidden="true">
          <span>Pay</span><span>Pal</span>
        </span>
      )}
      {showText && <span>{label}</span>}
    </span>
  );
}
