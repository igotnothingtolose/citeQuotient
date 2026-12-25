'use client';

import {
  LANGUAGES,
  LANGUAGE_LABELS,
  MARKETS,
  MARKET_LABELS,
  type AliasRule,
  type Language,
  type Market,
} from '@cq/core';
import Link from 'next/link';
import { useActionState, useEffect, useId, useRef, useState } from 'react';
import type { PromptIntent, PromptSchedule } from '../../../../../../../lib/supabase/database';
import { INTENTS, INTENT_LABELS } from '../../../../../../../lib/tracking/filters';
import { addPromptAction } from '../../../../../actions';
import { Modal } from '../../../../../shell/dialog';
import { Icon } from '../../../../../shell/icons';
import { LocalTime } from '../../../../../shell/local-time';
import type { FormState } from '../../../../../states';
import { BrandedNote } from './branded-note';

const NOTHING_YET: FormState = {};
const FIRST_INTENT: PromptIntent = 'discovery';
const FIRST_SCHEDULE: PromptSchedule = 'weekly';

/**
 * The prototype's "Add a prompt" dialog (F2-02): the text, with a note as you type when it names the
 * client and so is branded (F2-03); intent, language and country; weekly by default, daily only on
 * a plan with daily prompts (F2-19). The plan's room is shown, and the database checks it again.
 */
export function AddPrompt({
  workspaceId,
  projectId,
  clientName,
  language,
  country,
  aliases,
  promptsLeft,
  promptsLimit,
  planName,
  dailyAllowed,
  nextCheck,
  billingHref,
}: {
  workspaceId: string;
  projectId: string;
  clientName: string;
  /** The project's own language and market, the defaults. */
  language: Language;
  country: Market;
  aliases: readonly AliasRule[];
  /** Prompts left on the plan, and its limit; null when nothing limits them. */
  promptsLeft: number | null;
  promptsLimit: number | null;
  planName: string | null;
  dailyAllowed: boolean;
  /** The project's next weekly check, which most new prompts join. */
  nextCheck: string;
  /** Where the Owner upgrades; null for anyone else. */
  billingHref: string | null;
}) {
  const [state, formAction, pending] = useActionState(addPromptAction, NOTHING_YET);
  const [draft, setDraft] = useState('');
  const dialogRef = useRef<HTMLDialogElement>(null);
  const formId = useId();
  const ids = { text: useId(), intent: useId(), language: useId(), country: useId(), schedule: useId() };
  useEffect(() => {
    if (state.notice) dialogRef.current?.close();
  }, [state]);

  const full = promptsLeft === 0;

  return (
    <>
      <button
        type="button"
        className="btn pri"
        onClick={() => {
          setDraft('');
          dialogRef.current?.showModal();
        }}
      >
        <Icon name="plus" size={16} />
        Add prompt
      </button>
      {state.notice ? (
        <span className="sr" role="status">
          {state.notice}
        </span>
      ) : null}
      <Modal
        dialogRef={dialogRef}
        title="Add a prompt"
        footer={
          <>
            <button type="button" className="btn" onClick={() => dialogRef.current?.close()}>
              Cancel
            </button>
            <button
              type="submit"
              form={formId}
              className="btn pri"
              disabled={pending || full || draft.trim() === ''}
            >
              Add prompt
            </button>
          </>
        }
      >
        <form id={formId} action={formAction}>
          <input type="hidden" name="workspaceId" value={workspaceId} />
          <input type="hidden" name="projectId" value={projectId} />
          {full ? (
            <div className="banner warn">
              <Icon name="warn" />
              <div className="t">
                <b>
                  You’ve used all {promptsLimit ?? 0} prompts{planName ? ` on ${planName}` : ''}.
                </b>{' '}
                Tracking keeps running; new prompts wait for an upgrade, or pause one to make room.
              </div>
              {billingHref ? (
                <Link href={billingHref} className="btn sm">
                  Upgrade
                </Link>
              ) : null}
            </div>
          ) : null}
          <div className="field">
            <label htmlFor={ids.text}>Prompt, as a buyer would ask it</label>
            <input
              id={ids.text}
              type="text"
              name="text"
              value={draft}
              maxLength={500}
              required
              placeholder="e.g. best CRM for a 10-person sales team"
              onChange={(event) => setDraft(event.target.value)}
            />
          </div>
          <BrandedNote text={draft} aliases={aliases} clientName={clientName} />
          <div className="grid g2">
            <div className="field">
              <label htmlFor={ids.intent}>Intent</label>
              <select id={ids.intent} name="intent" defaultValue={FIRST_INTENT}>
                {INTENTS.map((option) => (
                  <option key={option} value={option}>
                    {INTENT_LABELS[option]}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor={ids.language}>Language</label>
              <select id={ids.language} name="language" defaultValue={language}>
                {LANGUAGES.map((option) => (
                  <option key={option} value={option}>
                    {LANGUAGE_LABELS[option]}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor={ids.country}>Country</label>
              <select id={ids.country} name="country" defaultValue={country}>
                {MARKETS.map((option) => (
                  <option key={option} value={option}>
                    {MARKET_LABELS[option]}
                  </option>
                ))}
              </select>
              <span className="hint">Country level. City targeting is planned for later.</span>
            </div>
            <div className="field">
              <label htmlFor={ids.schedule}>Schedule</label>
              <select id={ids.schedule} name="schedule" defaultValue={FIRST_SCHEDULE}>
                <option value="weekly">Weekly</option>
                <option value="daily" disabled={!dailyAllowed}>
                  {dailyAllowed ? 'Daily' : 'Daily (Agency Growth)'}
                </option>
              </select>
            </div>
          </div>
          <p className="small muted">
            Runs on ChatGPT, Gemini, AI Overviews and AI Mode, 3 times each, on desktop. First results after
            its first check, usually the project’s next one: <LocalTime iso={nextCheck} />.
            {promptsLeft !== null && promptsLeft > 0 && promptsLimit !== null
              ? ` ${promptsLeft} of ${promptsLimit} prompts left on your plan.`
              : ''}
          </p>
          {state.error ? (
            <div className="banner bad mt12" role="alert">
              <div className="t">{state.error}</div>
            </div>
          ) : null}
        </form>
      </Modal>
    </>
  );
}
