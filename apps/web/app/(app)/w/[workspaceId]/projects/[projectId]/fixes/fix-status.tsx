'use client';

import { FIX_STATUSES, FIX_STATUS_LABELS, type FixStatus } from '@cq/core';
import {
  startTransition,
  useActionState,
  useEffect,
  useId,
  useOptimistic,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { fixStatusAction } from '../../../../../actions';
import { Modal } from '../../../../../shell/dialog';
import type { FormState } from '../../../../../states';

const NOTHING_YET: FormState = {};

export interface FixToMove {
  readonly workspaceId: string;
  readonly fixId: string;
  /** Which fix it is, for a screen reader that hears the menu alone. */
  readonly title: string;
  readonly status: FixStatus;
  /** The evidence supports "Won"; without it a person writes why (F5-11). */
  readonly supported: boolean;
}

/** Where a fix stands, as a person changes it: shown at once, and put back when it is refused. */
function useStanding({ workspaceId, fixId, status, supported }: FixToMove): {
  readonly shown: FixStatus;
  readonly move: (to: FixStatus) => void;
  readonly outcome: ReactNode;
} {
  const [state, submit] = useActionState(fixStatusAction, NOTHING_YET);
  const [shown, show] = useOptimistic(status);
  const [asking, setAsking] = useState(false);
  const [won, setWon] = useState<string | null>(null);
  const move = (to: FixStatus) => {
    if (to === shown) return;
    setWon(null);
    if (to === 'won' && !supported) {
      setAsking(true);
      return;
    }
    const form = new FormData();
    form.set('workspaceId', workspaceId);
    form.set('fixId', fixId);
    form.set('status', to);
    startTransition(() => {
      show(to);
      submit(form);
    });
  };
  const outcome = (
    <>
      {state.error && won === null ? (
        <div className="err mt8" role="alert">
          {state.error}
        </div>
      ) : null}
      <span className="sr" role="status">
        {won ?? state.notice ?? ''}
      </span>
      {asking ? (
        <WonDialog workspaceId={workspaceId} fixId={fixId} onWon={setWon} onClose={() => setAsking(false)} />
      ) : null}
    </>
  );
  return { shown, move, outcome };
}

/** The status menu of the list. */
export function StatusSelect({ note, ...fix }: FixToMove & { note: string | null }) {
  const { shown, move, outcome } = useStanding(fix);
  return (
    <>
      <select
        aria-label={`Status of “${fix.title}”`}
        value={shown}
        style={{ minWidth: 140 }}
        onChange={(event) => move(event.target.value as FixStatus)}
      >
        {FIX_STATUSES.map((status) => (
          <option key={status} value={status}>
            {FIX_STATUS_LABELS[status]}
          </option>
        ))}
      </select>
      {note ? <div className="small muted mt8">{note}</div> : null}
      {outcome}
    </>
  );
}

/** The same choice as buttons, in a fix's drawer. */
export function StatusButtons(fix: FixToMove) {
  const { shown, move, outcome } = useStanding(fix);
  return (
    <div className="mb16">
      <div className="row" role="group" aria-label="Status">
        {FIX_STATUSES.map((status) => (
          <button
            key={status}
            type="button"
            className={shown === status ? 'btn sm pri' : 'btn sm'}
            aria-pressed={shown === status}
            onClick={() => move(status)}
          >
            {FIX_STATUS_LABELS[status]}
          </button>
        ))}
      </div>
      {outcome}
    </div>
  );
}

/** "Won" without the evidence: a person's note says why, and stays with the fix (F5-11). */
export function WonDialog({
  workspaceId,
  fixId,
  onWon,
  onClose,
}: {
  workspaceId: string;
  fixId: string;
  onWon: (notice: string) => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [note, setNote] = useState('');
  const [state, submit, pending] = useActionState(async (previous: FormState, form: FormData) => {
    const result = await fixStatusAction(previous, form);
    if (result.notice) {
      onWon(result.notice);
      dialogRef.current?.close();
    }
    return result;
  }, NOTHING_YET);
  const formId = useId();
  const noteId = useId();
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <Modal
      dialogRef={dialogRef}
      title="Mark as Won without evidence?"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={() => dialogRef.current?.close()}>
            Cancel
          </button>
          <button type="submit" form={formId} className="btn pri" disabled={pending}>
            Mark as Won with note
          </button>
        </>
      }
    >
      <form id={formId} action={submit}>
        <input type="hidden" name="workspaceId" value={workspaceId} />
        <input type="hidden" name="fixId" value={fixId} />
        <input type="hidden" name="status" value="won" />
        <p className="small muted mb12">
          “Won” normally needs before-and-after evidence: presence on the target questions rising beyond
          normal swing in weeks 2 to 5 after the fix. This fix doesn’t have it yet. A person can override with
          a note, which shows in the client report.
        </p>
        <div className="field">
          <label htmlFor={noteId}>Note</label>
          <textarea
            id={noteId}
            name="note"
            value={note}
            required
            maxLength={1000}
            placeholder="e.g. Client confirmed the listing went live; numbers still measuring"
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
        {state.error ? (
          <div className="banner bad" role="alert">
            <div className="t">{state.error}</div>
          </div>
        ) : null}
      </form>
    </Modal>
  );
}
