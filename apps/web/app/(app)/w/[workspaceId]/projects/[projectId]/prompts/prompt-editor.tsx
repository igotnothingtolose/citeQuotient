'use client';

import { LANGUAGE_LABELS, MARKET_LABELS, type AliasRule, type Language, type Market } from '@cq/core';
import { useActionState, useEffect, useId, useRef, useState } from 'react';
import type { PromptIntent, PromptSchedule } from '../../../../../../../lib/supabase/database';
import { INTENTS, INTENT_LABELS } from '../../../../../../../lib/tracking/filters';
import { editPromptAction } from '../../../../../actions';
import { Modal } from '../../../../../shell/dialog';
import { Icon } from '../../../../../shell/icons';
import type { FormState } from '../../../../../states';
import { BrandedNote } from './branded-note';

const NOTHING_YET: FormState = {};

/**
 * The prototype's "Edit prompt" dialog. A new text saves the next version and keeps the old one
 * (F2-20); intent and schedule change in place (step 08). Language and country stay with the
 * version, so a prompt's trend never mixes two markets or languages (decision S08-07). It says as
 * you type whether the text names the client and so is branded (F2-03); the server works that out
 * again when it saves. The daily schedule is offered only on a plan with daily prompts (F2-02);
 * the database checks the limit again.
 */
export function PromptEditor({
  workspaceId,
  promptId,
  clientName,
  text,
  version,
  intent,
  language,
  country,
  schedule,
  dailyAllowed,
  aliases,
}: {
  workspaceId: string;
  promptId: string;
  clientName: string;
  text: string;
  version: number;
  intent: PromptIntent;
  language: Language;
  country: Market;
  schedule: PromptSchedule;
  /** Whether the plan includes daily prompts; a prompt already daily keeps the choice. */
  dailyAllowed: boolean;
  aliases: readonly AliasRule[];
}) {
  const [state, formAction, pending] = useActionState(editPromptAction, NOTHING_YET);
  const [draft, setDraft] = useState(text);
  const [draftIntent, setDraftIntent] = useState(intent);
  const [draftSchedule, setDraftSchedule] = useState(schedule);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const formId = useId();
  const ids = { text: useId(), intent: useId(), language: useId(), country: useId(), schedule: useId() };
  useEffect(() => {
    if (state.notice) dialogRef.current?.close();
  }, [state]);

  const trimmed = draft.trim();
  const sameText = trimmed.replace(/\s+/g, ' ') === text;
  const unchanged = sameText && draftIntent === intent && draftSchedule === schedule;
  const daily = dailyAllowed || schedule === 'daily';

  return (
    <>
      <button
        type="button"
        className="iconbtn"
        aria-label="Edit prompt"
        onClick={() => {
          setDraft(text);
          setDraftIntent(intent);
          setDraftSchedule(schedule);
          dialogRef.current?.showModal();
        }}
      >
        <Icon name="edit" size={17} />
      </button>
      {state.notice ? (
        <span className="sr" role="status">
          {state.notice}
        </span>
      ) : null}
      <Modal
        dialogRef={dialogRef}
        title="Edit prompt"
        footer={
          <>
            <button type="button" className="btn" onClick={() => dialogRef.current?.close()}>
              Cancel
            </button>
            <button
              type="submit"
              form={formId}
              className="btn pri"
              disabled={pending || trimmed === '' || unchanged}
            >
              {sameText ? 'Save' : 'Save new version'}
            </button>
          </>
        }
      >
        <form id={formId} action={formAction}>
          <input type="hidden" name="workspaceId" value={workspaceId} />
          <input type="hidden" name="promptId" value={promptId} />
          <div className="field">
            <label htmlFor={ids.text}>Prompt, as a buyer would ask it</label>
            <input
              id={ids.text}
              type="text"
              name="text"
              value={draft}
              maxLength={500}
              required
              onChange={(event) => setDraft(event.target.value)}
            />
          </div>
          <BrandedNote text={draft} aliases={aliases} clientName={clientName} />
          <div className="grid g2">
            <div className="field">
              <label htmlFor={ids.intent}>Intent</label>
              <select
                id={ids.intent}
                name="intent"
                value={draftIntent}
                onChange={(event) => setDraftIntent(event.target.value as PromptIntent)}
              >
                {INTENTS.map((option) => (
                  <option key={option} value={option}>
                    {INTENT_LABELS[option]}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor={ids.language}>Language</label>
              <select id={ids.language} value={language} disabled>
                <option value={language}>{LANGUAGE_LABELS[language]}</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor={ids.country}>Country</label>
              <select id={ids.country} value={country} disabled>
                <option value={country}>{MARKET_LABELS[country]}</option>
              </select>
              <span className="hint">To ask in another language or country, add it as a new prompt.</span>
            </div>
            <div className="field">
              <label htmlFor={ids.schedule}>Schedule</label>
              <select
                id={ids.schedule}
                name="schedule"
                value={draftSchedule}
                onChange={(event) => setDraftSchedule(event.target.value as PromptSchedule)}
              >
                <option value="weekly">Weekly</option>
                <option value="daily" disabled={!daily}>
                  {daily ? 'Daily' : 'Daily (Agency Growth)'}
                </option>
              </select>
            </div>
          </div>
          <p className="small muted">
            Runs on ChatGPT, Gemini, AI Overviews and AI Mode, 3 times each, on desktop.{' '}
            {sameText
              ? 'Intent and schedule change in place; a new schedule starts with the next check.'
              : `Saving creates version ${version + 1}: the trend restarts from the next check and the old version’s history is kept.`}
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
