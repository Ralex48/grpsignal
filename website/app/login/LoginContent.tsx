"use client";

import { useEffect, useState, type FormEvent } from "react";
import { safeNextPath } from "@/lib/authRedirect";
import { localizedPath } from "@/lib/routes";
import { dirFor, translations, type Locale } from "@/lib/translations";
import { Nav } from "../components/Nav";
import { Footer } from "../components/Footer";
import { useAuth } from "../components/AuthProvider";
import { useLocale } from "../components/LocaleProvider";

function isSandboxBuyerEmail(value: string) {
  return /@personal\.example\.com$/i.test(value.trim());
}

function isRateLimitError(value: string) {
  return /rate limit|too many/i.test(value);
}

export function LoginContent({ localeOverride }: { localeOverride?: Locale }) {
  const { d: contextDict, locale, setLocale } = useLocale();
  const activeLocale = localeOverride ?? locale;
  const d = localeOverride ? translations[localeOverride] : contextDict;
  const { configured, loading, user, error, signInWithGoogle, signInWithMagicLink } = useAuth();
  const [nextPath, setNextPath] = useState("");
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [sending, setSending] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    setNextPath(safeNextPath(new URLSearchParams(window.location.search).get("next")));
  }, []);

  useEffect(() => {
    if (!localeOverride) return;
    setLocale(localeOverride);
    document.documentElement.lang = localeOverride;
    document.documentElement.dir = dirFor(localeOverride);
    try {
      localStorage.setItem("gs-locale", localeOverride);
    } catch {}
  }, [localeOverride, setLocale]);

  useEffect(() => {
    if (isSandboxBuyerEmail(email)) {
      setEmail("");
      setLocalError(d.login.sandboxEmailError);
    }
  }, [d.login.sandboxEmailError, email]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (sending) return;
    setLocalError(null);
    setSent(false);
    const normalizedEmail = email.trim();
    if (isSandboxBuyerEmail(normalizedEmail)) {
      setEmail("");
      setLocalError(d.login.sandboxEmailError);
      return;
    }
    try {
      setSending(true);
      await signInWithMagicLink(normalizedEmail, nextPath || undefined, activeLocale);
      setSent(true);
    } catch (err) {
      const message = err instanceof Error ? err.message : d.login.callbackError;
      setLocalError(isRateLimitError(message) ? d.login.rateLimitError : d.login.signInError);
    } finally {
      setSending(false);
    }
  };

  const accountHref = localizedPath("account", activeLocale);
  const authError = error ? d.login.signInError : null;

  return (
    <>
      <Nav active="home" localeOverride={localeOverride} />
      <main className="section">
        <div className="container auth-layout">
          <div>
            <span className="eyebrow">{d.login.eyebrow}</span>
            <h1 className="display" style={{ marginTop: 14 }}>{d.login.title}</h1>
            <p className="lede" style={{ marginTop: 18 }}>{d.login.lede}</p>
          </div>

          <div className="note-card auth-card">
            {!configured ? (
              <>
                <h3>{d.common.notConfigured}</h3>
                <p>{d.common.notConfiguredBody}</p>
              </>
            ) : loading ? (
              <p>{d.common.loading}</p>
            ) : user ? (
              <>
                <h3>{d.login.already}</h3>
                <p>{user.email}</p>
                <a className="btn btn-signal" href={nextPath || accountHref}>{d.common.openAccount}</a>
              </>
            ) : (
              <>
                <button className="btn btn-ghost btn-lg" type="button" onClick={() => void signInWithGoogle(nextPath || undefined, activeLocale)}>
                  {d.login.google}
                </button>

                <div className="or-line"><span>{d.login.or}</span></div>

                <form className="request-form" onSubmit={submit}>
                  <label>
                    <span>{d.login.email}</span>
                    <input
                      type="email"
                      value={email}
                      onChange={(event) => {
                        setEmail(event.target.value);
                        setSent(false);
                        setLocalError(null);
                      }}
                      placeholder={d.login.emailPlaceholder}
                      required
                      autoComplete="email"
                    />
                  </label>
                  <button className="btn btn-signal btn-lg" type="submit" disabled={sending}>
                    {sending ? d.login.sending : d.login.magic}
                  </button>
                </form>
                {sent && <p className="form-success" aria-live="polite">{d.login.sent}</p>}
                {(localError || authError) && <p className="form-error" aria-live="polite">{localError || authError}</p>}
              </>
            )}
          </div>
        </div>
      </main>
      <Footer localeOverride={localeOverride} />
    </>
  );
}
