'use client';

import { isBrandedPrompt, type AliasRule } from '@cq/core';
import { useActionState, useEffect, useId, useRef, useState } from 'react';
import { editPromptAction } from '../../../../../actions';
import { Modal } from '../../../../../shell/dialog';
import { Icon } from '../../../../../shell/icons';
import type { FormState } from '../../../../../states';

const NOTHING_YET: FormState = {};

/**
 * The prototype's "Edit prompt" dialog, for the text only: saving creates the next version and
 * keeps the old one (F2-20). It says as you type whether the text names the client and so is
 * branded (F2-03); the server works that out again when it saves.
 */
export function PromptEditor({
  workspaceId,
  promptId,
  text,
  version,
  aliases,
}: {
  workspaceId: string;
  promptId: string;
  text: string;
  version: number;
  aliases: readonly AliasRule[];
}) {
  const [state, formAction, pending] = useActionState(editPromptAction, NOTHING_YET);
  const [draft, setDraft] = useState(text);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const formId = useId();
  const fieldId = useId();
  useEffect(() => {
    if (state.notice) dialogRef.current?.close();
  }, [state]);

  const trimmed = draft.trim();
  const branded = trimmed !== '' && isBrandedPrompt(trimmed, aliases);
  const unchanged = trimmed.replace(/\s+/g, ' ') === text;

  return (
    <>
      <button
        type="button"
        className="iconbtn"
        aria-label="Edit prompt"
        onClick={() => {
          setDraft(text);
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
              Save new version
            </button>
          </>
        }
      >
        <form id={formId} action={formAction}>
          <input type="hidden" name="workspaceId" value={workspaceId} />
          <input type="hidden" name="promptId" value={promptId} />
          <div className="field">
            <label htmlFor={fieldId}>Prompt, as a buyer would ask it</label>
            <input
              id={fieldId}
              type="text"
              name="text"
              value={draft}
              maxLength={500}
              required
              onChange={(event) => setDraft(event.target.value)}
            />
          </div>
          {trimmed === '' ? null : branded ? (
            <div className="banner info">
              <Icon name="info" />
              <div className="t">
                This names the client, so the prompt is <b>branded</b>: it is reported apart and kept out of
                the headline numbers.
              </div>
            </div>
          ) : (
            <p className="small muted mb16">Non-branded: counts toward the headline numbers.</p>
          )}
          <p className="small muted">
            Saving creates version {version + 1}. Version {version} stays readable in the prompt’s history.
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
