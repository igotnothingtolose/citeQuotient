import { Logo } from '@cq/ui';
import type { CSSProperties } from 'react';
import type { ReportBranding } from '../branding';

/*
 * What a report shows of whoever sends it (F1-13), apart from the rest of the report, so that the
 * branding form draws its preview from the same parts. A browser can load it on its own.
 */
export * from '../branding';

/** The report's colour, for everything on its pages. */
export const accentStyle = (branding: Pick<ReportBranding, 'accent'>): CSSProperties =>
  ({ '--p-acc': branding.accent }) as CSSProperties;

/** Whose report it is: the logo, or a mark and the name. An agency's never shows ours (F1-13). */
export function ReportMark({ branding }: { branding: ReportBranding }) {
  if (branding.logo)
    return (
      // A data URL frozen with the report: there is nothing to optimise and nobody to fetch it from.
      // eslint-disable-next-line @next/next/no-img-element
      <img src={branding.logo} alt={branding.name} />
    );
  return (
    <>
      {branding.owner === 'ours' ? (
        <Logo size={20} />
      ) : (
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
          <path d="M9 0 10.9 7.1 18 9 10.9 10.9 9 18 7.1 10.9 0 9 7.1 7.1Z" fill="var(--p-acc)" />
        </svg>
      )}
      <span>{branding.name}</span>
    </>
  );
}

/** The last word of a report: the agency's call to action, or our trial. */
export function CallToAction({ branding: { cta } }: { branding: Pick<ReportBranding, 'cta'> }) {
  return (
    <div className="pcta">
      <div>
        <b>{cta.title}</b>
        <span>{cta.text}</span>
      </div>
      {cta.label ? (
        cta.url ? (
          <a href={cta.url} target="_blank" rel="noopener noreferrer">
            {cta.label}
            {/* A printed link says where it goes. */}
            <span className="pprint">: {cta.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}</span>
          </a>
        ) : (
          <b>{cta.label}</b>
        )
      ) : null}
    </div>
  );
}
