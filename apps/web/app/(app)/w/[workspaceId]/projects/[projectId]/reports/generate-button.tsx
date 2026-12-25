'use client';

import { REPORT_KINDS, REPORT_KIND_LABELS, type ReportKind } from '@cq/core';
import { useId } from 'react';
import type { PeriodOption } from '../../../../../../../lib/reports/schedule';
import { generateReportAction } from '../../../../../actions';
import { Modal } from '../../../../../shell/dialog';
import { Icon } from '../../../../../shell/icons';
import { useFormDialog } from '../../../../../shell/form-dialog';

/** "Generate now" (F6-06): a draft of a month or a week, which nobody gets until somebody approves it. */
export function GenerateButton({
  workspaceId,
  projectId,
  options,
  start,
  disabled,
}: {
  workspaceId: string;
  projectId: string;
  options: Readonly<Record<ReportKind, readonly PeriodOption[]>>;
  /** The kind of report the page shows, whose last full period is chosen first. */
  start: ReportKind;
  /** The plan, or the project, gets no reports. */
  disabled: boolean;
}) {
  const { dialog, open, close, submit, pending, notice, error } = useFormDialog(generateReportAction);
  const id = useId();
  const all = [...options[start], ...REPORT_KINDS.flatMap((kind) => options[kind])];
  const first = all.find((option) => !option.soFar) ?? all[0];
  return (
    <>
      <button type="button" className="btn pri" disabled={disabled} onClick={open}>
        <Icon name="refresh" size={16} />
        Generate now
      </button>
      <span className="sr" role="status">
        {notice ?? ''}
      </span>
      <Modal
        dialogRef={dialog}
        title="Generate a report"
        footer={
          <>
            <button type="button" className="btn" onClick={close}>
              Cancel
            </button>
            {first ? (
              <button type="submit" form={`${id}f`} className="btn pri" disabled={pending}>
                {pending ? 'Asking for it…' : 'Generate'}
              </button>
            ) : null}
          </>
        }
      >
        {first ? (
          <form id={`${id}f`} onSubmit={submit}>
            <input type="hidden" name="workspaceId" value={workspaceId} />
            <input type="hidden" name="projectId" value={projectId} />
            <div className="field">
              <label htmlFor={`${id}p`}>Report on</label>
              <select id={`${id}p`} name="period" defaultValue={first.value}>
                {REPORT_KINDS.map((kind) =>
                  options[kind].length === 0 ? null : (
                    <optgroup key={kind} label={REPORT_KIND_LABELS[kind]}>
                      {options[kind].map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </optgroup>
                  ),
                )}
              </select>
            </div>
            <p className="small muted">
              Its numbers are frozen as they are now, and nobody gets it until you approve it. An unsent draft
              of the same period is made afresh and keeps its comments.
            </p>
            {error ? (
              <p className="err mt8" role="alert">
                {error}
              </p>
            ) : null}
          </form>
        ) : (
          <p>There is nothing to report on yet. Reports can be made once the first check has numbers.</p>
        )}
      </Modal>
    </>
  );
}
