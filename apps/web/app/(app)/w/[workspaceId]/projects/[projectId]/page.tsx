import {
  ENGINES,
  ENGINE_LABELS,
  LANGUAGE_LABELS,
  MARKET_LABELS,
  METRIC_LABELS,
  MIN_PROMPTS_FOR_PRECISION,
  SOURCE_TYPES,
  TILE_METRICS,
  formatCount,
  mdcWords,
  nextCheckAt,
  weeklySlotOf,
  type Language,
  type MetricName,
} from '@cq/core';
import type { Metadata } from 'next';
import Link from 'next/link';
import { formatDate } from '../../../../../../lib/format';
import type { PromptIntent } from '../../../../../../lib/supabase/database';
import { createClient } from '../../../../../../lib/supabase/server';
import {
  INTENTS,
  INTENT_LABELS,
  addWeeks,
  answersHref,
  filterQuery,
  parseFilters,
} from '../../../../../../lib/tracking/filters';
import {
  SOURCE_LABELS,
  brandLines,
  brandedPanel,
  engineSplits,
  intentSplits,
  scheduleWords,
  supportingMeasures,
  tileViews,
  trendMarkers,
  trendPoints,
  type BrandLine,
  type TileView,
  type ViewScope,
} from '../../../../../../lib/tracking/overview';
import { ALL_BRANDED_WORDS } from '../../../../../../lib/tracking/prompts';
import {
  checkedOn,
  fetchMetricWeeks,
  fetchProjectBrands,
  fetchRows,
  fetchWeekChecks,
} from '../../../../../../lib/tracking/reads';
import { requireWorkspace } from '../../../../../../lib/workspaces/access';
import { fetchPromptVersions, requireProject } from '../../../../../../lib/workspaces/projects';
import { Icon } from '../../../../shell/icons';
import { LocalTime } from '../../../../shell/local-time';
import { Empty, Notice, PageHead } from '../../../../shell/parts';
import { Pill } from '../../../../shell/tracking-parts';
import { FilterBar } from './filter-bar';
import { TrendChart } from './trend-chart';

export const metadata: Metadata = { title: 'Overview' };

const ANNOTATIONS: readonly MetricName[] = [
  'model_label_changed',
  'model_two_labels',
  'branded_remarked',
  'brands_moved',
];
const SENTIMENT_COLOURS = { positive: 'var(--acc)', neutral: 'var(--r3)', negative: 'var(--warn)' } as const;
const SOURCE_COLOURS = ['var(--acc)', 'var(--r1)', 'var(--r2)', 'var(--r3)', 'var(--r4)'];

function Tile({ tile, href }: { tile: TileView; href: string }) {
  return (
    <Link href={href} className="tile">
      <span className="tl">{tile.label}</span>
      <span className={tile.hasValue ? 'tv' : 'tv state'}>{tile.value}</span>
      <span className="tr">Runs: {tile.range ?? '—'}</span>
      {tile.basis ? <span className="tr">{tile.basis}</span> : null}
      <span className="tc">
        {tile.lastWeek ? (
          <span>
            Last week <b>{tile.lastWeek}</b>
          </span>
        ) : (
          <span className="muted">No comparison for this filter</span>
        )}
        {tile.change ? <span>{tile.change}</span> : null}
        {tile.change ? <Pill pill={tile.pill} /> : null}
      </span>
    </Link>
  );
}

function Bar({
  name,
  value,
  text,
  max,
  me,
  href,
}: {
  name: string;
  value: number;
  text: string;
  max: number;
  me: boolean;
  href?: string;
}) {
  const inner = (
    <>
      <span className="nm">{name}</span>
      <span className="track">
        <span className="fill" style={{ width: `${max > 0 ? ((value / max) * 100).toFixed(1) : 0}%` }} />
      </span>
      <span className="val">{text}</span>
    </>
  );
  return href ? (
    <Link href={href} className={me ? 'bar me' : 'bar'}>
      {inner}
    </Link>
  ) : (
    <div className={me ? 'bar me' : 'bar'}>{inner}</div>
  );
}

