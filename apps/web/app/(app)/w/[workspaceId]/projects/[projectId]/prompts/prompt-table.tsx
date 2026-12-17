'use client';

import { ENGINES, ENGINE_LABELS, LANGUAGE_LABELS, MARKET_LABELS, type AliasRule } from '@cq/core';
import Link from 'next/link';
import { useActionState, useId, useState } from 'react';
import { formatDate } from '../../../../../../../lib/format';
import type { PromptRow } from '../../../../../../../lib/supabase/database';
import { INTENTS, INTENT_LABELS } from '../../../../../../../lib/tracking/filters';
import type { PromptCell } from '../../../../../../../lib/tracking/prompts';
import { promptStatusAction } from '../../../../../actions';
import { Icon } from '../../../../../shell/icons';
import { Empty } from '../../../../../shell/parts';
import { RunDots } from '../../../../../shell/tracking-parts';
import type { FormState } from '../../../../../states';
import { PromptEditor } from './prompt-editor';

const NOTHING_YET: FormState = {};

export interface TableCell extends PromptCell {
  /** The answers behind the count (F2-17); null for a cell with no count. */
  readonly href: string | null;
}

export interface TablePrompt {
  /** The first version's id, the same however often the prompt is edited. */
  readonly id: string;
  readonly current: Pick<
    PromptRow,
    'id' | 'text' | 'intent' | 'language' | 'country' | 'schedule' | 'status' | 'is_branded' | 'version'
  >;
  readonly versions: readonly Pick<
    PromptRow,
    'id' | 'version' | 'created_at' | 'superseded_at' | 'text' | 'language'
  >[];
  readonly cells: readonly TableCell[];
  /** Active and not checked yet. */
  readonly queued: boolean;
}

const capitalise = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/**
 * The prototype's prompt table (F2-02, F2-12, section 4.5): search and an intent filter, prompts
 * chosen for pausing or resuming together, and for each engine how many runs of the latest check
 * named the client, coloured by who wins the question there. Every count opens its answers.
 */
