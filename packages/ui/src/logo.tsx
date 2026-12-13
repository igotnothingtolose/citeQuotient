import { ACCENT } from './brand';

/** The product mark from the prototype: a rounded tile with two arcs and a dot. Decorative only. */
export function Logo({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <rect x="1" y="1" width="22" height="22" rx="7" fill="var(--ink)" />
      <path
        d="M6.5 15.6a5.5 5.5 0 0 1 11 0"
        stroke={ACCENT}
        strokeWidth="2.4"
        fill="none"
        strokeLinecap="round"
      />
      <path
        d="M9.6 15.6a2.4 2.4 0 0 1 4.8 0"
        stroke={ACCENT}
        strokeWidth="2.2"
        fill="none"
        strokeLinecap="round"
        opacity=".55"
      />
      <circle cx="12" cy="15.6" r="1.3" fill={ACCENT} />
    </svg>
  );
}
