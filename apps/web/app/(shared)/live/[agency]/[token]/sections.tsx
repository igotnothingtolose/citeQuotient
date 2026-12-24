import {
  CLIENT_LABEL_NAMES,
  ENGINES,
  ENGINE_LABELS,
  FIX_STATUS_LABELS,
  formatCount,
  type ClientLabel,
  type TileView,
} from '@cq/core';
import type { ReactNode } from 'react';
import type { LiveView } from '../../../../../lib/reports/live-view';
import { Pill, RunDots, SentimentBar, WinnerCell } from '../../../../(app)/shell/tracking-parts';
import { TrendChart } from '../../../../(app)/w/[workspaceId]/projects/[projectId]/trend-chart';

/*
 * The live view's sections (step 13 section 4.7; F6-12), as the prototype draws them, for somebody who
 * has no account and has never seen the app: every number with its range and what it rests on (DR-02),
 * every change in words, and nothing that opens anything (S13-12).
 */

type Shown<K extends keyof LiveView> = NonNullable<LiveView[K]>;

function Section({ title, sub, children }: { title: string; sub?: ReactNode; children: ReactNode }) {
  return (
    <section className="card">
      <div className="card-h">
        <div className="t">
          <h2>{title}</h2>
          {sub ? <p>{sub}</p> : null}
        </div>
      </div>
      {children}
    </section>
  );
}

/** A question in the letters it is written in. */
const Question = ({ text, language }: { text: string; language: string }) =>
  language === 'hi' ? (
    <span className="dev" lang="hi">
      {text}
    </span>
  ) : (
    <>{text}</>
  );

function Tile({ tile }: { tile: TileView }) {
  return (
    <div className="tile">
      <span className="tl">{tile.label}</span>
      <span className={tile.hasValue ? 'tv' : 'tv state'}>{tile.value}</span>
      {tile.range ? <span className="tr">Runs: {tile.range}</span> : null}
      {tile.basis ? <span className="tr">{tile.basis}</span> : null}
      {tile.hasValue ? (
        <span className="tc">
          {tile.change ? (
            <>
              <span>{tile.change} on last week</span>
              <Pill pill={tile.pill} />
            </>
          ) : (
            <span className="muted">Nothing last week to compare with</span>
          )}
        </span>
      ) : null}
    </div>
  );
}

export function Tiles({ tiles }: { tiles: Shown<'tiles'> }) {
  return (
    <div>
      <div className="grid g4">
        {tiles.map((tile) => (
          <Tile key={tile.metric} tile={tile} />
        ))}
      </div>
      <p className="small muted mt12">
        Every number is the average of 3 runs on each engine, with the lowest and the highest run under it.
        “Within normal swing” means the move is the size AI answers vary by from week to week.
        {tiles.some((tile) => tile.verdict === 'baseline')
          ? ' “Baseline” means no verdict yet: how much this number swings from week to week is still being measured.'
          : null}
      </p>
    </div>
  );
}

export function Trend({ trend, client }: { trend: Shown<'trend'>; client: string }) {
  const { points, band, markers, gaps } = trend;
  return (
    <Section
      title="Share of voice, week by week"
      sub={`${band}${markers.length > 0 ? ' Letters mark events.' : ''}`}
    >
      <TrendChart
        points={points}
        unit="percent"
        name="Share of voice"
        label={`Weekly share of voice for ${client}`}
        markers={markers}
      />
      {gaps ? <p className="small muted mt12">{gaps}</p> : null}
      {markers.length > 0 ? (
        <div className="events mt12">
          {markers.map((marker) => (
            <div key={`${marker.letter}${marker.week}`} style={{ display: 'contents' }}>
              <span className="pill p-line">{marker.letter}</span>
              <b>{marker.day}</b>
              <span className="muted">{marker.text}</span>
            </div>
          ))}
        </div>
      ) : null}
    </Section>
  );
}

