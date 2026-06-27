/* Inline icon set — single stroke style, currentColor, no icon-font dependency. */
type P = { size?: number; className?: string };
const base = (size = 20) => ({
  width: size,
  height: size,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.7,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
});

export const Check = ({ size, className }: P) => (
  <svg {...base(size)} className={className}><path d="M20 6 9 17l-5-5" /></svg>
);
export const Bell = ({ size, className }: P) => (
  <svg {...base(size)} className={className}><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.7 21a2 2 0 0 1-3.4 0" /></svg>
);
export const Shield = ({ size, className }: P) => (
  <svg {...base(size)} className={className}><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" /><path d="m9 12 2 2 4-4" /></svg>
);
export const Sliders = ({ size, className }: P) => (
  <svg {...base(size)} className={className}><line x1="4" x2="4" y1="21" y2="14" /><line x1="4" x2="4" y1="10" y2="3" /><line x1="12" x2="12" y1="21" y2="12" /><line x1="12" x2="12" y1="8" y2="3" /><line x1="20" x2="20" y1="21" y2="16" /><line x1="20" x2="20" y1="12" y2="3" /><line x1="1" x2="7" y1="14" y2="14" /><line x1="9" x2="15" y1="8" y2="8" /><line x1="17" x2="23" y1="16" y2="16" /></svg>
);
export const Zap = ({ size, className }: P) => (
  <svg {...base(size)} className={className}><path d="M13 2 3 14h7l-1 8 10-12h-7l1-8Z" /></svg>
);
export const Layers = ({ size, className }: P) => (
  <svg {...base(size)} className={className}><path d="m12 2 9 5-9 5-9-5 9-5Z" /><path d="m3 12 9 5 9-5" /><path d="m3 17 9 5 9-5" /></svg>
);
export const Filter = ({ size, className }: P) => (
  <svg {...base(size)} className={className}><path d="M22 3H2l8 9.46V19l4 2v-8.54L22 3Z" /></svg>
);
export const Lock = ({ size, className }: P) => (
  <svg {...base(size)} className={className}><rect width="18" height="11" x="3" y="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>
);
export const Globe = ({ size, className }: P) => (
  <svg {...base(size)} className={className}><circle cx="12" cy="12" r="10" /><path d="M2 12h20" /><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10Z" /></svg>
);
export const Chart = ({ size, className }: P) => (
  <svg {...base(size)} className={className}><path d="M3 3v18h18" /><path d="M7 16v-5" /><path d="M12 16V8" /><path d="M17 16v-3" /></svg>
);
export const CreditCardOff = ({ size, className }: P) => (
  <svg {...base(size)} className={className}><path d="M2 5h18a2 2 0 0 1 2 2v8" /><path d="M2 9h6" /><path d="M2 13v4a2 2 0 0 0 2 2h12" /><line x1="3" y1="3" x2="21" y2="21" /></svg>
);
export const Eye = ({ size, className }: P) => (
  <svg {...base(size)} className={className}><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7Z" /><circle cx="12" cy="12" r="3" /></svg>
);
export const Arrow = ({ size, className }: P) => (
  <svg {...base(size)} className={className}><path d="M5 12h14" /><path d="m12 5 7 7-7 7" /></svg>
);
export const Telegram = ({ size, className }: P) => (
  <svg width={size ?? 20} height={size ?? 20} viewBox="0 0 24 24" fill="currentColor" className={className}><path d="M21.94 4.3 18.6 19.4c-.25 1.1-.92 1.38-1.86.86l-5.14-3.79-2.48 2.39c-.27.27-.5.5-1.03.5l.37-5.24 9.54-8.62c.42-.37-.09-.58-.64-.21L5.07 12.4l-5.07-1.59c-1.1-.34-1.12-1.1.23-1.63L20.5 2.7c.92-.34 1.72.21 1.44 1.6Z" transform="translate(1)" /></svg>
);
