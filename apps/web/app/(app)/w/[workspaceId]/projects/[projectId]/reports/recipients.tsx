'use client';

import { Fragment, useActionState, useEffect, useId, useRef, useState } from 'react';
import { text } from '../../../../../../../lib/auth/input';
import type { Recipient } from '../../../../../../../lib/reports/reads';
import { timeZones } from '../../../../../../../lib/reports/time-zones';
import { recipientAction } from '../../../../../actions';
import { Modal } from '../../../../../shell/dialog';
import { Icon } from '../../../../../shell/icons';
import type { FormState } from '../../../../../states';
import { NOTHING_YET, sendForm } from '../../../../../shell/form-dialog';

/** Somebody on the list as the page shows them. */
export interface ListedRecipient extends Pick<Recipient, 'id' | 'email' | 'name' | 'note' | 'time_zone'> {
  /** "IST". */
  readonly zone: string;
  /** Why nothing is sent to them any more; null while they get reports. */
  readonly paused: {
    readonly pill: string;
    readonly text: string;
    /** What the mail service said, for a bounce. */
    readonly note: string | null;
    /** An address that bounced can be tried again. */
    readonly canResume: boolean;
  } | null;
}

/** How the last of the list's forms went, and which of them it was. */
interface Said extends FormState {
  readonly intent?: string;
}

const change = async (_previous: Said, form: FormData): Promise<Said> => ({
  ...(await recipientAction(NOTHING_YET, form)),
  intent: text(form.get('intent')),
});

const SaidLine = ({ error, notice }: FormState) => (
  <p className={error ? 'err mt8' : 'small muted mt8'} role={error ? 'alert' : 'status'}>
    {error ?? notice ?? ''}
  </p>
);

/**
 * Who gets a project's reports by email (F6-06, F6-14): each at 9:00 on their own clock. An address that
 * bounced, called a report spam or unsubscribed stays on the list with the reason, and gets nothing.
 */
