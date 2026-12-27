import type { DataCopy } from '../../../../../lib/billing/export';
import { requestExportAction } from '../../../actions';
import { ActionButton } from '../../../shell/action-button';
import { Icon } from '../../../shell/icons';
import { LocalTime } from '../../../shell/local-time';
import { RefreshEvery } from '../../../shell/refresh-every';

/** What leads to the copy of the data, however far it is: ask for it, wait, download it. */
export function DataCopyButton({
  workspaceId,
  copy,
  short = false,
}: {
  workspaceId: string;
  copy: DataCopy;
  /** Beside the buttons of a dialog. */
  short?: boolean;
}) {
  if (copy.state === 'ready')
    return (
      <a className="btn" href={copy.href}>
        <Icon name="download" size={16} /> Download data{short ? '' : ` (${copy.size})`}
      </a>
    );
  if (copy.state === 'making')
    return (
      <button type="button" className="btn" disabled>
        <Icon name="clock" size={16} /> {short ? 'Preparing…' : 'Preparing your data…'}
      </button>
    );
  return (
    <ActionButton
      action={requestExportAction}
      fields={{ workspaceId }}
      label={copy.state === 'failed' ? 'Try again' : 'Export data'}
      busy="One moment…"
      icon="download"
    />
  );
}

/**
 * The Owner's copy of the data (F8-13, SP-33). The prototype has it in the cancel dialog alone; here it is on
 * the page as well, because it is needed most once a plan has ended.
 */
export function DataCard({ workspaceId, copy }: { workspaceId: string; copy: DataCopy }) {
  return (
    <section className="card mt16" id="your-data">
      <div className="card-h">
        <div className="t">
          <h3>Your data</h3>
          <p>
            A copy of every project’s metrics, prompts, fixes and reports, as CSV and PDF files in one ZIP.
            The raw answers stay in the app and in your reports.
          </p>
        </div>
      </div>
      <div className="row">
        <DataCopyButton workspaceId={workspaceId} copy={copy} />
        {copy.state === 'ready' ? (
          <ActionButton
            action={requestExportAction}
            fields={{ workspaceId }}
            label="Make a new one"
            busy="One moment…"
            className="btn ghost"
          />
        ) : null}
      </div>
      <p className="small muted mt12" role="status">
        {copy.state === 'ready' ? (
          <>
            Made <LocalTime iso={copy.madeAt} />. It can be downloaded until{' '}
            <LocalTime iso={copy.keptUntil} day />.
          </>
        ) : copy.state === 'making' ? (
          'It takes a minute or two, longer with many reports. This page shows it when it is ready.'
        ) : copy.state === 'failed' ? (
          'The last copy could not be made, and we have been told. Your data is safe.'
        ) : (
          'It takes a minute or two, and is kept for 7 days.'
        )}
      </p>
      {copy.state === 'making' ? <RefreshEvery seconds={5} times={240} /> : null}
    </section>
  );
}
