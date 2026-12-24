import { corvanaReport } from '@cq/audit/sample';
import { AuditReportView } from '@cq/audit/view';
import { SAMPLE_BRANDING, SAMPLE_MONTHLY, SAMPLE_WEEKLY } from '@cq/reports/sample';
import { ClientReportView } from '@cq/reports/view';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

/*
 * A report looks in the app as it does on its link and in its PDF (DR-01). The app's screens load style
 * sheets that the shared pages do not, so none of their rules may reach into a report. One did: the
 * sidebar's `.me` broke up the client's own row in the brand table.
 */

const comments = {
  report: 'a',
  share_of_voice: 'b',
  mention_rate: 'c',
  average_position: 'd',
  citation_rate: 'e',
};
const reports = renderToStaticMarkup(
  <>
    {[SAMPLE_MONTHLY, SAMPLE_WEEKLY].map((report) => (
      <ClientReportView
        key={report.kind}
        report={report}
        branding={SAMPLE_BRANDING}
        comments={comments}
        sentOn="1 December 2026"
        answerHref={(answer) => `/${answer}`}
      />
    ))}
    <AuditReportView report={corvanaReport} branding={SAMPLE_BRANDING} />
  </>,
);
const inReports = new Set(
  [...reports.matchAll(/class="([^"]+)"/g)].flatMap(([, names]) => names!.split(/\s+/)),
);

/** The selectors of a style sheet, each by itself. */
const selectorsOf = (css: string): string[] =>
  [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{/g)]
    .map(([, prelude]) => prelude!.trim())
    .filter((prelude) => !prelude.startsWith('@'))
    .flatMap((prelude) => prelude.split(/,(?![^(]*\))/))
    .map((selector) => selector.trim().replace(/\s+/g, ' '));

const classesOf = (selector: string): string[] =>
  [...selector.matchAll(/\.([a-z][\w-]*)/gi)].map(([, name]) => name!);

describe('a report shown in the app', () => {
  it.each(['shell.css', 'audits.css', 'tracking.css'])('is out of reach of %s', (sheet) => {
    const path = fileURLToPath(new URL(`../../app/(app)/${sheet}`, import.meta.url));
    const selectors = selectorsOf(readFileSync(path, 'utf8'));
    expect(selectors.length).toBeGreaterThan(10);
    const reaching = selectors.filter((selector) => {
      const names = classesOf(selector);
      return names.length > 0 && names.every((name) => inReports.has(name));
    });
    expect(reaching).toEqual([]);
  });
});
