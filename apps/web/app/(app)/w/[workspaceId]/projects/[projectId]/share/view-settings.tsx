'use client';

import { PASSCODE_MAX, PASSCODE_MIN, VIEW_SECTIONS, VIEW_SECTION_LABELS, type ViewSection } from '@cq/core';
import { startTransition, useActionState, useId, useOptimistic, useState, type FormEvent } from 'react';
import { viewPasscodeAction, viewSectionsAction } from '../../../../../actions';
import { CopyButton } from '../../../../../shell/copy-button';
import type { FormState, ViewPasscodeState } from '../../../../../states';

interface Ids {
  readonly workspaceId: string;
  readonly linkId: string;
}

const formOf = ({ workspaceId, linkId }: Ids, fields: Readonly<Record<string, string>> = {}): FormData => {
  const form = new FormData();
  for (const [name, value] of Object.entries({ workspaceId, linkId, ...fields })) form.set(name, value);
  return form;
};

/** How the last change went: a refusal in sight, a confirmation beside it. */
const Said = ({ state }: { state: FormState }) =>
  state.error ? (
    <p className="err mt8" role="alert">
      {state.error}
    </p>
  ) : (
    <p className="small muted mt8" role="status">
      {state.notice ?? ''}
    </p>
  );

/** What the live view shows (F6-12): each tick counts at once, for whoever opens the link next. */
export function SectionChoices({ sections, ...ids }: Ids & { sections: readonly ViewSection[] }) {
  const [state, submit] = useActionState<FormState, FormData>(viewSectionsAction, {});
  const [shown, show] = useOptimistic(sections);
  const choose = (section: ViewSection, on: boolean) => {
    const chosen = VIEW_SECTIONS.filter((each) => (each === section ? on : shown.includes(each)));
    const form = formOf(ids);
    for (const each of chosen) form.append('section', each);
    startTransition(() => {
      show(chosen);
      submit(form);
    });
  };
  return (
    <>
      {VIEW_SECTIONS.map((section) => (
        <label className="check" key={section}>
          <input
            type="checkbox"
            checked={shown.includes(section)}
            onChange={(event) => choose(section, event.target.checked)}
          />
          <span>{VIEW_SECTION_LABELS[section]}</span>
        </label>
      ))}
      <Said state={state} />
    </>
  );
}

/**
 * The passcode (F6-12): the switch sets one of ours at once, and anybody can choose their own instead.
 * Only its hash is kept, so it is shown here as it is set and never again.
 */
export function PasscodeSettings({ on, ...ids }: Ids & { on: boolean }) {
  const field = useId();
  const [state, submit, pending] = useActionState<ViewPasscodeState, FormData>(viewPasscodeAction, {});
  const [required, require] = useOptimistic(on);
  const [choosing, setChoosing] = useState(false);
  const save = (use: 'ours' | 'typed' | 'none', passcode = '') => {
    setChoosing(false);
    startTransition(() => {
      require(use !== 'none');
      submit(formOf(ids, { use, passcode }));
    });
  };
  const saveTyped = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const typed = new FormData(event.currentTarget).get('passcode');
    save('typed', typeof typed === 'string' ? typed : '');
  };
  const passcode = required && !pending ? state.passcode : undefined;
  return (
    <>
      <div className="row between">
        <span>
          {!required ? (
            'Off'
          ) : passcode ? (
            <>
              On · passcode <b className="mono">{passcode}</b>
            </>
          ) : (
            'On'
          )}
        </span>
        <input
          type="checkbox"
          className="toggle"
          aria-label="Require a passcode"
          checked={required}
          onChange={(event) => save(event.target.checked ? 'ours' : 'none')}
        />
      </div>
      {required ? (
        <p className="small muted mt8">
          {passcode
            ? 'Copy it now: only a scrambled form is kept, so it will not be shown again.'
            : 'Only a scrambled form is kept, so it cannot be shown. If nobody remembers it, choose a new one.'}
        </p>
      ) : null}
      {choosing ? (
        <form onSubmit={saveTyped} className="mt12">
          <div className="field">
            <label htmlFor={field}>Your own passcode</label>
            <input
              id={field}
              name="passcode"
              type="text"
              className="mono"
              autoComplete="off"
              autoFocus
              required
              minLength={PASSCODE_MIN}
              maxLength={PASSCODE_MAX}
            />
            <span className="hint">
              {PASSCODE_MIN} to {PASSCODE_MAX} characters. Whoever is in with the old one is asked again.
            </span>
          </div>
          <div className="row">
            <button type="submit" className="btn sm pri">
              Save passcode
            </button>
            <button type="button" className="btn sm ghost" onClick={() => setChoosing(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : required && !pending ? (
        <div className="row mt12">
          {passcode ? <CopyButton text={passcode} label="Copy passcode" className="btn sm" /> : null}
          <button type="button" className="btn sm" onClick={() => setChoosing(true)}>
            Choose your own
          </button>
        </div>
      ) : null}
      <Said state={state} />
    </>
  );
}
