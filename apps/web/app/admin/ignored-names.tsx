'use client';

import { useEffect, useId, useRef, useState, useTransition, type FormEvent } from 'react';
import type { GlobalName, GlobalNameGroup } from '../../lib/admin/ignored';
import type { FormState } from '../(app)/states';
import { Modal } from '../(app)/shell/dialog';
import { Icon } from '../(app)/shell/icons';
import { Outcome } from '../(app)/shell/parts';
import { addGlobalNameAction, removeGlobalNameAction } from './actions';

function Names({ names, onAsk }: { names: readonly GlobalName[]; onAsk: (item: GlobalName) => void }) {
  return (
    <ul className="names">
      {names.map((item) => (
        <li key={item.id}>
          <button type="button" className="btn sm" onClick={() => onAsk(item)}>
            <span className="sr">Take off </span>
            {item.name}
            <Icon name="x" size={14} />
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * The names no project counts as a brand (step 11 section 4.4; F4-08). What is typed shows the names
 * already on the list, so one is not added twice; taking one off asks first, because every project's
 * past answers follow.
 */
export function GlobalNames({ groups }: { groups: readonly GlobalNameGroup[] }) {
  const [typed, setTyped] = useState('');
  const [outcome, setOutcome] = useState<FormState>({});
  const [asked, setAsked] = useState<GlobalName | null>(null);
  const [pending, startTransition] = useTransition();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    if (asked && dialogRef.current?.open === false) dialogRef.current.showModal();
  }, [asked]);

  const add = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    startTransition(async () => {
      const result = await addGlobalNameAction({}, formData);
      setOutcome(result);
      if (result.notice) setTyped('');
    });
  };
  const remove = (item: GlobalName) => {
    const formData = new FormData();
    formData.set('id', item.id);
    startTransition(async () => {
      setOutcome(await removeGlobalNameAction({}, formData));
      dialogRef.current?.close();
    });
  };
  const ask = (item: GlobalName) => {
    setOutcome({});
    setAsked(item);
  };

  const looked = typed.trim().toLowerCase();
  const all = groups.flatMap((group) => group.names);
  const found = looked === '' ? [] : all.filter(({ name }) => name.toLowerCase().includes(looked));
  return (
    <>
      <form onSubmit={add}>
        <div className="grid g2">
          <div className="field">
            <label htmlFor={`${id}-name`}>Name</label>
            <input
              id={`${id}-name`}
              type="text"
              name="name"
              value={typed}
              required
              maxLength={120}
              autoComplete="off"
              placeholder="SaaSReviewHub"
              onChange={(event) => setTyped(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor={`${id}-kind`}>What it is</label>
            <select id={`${id}-kind`} name="kind">
              {groups.map((group) => (
                <option key={group.kind} value={group.kind}>
                  {group.one}
                </option>
              ))}
            </select>
          </div>
        </div>
        <button type="submit" className="btn pri" disabled={pending}>
          <Icon name="plus" size={16} />
          Add to the list
        </button>
      </form>
      {looked === '' ? null : (
        <div className="mt12" aria-live="polite">
          <p className="small muted">
            {found.length > 0 ? 'On the list already:' : `Nothing on the list contains “${typed.trim()}”.`}
          </p>
          <Names names={found} onAsk={ask} />
        </div>
      )}
      <Outcome state={outcome} />
      <details className="mt12">
        <summary className="small">
          {all.length === 1 ? 'The one name on it' : `All ${all.length} names`}
        </summary>
        {groups.map((group) => (
          <div key={group.kind} className="mt12">
            <div className="small strong">
              {group.many} ({group.names.length})
            </div>
            <Names names={group.names} onAsk={ask} />
          </div>
        ))}
      </details>
      {asked ? (
        <Modal
          dialogRef={dialogRef}
          title={`Take “${asked.name}” off the list?`}
          onClose={() => setAsked(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => dialogRef.current?.close()}>
                Keep it
              </button>
              <button type="button" className="btn danger" disabled={pending} onClick={() => remove(asked)}>
                Take it off
              </button>
            </>
          }
        >
          <p>
            Answers that name it count it as a brand again, in every project, and it is queued as a new brand
            once enough of them do. A project that ignores it itself keeps doing so.
          </p>
        </Modal>
      ) : null}
    </>
  );
}
