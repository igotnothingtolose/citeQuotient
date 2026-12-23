'use client';

import { useId, useState, type FormEvent } from 'react';
import { WORKSPACE_MESSAGES } from '../../../lib/workspaces/messages';
import type { AliasRow, RequestStatus } from '../../../lib/workspaces/wizard';
import { Notice } from './parts';
import { Waiting } from './site-check';

/*
 * Confirming the names a brand goes by (F8-04), in guided project setup and when a rival is added
 * later (step 11).
 */

/** How the check of the suggested names for Devanagari spellings and everyday words stands. */
export function NameCheckState({
  status,
  error,
  checked,
}: {
  status: RequestStatus | null;
  /** Why the check was refused. */
  error: string | null;
  /** False once the answer says the names could not be checked. */
  checked: boolean;
}) {
  if (status === 'filing' || status === 'waiting')
    return (
      <div className="callout mb12" aria-live="polite">
        <Waiting text="Checking the names for Devanagari spellings and everyday words…" />
      </div>
    );
  if (status === 'slow')
    return (
      <div className="callout mb12" aria-live="polite">
        <Waiting text="Still checking the names. You can wait, or continue without these suggestions." />
      </div>
    );
  if (status === 'refused')
    return (
      <Notice tone="warn" icon="warn">
        {error ?? WORKSPACE_MESSAGES.unavailable}
      </Notice>
    );
  if (status === 'failed' || !checked)
    return (
      <Notice tone="warn" icon="warn">
        Devanagari spellings and the everyday-word check are not available right now, so they are not checked.
        Add any spellings you know below.
      </Notice>
    );
  return null;
}

/** One brand's aliases: tick boxes, context words for everyday words, and a way to add one. */
export function AliasList({
  brand,
  rows,
  onToggle,
  onContext,
  onAdd,
}: {
  brand: string;
  rows: readonly AliasRow[];
  onToggle: (key: string, on: boolean) => void;
  onContext: (key: string, text: string) => void;
  onAdd: (alias: string) => void;
}) {
  const id = useId();
  const [typed, setTyped] = useState('');
  const add = (event: FormEvent) => {
    event.preventDefault();
    const alias = typed.trim().replace(/\s+/g, ' ');
    if (alias === '' || alias.length > 120) return;
    onAdd(alias);
    setTyped('');
  };
  return (
    <>
      {rows.map((row) => (
        <div key={row.key}>
          <label className="check">
            <input
              type="checkbox"
              checked={row.on}
              disabled={row.own}
              onChange={(event) => onToggle(row.key, event.target.checked)}
            />
            <span className={row.devanagari ? 'dev' : undefined} lang={row.devanagari ? 'hi' : undefined}>
              <b>{row.alias}</b>
              <br />
              <span className="small muted" lang="en">
                {row.generic
                  ? `${row.source}. An everyday word: counted only near one of its context words`
                  : row.source}
                {row.matchCase && !row.generic ? ', with this capitalisation' : ''}
              </span>
            </span>
          </label>
          {row.generic && row.on ? (
            <div className="field" style={{ margin: '0 0 8px 28px', maxWidth: 420 }}>
              <label htmlFor={`${id}-${row.key}`} className="small">
                Context words for {row.alias}
              </label>
              <input
                id={`${id}-${row.key}`}
                type="text"
                value={row.contextText}
                placeholder="skincare, moisturiser"
                aria-invalid={row.contextWords.length === 0 ? true : undefined}
                onChange={(event) => onContext(row.key, event.target.value)}
              />
              {row.contextWords.length === 0 ? (
                <span className="err">Add at least one word, or untick it.</span>
              ) : (
                <span className="hint">Separate words with commas.</span>
              )}
            </div>
          ) : null}
        </div>
      ))}
      <form className="row nowrap mt8" onSubmit={add}>
        <input
          type="text"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          placeholder="Another name it goes by"
          aria-label={`Add an alias for ${brand}`}
          maxLength={120}
        />
        <button type="submit" className="btn">
          Add
        </button>
      </form>
    </>
  );
}
