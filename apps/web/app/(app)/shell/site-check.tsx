'use client';

import type { ReactNode } from 'react';
import { WORKSPACE_MESSAGES } from '../../../lib/workspaces/messages';
import type { SiteCheckView } from '../../../lib/workspaces/setup';
import type { Filed, RequestStatus } from '../../../lib/workspaces/wizard';
import { Icon } from './icons';

/*
 * What the two guided flows share (project setup, F8-02; a new audit, F1-01): the step bar, and a
 * domain's check from filing it to the worker's answer in words.
 */

/** A flow's stages, as the prototype's step bar shows them. */
export function Steps({
  label,
  stages,
  stage,
}: {
  label: string;
  stages: readonly string[];
  /** The stage the person is on, from 1. */
  stage: number;
}) {
  return (
    <ol className="steps" aria-label={label}>
      {stages.map((name, index) => {
        const n = index + 1;
        return (
          <li
            key={name}
            className={stage === n ? 'on' : stage > n ? 'done' : undefined}
            aria-current={stage === n ? 'step' : undefined}
          >
            <i aria-hidden="true">{stage > n ? '✓' : n}</i>
            {name}
          </li>
        );
      })}
    </ol>
  );
}

const TONE_STYLE = {
  ok: { color: 'var(--acc-ink)', icon: 'check' },
  warn: { color: 'var(--warn)', icon: 'warn' },
  bad: { color: 'var(--bad)', icon: 'x' },
} as const;

export function Line({ tone, text }: { tone: 'ok' | 'warn' | 'bad'; text: string }) {
  return (
    <div className="row small nowrap" style={{ margin: '4px 0', alignItems: 'flex-start' }}>
      <span style={{ color: TONE_STYLE[tone].color, flex: 'none' }}>
        <Icon name={TONE_STYLE[tone].icon} size={15} />
      </span>
      <span>{text}</span>
    </div>
  );
}

export function Waiting({ text }: { text: string }) {
  return (
    <div className="row small nowrap" style={{ margin: '4px 0' }}>
      <span className="skel" style={{ width: 15, height: 15, borderRadius: '50%', flex: 'none' }} />
      <span>{text}</span>
    </div>
  );
}

/** A check's state in words: waiting, refused, not checked, or the worker's lines. */
export function CheckResult({
  status,
  filed,
  site,
  input,
}: {
  status: RequestStatus;
  filed: Filed;
  site: SiteCheckView | null;
  input: string;
}) {
  let body: ReactNode;
  if (status === 'filing' || status === 'waiting') body = <Waiting text={`Checking ${input}…`} />;
  else if (status === 'slow') body = <Waiting text={`Still checking ${input}. Some sites take a while.`} />;
  else if (status === 'refused')
    body = <Line tone="bad" text={filed.error ?? WORKSPACE_MESSAGES.unavailable} />;
  else if (status === 'failed' || !site)
    body = (
      <Line
        tone="warn"
        text={`We could not check ${input} just now, so it is not checked. Check it again.`}
      />
    );
  else body = site.lines.map((line) => <Line key={line.text} tone={line.tone} text={line.text} />);
  return (
    <div className="callout mt12" aria-live="polite">
      {body}
    </div>
  );
}
