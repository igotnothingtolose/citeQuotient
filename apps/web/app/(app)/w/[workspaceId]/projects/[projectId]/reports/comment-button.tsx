'use client';

import { METRIC_LABELS, REPORT_COMMENT_MAX, REPORT_COMMENT_PLACES, type ReportCommentPlace } from '@cq/core';
import type { ReportComments } from '@cq/reports/view';
import { useId, useState } from 'react';
import { reportCommentAction } from '../../../../../actions';
import { Modal } from '../../../../../shell/dialog';
import { Icon } from '../../../../../shell/icons';
import { useFormDialog } from '../../../../../shell/form-dialog';

/**
 * The agency's own words beside a report or one of its numbers (F6-14): a bad week is explained, and
 * its numbers never change. An empty comment takes the old one away.
 */
export function CommentButton({
  workspaceId,
  reportId,
  comments,
  signedBy,
  out,
}: {
  workspaceId: string;
  reportId: string;
  comments: ReportComments;
  /** The agency's name, which stands before its words; null in our own branding. */
  signedBy: string | null;
  /** The report has gone out, so its readers see the comment at once. */
  out: boolean;
}) {
  const { dialog, open, close, submit, pending, notice, error } = useFormDialog(reportCommentAction);
  const [place, setPlace] = useState<ReportCommentPlace>('report');
  const id = useId();
  return (
    <>
      <button type="button" className="btn" onClick={open}>
        <Icon name="msg" size={16} />
        Comment
      </button>
      <span className="sr" role="status">
        {notice ?? ''}
      </span>
      <Modal
        dialogRef={dialog}
        title="Comment on this report"
        footer={
          <>
            <button type="button" className="btn" onClick={close}>
              Cancel
            </button>
            <button type="submit" form={`${id}f`} className="btn pri" disabled={pending}>
              {pending ? 'Saving…' : 'Save comment'}
            </button>
          </>
        }
      >
        <form id={`${id}f`} onSubmit={submit}>
          <input type="hidden" name="workspaceId" value={workspaceId} />
          <input type="hidden" name="reportId" value={reportId} />
          <div className="field">
            <label htmlFor={`${id}p`}>Beside</label>
            <select
              id={`${id}p`}
              name="place"
              value={place}
              onChange={(event) => setPlace(event.target.value as ReportCommentPlace)}
            >
              {REPORT_COMMENT_PLACES.map((each) => (
                <option key={each} value={each}>
                  {each === 'report' ? 'The report as a whole' : METRIC_LABELS[each]}
                  {comments[each] ? ' (has a comment)' : ''}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`${id}c`}>Comment</label>
            <textarea
              key={`${place} ${comments[place] ?? ''}`}
              id={`${id}c`}
              name="comment"
              rows={4}
              maxLength={REPORT_COMMENT_MAX}
              defaultValue={comments[place] ?? ''}
            />
            <span className="hint">
              Up to {REPORT_COMMENT_MAX} characters{signedBy === null ? '' : `, signed “${signedBy}”`}. Empty
              it to take the comment away.
            </span>
          </div>
          <p className="small muted">
            Numbers can’t be edited.{' '}
            {out
              ? 'The report has gone out, so whoever opens its link sees the comment at once.'
              : 'The comment goes out with the report.'}
          </p>
          {error ? (
            <p className="err mt8" role="alert">
              {error}
            </p>
          ) : null}
        </form>
      </Modal>
    </>
  );
}
