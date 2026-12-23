'use client';

import { FIX_OWNER_ROLES } from '@cq/core';
import { startTransition, useActionState, useOptimistic } from 'react';
import { AS_NOW, personValue, roleValue } from '../../../../../../../lib/sources/fix-choices';
import type { Person } from '../../../../../../../lib/sources/fixes';
import { fixOwnerAction } from '../../../../../actions';
import type { FormState } from '../../../../../states';

const NOTHING_YET: FormState = {};

/** Who does a fix, in the list: a role, somebody in the workspace, or nobody yet (F5-09). */
export function OwnerSelect({
  workspaceId,
  fixId,
  title,
  value,
  owner,
  people,
}: {
  workspaceId: string;
  fixId: string;
  title: string;
  /** The choice that says who it belongs to now (`ownerValue`). */
  value: string;
  /** The same in words, for an owner the menu has no choice for. */
  owner: string;
  people: readonly Person[];
}) {
  const [state, submit] = useActionState(fixOwnerAction, NOTHING_YET);
  const [shown, show] = useOptimistic(value);
  const give = (choice: string) => {
    const form = new FormData();
    form.set('workspaceId', workspaceId);
    form.set('fixId', fixId);
    form.set('owner', choice);
    startTransition(() => {
      show(choice);
      submit(form);
    });
  };
  return (
    <>
      <select
        aria-label={`Owner of “${title}”`}
        value={shown}
        style={{ minWidth: 190 }}
        onChange={(event) => give(event.target.value)}
      >
        {value === AS_NOW ? <option value={AS_NOW}>{owner}</option> : null}
        <option value="">Unassigned</option>
        <optgroup label="Role">
          {FIX_OWNER_ROLES.map((role) => (
            <option key={role} value={roleValue(role)}>
              {role}
            </option>
          ))}
        </optgroup>
        {people.length > 0 ? (
          <optgroup label="Person">
            {people.map((person) => (
              <option key={person.id} value={personValue(person.id)}>
                {person.name}
              </option>
            ))}
          </optgroup>
        ) : null}
      </select>
      {state.error ? (
        <div className="err mt8" role="alert">
          {state.error}
        </div>
      ) : null}
      <span className="sr" role="status">
        {state.notice ?? ''}
      </span>
    </>
  );
}
