"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { safeNextPath } from "@/lib/authRedirect";
import { getSupabaseClient, isSupabaseConfigured } from "@/lib/supabase";
import { Nav } from "../../components/Nav";
import { Footer } from "../../components/Footer";
import { useLocale } from "../../components/LocaleProvider";

const OTP_TYPES = new Set(["signup", "invite", "magiclink", "recovery", "email_change", "email"]);

function paramsFromHash(hash: string) {
  return new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);
}

export function CallbackContent() {
  const router = useRouter();
  const { d } = useLocale();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const finish = async () => {
      const supabase = getSupabaseClient();
      if (!isSupabaseConfigured() || !supabase) {
        setError(d.common.notConfigured);
        return;
      }

      try {
        const url = new URL(window.location.href);
        const nextPath = safeNextPath(url.searchParams.get("next"));
        const hash = paramsFromHash(window.location.hash);
        const callbackError = url.searchParams.get("error_description") ?? hash.get("error_description");
        if (callbackError) throw new Error(callbackError);

        const code = url.searchParams.get("code");
        const tokenHash = url.searchParams.get("token_hash") ?? hash.get("token_hash");
        const type = url.searchParams.get("type") ?? hash.get("type");
        const accessToken = hash.get("access_token");
        const refreshToken = hash.get("refresh_token");

        if (accessToken && refreshToken) {
          const { error: setSessionError } = await supabase.auth.setSession({
            access_token: accessToken,
            refresh_token: refreshToken,
          });
          if (setSessionError) throw setSessionError;
        } else if (tokenHash && type && OTP_TYPES.has(type)) {
          const { error: verifyError } = await supabase.auth.verifyOtp({
            token_hash: tokenHash,
            type: type as "signup" | "invite" | "magiclink" | "recovery" | "email_change" | "email",
          });
          if (verifyError) throw verifyError;
        } else if (code) {
          const { error: exchangeError } = await supabase.auth.exchangeCodeForSession(code);
          if (exchangeError) throw exchangeError;
        }

        const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
        if (sessionError) throw sessionError;
        if (!sessionData.session) {
          throw new Error("The sign-in link did not create a session. Request a new link in this same browser, then open that email link here.");
        }

        window.history.replaceState(null, "", "/auth/callback/");
        router.replace(nextPath || "/account/");
      } catch (err) {
        setError(err instanceof Error ? err.message : d.login.callbackError);
      }
    };

    void finish();
  }, [d.common.notConfigured, d.login.callbackError, router]);

  return (
    <>
      <Nav active="home" />
      <main className="section">
        <div className="container center-stage">
          <div className="note-card" style={{ maxWidth: 560 }}>
            <span className="eyebrow">{d.login.eyebrow}</span>
            <h1 className="display" style={{ marginTop: 14 }}>
              {error ? d.login.callbackError : d.login.callbackTitle}
            </h1>
            <p className="lede" style={{ marginTop: 18 }}>
              {error ?? d.common.loading}
            </p>
            {error && (
              <div className="hero-actions" style={{ justifyContent: "center" }}>
                <a className="btn btn-signal" href="/login/">{d.nav.login}</a>
              </div>
            )}
          </div>
        </div>
      </main>
      <Footer />
    </>
  );
}
