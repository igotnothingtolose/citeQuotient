import {
  ENGINE_LABELS,
  NEW_RIVAL_PREVIOUS_WEEKS,
  WINNER_RULE,
  clientSummary,
  countedCells,
  mergedBasis,
  nextCheckAt,
  rivalSummary,
  weeklySlotOf,
  type ClientLabel,
} from '@cq/core';
import type { Metadata } from 'next';
import Link from 'next/link';
import { formatDate } from '../../../../../../../lib/format';
import { createClient } from '../../../../../../../lib/supabase/server';
import {
  basisNotes,
  cellsInScope,
  cellsWords,
  changeMarks,
  engineColumns,
  enginesShown,
  intentsIn,
  labelTiles,
  matrixRows,
  nothingCounted,
  rivalLines,
  type LabelTile,
  type MatrixCell,
  type RivalLine,
} from '../../../../../../../lib/tracking/competitors';
import {
  answersHref,
  competitorsHref,
  parseAskedName,
  parseCompetitorFilters,
} from '../../../../../../../lib/tracking/filters';
import { queueView } from '../../../../../../../lib/tracking/new-brands';
import {
  fetchCells,
  fetchMetricWeeks,
  fetchRivalChanges,
  fetchRivalSites,
  fetchRows,
  fetchUpdating,
} from '../../../../../../../lib/tracking/reads';
import { requireWorkspace } from '../../../../../../../lib/workspaces/access';
import { clientOf, fetchTrackedBrands } from '../../../../../../../lib/workspaces/aliases';
import {
  fetchPromptVersions,
  promptHistories,
  requireProject,
} from '../../../../../../../lib/workspaces/projects';
import { fetchIgnoredNames } from '../../../../../../../lib/workspaces/queue';
import {
  fetchOwnDomains,
  rivalsFull,
  takenSites,
  topRivals,
} from '../../../../../../../lib/workspaces/rivals';
import { wantsDevanagari } from '../../../../../../../lib/workspaces/wizard';
import { Icon } from '../../../../../shell/icons';
import { LocalTime } from '../../../../../shell/local-time';
import { Empty, Notice, PageHead } from '../../../../../shell/parts';
import { RefreshEvery } from '../../../../../shell/refresh-every';
import { CompetitorFilterBar } from './competitor-filters';
import { NewBrandsCard } from './new-brands-card';

export const metadata: Metadata = { title: 'Competitors' };

const LEGEND: readonly (readonly [ClientLabel, string])[] = [
  ['strong', 'Strong'],
  ['weak', 'Weak'],
  ['missing', 'Missing'],
  ['open', 'Open'],
];

function Tile({ tile, href, selected }: { tile: LabelTile; href: string; selected: boolean }) {
  return (
    <Link href={href} className="tile" aria-current={selected ? 'true' : undefined} scroll={false}>
      <span className="tl">
        {tile.name}
        <i className={`mxc sw ${tile.label}`} aria-hidden="true" />
      </span>
      <span className={tile.share ? 'tv' : 'tv state'}>{tile.share ? tile.count : 'Not checked'}</span>
      <span className="tr">{tile.about}</span>
      {tile.share ? (
        <span className="tr">
          {tile.share} · {selected ? 'filtering the matrix' : 'click to filter'}
        </span>
      ) : null}
    </Link>
  );
}

function Cell({ cell, branded, href }: { cell: MatrixCell; branded: boolean; href: string | null }) {
  const className = [
    'mxc',
    cell.state ? 'state' : cell.label,
    branded ? 'uncounted' : null,
    cell.dim ? 'dim' : null,
  ]
    .filter(Boolean)
    .join(' ');
  const inner = (
    <>
      {cell.label && !branded ? <span className="sr">{cell.label}: </span> : null}
      {cell.text}
      {cell.detail ? <small>{cell.detail}</small> : null}
    </>
  );
  return href ? (
    <Link href={href} className={className} title={cell.title}>
      {inner}
    </Link>
  ) : (
    <span className={className} title={cell.title}>
      {inner}
    </span>
  );
}

function RivalRow({ line, href }: { line: RivalLine; href: string }) {
  return (
    <tr className="click">
      <td>
        <Link href={href} className="rowlink">
          <b>{line.name}</b>
        </Link>
        <br />
        <span className="small muted">
          {line.sites.length > 0 ? line.sites.join(', ') : 'No website yet, so its citations read as others’'}
        </span>
      </td>
      {line.pending ? (
        <td colSpan={3} className="small muted">
          Just added: its gaps and head-to-head follow in a few minutes, from the answers already stored.
        </td>
      ) : (
        <>
          <td>
            <b>
              {line.gaps} {line.gaps === 1 ? 'cell' : 'cells'}
            </b>{' '}
            across {line.prompts} {line.prompts === 1 ? 'prompt' : 'prompts'}
            <br />
            <span className="small muted">Gap rate {line.gapRate}</span>
          </td>
          <td>
            {line.record ? (
              <>
                {line.record.lead} <b>{line.record.count}</b> of {line.record.both}
                {line.record.rest ? (
                  <>
                    <br />
                    <span className="small muted">{line.record.rest}</span>
                  </>
                ) : null}
              </>
            ) : (
              <span className="muted">Not enough overlap</span>
            )}
          </td>
          <td className="small">
            {line.sources.text}
            {line.sources.basis ? (
              <>
                <br />
                <span className="muted">{line.sources.basis}</span>
              </>
            ) : null}
          </td>
        </>
      )}
      <td>
        <Icon name="right" size={18} />
      </td>
    </tr>
  );
}

