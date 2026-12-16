'use client';

import { ENGINES, ENGINE_LABELS, LANGUAGE_LABELS, type Language } from '@cq/core';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ChangeEvent } from 'react';
import {
  INTENT_LABELS,
  TREND_WEEKS,
  filterQuery,
  type TrackingFilters,
} from '../../../../../../lib/tracking/filters';
import type { PromptIntent } from '../../../../../../lib/supabase/database';

const LONG = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

/**
 * The overview's filters in one row above everything they scope (F2-12): engine, the week shown and
 * the trend's length (dates), and one "Prompts" choice for an intent, a language or a single prompt.
 * The metric layer keeps an engine with an intent or with a language, so the three prompt choices
 * are one list rather than three that could ask for a slice no row holds. Every choice is in the
 * address, so the client switcher carries it to another client.
 */
export function FilterBar({
  base,
  filters,
  weeks,
  intents,
  languages,
  prompts,
}: {
  base: string;
  filters: TrackingFilters;
  /** Weeks with numbers, newest first. */
  weeks: readonly string[];
  intents: readonly PromptIntent[];
  languages: readonly Language[];
  prompts: readonly { readonly id: string; readonly text: string }[];
}) {
  const router = useRouter();
  const go = (change: Partial<TrackingFilters>) => router.push(`${base}${filterQuery(filters, change)}`);
  const slice = filters.prompt
    ? `prompt:${filters.prompt}`
    : filters.intent
      ? `intent:${filters.intent}`
      : filters.language
        ? `language:${filters.language}`
        : '';
  const pickSlice = (event: ChangeEvent<HTMLSelectElement>) => {
    const [kind, value = ''] = event.target.value.split(/:(.*)/s);
    go({
      intent: kind === 'intent' ? (value as PromptIntent) : null,
      language: kind === 'language' ? (value as Language) : null,
      prompt: kind === 'prompt' ? value : null,
    });
  };

  return (
    <div className="filters">
      <div className="seg" role="group" aria-label="Engine">
        {[null, ...ENGINES].map((engine) => (
          <Link
            key={engine ?? 'all'}
            href={`${base}${filterQuery(filters, { engine })}`}
            aria-current={filters.engine === engine ? 'true' : undefined}
            scroll={false}
          >
            {engine ? ENGINE_LABELS[engine] : 'All engines'}
          </Link>
        ))}
      </div>
      <select aria-label="Prompts" value={slice} onChange={pickSlice}>
        <option value="">All non-branded prompts</option>
        {intents.length > 1 ? (
          <optgroup label="By intent">
            {intents.map((intent) => (
              <option key={intent} value={`intent:${intent}`}>
                {INTENT_LABELS[intent]} prompts
              </option>
            ))}
          </optgroup>
        ) : null}
        {languages.length > 1 ? (
          <optgroup label="By language">
            {languages.map((language) => (
              <option key={language} value={`language:${language}`}>
                {LANGUAGE_LABELS[language]} prompts
              </option>
            ))}
          </optgroup>
        ) : null}
        {prompts.length > 0 ? (
          <optgroup label="One prompt">
            {prompts.map((prompt) => (
              <option key={prompt.id} value={`prompt:${prompt.id}`}>
                {prompt.text.length > 70 ? `${prompt.text.slice(0, 69)}…` : prompt.text}
              </option>
            ))}
          </optgroup>
        ) : null}
      </select>
      <select
        aria-label="Week"
        value={filters.week ?? weeks[0] ?? ''}
        onChange={(event) => go({ week: event.target.value === weeks[0] ? null : event.target.value })}
      >
        {weeks.map((week, index) => (
          <option key={week} value={week}>
            {index === 0 ? 'Latest: ' : ''}week of {LONG.format(new Date(`${week}T00:00:00Z`))}
          </option>
        ))}
      </select>
      <select
        aria-label="Trend length"
        value={filters.weeks}
        onChange={(event) => go({ weeks: Number(event.target.value) })}
      >
        {TREND_WEEKS.map((count) => (
          <option key={count} value={count}>
            Trend: {count} weeks
          </option>
        ))}
      </select>
    </div>
  );
}
