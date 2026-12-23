import {
  ENGINE_LABELS,
  RIVAL_LABELS,
  RIVAL_LABEL_NAMES,
  cellsLabelled,
  countedCells,
  formatCount,
  formatMetric,
  mergedBasis,
  rivalSummary,
} from '@cq/core';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { formatDate } from '../../../../../../../../lib/format';
import { createClient } from '../../../../../../../../lib/supabase/server';
import {
  answersWords,
  cellsInScope,
  cellsWords,
  changeMarks,
  changesOf,
  engineColumns,
  enginesShown,
  gapPoints,
  intentsIn,
  nothingCounted,
  recordWords,
  rivalCellLines,
  rivalLabelWords,
  sourcesWords,
  voiceWords,
} from '../../../../../../../../lib/tracking/competitors';
import {
  DEFAULT_TREND_WEEKS,
  INTENT_LABELS,
  addWeeks,
  answersHref,
  competitorsHref,
  parseCompetitorFilters,
} from '../../../../../../../../lib/tracking/filters';
import {
  fetchCells,
  fetchMetricWeeks,
  fetchProjectBrands,
  fetchRivalChanges,
  fetchRivalSites,
  fetchRows,
} from '../../../../../../../../lib/tracking/reads';
import { requireWorkspace } from '../../../../../../../../lib/workspaces/access';
import { fetchPromptVersions, requireProject } from '../../../../../../../../lib/workspaces/projects';
import { Icon } from '../../../../../../shell/icons';
import { Empty, Notice, PageHead } from '../../../../../../shell/parts';
import { TrendChart } from '../../trend-chart';
import { CompetitorFilterBar } from '../competitor-filters';

export const metadata: Metadata = { title: 'Rival' };

interface GapBar {
  readonly name: string;
  readonly count: number;
  readonly note?: string;
}

function GapBars({ bars }: { bars: readonly GapBar[] }) {
  const most = Math.max(1, ...bars.map((bar) => bar.count));
  return (
    <div className="bars gapbars">
      {bars.map((bar) => (
        <div key={bar.name}>
          <div className="bar">
            <span className="nm">{bar.name}</span>
            <span className="track">
              <span className="fill" style={{ width: `${((bar.count / most) * 100).toFixed(1)}%` }} />
            </span>
            <span className="val">{formatCount(bar.count)}</span>
          </div>
          {bar.note ? <div className="small muted bar-note mt8">{bar.note}</div> : null}
        </div>
      ))}
    </div>
  );
}

/**
 * One rival against the client (F4-05; the prototype's rival drawer as a page of its own): the gaps by
 * engine and intent, the head-to-head record, the sources behind its wins, its gap rate by week with
 * the day it joined the list, and the cells themselves, each opening its three answers.
 */
