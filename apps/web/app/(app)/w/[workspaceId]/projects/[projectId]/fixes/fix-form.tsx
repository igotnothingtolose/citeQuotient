'use client';

import { ENGINES, ENGINE_LABELS, FIX_OWNER_ROLES, FIX_TYPES, FIX_TYPE_LABELS, type Engine } from '@cq/core';
import { startTransition, useActionState, useEffect, useId, useRef, useState } from 'react';
import { measurable, type Question } from '../../../../../../../lib/sources/fix-choices';
import type { Person } from '../../../../../../../lib/sources/fixes';
import { fixSaveAction } from '../../../../../actions';
import { Modal } from '../../../../../shell/dialog';
import { Icon } from '../../../../../shell/icons';
import type { FormState } from '../../../../../states';

const NOTHING_YET: FormState = {};

/** What a fix's form offers, whichever fix it is about. */
export interface FixFormChoices {
  readonly workspaceId: string;
  readonly projectId: string;
  readonly people: readonly Person[];
  readonly questions: readonly Question[];
}

/** A fix as its form starts from it. */
export interface EditableFix {
  readonly id: string;
  readonly title: string;
  readonly page: string | null;
  /** It came from a cited page, which stays its page. */
  readonly pageStays: boolean;
  readonly dueOn: string | null;
  readonly notes: string;
  readonly ownerRole: string | null;
  readonly ownerId: string | null;
  readonly promptIds: readonly string[];
  readonly engines: readonly Engine[];
  /** Its questions are settled, because it is done (F5-12). */
  readonly settled: boolean;
}

/** "Add fix", with the dialog it opens (F5-09). */
export function AddFix({ dueOn, ...choices }: FixFormChoices & { dueOn: string }) {
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState('');
  return (
    <>
      <button
        type="button"
        className="btn pri"
        onClick={() => {
          setNotice('');
          setOpen(true);
        }}
      >
        <Icon name="plus" size={16} />
        Add fix
      </button>
      <span className="sr" role="status">
        {notice}
      </span>
      {open ? (
        <FixDialog {...choices} dueOn={dueOn} onSaved={setNotice} onClose={() => setOpen(false)} />
      ) : null}
    </>
  );
}

