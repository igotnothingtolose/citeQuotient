'use client';

import { ENGINES, ENGINE_LABELS, RUNS_PER_CHECK, type Engine } from '@cq/core';
import { useRouter } from 'next/navigation';
import {
  ANSWER_FLAGS,
  ANSWER_FLAG_LABELS,
  answersHref,
  type AnswersQuery,
} from '../../../../../../../lib/tracking/filters';
import type { AnswerFlag } from '../../../../../../../lib/supabase/database';

/**
 * The answers list's own filters (step 09 section 4.5): engine, run and flag, on top of the scope
 * the number's link carried (its week, prompt, brand or check). Every choice is in the address.
 */
export function AnswerFilters({ base, query }: { base: string; query: AnswersQuery }) {
  const router = useRouter();
  const go = (change: Partial<AnswersQuery>) =>
    router.push(answersHref(base, { ...query, ...change, page: 1 }), { scroll: false });
  return (
    <div className="filters">
      <select
        aria-label="Engine"
        value={query.engine ?? ''}
        onChange={(event) => go({ engine: (event.target.value || null) as Engine | null })}
      >
        <option value="">All engines</option>
        {ENGINES.map((engine) => (
          <option key={engine} value={engine}>
            {ENGINE_LABELS[engine]}
          </option>
        ))}
      </select>
      <select
        aria-label="Run"
        value={query.run ?? ''}
        onChange={(event) => go({ run: event.target.value ? Number(event.target.value) : null })}
      >
        <option value="">All runs</option>
        {Array.from({ length: RUNS_PER_CHECK }, (_, index) => index + 1).map((run) => (
          <option key={run} value={run}>
            Run {run} of {RUNS_PER_CHECK}
          </option>
        ))}
      </select>
      <select
        aria-label="Flag"
        value={query.flag ?? ''}
        onChange={(event) => go({ flag: (event.target.value || null) as AnswerFlag | null })}
      >
        <option value="">All answers</option>
        {ANSWER_FLAGS.map((flag) => (
          <option key={flag} value={flag}>
            {ANSWER_FLAG_LABELS[flag]}
          </option>
        ))}
      </select>
    </div>
  );
}