export default async function RivalPage(
  props: PageProps<'/w/[workspaceId]/projects/[projectId]/competitors/[brandId]'>,
) {
  const { workspaceId, projectId, brandId } = await props.params;
  const asked = parseCompetitorFilters(await props.searchParams);
  const { workspace } = await requireWorkspace(
    workspaceId,
    `/w/${workspaceId}/projects/${projectId}/competitors/${brandId}`,
  );
  const project = await requireProject(workspace.id, projectId);
  const base = `/w/${workspace.id}/projects/${project.id}`;
  const supabase = await createClient();
  const [brands, versions] = await Promise.all([
    fetchProjectBrands(supabase, project.id),
    fetchPromptVersions(supabase, project.id),
  ]);
  const client = brands.find((brand) => brand.role === 'client');
  const rival = brands.find((brand) => brand.role === 'rival' && brand.id === brandId);
  if (!client || !rival) notFound();

  const weeks = await fetchMetricWeeks(supabase, project.id, client.id);
  const latest = weeks[0];
  const week = asked.week && weeks.includes(asked.week) ? asked.week : (latest ?? null);
  const filters = { ...asked, week: week === latest ? null : week, label: null };
  const back = (
    <Link href={competitorsHref(base, filters)} className="btn">
      <Icon name="arrowl" size={16} />
      Competitors
    </Link>
  );
  if (week === null)
    return (
      <div className="wrap">
        <PageHead eyebrow="Rival" title={rival.name} actions={back} />
        <div className="card">
          <Empty title="No data yet">Its gaps appear after the first check.</Empty>
        </div>
      </div>
    );

  // The weeks its trend covers: up to 12, from the first with numbers.
  const first = weeks.filter((each) => each <= week && each > addWeeks(week, -DEFAULT_TREND_WEEKS)).at(-1);
  const trendWeeks: string[] = [];
  for (let each = first ?? week; each <= week; each = addWeeks(each, 1)) trendWeeks.push(each);
  const [cells, sites, voices, gapRows, changes] = await Promise.all([
    fetchCells(supabase, project.id, week),
    fetchRivalSites(supabase, [rival.id]),
    fetchRows(supabase, project.id, {
      weeks: [week],
      metrics: ['share_of_voice'],
      engine: filters.engine,
      intent: null,
      language: null,
      branded: false,
    }),
    fetchRows(supabase, project.id, {
      weeks: trendWeeks,
      metrics: ['gap_rate'],
      engine: filters.engine,
      brand: rival.id,
    }),
    fetchRivalChanges(supabase, project.id),
  ]);

  const counted = countedCells(cellsInScope(cells, filters));
  const pending = counted.length > 0 && !gapRows.some((row) => row.week === week);
  const summary = rivalSummary(counted, rival.id, client.id);
  const record = recordWords(summary.record, rival.name, client.name);
  const sources = sourcesWords(summary, true);
  const columns = engineColumns(counted, enginesShown(filters));
  const intents = intentsIn(cells);
  const versus = filters.versus ?? 'they_win_you_absent';
  const promptById = new Map(versions.map((version) => [version.id, version]));
  const lines = rivalCellLines(
    cellsLabelled(counted, rival.id, client.id, versus),
    rival.id,
    client.id,
    (id) => promptById.get(id),
  );
  const points = gapPoints(gapRows, trendWeeks);
  const marks = changeMarks(changesOf(changes, rival.name), trendWeeks);
  const onEngine = filters.engine ? ` on ${ENGINE_LABELS[filters.engine]}` : '';
  // Share of voice and the weekly gap rate are stored for all intents together (S11-19).
  const scopeWords = `${onEngine}${filters.intent ? ', all intents' : ''}`;
  const voice = (id: string) => voiceWords(voices.find((row) => row.brand_id === id));

  const head = (
    <PageHead
      eyebrow="Rival"
      title={rival.name}
      sub={
        pending ? (
          (sites.get(rival.id) ?? ['No website yet']).join(', ')
        ) : (
          <>
            {(sites.get(rival.id) ?? ['No website yet']).join(', ')} · share of voice {voice(rival.id)}{' '}
            against {client.name}’s {voice(client.id)}
            {scopeWords}
          </>
        )
      }
      actions={back}
    />
  );
  const filterBar = (
    <CompetitorFilterBar base={base} rival={rival.id} filters={filters} weeks={weeks} intents={intents} />
  );
  // No zeros where nothing was counted (SP-35): the week was computed before this rival was tracked,
  // or no prompt here leaves the client's name out.
  const nothing = nothingCounted(cells, filters);
  if (pending || nothing)
    return (
      <div className="wrap">
        {head}
        {filterBar}
        {pending ? (
          <Notice tone="info" icon="refresh">
            <b>{rival.name} was just added as a rival.</b> Its numbers follow in a few minutes, from the
            answers already stored.
          </Notice>
        ) : (
          <Notice tone="info" icon="info">
            {nothing}
          </Notice>
        )}
      </div>
    );

  return (
    <div className="wrap">
      {head}
      {filterBar}
      <div className="statgrid mb12">
        <div className="stat">
          <div className="k">They win, you’re absent</div>
          <div className="v">{formatCount(summary.gaps.length)}</div>
          <div className="d">
            cells across {formatCount(summary.gap_prompts)} {summary.gap_prompts === 1 ? 'prompt' : 'prompts'}{' '}
            · {formatMetric('gap_rate', summary.gap_rate, 0)} of cells
          </div>
        </div>
        <div className="stat">
          <div className="k">Head-to-head</div>
          <div className="v">
            {record ? `${formatCount(summary.record.rival_higher)} of ${formatCount(record.both)}` : '—'}
          </div>
          <div className="d">
            {record
              ? `cells where ${rival.name} ranks higher, both named in 2+ runs. ${client.name} ranks higher in ${formatCount(summary.record.client_higher)}${summary.record.level > 0 ? `, level in ${formatCount(summary.record.level)}` : ''}.`
              : `Not enough overlap: the two are never both named in 2+ runs of a cell`}
          </div>
        </div>
      </div>
      <p className="small muted mb16">
        <Icon name="info" size={14} /> {week === latest ? 'Latest check' : `Week of ${formatDate(week)}`}:{' '}
        {cellsWords(counted, filters)}. {answersWords(mergedBasis(counted.map((cell) => cell.basis)))}
      </p>

      <div className="grid g2">
        <div className="card">
          <div className="card-h">
            <div className="t">
              <h3>Gaps by engine</h3>
              <p>Cells they win where you’re absent, with each engine’s model label and answers.</p>
            </div>
          </div>
          <GapBars
            bars={columns.map((column) => ({
              name: ENGINE_LABELS[column.engine],
              count: summary.gaps_by_engine[column.engine],
              note: [column.models, column.answers].filter(Boolean).join(' · '),
            }))}
          />
        </div>
        <div className="card">
          <div className="card-h">
            <div className="t">
              <h3>Gaps by intent</h3>
              <p>The same cells{onEngine}, by what the buyer is asking.</p>
            </div>
          </div>
          <GapBars
            bars={intents
              .filter((intent) => filters.intent === null || intent === filters.intent)
              .map((intent) => ({
                name: INTENT_LABELS[intent],
                count: summary.gaps_by_intent[intent] ?? 0,
              }))}
          />
          <div className="strong small mt16 mb8">Source types behind their wins</div>
          <p>{sources.text}</p>
          {sources.basis ? <p className="small muted mt8">{sources.basis}</p> : null}
        </div>
      </div>

      {points.filter((point) => point.value !== null).length > 1 ? (
        <div className="card mt16">
          <div className="card-h">
            <div className="t">
              <h3>Gap rate by week</h3>
              <p>
                Cells they win where you’re absent, of every cell of the week’s non-branded prompts
                {scopeWords}. Every week is recomputed from the stored answers when the rival list or an alias
                changes.
              </p>
            </div>
          </div>
          <TrendChart
            points={points}
            unit="percent"
            name="Gap rate"
            label={`Weekly gap rate of ${rival.name}${onEngine}`}
            markers={marks.flatMap(({ letter, week: at }) => (letter ? [{ letter, week: at }] : []))}
            rangeName="Cells"
          />
          {marks.length > 0 ? (
            <div className="events dated mt12">
              {marks.map((mark) => (
                <div key={`${mark.on}${mark.text}`} style={{ display: 'contents' }}>
                  <span className="pill p-line">{mark.letter ?? '·'}</span>
                  <b>{formatDate(mark.on)}</b>
                  <span className="muted">{mark.text}</span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : marks.length > 0 ? (
        <p className="small muted mt16">
          {marks.map((mark) => `${formatDate(mark.on)}: ${mark.text}.`).join(' ')} Every week is recomputed
          from the stored answers.
        </p>
      ) : null}

      <div className="card mt16">
        <div className="card-h">
          <div className="t">
            <h3>{versus === 'they_win_you_absent' ? 'Gap prompts' : RIVAL_LABEL_NAMES[versus]}</h3>
            <p>
              {rivalLabelWords(versus, summary, rival.name, client.name)} Each row opens the cell’s three
              answers.
            </p>
          </div>
        </div>
        <div className="seg mb12" role="group" aria-label="How the two compare in each cell">
          {RIVAL_LABELS.filter((label) => summary.labels[label] > 0 || label === versus).map((label) => (
            <Link
              key={label}
              href={competitorsHref(
                base,
                { ...filters, versus: label === 'they_win_you_absent' ? null : label },
                rival.id,
              )}
              aria-current={label === versus ? 'true' : undefined}
              scroll={false}
            >
              {RIVAL_LABEL_NAMES[label]} · {formatCount(summary.labels[label])}
            </Link>
          ))}
        </div>
        {lines.length > 0 ? (
          <div className="tblwrap">
            <table className="tbl rivals-tbl cells-tbl">
              <thead>
                <tr>
                  <th>Prompt</th>
                  <th>Engine</th>
                  <th>{rival.name}</th>
                  <th>{client.name}</th>
                  <th>Sources cited most</th>
                  <th>
                    <span className="sr">Open</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {lines.map((line) => (
                  <tr key={`${line.checkId}${line.engine}`} className="click">
                    <td>
                      <Link
                        href={answersHref(base, { check: line.checkId, engine: line.engine })}
                        className="rowlink"
                      >
                        <span
                          className={line.language === 'hi' ? 'dev' : undefined}
                          lang={line.language === 'hi' ? 'hi' : undefined}
                        >
                          {line.text}
                        </span>
                      </Link>
                    </td>
                    <td>{ENGINE_LABELS[line.engine]}</td>
                    <td>
                      {line.rival}
                      {line.winner ? (
                        <>
                          <br />
                          <span className="small muted">{line.winner}</span>
                        </>
                      ) : null}
                    </td>
                    <td>{line.client}</td>
                    <td className="small">{line.sources}</td>
                    <td>
                      <Icon name="right" size={16} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">
            {versus === 'they_win_you_absent' ? 'No gaps.' : 'No cell here has this label.'}
          </p>
        )}
      </div>
    </div>
  );
}
