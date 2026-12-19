'use client';

import { editedQuestion, problemWords, questionsProblem } from '@cq/audit/questions';
import {
  AUDIT_MAX_QUESTIONS,
  AUDIT_MIN_QUESTIONS,
  auditAnswers,
  auditEstimateMicros,
  formatCount,
  formatDollars,
  type AliasRule,
} from '@cq/core';
import { INTENT_LABELS, MAX_PROMPT_LENGTH, PROMPT_INTENTS, type PromptIntent } from '@cq/onboarding/prompts';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AUDIT_STAGES } from '../../../../../../lib/audits/new-audit';
import { UNREACHABLE } from '../../../../../../lib/workspaces/wizard';
import { runAuditAction } from '../../../../actions';
import { Icon } from '../../../../shell/icons';
import { Steps } from '../../../../shell/site-check';

/** The prototype's second step while the model writes: about 20 seconds (section 4.1). */
export function QuestionsDrafting() {
  return (
    <>
      <Steps label="New audit" stages={AUDIT_STAGES} stage={2} />
      <div className="card">
        <p className="strong mb12" role="status">
          <Icon name="spark" size={16} /> Reading the home, about and pricing pages and drafting buyer
          questions…
        </p>
        {Array.from({ length: 8 }, (_, index) => (
          <div key={index} className="skel mb12" style={{ height: 38 }} />
        ))}
      </div>
    </>
  );
}

interface Item {
  readonly key: number;
  readonly text: string;
  readonly intent: PromptIntent;
}

/**
 * The drafted questions, to edit, remove and add to before the audit runs (F1-02). A question that
 * names the prospect is marked as it is typed: it is reported apart from the headline (F1-12).
 */
export function QuestionEditor({
  workspaceId,
  auditId,
  brand,
  names,
  drafted,
  priceMicros,
  backHref,
  remove,
}: {
  workspaceId: string;
  auditId: string;
  brand: string;
  /** The prospect's other names, as its site gave them. */
  names: readonly AliasRule[];
  drafted: readonly { readonly text: string; readonly intent: PromptIntent }[];
  /** List price of one answer on the priority queue. */
  priceMicros: number;
  backHref: string;
  remove: ReactNode;
}) {
  const router = useRouter();
  const [items, setItems] = useState<readonly Item[]>(() =>
    drafted.map(({ text, intent }, key) => ({ key, text, intent })),
  );
  const [newIntent, setNewIntent] = useState<PromptIntent>('discovery');
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  /** The question just added, to type into. */
  const added = useRef<number | null>(null);
  const fields = useRef(new Map<number, HTMLInputElement>());
  useEffect(() => {
    if (added.current === null) return;
    fields.current.get(added.current)?.focus();
    added.current = null;
  }, [items]);

  // In the order they are shown, which is the order the numbers and the problems count in.
  const shown = PROMPT_INTENTS.flatMap((intent) => items.filter((item) => item.intent === intent));
  const questions = shown.map((item) => editedQuestion(item, brand, names));
  const count = questions.length;
  const open = questions.filter((question) => !question.branded).length;
  const cost = formatDollars(auditEstimateMicros(count, priceMicros));

  const edit = (next: readonly Item[]) => {
    setItems(next);
    setRefusal(null);
  };

  // Always a button that answers: what is wrong with the list is said, not left to a greyed-out one.
  const run = async () => {
    const problem = questionsProblem(questions);
    if (problem) {
      setRefusal(problemWords(problem));
      if ('index' in problem) fields.current.get(shown[problem.index]!.key)?.focus();
      return;
    }
    setBusy(true);
    setRefusal(null);
    const started = await runAuditAction(
      workspaceId,
      auditId,
      questions.map(({ text, intent }) => ({ text, intent })),
    ).catch(() => ({ error: UNREACHABLE, auditId: undefined, reused: false }));
    if (!started.auditId) {
      setRefusal(started.error ?? UNREACHABLE);
      setBusy(false);
      return;
    }
    if (started.reused && started.auditId !== auditId)
      router.replace(`/w/${workspaceId}/audits/${started.auditId}?reused`);
    else router.refresh();
  };

  return (
    <>
      <Steps label="New audit" stages={AUDIT_STAGES} stage={2} />
      <div className="card">
        <div className="row between mb12">
          <div>
            <b>{count} questions</b>{' '}
            <span className="muted small">
              ·{' '}
              {PROMPT_INTENTS.map(
                (intent) =>
                  `${INTENT_LABELS[intent]} ${items.filter((item) => item.intent === intent).length}`,
              ).join(' · ')}
            </span>
          </div>
          <span className="small muted">
            Edit, remove or add. {AUDIT_MIN_QUESTIONS} to {AUDIT_MAX_QUESTIONS} allowed. The default is to run
            as drafted.
          </span>
        </div>
        {PROMPT_INTENTS.map((intent) => {
          const group = shown
            .map((item, index) => ({ item, number: index + 1, branded: questions[index]!.branded }))
            .filter(({ item }) => item.intent === intent);
          if (group.length === 0) return null;
          return (
            <section key={intent} aria-label={INTENT_LABELS[intent]}>
              <div className="lbl mt16 mb8">{INTENT_LABELS[intent]}</div>
              {group.map(({ item, number, branded }) => (
                <div className="qrow" key={item.key}>
                  <input
                    type="text"
                    ref={(field) => {
                      if (field) fields.current.set(item.key, field);
                      else fields.current.delete(item.key);
                    }}
                    value={item.text}
                    maxLength={MAX_PROMPT_LENGTH}
                    aria-label={`Question ${number}`}
                    onChange={(event) => {
                      const text = event.target.value;
                      edit(items.map((kept) => (kept.key === item.key ? { ...kept, text } : kept)));
                    }}
                  />
                  {branded ? <span className="tag info">Names the brand · reported apart</span> : null}
                  <button
                    type="button"
                    className="iconbtn"
                    aria-label={`Remove question ${number}`}
                    onClick={() => edit(items.filter((kept) => kept.key !== item.key))}
                  >
                    <Icon name="x" size={16} />
                  </button>
                </div>
              ))}
            </section>
          );
        })}
        <div className="row mt12">
          <button
            type="button"
            className="btn sm"
            disabled={count >= AUDIT_MAX_QUESTIONS}
            onClick={() => {
              const key = Math.max(-1, ...items.map((item) => item.key)) + 1;
              added.current = key;
              edit([...items, { key, text: '', intent: newIntent }]);
            }}
          >
            <Icon name="plus" size={15} />
            Add a question
          </button>
          <select
            value={newIntent}
            onChange={(event) => setNewIntent(event.target.value as PromptIntent)}
            aria-label="What the new question is about"
            style={{ width: 'auto' }}
          >
            {PROMPT_INTENTS.map((intent) => (
              <option key={intent} value={intent}>
                {INTENT_LABELS[intent]}
              </option>
            ))}
          </select>
        </div>
        {refusal ? (
          <div className="banner bad mt16" role="alert">
            <Icon name="warn" />
            <div className="t">{refusal}</div>
          </div>
        ) : null}
        <hr />
        <div className="row between">
          <p className="small muted">
            {count} questions × 4 engines × 3 runs = <b>{formatCount(auditAnswers(count))} answers</b> · about{' '}
            {cost} of data on the priority queue · headline numbers use the {open} questions that don’t name{' '}
            {brand}
          </p>
          <div className="row">
            {remove}
            <Link href={backHref} className="btn">
              Back
            </Link>
            <button type="button" className="btn pri" disabled={busy} onClick={() => void run()}>
              <Icon name="play" size={16} />
              {busy ? 'Starting…' : 'Run audit'}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
