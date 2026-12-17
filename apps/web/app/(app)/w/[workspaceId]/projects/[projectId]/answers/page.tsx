import { ENGINE_LABELS, RUNS_PER_CHECK, formatCount } from '@cq/core';
import type { Metadata } from 'next';
import Link from 'next/link';
import { formatDate } from '../../../../../../../lib/format';
import { createClient } from '../../../../../../../lib/supabase/server';
import {
  ANSWERS_PAGE,
  ANSWER_STATUS_WORDS,
  addDays,
  answersTitle,
  brandsWords,
  excerpt,
  promptChecksBehind,
  rollupChecksBehind,
  windowStart,
  type CheckOfAnswers,
} from '../../../../../../../lib/tracking/answers';
import {
  ANSWER_FLAG_LABELS,
  addWeeks,
  answersHref,
  parseAnswersQuery,
  weekOf,
} from '../../../../../../../lib/tracking/filters';
import {
  checkedOn,
  fetchCheck,
  fetchChecksBetween,
  fetchMetricWeeks,
  fetchProjectBrands,
  fetchWeekChecks,
} from '../../../../../../../lib/tracking/reads';
import { requireWorkspace } from '../../../../../../../lib/workspaces/access';
import { fetchPromptVersions, requireProject } from '../../../../../../../lib/workspaces/projects';
import { Icon } from '../../../../../shell/icons';
import { LocalTime } from '../../../../../shell/local-time';
import { Empty, PageHead } from '../../../../../shell/parts';
import { AnswerFilters } from './answer-filters';

export const metadata: Metadata = { title: 'Answers' };

/**
 * The answers behind a number (F2-17): every number on the tracking screens links here with the
 * scope it was computed over, and this page lists the same checks' answers, newest first, by engine,
 * run or flag too (step 09 section 4.5). Each opens its evidence card (F3-01); the list shows only
 * the start of an answer, as plain text (SP-33: answers stay inside the app).
 */
