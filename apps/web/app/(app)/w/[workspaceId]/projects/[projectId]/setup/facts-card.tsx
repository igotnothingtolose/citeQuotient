'use client';

import { FACT_FIELDS, FACT_FIELD_LABELS } from '@cq/core';
import { startTransition, useActionState, useId, useState, type FormEvent } from 'react';
import type { FactItem } from '../../../../../../../lib/workspaces/facts';
import { factAction } from '../../../../../actions';
import { Icon } from '../../../../../shell/icons';
import { Outcome } from '../../../../../shell/parts';
import type { FormState } from '../../../../../states';

/** The longest a line may be, as the database has it. */
const LENGTH = 500;
/** As wide as its row has room for; on a phone the buttons go below it. */
const FILLS = { flex: '1 1 160px', width: 'auto', minWidth: 0 } as const;
const INPUT = { ...FILLS, minHeight: 36, padding: '6px 10px', fontSize: 14 } as const;

const tidy = (value: string): string => value.trim().replace(/\s+/g, ' ');

type Send = (fields: Readonly<Record<string, string>>) => void;

function FactLine({ fact, send, pending }: { fact: FactItem; send: Send; pending: boolean }) {
  const [value, setValue] = useState(fact.value);
  const changed = tidy(value) !== fact.value;
  const save = (event: FormEvent) => {
    event.preventDefault();
    send({ intent: 'save', factId: fact.id, value });
  };
  return (
    <tr>
      <td className="small muted">{fact.label}</td>
      <td>
        <form className="row" onSubmit={save}>
          <input
            type="text"
            value={value}
            aria-label={`${fact.label}: ${fact.value}`}
            maxLength={LENGTH}
            required
            style={INPUT}
            onChange={(event) => setValue(event.target.value)}
          />
          {changed || fact.unconfirmed ? (
            <button type="submit" className="btn sm" style={{ flex: 'none' }} disabled={pending}>
              {changed ? 'Save' : 'Confirm'}
            </button>
          ) : null}
          <button
            type="button"
            className="iconbtn"
            aria-label={`Remove “${fact.value}”`}
            disabled={pending}
            onClick={() => send({ intent: 'remove', factId: fact.id })}
          >
            <Icon name="x" size={16} />
          </button>
        </form>
        <span className="small muted">{fact.source}</span>
      </td>
    </tr>
  );
}

/**
 * The prototype's Facts sheet (step 14; F7-04): what the client says about itself, which wrong-fact alerts
 * hold the answers against. Changing a line closes the alerts about it (section 4.7), and the past answers
 * are held against the new sheet.
 */
export function FactsCard({
  workspaceId,
  projectId,
  facts,
}: {
  workspaceId: string;
  projectId: string;
  facts: readonly FactItem[];
}) {
  /** A new form after each fact that was added, so what was typed stays after a refusal. */
  const [added, setAdded] = useState(0);
  const [state, dispatch, pending] = useActionState(async (previous: FormState, form: FormData) => {
    const next = await factAction(previous, form);
    if (next.notice && form.get('intent') === 'add') setAdded((count) => count + 1);
    return next;
  }, {});
  const id = useId();
  const send = (fields: Readonly<Record<string, string>>, form = new FormData()) => {
    for (const [name, value] of Object.entries({ workspaceId, projectId, ...fields })) form.set(name, value);
    startTransition(() => dispatch(form));
  };
  return (
    <section className="card" id="facts" aria-labelledby={`${id}t`}>
      <div className="card-h">
        <div className="t">
          <h3 id={`${id}t`}>Facts sheet</h3>
          <p>Wrong-fact alerts compare answers with these. Pre-filled from the site, confirmed by you.</p>
        </div>
      </div>
      {facts.length > 0 ? (
        <table className="tbl">
          <tbody>
            {facts.map((fact) => (
              <FactLine key={fact.id} fact={fact} send={send} pending={pending} />
            ))}
          </tbody>
        </table>
      ) : (
        <p className="small">
          Nothing is written down yet, so no answer can be called wrong. Prices and plan names matter most.
        </p>
      )}
      <form
        key={added}
        className="row mt12"
        onSubmit={(event) => {
          event.preventDefault();
          send({ intent: 'add' }, new FormData(event.currentTarget));
        }}
      >
        <select name="field" aria-label="Kind of fact" style={{ width: 150, flex: 'none' }}>
          {FACT_FIELDS.map((field) => (
            <option key={field} value={field}>
              {FACT_FIELD_LABELS[field]}
            </option>
          ))}
        </select>
        <input
          type="text"
          name="value"
          aria-label="New fact"
          placeholder="Starter plan: ₹799 a month"
          maxLength={LENGTH}
          autoComplete="off"
          required
          style={FILLS}
        />
        <button type="submit" className="btn" style={{ flex: 'none' }} disabled={pending}>
          Add
        </button>
      </form>
      <p className="small muted mt12">
        Out-of-date facts trigger false alerts, so update them when prices change.
      </p>
      <Outcome state={state} />
    </section>
  );
}