export function PromptTable({
  workspaceId,
  clientName,
  prompts,
  aliases,
  dailyAllowed,
}: {
  workspaceId: string;
  clientName: string;
  prompts: readonly TablePrompt[];
  aliases: readonly AliasRule[];
  dailyAllowed: boolean;
}) {
  const [query, setQuery] = useState('');
  const [intent, setIntent] = useState('all');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [state, statusAction, pending] = useActionState(async (previous: FormState, formData: FormData) => {
    const result = await promptStatusAction(previous, formData);
    if (result.notice) setSelected(new Set());
    return result;
  }, NOTHING_YET);
  const searchId = useId();

  const words = query.trim().toLocaleLowerCase();
  const shown = prompts.filter(
    ({ current }) =>
      (words === '' || current.text.toLocaleLowerCase().includes(words)) &&
      (intent === 'all' ||
        (intent === 'branded' ? current.is_branded : current.intent === intent && !current.is_branded)),
  );
  const toggle = (id: string, on: boolean) =>
    setSelected((before) => {
      const next = new Set(before);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  return (
    <>
      <div className="filters">
        <div className="searchbox" style={{ flex: '1 1 240px' }}>
          <Icon name="search" size={16} />
          <input
            id={searchId}
            type="search"
            placeholder="Search prompts"
            aria-label="Search prompts"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <select aria-label="Intent" value={intent} onChange={(event) => setIntent(event.target.value)}>
          <option value="all">All intents</option>
          {INTENTS.map((option) => (
            <option key={option} value={option}>
              {INTENT_LABELS[option]}
            </option>
          ))}
          <option value="branded">Branded only</option>
        </select>
        {selected.size > 0 ? (
          <form action={statusAction} style={{ display: 'contents' }}>
            <input type="hidden" name="workspaceId" value={workspaceId} />
            {[...selected].map((id) => (
              <input key={id} type="hidden" name="promptId" value={id} />
            ))}
            <span className="small strong">{selected.size} selected</span>
            <button type="submit" className="btn sm" name="status" value="paused" disabled={pending}>
              Pause
            </button>
            <button type="submit" className="btn sm" name="status" value="active" disabled={pending}>
              Resume
            </button>
            <button type="button" className="btn sm ghost" onClick={() => setSelected(new Set())}>
              Clear
            </button>
          </form>
        ) : null}
      </div>
      {state.error ? (
        <div className="banner bad mb12" role="alert">
          <div className="t">{state.error}</div>
        </div>
      ) : null}
      <p className="small mb12" role="status">
        {state.notice ?? ''}
      </p>
      <div className="legend mb12">
        <span>
          <i className="sw-strong" />
          {clientName} wins
        </span>
        <span>
          <i className="sw-weak" />
          Named, a rival wins
        </span>
        <span>
          <i className="sw-missing" />A rival wins, {clientName} absent
        </span>
        <span>
          <i className="sw-open" />
          Nobody wins
        </span>
        <span>Dots: runs that name {clientName}</span>
      </div>
      <div className="tblwrap">
        <table className="tbl">
          <thead>
            <tr>
              <th className="selcol">
                <span className="sr">Choose</span>
              </th>
              <th>Prompt</th>
              <th>Schedule</th>
              {ENGINES.map((engine) => (
                <th key={engine}>{ENGINE_LABELS[engine]}</th>
              ))}
              <th>
                <span className="sr">Edit</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 ? (
              <tr>
                <td colSpan={ENGINES.length + 4}>
                  <Empty title="No prompts match">Try another search or intent.</Empty>
                </td>
              </tr>
            ) : (
              shown.map(({ id, current, versions, cells, queued }) => (
                <tr key={id} className={current.status === 'paused' ? 'dim' : undefined}>
                  <td className="selcol">
                    <input
                      type="checkbox"
                      aria-label={`Choose “${current.text}”`}
                      checked={selected.has(current.id)}
                      onChange={(event) => toggle(current.id, event.target.checked)}
                    />
                  </td>
                  <td style={{ minWidth: 240 }}>
                    <b
                      className={current.language === 'hi' ? 'dev' : undefined}
                      lang={current.language === 'hi' ? 'hi' : undefined}
                    >
                      {current.text}
                    </b>
                    <div className="row mt8" style={{ gap: 6 }}>
                      <span className="tag b">{INTENT_LABELS[current.intent]}</span>
                      {current.is_branded ? <span className="tag info">Branded · reported apart</span> : null}
                      {current.language !== 'en' ? (
                        <span className="tag">{LANGUAGE_LABELS[current.language]}</span>
                      ) : null}
                      {current.status === 'paused' ? (
                        <span className="tag">Paused</span>
                      ) : queued ? (
                        <span className="tag acc">Queued</span>
                      ) : null}
                      {current.version > 1 ? <span className="tag b">v{current.version}</span> : null}
                    </div>
                    {versions.length > 1 ? (
                      <details className="mt8 small">
                        <summary>Version history ({versions.length})</summary>
                        <ol className="history">
                          {versions.map((version) => (
                            <li key={version.id}>
                              <span className="muted">
                                v{version.version} · {formatDate(version.created_at)}
                                {version.superseded_at
                                  ? ` · replaced ${formatDate(version.superseded_at)}`
                                  : ' · current'}
                              </span>
                              <br />
                              <span lang={version.language === 'hi' ? 'hi' : undefined}>{version.text}</span>
                            </li>
                          ))}
                        </ol>
                      </details>
                    ) : null}
                  </td>
                  <td className="small">
                    {capitalise(current.schedule)}
                    <br />
                    <span className="muted">{MARKET_LABELS[current.country]}</span>
                  </td>
                  {cells.map((cell) => (
                    <td key={cell.engine}>
                      {cell.href && cell.named !== null && cell.runs !== null ? (
                        <Link
                          className={`kcell${cell.label ? ` lbl-${cell.label}` : ''}`}
                          href={cell.href}
                          title={cell.title ?? undefined}
                          aria-label={`${ENGINE_LABELS[cell.engine]}: ${cell.title ?? cell.text} Read the answers.`}
                        >
                          <RunDots named={cell.named} of={cell.runs} />
                          <span>{cell.text}</span>
                        </Link>
                      ) : (
                        <span className="kcell na">{cell.text}</span>
                      )}
                    </td>
                  ))}
                  <td>
                    <PromptEditor
                      workspaceId={workspaceId}
                      promptId={current.id}
                      clientName={clientName}
                      text={current.text}
                      version={current.version}
                      intent={current.intent}
                      language={current.language}
                      country={current.country}
                      schedule={current.schedule}
                      dailyAllowed={dailyAllowed}
                      aliases={aliases}
                    />
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
