'use client';

import { startTransition, useActionState, useId, useState, type FormEvent } from 'react';
import type { NameItem } from '../../../../../../../lib/workspaces/aliases';
import { aliasAction } from '../../../../../actions';
import { Icon } from '../../../../../shell/icons';
import { Outcome } from '../../../../../shell/parts';
import type { FormState } from '../../../../../states';

const NOTHING_YET: FormState = {};

/**
 * The names a brand goes by, on Project setup (steps 08 and 11): its own first, then its aliases,
 * each with its rules, and a form to add one or change a name's rules. A name that is also an
 * everyday word counts only with its own capitals, or near a word that says what it is (F4-12).
 */
export function NamesEditor({
  workspaceId,
  projectId,
  brandId,
  brandName,
  names,
}: {
  workspaceId: string;
  projectId: string;
  brandId: string;
  brandName: string;
  names: readonly NameItem[];
}) {
  /** The name whose rules are being changed; null while the form adds one. */
  const [changing, setChanging] = useState<NameItem | null>(null);
  /** A new form after each change that went through, so what was typed stays after a refusal. */
  const [saved, setSaved] = useState(0);
  const [state, dispatch, pending] = useActionState(async (previous: FormState, formData: FormData) => {
    const next = await aliasAction(previous, formData);
    if (next.notice) {
      setChanging(null);
      setSaved((count) => count + 1);
    }
    return next;
  }, NOTHING_YET);
  const id = useId();
  const ids = { workspaceId, projectId, brandId };
  const send = (fields: Readonly<Record<string, string>>, formData = new FormData()) => {
    for (const [name, value] of Object.entries(fields)) formData.set(name, value);
    startTransition(() => dispatch(formData));
  };
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    send({ ...ids, intent: 'save' }, new FormData(event.currentTarget));
  };

  return (
    <>
      {names.map((item) => (
        <div key={item.id ?? item.name} className="row between nowrap alias-row">
          <span>
            <span lang={item.devanagari ? 'hi' : undefined} className={item.devanagari ? 'dev' : undefined}>
              <b>{item.name}</b>
            </span>{' '}
            {item.own || item.rules ? (
              <span className="small muted">
                {item.own ? 'Brand name' : null}
                {item.own && item.rules ? ', ' : null}
                {item.rules ? `counted only ${item.rules}` : null}
              </span>
            ) : null}
          </span>
          <span className="row nowrap" style={{ gap: 4, flex: 'none' }}>
            <button type="button" className="btn sm ghost" onClick={() => setChanging(item)}>
              Rules<span className="sr"> of “{item.name}”</span>
            </button>
            {item.own || item.id === null ? null : (
              <button
                type="button"
                className="iconbtn"
                aria-label={`Remove “${item.name}”`}
                disabled={pending}
                onClick={() => send({ ...ids, intent: 'remove', aliasId: item.id ?? '' })}
              >
                <Icon name="x" size={16} />
              </button>
            )}
          </span>
        </div>
      ))}
      <form key={`${changing?.name ?? ''} ${saved}`} className="mt12" onSubmit={save}>
        <div className="row nowrap">
          <label htmlFor={`${id}-alias`} className="sr">
            {changing ? 'Name' : `New alias of ${brandName}`}
          </label>
          <input
            id={`${id}-alias`}
            type="text"
            name="alias"
            placeholder="Add an alias"
            defaultValue={changing?.name}
            readOnly={changing !== null}
            maxLength={120}
            required
          />
          <button type="submit" className="btn" disabled={pending}>
            {changing ? 'Save' : 'Add'}
          </button>
          {changing ? (
            <button type="button" className="btn ghost" onClick={() => setChanging(null)}>
              Cancel
            </button>
          ) : null}
        </div>
        <details className="mt8" open={changing !== null}>
          <summary className="small">It is also an everyday word</summary>
          <label className="check small">
            <input type="checkbox" name="matchCase" defaultChecked={changing?.matchCase} />
            Count it only with these exact capitals
          </label>
          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor={`${id}-words`} className="small">
              Count it only near one of these words
            </label>
            <input
              id={`${id}-words`}
              type="text"
              name="contextWords"
              placeholder="crm, software"
              defaultValue={changing?.contextWords.join(', ')}
              autoFocus={changing !== null}
            />
            <span className="hint">
              Separate words with commas. Without one of them nearby, the name is not counted.
            </span>
          </div>
        </details>
      </form>
      <Outcome state={state} />
    </>
  );
}
