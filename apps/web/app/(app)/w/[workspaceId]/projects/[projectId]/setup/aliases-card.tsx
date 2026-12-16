'use client';

import { useActionState, useId } from 'react';
import { aliasAction } from '../../../../../actions';
import { Icon } from '../../../../../shell/icons';
import type { FormState } from '../../../../../states';

const NOTHING_YET: FormState = {};

export interface AliasItem {
  readonly id: string;
  readonly alias: string;
  readonly matchCase: boolean;
  readonly devanagari: boolean;
}

function Outcome({ state }: { state: FormState }) {
  if (state.error)
    return (
      <div className="banner bad mt12" role="alert">
        <div className="t">{state.error}</div>
      </div>
    );
  if (state.notice)
    return (
      <div className="banner info mt12" role="status">
        <Icon name="info" />
        <div className="t">{state.notice}</div>
      </div>
    );
  return null;
}

function RemoveAlias({
  workspaceId,
  projectId,
  alias,
  formAction,
  pending,
}: {
  workspaceId: string;
  projectId: string;
  alias: AliasItem;
  formAction: (formData: FormData) => void;
  pending: boolean;
}) {
  return (
    <form action={formAction}>
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="intent" value="remove" />
      <input type="hidden" name="aliasId" value={alias.id} />
      <button type="submit" className="iconbtn" aria-label={`Remove “${alias.alias}”`} disabled={pending}>
        <Icon name="x" size={16} />
      </button>
    </form>
  );
}

/**
 * The prototype's Aliases card (Project setup): the names that count as the client. Adding or
 * removing one marks every prompt branded or not again (F2-03); a prompt that moves leaves or joins
 * the headline numbers at its next check, where the chart marks the restart.
 */
export function AliasesCard({
  workspaceId,
  projectId,
  brandName,
  aliases,
}: {
  workspaceId: string;
  projectId: string;
  brandName: string;
  aliases: readonly AliasItem[];
}) {
  const [state, formAction, pending] = useActionState(aliasAction, NOTHING_YET);
  const fieldId = useId();
  const caseId = useId();

  return (
    <div className="card">
      <div className="card-h">
        <div className="t">
          <h3>Aliases</h3>
          <p>Names that count as the brand. A prompt containing one is branded.</p>
        </div>
      </div>
      <div className="row between alias-row">
        <span>
          <b>{brandName}</b> <span className="small muted">Brand name</span>
        </span>
      </div>
      {aliases.map((alias) => (
        <div key={alias.id} className="row between alias-row">
          <span lang={alias.devanagari ? 'hi' : undefined} className={alias.devanagari ? 'dev' : undefined}>
            <b>{alias.alias}</b>{' '}
            {alias.matchCase ? <span className="small muted">Exact capitals only</span> : null}
          </span>
          <RemoveAlias
            workspaceId={workspaceId}
            projectId={projectId}
            alias={alias}
            formAction={formAction}
            pending={pending}
          />
        </div>
      ))}
      <form action={formAction} className="mt12">
        <input type="hidden" name="workspaceId" value={workspaceId} />
        <input type="hidden" name="projectId" value={projectId} />
        <input type="hidden" name="intent" value="add" />
        <div className="row nowrap">
          <label htmlFor={fieldId} className="sr">
            New alias
          </label>
          <input id={fieldId} type="text" name="alias" placeholder="Add an alias" maxLength={120} required />
          <button type="submit" className="btn" disabled={pending}>
            Add
          </button>
        </div>
        <label htmlFor={caseId} className="row small mt8" style={{ gap: 6 }}>
          <input id={caseId} type="checkbox" name="matchCase" />
          Count it only with these exact capitals (for a name that is also an everyday word)
        </label>
      </form>
      <Outcome state={state} />
      <p className="small muted mt8">
        Adding an alias re-marks every prompt. If one becomes branded, the headline series restart from its
        next check, marked on the chart. Past answers are matched again with the new names.
      </p>
    </div>
  );
}
