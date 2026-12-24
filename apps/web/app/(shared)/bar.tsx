import type { ReportBranding } from '@cq/audit';
import { ReportMark, accentStyle } from '@cq/audit/branding';
import type { ReactNode } from 'react';

/** The bar over every page a client opens: whose it is, in that colour, and nothing of ours (F6-15). */
export function ReportBar({ branding, children }: { branding: ReportBranding; children?: ReactNode }) {
  return (
    <header className="pubbar report-bar" style={accentStyle(branding)}>
      <b className="mark">
        <ReportMark branding={branding} />
      </b>
      {children}
    </header>
  );
}

/** A page with only something to say: a link that has stopped, an answer that is not on it. */
export function SharedNotice({
  branding,
  title,
  narrow = false,
  children,
}: {
  branding: ReportBranding;
  title: string;
  /** For a form of one field. */
  narrow?: boolean;
  children: ReactNode;
}) {
  return (
    <>
      <ReportBar branding={branding} />
      <main className={narrow ? 'wrap branded narrow' : 'wrap branded'} style={accentStyle(branding)}>
        <div className="card mt24">
          <div className="card-h">
            <div className="t">
              <h1>{title}</h1>
              {children}
            </div>
          </div>
        </div>
      </main>
    </>
  );
}
