import { site } from "@/lib/site";

/** Wordmark with a small radar/signal mark. */
export function Logo({ onDark = false }: { onDark?: boolean }) {
  return (
    <span className="logo" style={onDark ? { color: "var(--on-dark)" } : undefined}>
      <svg className="logo-mark" viewBox="0 0 26 26" aria-hidden="true">
        <circle cx="13" cy="13" r="12" fill="none" stroke="var(--signal)" strokeWidth="1.4" opacity="0.35" />
        <circle cx="13" cy="13" r="7.5" fill="none" stroke="var(--signal)" strokeWidth="1.4" opacity="0.6" />
        <circle cx="13" cy="13" r="3" fill="var(--signal-bright)" />
      </svg>
      <span style={onDark ? { color: "var(--on-dark)" } : { color: "var(--ink)" }}>
        grp<b style={{ color: "var(--signal-ink)" }}>signal</b>
      </span>
      <span className="sr-only">{site.brand}</span>
    </span>
  );
}