function SentimentBar({ line }: { line: BrandLine }) {
  if (!line.sentimentValues) return <span className="small muted">{line.sentimentNote}</span>;
  const values = line.sentimentValues;
  return (
    <div
      className="stackbar"
      style={{ minWidth: 120 }}
      role="img"
      aria-label={`Positive ${line.sentiment?.positive}, neutral ${line.sentiment?.neutral}, negative ${line.sentiment?.negative}`}
    >
      {(['positive', 'neutral', 'negative'] as const).map((kind) =>
        values[kind] > 0 ? (
          <i key={kind} style={{ width: `${values[kind] * 100}%`, background: SENTIMENT_COLOURS[kind] }} />
        ) : null,
      )}
    </div>
  );
}

/**
 * A project's overview (step 08 section 4.4): the four tiles with their ranges, bases and changes,
 * the weekly trend with its band and markers, the client by engine and by intent, how AI describes
 * each brand, the branded prompts' panel and the supporting measures, all from the metric layer's
 * stored rows (SP-34) and every number linking to its answers (F2-17).
 */
export default async function ProjectOverview(props: PageProps<'/w/[workspaceId]/projects/[projectId]'>) {
  const { workspaceId, projectId } = await props.params;
  const filters = parseFilters(await props.searchParams);
  const { workspace } = await requireWorkspace(workspaceId, `/w/${workspaceId}/projects/${projectId}`);
  const project = await requireProject(workspace.id, projectId);
  const base = `/w/${workspace.id}/projects/${project.id}`;
  const supabase = await createClient();
  const [brands, versions] = await Promise.all([
    fetchProjectBrands(supabase, project.id),
    fetchPromptVersions(supabase, project.id),
  ]);
  const current = versions.filter((row) => row.superseded_at === null);
  const nonBranded = current.filter((row) => row.status === 'active' && !row.is_branded);
  const brandedPrompts = current.filter((row) => row.status === 'active' && row.is_branded);
  const allBranded = nonBranded.length === 0 && brandedPrompts.length > 0;
  const client = brands.find((brand) => brand.role === 'client');
  const head = (week?: string) => (
    <PageHead
      eyebrow="Overview"
      title={project.name}
      sub={[
        project.domain,
        MARKET_LABELS[project.market],
        LANGUAGE_LABELS[project.language],
        'Desktop',
        `${nonBranded.length} non-branded and ${brandedPrompts.length} branded prompts, ${scheduleWords(project.id)}`,
      ]
        .filter(Boolean)
        .join(' · ')}
      actions={
        week ? (
          <a
            href={`/api/workspaces/${workspace.id}/projects/${project.id}/metrics?week=${week}`}
            className="btn"
            download
          >
            <Icon name="download" size={16} />
            Download CSV
          </a>
        ) : undefined
      }
    />
  );
  const weeks = client ? await fetchMetricWeeks(supabase, project.id, client.id) : [];
  if (!client || weeks.length === 0) {
    const next = nextCheckAt('weekly', weeklySlotOf(project.id), new Date());
    return (
      <div className="wrap">
        {head()}
        <div className="card">
          <Empty
            title={client ? 'Waiting for the first check' : 'No client brand yet'}
            actions={
              <Link href={`${base}/prompts`} className="btn">
                <Icon name="list" size={16} />
                Review prompts
              </Link>
            }
          >
            {client && allBranded ? (
              ALL_BRANDED_WORDS
            ) : client ? (
              <>
                The next weekly check runs at <LocalTime iso={next.toISOString()} />: {nonBranded.length}{' '}
                {nonBranded.length === 1 ? 'prompt' : 'prompts'} × 4 engines × 3 runs ={' '}
                {formatCount(nonBranded.length * 12)} answers. Baseline numbers show after it; change verdicts
                after the second check.
              </>
            ) : (
              'Tracking measures how answer engines talk about the client brand, so it starts once the project has one.'
            )}
          </Empty>
        </div>
      </div>
    );
  }

  const latest = weeks[0] ?? '';
  const week = filters.week && weeks.includes(filters.week) ? filters.week : latest;
  const lastWeek = addWeeks(week, -1);
  const trendWeeks = Array.from({ length: filters.weeks }, (_, index) =>
    addWeeks(week, index - filters.weeks + 1),
  );
  const promptVersion = filters.prompt
    ? current.find((row) => row.id === filters.prompt && !row.is_branded)
    : undefined;
  const scope: ViewScope = {
    engine: filters.engine,
    intent: promptVersion ? null : filters.intent,
    language: promptVersion || filters.intent ? null : filters.language,
    prompt: promptVersion?.id ?? null,
  };
  // The metric layer keeps an engine with an intent or a language for the four tiles only, so the
  // supporting measures there read the engine's own rows.
  const combined = scope.engine !== null && (scope.intent !== null || scope.language !== null);
  const supportIntent = combined || scope.prompt ? null : scope.intent;
  const supportLanguage = combined || scope.prompt ? null : scope.language;
  const sliced = scope.intent !== null || scope.language !== null || scope.prompt !== null;

  const [
    tileRows,
    annotations,
    engineRows,
    coverageRows,
    labelRows,
    intentRows,
    brandRows,
    brandedRows,
    supportRows,
    checks,
  ] = await Promise.all([
    scope.prompt
      ? fetchRows(supabase, project.id, {
          grain: 'prompt',
          weeks: trendWeeks,
          metrics: [...TILE_METRICS],
          prompt: scope.prompt,
          brand: client.id,
        })
      : fetchRows(supabase, project.id, {
          weeks: trendWeeks,
          metrics: [...TILE_METRICS],
          engine: scope.engine,
          intent: scope.intent,
          language: scope.language,
          branded: false,
          brand: client.id,
        }),
    fetchRows(supabase, project.id, { weeks: trendWeeks, metrics: ANNOTATIONS }),
    scope.prompt
      ? Promise.resolve([])
      : fetchRows(supabase, project.id, {
          weeks: [week],
          metrics: ['mention_rate', 'share_of_voice'],
          engines: true,
          intent: scope.intent,
          language: scope.language,
          branded: false,
          brand: client.id,
        }),
    fetchRows(supabase, project.id, {
      weeks: [week],
      metrics: ['coverage'],
      engines: true,
      intent: null,
      language: null,
      branded: false,
      brand: null,
    }),
    fetchRows(supabase, project.id, {
      weeks: [week],
      metrics: ['mention_rate'],
      engines: true,
      intent: null,
      language: null,
      branded: false,
      modelLabel: 'split',
      brand: client.id,
    }),
    scope.prompt || scope.language
      ? Promise.resolve([])
      : fetchRows(supabase, project.id, {
          weeks: [week, lastWeek],
          metrics: ['mention_rate', 'share_of_voice', 'citation_rate'],
          engine: scope.engine,
          intents: true,
          language: null,
          branded: false,
          brand: client.id,
        }),
    fetchRows(supabase, project.id, {
      weeks: [week],
      metrics: ['share_of_voice', 'sentiment_positive', 'sentiment_neutral', 'sentiment_negative', 'phrases'],
      engine: scope.engine,
      intent: null,
      language: null,
      branded: false,
    }),
    fetchRows(supabase, project.id, {
      weeks: [week],
      metrics: ['mention_rate', 'sentiment_positive', 'phrases', 'prompt_count'],
      engine: scope.engine,
      intent: null,
      language: null,
      branded: true,
    }),
    fetchRows(supabase, project.id, {
      weeks: [week],
      metrics: [
        'citation_share',
        'cited_not_named',
        ...SOURCE_TYPES.map((type) => `source_${type}` as const),
      ],
      engine: scope.engine,
      intent: supportIntent,
      language: supportLanguage,
      branded: false,
    }),
    fetchWeekChecks(supabase, project.id, week),
  ]);

  const clientRef = { id: client.id, name: client.name };
  const tiles = tileViews(tileRows, scope, week, lastWeek, clientRef);
  const chartMetric = filters.metric;
  const points = trendPoints(tileRows, scope, trendWeeks, chartMetric, client.id);
  const textOf = (id: string) => versions.find((row) => row.id === id)?.text;
  const markers = trendMarkers(annotations, trendWeeks, textOf, scope.engine);
  const engines = engineSplits(
    scope.prompt ? tileRows.concat(coverageRows, labelRows) : engineRows.concat(coverageRows, labelRows),
    scope,
    week,
    client.id,
  );
  const intentsSeen = INTENTS.filter((intent) => nonBranded.some((row) => row.intent === intent));
  const languagesSeen = (Object.keys(LANGUAGE_LABELS) as Language[]).filter((language) =>
    nonBranded.some((row) => row.language === language),
  );
  const intents = intentSplits(intentRows, scope.engine, week, lastWeek, intentsSeen, clientRef);
  const lines = brandLines(brandRows, scope.engine, week, brands);
  const panel = brandedPanel(brandedRows, scope.engine, week, client.id);
  const support = supportingMeasures(
    supportRows,
    scope.engine,
    supportIntent,
    supportLanguage,
    week,
    clientRef,
  );
  const partial = checks.filter((check) => check.status === 'partial');
  const latestCheck = checks.at(-1);
  const voiceTile = tiles.find((tile) => tile.metric === 'mention_rate');
  const link = (extra: Parameters<typeof answersHref>[1] = {}) =>
    answersHref(base, {
      week,
      engine: scope.engine,
      intent: scope.intent as PromptIntent | null,
      language: scope.language as Language | null,
      prompt: scope.prompt,
      ...extra,
    });
  const onEngine = scope.engine ? ` on ${ENGINE_LABELS[scope.engine]}` : '';
  const maxVoice = Math.max(0, ...lines.map((line) => line.shareValue ?? 0));
  const maxEngine = Math.max(0, ...engines.map((entry) => entry.shareValue ?? 0));
  const mdc = mdcWords(nonBranded.length);

  return (
    <div className="wrap">
      {head(week)}
      <FilterBar
        base={base}
        filters={{ ...filters, week: week === latest ? null : week }}
        weeks={weeks}
        intents={intentsSeen}
        languages={languagesSeen}
        prompts={nonBranded.map((row) => ({ id: row.id, text: row.text }))}
      />
      {promptVersion ? (
        <Notice tone="info" icon="info">
          <b>One prompt: “{promptVersion.text}”.</b> Its own numbers from its latest check each week. A single
          prompt’s change is not judged, and its trend starts at its current version.
        </Notice>
      ) : null}
      {partial.length > 0 ? (
        <Notice tone="warn" icon="clock">
          <b>
            {partial.length} {partial.length === 1 ? 'check' : 'checks'} this week closed partial after 24
            hours.
          </b>{' '}
          {partial.map((check) => `${check.runs_returned} of ${check.runs_expected} runs`).join(', ')}. Their
          answers count with their run count, and no change is judged from them.
        </Notice>
      ) : null}
      <div className="grid g4 mt16">
        {tiles.map((tile) => (
          <Tile key={tile.metric} tile={tile} href={link()} />
        ))}
      </div>
      <p className="small muted mt12">
        <Icon name="info" size={14} />{' '}
        {latestCheck ? `Latest check ${formatDate(checkedOn(latestCheck))}. ` : ''}
        {voiceTile?.basis ? `${voiceTile.basis}${onEngine}. ` : ''}
        Every number shows the lowest and highest of the 3 runs; a change is “real” only when it clears this
        client’s normal swing.
      </p>

      <div className="card mt16">
        <div className="card-h">
          <div className="t">
            <h3>Weekly trend</h3>
            <p>
              Line: the week’s value. Band:{' '}
              {points.some((point) => point.low !== null) && nonBranded.length >= 20 && !scope.prompt
                ? 'the bootstrap interval over the prompts'
                : 'lowest to highest run'}
              . Letters mark events.
            </p>
          </div>
          <div className="seg" role="group" aria-label="Trend metric">
            {TILE_METRICS.map((metric) => (
              <Link
                key={metric}
                href={`${base}${filterQuery({ ...filters, week: week === latest ? null : week }, { metric })}`}
                aria-current={chartMetric === metric ? 'true' : undefined}
                scroll={false}
              >
                {METRIC_LABELS[metric]}
              </Link>
            ))}
          </div>
        </div>
        <TrendChart
          points={points}
          unit={chartMetric === 'average_position' ? 'position' : 'percent'}
          name={METRIC_LABELS[chartMetric]}
          label={`Weekly ${METRIC_LABELS[chartMetric].toLowerCase()} for ${project.name}${onEngine}`}
          markers={markers}
        />
        {markers.length > 0 ? (
          <div className="events mt12">
            {markers.map((marker) => (
              <div key={`${marker.letter}${marker.week}`} style={{ display: 'contents' }}>
                <span className="pill p-line">{marker.letter}</span>
                <b>{formatDate(marker.week)}</b>
                <span className="muted">{marker.text}</span>
              </div>
            ))}
          </div>
        ) : null}
      </div>

      <div className="grid g2 mt16">
        <div className="card">
          <div className="card-h">
            <div className="t">
              <h3>Share of voice by brand</h3>
              <p>Non-branded answers{onEngine}, all prompts. Each brand counts once per answer.</p>
            </div>
          </div>
          {lines.length > 0 ? (
            <div className="bars">
              {lines.map((line) => (
                <Bar
                  key={line.brandId}
                  name={line.name}
                  value={line.shareValue ?? 0}
                  text={line.shareOfVoice}
                  max={maxVoice}
                  me={line.client}
                  href={answersHref(base, { week, engine: scope.engine, brand: line.brandId })}
                />
              ))}
            </div>
          ) : (
            <p className="muted">No tracked brand is named in these answers.</p>
          )}
        </div>
        <div className="card">
          <div className="card-h">
            <div className="t">
              <h3>{client.name} by engine</h3>
              <p>Share of voice, with mention rate, each engine’s model label and coverage under each bar.</p>
            </div>
          </div>
          <div className="bars">
            {engines.map((entry) => (
              <div key={entry.engine}>
                <Bar
                  name={entry.label}
                  value={entry.shareValue ?? 0}
                  text={entry.shareOfVoice}
                  max={maxEngine}
                  me
                  href={link({ engine: entry.engine })}
                />
                <div className="small muted bar-note">
                  Mention rate {entry.mentionRate} · {formatCount(entry.valid)} valid answers · {entry.models}
                  {entry.coverage ? ` · coverage ${entry.coverage}` : ''}
                </div>
                {entry.byLabel.length > 1
                  ? entry.byLabel.map((split) => (
                      <div key={split.label} className="small muted bar-note">
                        {split.label}: mention rate {split.mentionRate} · {formatCount(split.valid)} valid
                        answers
                      </div>
                    ))
                  : null}
              </div>
            ))}
          </div>
          <p className="small muted mt12">
            Gemini’s numbers always show its model label and coverage, since its answers change most between
            model versions.
          </p>
        </div>
      </div>

      {intents.length > 1 ? (
        <div className="card mt16">
          <div className="card-h">
            <div className="t">
              <h3>{client.name} by intent</h3>
              <p>Non-branded prompts{onEngine}, grouped by what the buyer is asking.</p>
            </div>
          </div>
          <div className="scroll">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Intent</th>
                  <th>Mention rate</th>
                  <th>Change</th>
                  <th className="r">Share of voice</th>
                  <th className="r">Citation rate</th>
                </tr>
              </thead>
              <tbody>
                {intents.map((split) => (
                  <tr key={split.intent}>
                    <td>
                      <Link
                        href={`${base}${filterQuery({ ...filters, week: week === latest ? null : week }, { intent: split.intent as PromptIntent, language: null, prompt: null })}`}
                      >
                        {INTENT_LABELS[split.intent as PromptIntent] ?? split.intent}
                      </Link>
                    </td>
                    <td className="num">
                      <Link href={link({ intent: split.intent as PromptIntent })}>
                        {split.mentionRate.value}
                      </Link>
                    </td>
                    <td>
                      {split.mentionRate.change ? (
                        <span className="row nowrap" style={{ gap: 6 }}>
                          <span className="small">{split.mentionRate.change}</span>
                          <Pill pill={split.mentionRate.pill} />
                        </span>
                      ) : (
                        <span className="small muted">No comparison</span>
                      )}
                    </td>
                    <td className="r num">{split.shareOfVoice}</td>
                    <td className="r num">{split.citationRate}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      <div className="card mt16">
        <div className="card-h">
          <div className="t">
            <h3>How AI describes each brand</h3>
            <p>
              Non-branded answers{onEngine}, all prompts. Shares of each brand’s own mentions; phrases are
              quoted word for word and link to the answers that use them.
            </p>
          </div>
        </div>
        {lines.length > 0 ? (
          <div className="scroll">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Brand</th>
                  <th className="r">Share of voice</th>
                  <th>Sentiment</th>
                  <th className="r">Positive</th>
                  <th className="r">Neutral</th>
                  <th className="r">Negative</th>
                  <th>Phrases used most</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((line) => (
                  <tr key={line.brandId}>
                    <td>
                      <b style={line.client ? { color: 'var(--acc-ink)' } : undefined}>{line.name}</b>
                    </td>
                    <td className="r num">
                      <Link href={answersHref(base, { week, engine: scope.engine, brand: line.brandId })}>
                        {line.shareOfVoice}
                      </Link>
                    </td>
                    <td>
                      <SentimentBar line={line} />
                    </td>
                    <td className="r num">{line.sentiment?.positive ?? '—'}</td>
                    <td className="r num">{line.sentiment?.neutral ?? '—'}</td>
                    <td className="r num">{line.sentiment?.negative ?? '—'}</td>
                    <td>
                      {line.phrases.length > 0 ? (
                        line.phrases.slice(0, 2).map((phrase) => (
                          <Link
                            key={phrase.text}
                            href={answersHref(base, {
                              week,
                              engine: scope.engine,
                              brand: line.brandId,
                              phrase: phrase.text,
                            })}
                            className="tag b phrase"
                          >
                            “{phrase.text}” ({formatCount(phrase.count)})
                          </Link>
                        ))
                      ) : (
                        <span className="small muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">No tracked brand is named in these answers.</p>
        )}
        <p className="small muted mt12">
          A brand needs 20 mentions before its sentiment is shown; its phrases show either way. Labels come
          from the same model call that extracts brands.
        </p>
      </div>

      <div className="grid g2 mt16">
        <div className="card">
          <div className="card-h">
            <div className="t">
              <h3>Branded prompts</h3>
              <p>
                Prompts that name the client. Kept out of the headline numbers, since naming the brand all but
                guarantees a mention.
              </p>
            </div>
          </div>
          {panel ? (
            <>
              <p className="small muted mb12">{brandedPrompts.map((row) => `“${row.text}”`).join(' · ')}</p>
              <div className="statgrid">
                <Link
                  href={link({ branded: true, intent: null, language: null, prompt: null })}
                  className="stat rowlink"
                >
                  <div className="k">Named in</div>
                  <div className="v">{panel.namedIn}</div>
                  <div className="d">
                    {formatCount(panel.named)} of {formatCount(panel.valid)} valid answers · {panel.prompts}{' '}
                    {panel.prompts === 1 ? 'prompt' : 'prompts'}
                  </div>
                </Link>
                <Link
                  href={answersHref(base, { week, engine: scope.engine, branded: true, brand: client.id })}
                  className="stat rowlink"
                >
                  <div className="k">Positive mentions</div>
                  <div className="v">{panel.positive}</div>
                  <div className="d">
                    {panel.positiveCount !== null && panel.mentions !== null
                      ? `${formatCount(panel.positiveCount)} of ${formatCount(panel.mentions)} mentions`
                      : 'A brand needs 20 mentions before its sentiment is shown'}
                  </div>
                </Link>
              </div>
              <p className="small mt12">
                <span className="muted">Phrases used most:</span>{' '}
                {panel.phrases.length > 0
                  ? panel.phrases.slice(0, 2).map((phrase, index) => (
                      <span key={phrase.text}>
                        {index > 0 ? ', ' : ''}
                        <Link
                          href={answersHref(base, {
                            week,
                            engine: scope.engine,
                            branded: true,
                            brand: client.id,
                            phrase: phrase.text,
                          })}
                        >
                          “{phrase.text}” ({formatCount(phrase.count)})
                        </Link>
                      </span>
                    ))
                  : '—'}
              </p>
            </>
          ) : (
            <p className="muted">
              {brandedPrompts.length > 0
                ? 'No branded answers this week.'
                : 'No branded prompts. A prompt that names the client joins this panel.'}
            </p>
          )}
        </div>
        <div className="card">
          <div className="card-h">
            <div className="t">
              <h3>Supporting measures</h3>
              <p>
                Same answers{combined || scope.prompt ? `${onEngine}, all prompts` : ''}, same ranges and run
                counts.
              </p>
            </div>
          </div>
          <div className="statgrid">
            <div className="stat">
              <div className="k">Citation share</div>
              <div className="v">{support.citationShare}</div>
              <div className="d">{support.citationShareBasis ?? 'No answer shows sources'}</div>
            </div>
            <Link href={link({ brand: null, flag: 'cited_not_named' })} className="stat rowlink">
              <div className="k">Cited but not named</div>
              <div className="v">{support.citedNotNamed}</div>
              <div className="d">{support.citedNotNamedBasis ?? `No answer cites ${client.name}’s site`}</div>
            </Link>
          </div>
          {support.sources.length > 0 ? (
            <>
              <div className="mt16 small strong mb8">
                Where cited sources come from ({formatCount(support.sourceTotal)} citations)
              </div>
              <div
                className="stackbar"
                role="img"
                aria-label={support.sources.map((s) => `${s.label} ${s.text}`).join(', ')}
              >
                {support.sources.map((source) =>
                  source.share > 0 ? (
                    <i
                      key={source.type}
                      style={{
                        width: `${(source.share * 100).toFixed(2)}%`,
                        background: SOURCE_COLOURS[SOURCE_TYPES.indexOf(source.type)] ?? 'var(--r4)',
                      }}
                    />
                  ) : null,
                )}
              </div>
              <div className="legend mt8">
                {support.sources.map((source) => (
                  <span key={source.type}>
                    <i
                      style={{ background: SOURCE_COLOURS[SOURCE_TYPES.indexOf(source.type)] ?? 'var(--r4)' }}
                    />
                    {SOURCE_LABELS[source.type]} {source.text}
                  </span>
                ))}
              </div>
            </>
          ) : null}
        </div>
      </div>

      <div className="mt16">
        <Notice
          tone={nonBranded.length < MIN_PROMPTS_FOR_PRECISION ? 'warn' : 'info'}
          icon={nonBranded.length < MIN_PROMPTS_FOR_PRECISION ? 'warn' : 'info'}
          action={
            <Link href={`${base}/prompts`} className="btn sm">
              Prompts
            </Link>
          }
        >
          {allBranded ? (
            <>
              <b>No non-branded prompts.</b> {ALL_BRANDED_WORDS}
            </>
          ) : (
            <>
              <b>Sensitivity: about {mdc ?? 'not checked'}.</b> With {nonBranded.length} non-branded{' '}
              {nonBranded.length === 1 ? 'prompt' : 'prompts'}, a metric near 35% must move about that much in
              a week to count as a real change.{' '}
              {nonBranded.length < MIN_PROMPTS_FOR_PRECISION
                ? `Add ${MIN_PROMPTS_FOR_PRECISION - nonBranded.length} to reach ${mdcWords(MIN_PROMPTS_FOR_PRECISION) ?? ''}.`
                : ''}
            </>
          )}
        </Notice>
      </div>
      {sliced ? (
        <p className="small muted mt12">
          The brand table, the branded panel and the source mix cover every non-branded prompt{onEngine}; the
          tiles, trend and splits follow the prompt filter.
        </p>
      ) : null}
      <p className="small muted mt8">
        Engines: {ENGINES.map((engine) => ENGINE_LABELS[engine]).join(', ')}. Weeks run Monday to Sunday and
        dates are in UTC; times are shown in your time zone.
      </p>
    </div>
  );
}
