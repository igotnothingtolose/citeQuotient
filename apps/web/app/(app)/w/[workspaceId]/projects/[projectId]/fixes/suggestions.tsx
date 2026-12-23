'use client';

import { useActionState } from 'react';
import type { Suggestion } from '../../../../../../../lib/sources/fixes';
import { fixStatusAction } from '../../../../../actions';
import { Icon } from '../../../../../shell/icons';
import type { FormState } from '../../../../../states';

const NOTHING_YET: FormState = {};

/**
 * "Suggested: mark it as Won" (F5-11): the answers to a done fix's questions name the client more often,
 * beyond normal swing. A person confirms it or puts it off; what came of that stays when its banner goes.
 */
export function Suggestions({
  workspaceId,
  suggestions,
}: {
  workspaceId: string;
  suggestions: readonly Suggestion[];
}) {
  const [state, action, pending] = useActionState(fixStatusAction, NOTHING_YET);
  return (
    <>
      {suggestions.map(({ id, title, text }) => (
        <form key={id} action={action} className="banner acc asks">
          <input type="hidden" name="workspaceId" value={workspaceId} />
          <input type="hidden" name="fixId" value={id} />
          <Icon name="spark" />
          <div className="t">
            <b>Suggested: mark “{title}” as Won.</b> {text}
          </div>
          <div className="row">
            <button type="submit" name="status" value="later" className="btn sm ghost" disabled={pending}>
              Not yet<span className="sr">: {title}</span>
            </button>
            <button type="submit" name="status" value="won" className="btn sm pri" disabled={pending}>
              Confirm Won<span className="sr">: {title}</span>
            </button>
          </div>
        </form>
      ))}
      {state.error ? (
        <div className="banner bad" role="alert">
          <div className="t">{state.error}</div>
        </div>
      ) : null}
      <p className={state.notice ? 'small mb12' : 'sr'} role="status">
        {state.notice ?? ''}
      </p>
    </>
  );
}