export function Recipients({
  workspaceId,
  projectId,
  timeZone,
  recipients,
}: {
  workspaceId: string;
  projectId: string;
  /** The market's, which a new address gets until somebody says otherwise. */
  timeZone: string;
  recipients: readonly ListedRecipient[];
}) {
  const [said, send, pending] = useActionState<Said, FormData>(change, NOTHING_YET);
  const [open, setOpen] = useState<{ who: ListedRecipient; to: 'save' | 'remove'; before: Said } | null>(
    null,
  );
  const dialog = useRef<HTMLDialogElement>(null);
  const adding = useRef<HTMLFormElement>(null);
  const form = useId();
  useEffect(() => {
    if (!said.notice) return;
    dialog.current?.close();
    if (said.intent === 'add') adding.current?.reset();
  }, [said]);
  const submit = sendForm(send);
  const show = (who: ListedRecipient, to: 'save' | 'remove') => {
    setOpen({ who, to, before: said });
    dialog.current?.showModal();
  };
  const removing = open?.to === 'remove';
  const inDialog = said.intent === 'save' || said.intent === 'remove';
  const ids = (
    <>
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="projectId" value={projectId} />
    </>
  );
  return (
    <>
      {recipients.length === 0 ? (
        <p className="small muted">
          Nobody yet. Until somebody is on the list, a report waits here instead of going out.
        </p>
      ) : (
        <div className="tblwrap bare">
          <table className="tbl people">
            <thead className="sr">
              <tr>
                <th>Recipient</th>
                <th className="email">Email</th>
                <th>Time zone</th>
                <th>Change</th>
              </tr>
            </thead>
            <tbody>
              {recipients.map((who) => {
                const name = who.name ?? who.email;
                return (
                  <Fragment key={who.id}>
                    <tr>
                      <td>
                        <b>{name}</b>
                        {who.note ? <div className="small muted">{who.note}</div> : null}
                        {who.name ? <div className="small below">{who.email}</div> : null}
                      </td>
                      <td className="small email">{who.name ? who.email : null}</td>
                      <td className="small" title={who.time_zone}>
                        {who.zone}
                      </td>
                      <td className="r">
                        <div className="row nowrap" style={{ gap: 0, justifyContent: 'flex-end' }}>
                          <button
                            type="button"
                            className="iconbtn"
                            aria-label={`Edit ${name}`}
                            onClick={() => show(who, 'save')}
                          >
                            <Icon name="edit" size={16} />
                          </button>
                          <button
                            type="button"
                            className="iconbtn"
                            aria-label={`Remove ${name}`}
                            onClick={() => show(who, 'remove')}
                          >
                            <Icon name="x" size={16} />
                          </button>
                        </div>
                      </td>
                    </tr>
                    {who.paused ? (
                      <tr className="why">
                        <td colSpan={4} className="small">
                          <span className="pill p-bad">{who.paused.pill}</span>{' '}
                          <span className="muted">
                            {who.paused.text}
                            {who.paused.note ? ` The mail service said: “${who.paused.note}”` : ''}
                          </span>
                          {who.paused.canResume ? (
                            <form onSubmit={submit}>
                              {ids}
                              <input type="hidden" name="intent" value="resume" />
                              <input type="hidden" name="recipientId" value={who.id} />
                              <button type="submit" className="linkbtn" disabled={pending}>
                                Try it again<span className="sr">: {name}</span>
                              </button>
                            </form>
                          ) : null}
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <form ref={adding} onSubmit={submit} className="row mt12 nowrap">
        {ids}
        <input type="hidden" name="intent" value="add" />
        <input type="hidden" name="timeZone" value={timeZone} />
        <input
          type="email"
          name="email"
          placeholder="name@company.com"
          aria-label="Recipient email"
          required
        />
        <button type="submit" className="btn sm" disabled={pending}>
          Add
        </button>
      </form>
      <SaidLine notice={said.notice} error={inDialog ? undefined : said.error} />

      <Modal
        dialogRef={dialog}
        title={removing ? `Remove ${open.who.name ?? open.who.email}?` : 'Edit recipient'}
        onClose={() => setOpen(null)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => dialog.current?.close()}>
              {removing ? 'Keep them' : 'Cancel'}
            </button>
            <button
              type="submit"
              form={form}
              className={removing ? 'btn danger' : 'btn pri'}
              disabled={pending}
            >
              {removing ? 'Remove' : 'Save'}
            </button>
          </>
        }
      >
        {open ? (
          <form id={form} onSubmit={submit}>
            {ids}
            <input type="hidden" name="intent" value={open.to} />
            <input type="hidden" name="recipientId" value={open.who.id} />
            {removing ? (
              <p>
                {open.who.email} gets no more of this project’s reports, not even one that is due later today.
                What was sent stays in the archive.
              </p>
            ) : (
              <RecipientFields who={open.who} />
            )}
            {said !== open.before && said.error ? <SaidLine error={said.error} /> : null}
          </form>
        ) : null}
      </Modal>
    </>
  );
}

function RecipientFields({ who }: { who: ListedRecipient }) {
  const id = useId();
  const regions = timeZones();
  const listed = regions.some(({ zones }) => zones.some(({ zone }) => zone === who.time_zone));
  return (
    <>
      <p className="small muted mb12">{who.email}</p>
      <div className="field">
        <label htmlFor={`${id}n`}>Name</label>
        <input
          type="text"
          id={`${id}n`}
          name="name"
          defaultValue={who.name ?? ''}
          maxLength={80}
          autoComplete="off"
        />
        <span className="hint">The email greets them by it.</span>
      </div>
      <div className="field">
        <label htmlFor={`${id}o`}>Note</label>
        <input
          type="text"
          id={`${id}o`}
          name="note"
          defaultValue={who.note ?? ''}
          maxLength={120}
          placeholder="Head of marketing"
          autoComplete="off"
        />
        <span className="hint">For your team alone.</span>
      </div>
      <div className="field">
        <label htmlFor={`${id}z`}>Time zone</label>
        <select id={`${id}z`} name="timeZone" defaultValue={who.time_zone}>
          {listed ? null : <option value={who.time_zone}>{who.time_zone}</option>}
          {regions.map(({ region, zones }) => (
            <optgroup key={region} label={region}>
              {zones.map(({ zone, place }) => (
                <option key={zone} value={zone}>
                  {place}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <span className="hint">Reports reach them at 9:00 there.</span>
      </div>
    </>
  );
}
