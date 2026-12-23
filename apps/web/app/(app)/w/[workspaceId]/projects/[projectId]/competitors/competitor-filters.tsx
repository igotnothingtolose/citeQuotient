'use client';

import { ENGINES, ENGINE_LABELS } from '@cq/core';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { formatDate } from '../../../../../../../lib/format';
import type { PromptIntent } from '../../../../../../../lib/supabase/database';
import {
  INTENT_LABELS,
  competitorsHref,
  type CompetitorFilters,
} from '../../../../../../../lib/tracking/filters';

/**
 * The filters of the Competitors page and of a rival's own page (F4-06): engine, intent and week, in
 * one row above everything they scope. Every choice is in the address and holds from one to the other.
 */
export function CompetitorFilterBar({
  base,
  rival = null,
  filters,
  weeks,
  intents,
}: {
  base: string;
  /** The rival whose page this is; null on the Competitors page. */
  rival?: string | null;
  filters: CompetitorFilters;
  /** Weeks with numbers, newest first. */
  weeks: readonly string[];
  /** The intents the week's prompts have. */
  intents: readonly PromptIntent[];
}) {
  const router = useRouter();
  const href = (change: Partial<CompetitorFilters>) =>
    competitorsHref(base, { ...filters, ...change }, rival);
  return (
    <div className="filters">
      <div className="seg" role="group" aria-label="Engine">
        {[null, ...ENGINES].map((engine) => (
          <Link
            key={engine ?? 'all'}
            href={href({ engine })}
            aria-current={filters.engine === engine ? 'true' : undefined}
            scroll={false}
          >
            {engine ? ENGINE_LABELS[engine] : 'All engines'}
          </Link>
        ))}
      </div>
      <select
        aria-label="Intent"
        value={filters.intent ?? ''}
        onChange={(event) =>
          router.push(href({ intent: (event.target.value || null) as PromptIntent | null }), {
            scroll: false,
          })
        }
      >
        <option value="">All intents</option>
        {intents.map((intent) => (
          <option key={intent} value={intent}>
            {INTENT_LABELS[intent]} prompts
          </option>
        ))}
      </select>
      <select
        aria-label="Week"
        value={filters.week ?? weeks[0] ?? ''}
        onChange={(event) =>
          router.push(href({ week: event.target.value === weeks[0] ? null : event.target.value }), {
            scroll: false,
          })
        }
      >
        {weeks.map((week, index) => (
          <option key={week} value={week}>
            {index === 0 ? 'Latest: ' : ''}week of {formatDate(week)}
          </option>
        ))}
      </select>
    </div>
  );
}