/** "Edit fix", in a fix's drawer. */
export function EditFix({ fix, ...choices }: FixFormChoices & { fix: EditableFix }) {
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState('');
  return (
    <>
      <button
        type="button"
        className="btn"
        onClick={() => {
          setNotice('');
          setOpen(true);
        }}
      >
        <Icon name="edit" size={16} />
        Edit fix
      </button>
      <span className="small muted" role="status">
        {notice}
      </span>
      {open ? (
        <FixDialog
          {...choices}
          fix={fix}
          dueOn={fix.dueOn}
          onSaved={setNotice}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

/** The prototype's "Add a fix" dialog, which edits one as well. It is there only while it is open. */
export function FixDialog({
  workspaceId,
  projectId,
  people,
  questions,
  fix,
  dueOn,
  onSaved,
  onClose,
}: FixFormChoices & {
  fix?: EditableFix;
  dueOn: string | null;
  onSaved: (notice: string) => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [state, submit, pending] = useActionState(async (previous: FormState, form: FormData) => {
    const result = await fixSaveAction(previous, form);
    if (result.notice) {
      onSaved(result.notice);
      dialogRef.current?.close();
    }
    return result;
  }, NOTHING_YET);
  const [title, setTitle] = useState(fix?.title ?? '');
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set(fix?.promptIds));
  const [engines, setEngines] = useState<ReadonlySet<Engine>>(new Set(fix?.engines ?? ENGINES));
  const [changed, setChanged] = useState(false);
  const id = useId();
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  // A paused question gets no answers, so it is offered only where the fix has it already.
  const offered = questions.filter((question) => !question.paused || fix?.promptIds.includes(question.id));
  const short = measurable(
    offered.filter((question) => chosen.has(question.id)),
    ENGINES.filter((engine) => engines.has(engine)),
  );
  const tick = <T,>(set: ReadonlySet<T>, item: T, on: boolean): ReadonlySet<T> => {
    const next = new Set(set);
    if (on) next.add(item);
    else next.delete(item);
    setChanged(true);
    return next;
  };

  return (
    <Modal
      dialogRef={dialogRef}
      title={fix ? 'Edit fix' : 'Add a fix'}
      wide
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={() => dialogRef.current?.close()}>
            Cancel
          </button>
          <button
            type="submit"
            form={`${id}-form`}
            className="btn pri"
            disabled={pending || title.trim() === ''}
          >
            Save fix
          </button>
        </>
      }
    >
      {/* Sent by hand: React empties a form after its action, and a refusal must not lose what was typed. */}
      <form
        id={`${id}-form`}
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          startTransition(() => submit(form));
        }}
      >
        <input type="hidden" name="workspaceId" value={workspaceId} />
        <input type="hidden" name="projectId" value={projectId} />
        {fix ? (
          <>
            <input type="hidden" name="fixId" value={fix.id} />
            <input type="hidden" name="ownerRoleBefore" value={fix.ownerRole ?? ''} />
            <input type="hidden" name="ownerIdBefore" value={fix.ownerId ?? ''} />
            <input type="hidden" name="targetsChanged" value={changed ? '1' : ''} />
          </>
        ) : null}
        <div className={fix ? 'grid g2' : 'grid g3'}>
          {fix ? null : (
            <div className="field">
              <label htmlFor={`${id}-type`}>Type</label>
              <select id={`${id}-type`} name="type">
                {FIX_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {FIX_TYPE_LABELS[type]}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="field">
            <label htmlFor={`${id}-role`}>Owner’s role</label>
            <input
              id={`${id}-role`}
              type="text"
              name="ownerRole"
              list={`${id}-roles`}
              maxLength={60}
              autoComplete="off"
              placeholder="e.g. Client marketing"
              defaultValue={fix?.ownerRole ?? ''}
            />
            <datalist id={`${id}-roles`}>
              {FIX_OWNER_ROLES.map((role) => (
                <option key={role} value={role} />
              ))}
            </datalist>
          </div>
          <div className="field">
            <label htmlFor={`${id}-person`}>Person</label>
            <select id={`${id}-person`} name="ownerId" defaultValue={fix?.ownerId ?? ''}>
              <option value="">Nobody linked</option>
              {fix?.ownerId && !people.some((person) => person.id === fix.ownerId) ? (
                <option value={fix.ownerId}>Somebody no longer on the team</option>
              ) : null}
              {people.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="field">
          <label htmlFor={`${id}-title`}>Title</label>
          <input
            id={`${id}-title`}
            type="text"
            name="title"
            value={title}
            required
            maxLength={200}
            placeholder="e.g. Get listed on “Best CRM for startups”"
            onChange={(event) => setTitle(event.target.value)}
          />
        </div>
        <div className="grid g2">
          <div className="field">
            <label htmlFor={`${id}-page`}>Page</label>
            <input
              id={`${id}-page`}
              type="text"
              inputMode="url"
              name="page"
              maxLength={2000}
              placeholder="site.com/page"
              defaultValue={fix?.page ?? ''}
              disabled={fix?.pageStays}
            />
            {fix?.pageStays ? <span className="hint">The cited page this fix came from.</span> : null}
          </div>
          <div className="field">
            <label htmlFor={`${id}-due`}>Due</label>
            <input id={`${id}-due`} type="date" name="dueOn" defaultValue={dueOn ?? ''} />
          </div>
        </div>
        {fix?.settled ? (
          <p className="small muted mb12">
            Its target questions are settled, since it is done: the result is measured on the questions it set
            out to move.
          </p>
        ) : (
          <>
            <div className="lbl mb8" id={`${id}-targets`}>
              Target questions
            </div>
            <div className="picklist" role="group" aria-labelledby={`${id}-targets`}>
              {offered.length === 0 ? (
                <p className="small muted" style={{ padding: '8px 0' }}>
                  This project has no active prompts to choose from yet.
                </p>
              ) : null}
              {offered.map((question) => (
                <label key={question.id} className="check">
                  <input
                    type="checkbox"
                    name="promptId"
                    value={question.id}
                    checked={chosen.has(question.id)}
                    onChange={(event) => setChosen(tick(chosen, question.id, event.target.checked))}
                  />
                  <span>
                    {question.text} {question.branded ? <span className="tag info">Branded</span> : null}{' '}
                    {question.paused ? <span className="tag">Paused</span> : null}
                  </span>
                </label>
              ))}
            </div>
            <div className="row mt12" role="group" aria-label="Engines the questions should move on">
              <span className="lbl">On</span>
              {ENGINES.map((engine) => (
                <label key={engine} className="check">
                  <input
                    type="checkbox"
                    name="engine"
                    value={engine}
                    checked={engines.has(engine)}
                    onChange={(event) => setEngines(tick(engines, engine, event.target.checked))}
                  />
                  <span>{ENGINE_LABELS[engine]}</span>
                </label>
              ))}
            </div>
            <p className="small muted" aria-live="polite">
              {short ?? ''}
            </p>
          </>
        )}
        <div className="field mt12">
          <label htmlFor={`${id}-notes`}>Notes</label>
          <textarea
            id={`${id}-notes`}
            name="notes"
            maxLength={4000}
            defaultValue={fix?.notes ?? ''}
            placeholder="Anything the brief and its owner should know"
            style={{ minHeight: 68 }}
          />
        </div>
        {fix ? null : (
          <p className="small muted">
            A brief is written when you save: what to do, why, the questions it targets, and an outline or
            outreach note.
          </p>
        )}
        {state.error ? (
          <div className="banner bad mt12" role="alert">
            <div className="t">{state.error}</div>
          </div>
        ) : null}
      </form>
    </Modal>
  );
}