export function Questions({ questions, client }: { questions: Shown<'questions'>; client: string }) {
  return (
    <Section title="Your questions this week" sub={`How many of 3 runs named ${client} on each engine.`}>
      {questions.length === 0 ? (
        <p className="muted">No questions are tracked right now.</p>
      ) : (
        <div className="scroll">
          <table className="tbl">
            <thead>
              <tr>
                <th>Question</th>
                {ENGINES.map((engine) => (
                  <th key={engine}>{ENGINE_LABELS[engine]}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {questions.map((question) => (
                <tr key={question.id}>
                  <td>
                    <Question {...question} />
                  </td>
                  {question.cells ? (
                    question.cells.map((cell) => (
                      <td key={cell.engine} className="small" style={{ whiteSpace: 'nowrap' }}>
                        {cell.named === null || cell.runs === null ? (
                          <span className="muted">{cell.text}</span>
                        ) : (
                          <>
                            <RunDots named={cell.named} of={cell.runs} /> {cell.text}
                          </>
                        )}
                      </td>
                    ))
                  ) : (
                    <td colSpan={ENGINES.length} className="small muted">
                      Not asked yet this week
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

export function Perception({ lines }: { lines: Shown<'perception'> }) {
  return (
    <Section
      title="How AI describes each brand"
      sub="Shares of each brand’s own mentions this week. Phrases are quoted word for word."
    >
      {lines.length === 0 ? (
        <p className="muted">No tracked brand is named in this week’s answers.</p>
      ) : (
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
                  <td className="r num">{line.shareOfVoice}</td>
                  <td>
                    <SentimentBar line={line} />
                  </td>
                  <td className="r num">{line.sentiment?.positive ?? '—'}</td>
                  <td className="r num">{line.sentiment?.neutral ?? '—'}</td>
                  <td className="r num">{line.sentiment?.negative ?? '—'}</td>
                  <td>
                    {line.phrases.length > 0 ? (
                      line.phrases.slice(0, 2).map((phrase) => (
                        <span key={phrase.text} className="tag b phrase">
                          “{phrase.text}” ({formatCount(phrase.count)})
                        </span>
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
      )}
    </Section>
  );
}

/** The matrix's colours in the client's own terms. */
const LEGEND: readonly (readonly [ClientLabel, (client: string) => string])[] = [
  ['strong', (client) => `${client} wins`],
  ['weak', (client) => `another brand wins, ${client} is named`],
  ['missing', (client) => `another brand wins, ${client} is not named`],
  ['open', () => 'nobody wins'],
];

export function Matrix({ rows, client }: { rows: Shown<'matrix'>; client: string }) {
  return (
    <Section
      title="Who wins each question"
      sub={`The winner is the brand named in at least 2 of 3 runs with the best average position. Under it: the runs naming ${client}.`}
    >
      {rows.length === 0 ? (
        <p className="muted">No question has been checked this week yet.</p>
      ) : (
        <>
          <div className="legend mb12">
            {LEGEND.map(([label, words]) => (
              <span key={label}>
                <i className={`mxc ${label}`} />
                {CLIENT_LABEL_NAMES[label]}: {words(client)}
              </span>
            ))}
          </div>
          <div className="scroll">
            <table className="tbl mx">
              <thead>
                <tr>
                  <th>Question</th>
                  {ENGINES.map((engine) => (
                    <th key={engine}>{ENGINE_LABELS[engine]}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.promptId}>
                    <td>
                      <Question {...row} />
                    </td>
                    {row.cells.map((cell) => (
                      <td key={cell.engine}>
                        <WinnerCell cell={cell} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Section>
  );
}

export function Fixes({ fixes }: { fixes: Shown<'fixes'> }) {
  return (
    <Section title="Work in progress">
      {fixes.length === 0 ? (
        <p className="muted">Nothing is on the list right now.</p>
      ) : (
        <table className="tbl">
          <thead className="sr">
            <tr>
              <th>Action</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {fixes.map((fix, index) => (
              <tr key={index}>
                <td>{fix.title}</td>
                <td className="r">
                  <span className={`pill ${fix.status === 'won' ? 'p-up' : 'p-line'}`}>
                    {FIX_STATUS_LABELS[fix.status]}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Section>
  );
}