/**
 * The Competitors page (step 11 section 4.2): the client's labels, each rival's gaps and head-to-head,
 * and who wins each question. Every number comes from the metric layer's stored cells (SP-34), so the
 * totals on the page and the ones the metrics job stored are the same functions' work, and every cell
 * opens its three answers (F4-13).
 */
export default async function CompetitorsPage(
  props: PageProps<'/w/[workspaceId]/projects/[projectId]/competitors'>,
) {
  const { workspaceId, projectId } = await props.params;
  const params = await props.searchParams;
  const asked = parseCompetitorFilters(params);
  const { workspace } = await requireWorkspace(
    workspaceId,
    `/w/${workspaceId}/projects/${projectId}/competitors`,
  );
  const project = await requireProject(workspace.id, projectId);
  const base = `/w/${workspace.id}/projects/${project.id}`;
  const supabase = await createClient();
  const [brands, versions] = await Promise.all([
    fetchTrackedBrands(supabase, workspace.id, project.id),
    fetchPromptVersions(supabase, project.id),
  ]);
  const client = clientOf(brands);
  const weeks = client ? await fetchMetricWeeks(supabase, project.id, client.id) : [];
  const latest = weeks[0];
  if (!client || !latest) {
    const next = nextCheckAt('weekly', weeklySlotOf(project.id), new Date());
    return (
      <div className="wrap">
        <PageHead title="Competitors" />
        <div className="card">
          <Empty title={client ? 'No data yet' : 'No client brand yet'}>
            {client ? (
              <>
                Competitor gaps appear after the first check, at <LocalTime iso={next.toISOString()} />.
              </>
            ) : (
              'Gaps compare rivals with the client brand, so they start once the project has one.'
            )}
          </Empty>
        </div>
      </div>
    );
  }

  const week = asked.week && weeks.includes(asked.week) ? asked.week : latest;
  // The latest week stays out of the address, so a link to the page keeps showing the latest.
  const filters = { ...asked, week: week === latest ? null : week, versus: null };
  const rivals = topRivals(brands);
  // The week and those its names were compared with (F7-03 asks for the same four).
  const queueWeeks = weeks.filter((earlier) => earlier <= week).slice(0, 1 + NEW_RIVAL_PREVIOUS_WEEKS);
  const [cells, gapRows, sites, changes, nameRows, ignored, domains, updating] = await Promise.all([
    fetchCells(supabase, project.id, week),
    fetchRows(supabase, project.id, { weeks: [week], metrics: ['gap_rate'], engine: null }),
    fetchRivalSites(
      supabase,
      rivals.map((rival) => rival.id),
    ),
    fetchRivalChanges(supabase, project.id),
    fetchRows(supabase, project.id, { weeks: queueWeeks, metrics: ['new_brands'], engine: null }),
    fetchIgnoredNames(supabase, project.id),
    fetchOwnDomains(supabase, project.id),
    fetchUpdating(supabase, project.id),
  ]);

  const counted = countedCells(cellsInScope(cells, filters));
  const nothing = nothingCounted(cells, filters);
  const summary = clientSummary(counted, client.id);
  const basis = mergedBasis(counted.map((cell) => cell.basis));
  const computed = new Set(gapRows.map((row) => row.brand_id));
  const lines = rivalLines(
    rivals.map((rival) => ({
      ...rival,
      sites: sites.get(rival.id) ?? [],
      summary: rivalSummary(counted, rival.id, client.id),
      pending: counted.length > 0 && !computed.has(rival.id),
    })),
    client.name,
  );
  const engines = enginesShown(filters);
  const columns = engineColumns(counted, engines);
  const rows = matrixRows({
    cells,
    prompts: promptHistories(versions),
    client,
    filters,
    latest: week === latest,
  });
  const marks = changeMarks(changes);
  const queue = queueView({ rows: nameRows, week, brands, ignored, asked: parseAskedName(params) });

  return (
    <div className="wrap">
      <PageHead
        title="Competitors"
        sub={
          <>
            {week === latest ? 'Latest check' : `Week of ${formatDate(week)}`}
            {nothing ? '' : ` · ${cellsWords(counted, filters)}`}. Branded prompts appear in the matrix,
            marked, but are not counted.
          </>
        }
        actions={
          <Link href={`${base}/setup#rivals`} className="btn">
            <Icon name="sliders" size={16} />
            Edit rivals
          </Link>
        }
      />
      <CompetitorFilterBar base={base} filters={filters} weeks={weeks} intents={intentsIn(cells)} />
      {updating ? (
        <div className="mb16">
          <Notice tone="info" icon="refresh">
            Numbers are being updated from the stored answers. This page shows them as they arrive.
          </Notice>
          <RefreshEvery seconds={20} times={30} />
        </div>
      ) : null}
      {nothing ? (
        <Notice tone="info" icon="info">
          {nothing}
        </Notice>
      ) : (
        <>
          <div className="grid g4">
            {labelTiles(summary, client.name).map((tile) => (
              <Tile
                key={tile.label}
                tile={tile}
                selected={filters.label === tile.label}
                href={competitorsHref(base, {
                  ...filters,
                  label: filters.label === tile.label ? null : tile.label,
                })}
              />
            ))}
          </div>
          <p className="small muted mt12 mb16">
            <Icon name="info" size={14} /> {basisNotes(summary, basis, client.name).join(' ')}
          </p>

          <div className="card">
            <div className="card-h">
              <div className="t">
                <h3>Where each rival wins and you’re absent</h3>
                <p>Head-to-head counts cells where both brands are named in at least 2 of 3 runs.</p>
              </div>
            </div>
            {lines.length > 0 ? (
              <div className="tblwrap">
                <table className="tbl rivals-tbl">
                  <thead>
                    <tr>
                      <th>Rival</th>
                      <th>They win, you’re absent</th>
                      <th>Head-to-head</th>
                      <th>Source types behind their wins</th>
                      <th>
                        <span className="sr">Open</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((line) => (
                      <RivalRow key={line.id} line={line} href={competitorsHref(base, filters, line.id)} />
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty
                title="No rivals yet"
                actions={
                  <Link href={`${base}/setup#rivals`} className="btn">
                    Add a rival
                  </Link>
                }
              >
                The matrix below names every brand that wins a question, tracked or not. Each brand you track
                gets its gaps, its head-to-head and the sources behind its wins here.
              </Empty>
            )}
            {marks.length > 0 ? (
              <p className="small muted mt12">
                Rival list changes:{' '}
                {marks
                  .slice(0, 5)
                  .map((mark) => `${formatDate(mark.on)}, ${mark.text}`)
                  .join('; ')}
                . Every week is recomputed from the stored answers with today’s list.
              </p>
            ) : null}
          </div>
        </>
      )}

      <div className="card mt16">
        <div className="card-h">
          <div className="t">
            <h3>Who wins each question</h3>
            <p>Prompts down the side, engines across the top. Every cell opens its three answers.</p>
          </div>
        </div>
        <div className="legend mb12">
          {LEGEND.map(([label, name]) => (
            <span key={label}>
              <i className={`mxc ${label}`} />
              {name}
            </span>
          ))}
          {filters.label ? (
            <Link href={competitorsHref(base, { ...filters, label: null })} scroll={false}>
              Show all cells
            </Link>
          ) : null}
        </div>
        {rows.length > 0 ? (
          <div className="scroll">
            <table className="tbl mx">
              <thead>
                <tr>
                  <th>Prompt</th>
                  {columns.map((column) => (
                    <th key={column.engine}>
                      {ENGINE_LABELS[column.engine]}
                      {column.models ? <small>{column.models}</small> : null}
                      <small>{column.answers}</small>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.promptId}>
                    <td>
                      <span
                        className={row.language === 'hi' ? 'dev' : undefined}
                        lang={row.language === 'hi' ? 'hi' : undefined}
                      >
                        {row.text}
                      </span>
                      {row.branded ? (
                        <>
                          {' '}
                          <span className="tag info">Branded · not counted</span>
                        </>
                      ) : null}
                      {row.note ? (
                        <>
                          {' '}
                          <span className="tag">{row.note}</span>
                        </>
                      ) : null}
                    </td>
                    {row.cells.map((cell) => (
                      <td key={cell.engine}>
                        <Cell
                          cell={cell}
                          branded={row.branded}
                          href={
                            cell.checkId
                              ? answersHref(base, { check: cell.checkId, engine: cell.engine })
                              : null
                          }
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">
            {filters.label ? 'No question has a cell with this label.' : 'No prompt here in this week.'}
          </p>
        )}
        <p className="small muted mt12">
          {WINNER_RULE} A brand named in 1 of 3 runs is “sometimes”, not a win.
        </p>
      </div>

      <NewBrandsCard
        workspaceId={workspace.id}
        projectId={project.id}
        setupHref={`${base}/setup`}
        view={queue}
        taken={takenSites(domains, [...sites.values()].flat())}
        devanagari={wantsDevanagari(project.market, [project.language])}
        full={rivalsFull(brands)}
      />
    </div>
  );
}
