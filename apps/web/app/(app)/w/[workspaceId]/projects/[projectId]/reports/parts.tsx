import type { Moment, Pill } from '../../../../../../../lib/reports/archive';
import { LocalTime } from '../../../../../shell/local-time';

/** Words with a time in them, on the reader's own clock: "Generated Mon 7 Dec, 09:00 IST · held for approval". */
export const When = ({ moment: { before, at, after } }: { moment: Moment }) => (
  <>
    {before}
    {at === null ? null : (
      <>
        {' '}
        <LocalTime iso={at} />
      </>
    )}
    {after === null ? null : ` · ${after}`}
  </>
);

export const StatusPill = ({ pill }: { pill: Pill }) => (
  <span className={`pill ${pill.tone}`}>{pill.text}</span>
);

/** What every button of the page sends along. */
export interface Ids {
  readonly workspaceId: string;
  readonly projectId: string;
}

/** Where the workspace's own people save a report's PDF. */
export const pdfHref = ({ workspaceId, projectId }: Ids, reportId: string): string =>
  `/api/workspaces/${workspaceId}/projects/${projectId}/reports/${reportId}/pdf`;
