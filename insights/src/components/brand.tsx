/** The Signalytics mark: a signal in a forest-green tile, growing bars in the middle. */
export function Mark({ size = 30, className = "" }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} className={`shrink-0 ${className}`} aria-hidden="true">
      <rect width="64" height="64" rx="16" fill="#0B2A1F" />
      <g fill="none" strokeLinecap="round" strokeWidth="4">
        <path d="M18.6 18.6A19 19 0 0 0 18.6 45.4" stroke="#6CE9A6" opacity=".75" />
        <path d="M45.4 18.6A19 19 0 0 1 45.4 45.4" stroke="#6CE9A6" opacity=".75" />
        <path d="M24.2 24.2A11 11 0 0 0 24.2 39.8" stroke="#C6F36B" />
        <path d="M39.8 24.2A11 11 0 0 1 39.8 39.8" stroke="#C6F36B" />
      </g>
      <rect x="26.4" y="32.5" width="3.4" height="5.5" rx="1.7" fill="#fff" />
      <rect x="30.3" y="28.8" width="3.4" height="9.2" rx="1.7" fill="#fff" />
      <rect x="34.2" y="25" width="3.4" height="13" rx="1.7" fill="#C6F36B" />
    </svg>
  );
}

/** Mark plus "Signalytics by Gildana". `dark` for forest backgrounds. */
export function Brand({ dark = false, size = 30 }: { dark?: boolean; size?: number }) {
  return (
    <span className="inline-flex items-center gap-2.5" dir="ltr">
      <Mark size={size} />
      <span className="leading-none">
        <span className={`block text-lg font-semibold tracking-tight ${dark ? "text-white" : "text-ink"}`}>Signalytics</span>
        <span className={`block font-hand text-[15px] ${dark ? "text-lime" : "text-accent"}`}>by Gildana</span>
      </span>
    </span>
  );
}