export default async function AnswersPage(props: PageProps<'/w/[workspaceId]/projects/[projectId]/answers'>) {
  const { workspaceId, projectId } = await props.params;
  const query = parseAnswersQuery(await props.searchParams);
  const { workspace } = await requireWorkspace(
    workspaceId,
    `/w/${workspaceId}/projects/${projectId}/answers`,
  );
  const project = await requireProject(workspace.id, projectId);
  const base = `/w/${workspace.id}/projects/${project.id}`;
  const supabase = await createClient();
  const [brands, versions] = await Promise.all([
    fetchProjectBrands(supabase, project.id),
    fetchPromptVersions(supabase, project.id),
  ]);
  const versionById = new Map(versions.map((row) => [row.id, row]));
  const client = brands.find((brand) => brand.role === 'client');
  const weeks = client ? await fetchMetricWeeks(supabase, project.id, client.id) : [];

  let checks: CheckOfAnswers[] = [];
  let week: string | null = null;
  let promptId = query.prompt;
  if (query.check) {
    const check = await fetchCheck(supabase, project.id, query.check);
    if (check) {
      const daily = versionById.get(check.prompt_version_id)?.schedule === 'daily';
      const day = checkedOn(check);
      const pool = daily
        ? await fetchChecksBetween(
            supabase,
            project.id,
            windowStart(day),
            addDays(day, 1),
            check.prompt_version_id,
          )
        : [check];
      checks = promptChecksBehind(pool, daily, { check: check.id });
      week = weekOf(new Date(check.scheduled_for));
      promptId = check.prompt_version_id;
    }
  } else {
    week = query.week && weeks.includes(query.week) ? query.week : (weeks[0] ?? null);
    if (week && query.prompt) {
      const daily = versionById.get(query.prompt)?.schedule === 'daily';
      const pool = await fetchChecksBetween(
        supabase,
        project.id,
        daily ? windowStart(week) : week,
        addWeeks(week, 1),
        query.prompt,
      );
      checks = promptChecksBehind(pool, daily, { week });
    } else if (week) {
      checks = rollupChecksBehind(await fetchWeekChecks(supabase, project.id, week), versionById, query);
    }
  }

  const ids = checks.map((check) => check.id);
  const result =
    ids.length === 0
      ? { data: [], error: null }
      : await supabase.rpc('answers_behind', {
          p_project_id: project.id,
          p_check_ids: ids,
          p_engine: query.engine,
          p_brand_id: query.brand,
          p_phrase: query.phrase,
          p_limit: ANSWERS_PAGE,
          p_offset: (query.page - 1) * ANSWERS_PAGE,
          p_run: query.run,
          p_flag: query.flag,
        });
  if (result.error) throw new Error(`Could not read answers: ${result.error.message}`);
  const answers = result.data;
  const total = answers[0]?.total ?? 0;
  const checkById = new Map(checks.map((check) => [check.id, check]));
  const brandName = query.brand ? brands.find((brand) => brand.id === query.brand)?.name : undefined;
  const promptText = promptId ? versionById.get(promptId)?.text : undefined;
  const title = answersTitle(query, { brand: brandName, prompt: promptText });
  const pages = Math.max(1, Math.ceil(Number(total) / ANSWERS_PAGE));
  const back = `${base}${week ? `?week=${week}` : ''}`;

  return (
    <div className="wrap">
      <PageHead
        eyebrow="Answers"
        title={title}
        sub={
          week
            ? `${project.name} · week of ${formatDate(week)} · ${formatCount(Number(total))} ${Number(total) === 1 ? 'answer' : 'answers'} · newest first`
            : project.name
        }
        actions={
          <Link href={back} className="btn">
            <Icon name="arrowl" size={16} />
            Overview
          </Link>
        }
      />
      {week ? <AnswerFilters base={base} query={{ ...query, week }} /> : null}
      <div className="card">
        {answers.length === 0 ? (
          <Empty title={week ? 'No answers here' : 'Not checked yet'}>
            {week
              ? query.page > 1
                ? 'This page is past the last answer.'
                : query.flag
                  ? `No answer here is flagged “${ANSWER_FLAG_LABELS[query.flag]}” once extracted.`
                  : 'No answer in this week matches this number’s filters.'
              : 'Answers show here after the project’s first check.'}
          </Empty>
        ) : (
          <>
            <p className="small muted mb12">
              The answers this number was computed from: every run of the week’s checks
              {checks.some((check) => versionById.get(check.prompt_version_id)?.schedule === 'daily')
                ? ', and for a prompt checked daily its last 3 days, each day counting as a run'
                : ''}
              .
            </p>
            {answers.map((row) => {
              const check = checkById.get(row.check_id);
              const daily = versionById.get(row.prompt_version_id)?.schedule === 'daily';
              const status =
                row.answer_id === null ? 'Not returned' : row.status ? ANSWER_STATUS_WORDS[row.status] : null;
              const named = brandsWords(row.brands);
              const about = query.brand
                ? row.brands?.find((brand) => brand.brand_id === query.brand)
                : undefined;
              const card = `${base}/answers/${row.link_id}`;
              const flags =
                row.status === 'ok' && row.extraction_status !== null
                  ? ([
                      row.cited_not_named ? ['Cited, not named', 'tag warn'] : null,
                      row.named_not_cited ? ['Named, not cited', 'tag'] : null,
                      row.no_sources ? ['No sources', 'tag'] : null,
                    ].filter(Boolean) as [string, string][])
                  : [];
              return (
                <div key={row.link_id} className="answer">
                  <div className="row between" style={{ alignItems: 'flex-start', gap: 12 }}>
                    <div>
                      <Link href={card} className="strong">
                        “{versionById.get(row.prompt_version_id)?.text ?? 'A prompt'}”
                      </Link>
                      <div className="small muted">
                        {ENGINE_LABELS[row.engine]} ·{' '}
                        {daily && check
                          ? `daily check of ${formatDate(check.checked_on)}`
                          : `run ${row.run_index} of ${RUNS_PER_CHECK}`}{' '}
                        · {row.model_label ?? 'No model label disclosed'} ·{' '}
                        {row.captured_at ? <LocalTime iso={row.captured_at} /> : 'Capture time not given'}
                      </div>
                    </div>
                    <div className="row" style={{ gap: 6 }}>
                      {check?.is_branded ? <span className="tag">Branded prompt</span> : null}
                      {flags.map(([label, className]) => (
                        <span key={label} className={className}>
                          {label}
                        </span>
                      ))}
                      {status ? <span className="pill p-dash">{status}</span> : null}
                    </div>
                  </div>
                  {row.answer_id !== null && row.status === 'ok' ? (
                    <>
                      <p className="small mt8">
                        <span className="muted">Brands named, in order:</span> {named ?? 'none'}
                        {row.extraction_status === null ? ' (not extracted yet)' : ''}
                        {row.extraction_status === 'pending_llm'
                          ? ' (sentiment and phrases not checked yet)'
                          : ''}
                      </p>
                      {about && about.phrases.length > 0 ? (
                        <p className="small mt4">
                          <span className="muted">Phrases about {about.name}:</span>{' '}
                          {about.phrases.map((phrase) => `“${phrase}”`).join(', ')}
                        </p>
                      ) : null}
                      {row.markdown ? <p className="small muted mt8">{excerpt(row.markdown)}</p> : null}
                    </>
                  ) : null}
                  <div className="small mt8">
                    <Link href={card}>Open the evidence card</Link>
                  </div>
                </div>
              );
            })}
          </>
        )}
        {pages > 1 ? (
          <div className="pager">
            {query.page > 1 ? (
              <Link className="btn sm" href={answersHref(base, { ...query, week, page: query.page - 1 })}>
                Newer
              </Link>
            ) : (
              <span />
            )}
            <span className="small muted">
              Page {query.page} of {pages}
            </span>
            {query.page < pages ? (
              <Link className="btn sm" href={answersHref(base, { ...query, week, page: query.page + 1 })}>
                Older
              </Link>
            ) : (
              <span />
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
