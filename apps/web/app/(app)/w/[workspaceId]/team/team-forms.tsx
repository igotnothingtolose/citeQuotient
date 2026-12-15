'use client';

import { useActionState, useId, useRef } from 'react';
import { changeRoleAction, inviteAction, resendInviteAction } from '../../../actions';
import { Modal } from '../../../shell/dialog';
import { Icon } from '../../../shell/icons';
import type { FormState, InviteFormState } from '../../../states';

const NO_INVITES: InviteFormState = {};
const NOTHING_YET: FormState = {};

const OUTCOME_WORDS = {
  sent: 'Invite sent',
  resent: 'New link sent',
  member: 'Already in this workspace',
  not_emailed: 'Saved, but the email did not go out: use Resend',
  limited: 'Not sent: too many invites for now, try again in an hour',
  failed: 'Not sent: try again',
} as const;

/** "Invite people" and the prototype's invite dialog (SP-06). */
export function InviteButton({ workspaceId, emailReady }: { workspaceId: string; emailReady: boolean }) {
  const [state, formAction, pending] = useActionState(inviteAction, NO_INVITES);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const formId = useId();
  const emailsId = useId();
  const roleId = useId();
  const done = state.outcomes !== undefined;
  const role = state.role ?? 'member';

  return (
    <>
      <button type="button" className="btn pri" onClick={() => dialogRef.current?.showModal()}>
        <Icon name="plus" size={16} />
        Invite people
      </button>
      <Modal
        dialogRef={dialogRef}
        title="Invite people"
        footer={
          <>
            <button type="button" className="btn" onClick={() => dialogRef.current?.close()}>
              {done ? 'Close' : 'Cancel'}
            </button>
            <button type="submit" form={formId} className="btn pri" disabled={pending || !emailReady}>
              <Icon name="mail" size={16} />
              {done ? 'Send more invites' : 'Send invites'}
            </button>
          </>
        }
      >
        {!emailReady ? (
          <div className="banner warn" role="alert">
            <div className="t">
              Invite emails are not set up on this server yet (RESEND_API_KEY, EMAIL_FROM and APP_URL), so
              invites cannot be sent.
            </div>
          </div>
        ) : null}
        {state.outcomes ? (
          <div className="banner acc" role="status">
            <div className="t">
              <ul className="outcomes">
                {state.outcomes.map((outcome) => (
                  <li key={outcome.email}>
                    <b>{outcome.email}</b>: {OUTCOME_WORDS[outcome.result]}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ) : null}
        <form id={formId} action={formAction} key={done ? 'again' : 'first'}>
          <input type="hidden" name="workspaceId" value={workspaceId} />
          <div className="field">
            <label htmlFor={emailsId}>Email addresses</label>
            <textarea
              id={emailsId}
              name="emails"
              placeholder="name@agency.com, another@agency.com"
              defaultValue={done ? '' : (state.emails ?? '')}
              required
              style={{ minHeight: 80 }}
              aria-invalid={state.fields?.emails ? true : undefined}
              aria-describedby={`${emailsId}-hint`}
            />
            {state.fields?.emails ? (
              <span className="err" id={`${emailsId}-hint`}>
                {state.fields.emails}
              </span>
            ) : (
              <span className="hint" id={`${emailsId}-hint`}>
                Separate with commas. Each person gets an email with a sign-in link that works once, for 7
                days.
              </span>
            )}
          </div>
          <div className="field">
            <label htmlFor={roleId}>Role</label>
            {/* Keyed on the role to show: see RoleSelect. */}
            <select id={roleId} name="role" key={role} defaultValue={role}>
              <option value="member">Member</option>
              <option value="admin">Admin</option>
              <option disabled>Client viewer (coming later)</option>
            </select>
            {state.fields?.role ? <span className="err">{state.fields.role}</span> : null}
          </div>
          {state.error && !state.fields ? (
            <div className="banner bad" role="alert">
              <div className="t">{state.error}</div>
            </div>
          ) : null}
        </form>
      </Modal>
    </>
  );
}

/** Admin or Member, saved as soon as it changes. */
export function RoleSelect({
  workspaceId,
  userId,
  role,
  name,
}: {
  workspaceId: string;
  userId: string;
  role: 'admin' | 'member';
  name: string;
}) {
  const [state, formAction, pending] = useActionState(changeRoleAction, NOTHING_YET);
  return (
    <form action={formAction}>
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="userId" value={userId} />
      {/*
       * React resets a form once its action ends, and a select goes back to the option it was
       * first drawn with: React does not apply a new defaultValue to a select already on the page.
       * The key draws a new select when the role changes, so a change that worked stays shown and
       * one that was refused goes back.
       */}
      <select
        key={role}
        name="role"
        defaultValue={role}
        aria-label={`Role for ${name}`}
        disabled={pending}
        onChange={(event) => event.currentTarget.form?.requestSubmit()}
      >
        <option value="admin">Admin</option>
        <option value="member">Member</option>
      </select>
      {state.error ? (
        <span className="err small" role="alert">
          {state.error}
        </span>
      ) : state.notice ? (
        <span className="sr" role="status">
          {state.notice}
        </span>
      ) : null}
    </form>
  );
}

/** "Resend": a new link, which restarts the invite's seven days. */
export function ResendInvite({ workspaceId, inviteId }: { workspaceId: string; inviteId: string }) {
  const [state, formAction, pending] = useActionState(resendInviteAction, NOTHING_YET);
  return (
    <form action={formAction} className="row nowrap" style={{ gap: 6 }}>
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="inviteId" value={inviteId} />
      <button type="submit" className="btn sm" disabled={pending}>
        Resend
      </button>
      {state.error || state.notice ? (
        <span className={state.error ? 'err small' : 'small muted'} role={state.error ? 'alert' : 'status'}>
          {state.error ?? state.notice}
        </span>
      ) : null}
    </form>
  );
}
