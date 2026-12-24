import { plural } from '@cq/audit';
import { CallToAction } from '@cq/audit/branding';
import { ReportTable, FigureCell } from '@cq/audit/view';
import { ENGINE_LABELS, formatCount } from '@cq/core';
import { LANG_ATTRIBUTES, LINK_REL } from '@cq/evidence';
import { Fragment, type ReactNode } from 'react';
import type { AskedQuestion, EngineLine, MonthlyReport, MovedQuestion } from '../report';
import { quote } from '../words';
import { AnswerLink, Comment, Desk, Events, Opening, Sheet, Verdict, type ReportViewProps } from './parts';
import { TrendView } from './trend';

/*
 * The monthly report as the client reads it (F6-03, F6-04, DR-01), on the demo report's four A4 pages:
 * summary and trend; metrics, engines, wins and losses; how AI describes each brand, the questions that
 * name the client and its cited pages; actions, before and after, the method. The web link, the app's
 * preview and the PDF are all this component on the frozen report, and no script runs in it.
 *
 * Paper has room for less than a screen: where a block could outgrow its page, the rows that print are
 * the first ones and a line says how many more the web report has.
 */

type PageProps = ReportViewProps<MonthlyReport>;

const MOVED_SHOWN = 6;
/** So many characters of comments beside the numbers take the place of one printed question below them. */
const COMMENT_PER_MOVED = 500;
const QUESTIONS_NAMED = 6;

const PAGES = [SummaryPage, NumbersPage, WordsPage, ActionsPage];

export function MonthlyReportView(props: PageProps) {
  const { report, branding } = props;
  return (
    <Desk branding={branding} printable>
      {PAGES.map((Page, index) => (
        <Sheet
          key={index}
          branding={branding}
          what={`Monthly AI visibility report · ${report.client}`}
          page={index + 1}
          of={PAGES.length}
        >
          <Page {...props} />
        </Sheet>
      ))}
    </Desk>
  );
}

/** "in November", "in November so far". */
const during = ({ periods, soFar }: MonthlyReport): string => `in ${periods.now}${soFar ? ' so far' : ''}`;

// Page 1 --------------------------------------------------------------------------------------------

function SummaryPage(props: PageProps) {
  const { trend, events } = props.report;
  return (
    <>
      <Opening {...props} />
      <h2>Weekly share of voice</h2>
      <p className="plead">
        {trend.band}
        {events.length > 0 ? ' Letters mark events.' : ''}
      </p>
      <TrendView trend={trend} events={events} />
      <h2>What changed</h2>
      {events.length > 0 ? (
        <Events events={events} />
      ) : (
        <p className="psoft">
          Nothing to note: no action was completed and no engine changed its model over these weeks.
        </p>
      )}
    </>
  );
}

// Page 2 --------------------------------------------------------------------------------------------

function NumbersPage({ report, branding, comments, answerHref }: PageProps) {
  const { metrics, periods, baseline, moves } = report;
  const commented = metrics.reduce((sum, { metric }) => sum + (comments?.[metric]?.length ?? 0), 0);
  const movedProps = { printed: MOVED_SHOWN - Math.floor(commented / COMMENT_PER_MOVED), answerHref };
  return (
    <>
      <h2 className="ptitle">The four metrics</h2>
      <p className="plead">
        {baseline
          ? `${periods.now}, on the questions that don’t name ${report.short}. It is the baseline: changes and verdicts start with the next report.`
          : `${periods.now} against ${periods.before}, on the questions that don’t name ${report.short}. A change is “real” only when it beats the normal swing.`}
      </p>
      <ReportTable label="The four metrics" kind="metrics">
        <thead>
          <tr>
            <th scope="col">Metric</th>
            <th scope="col" className="r">
              {periods.now}
            </th>
            <th scope="col" className="r">
              Range across runs
            </th>
            {baseline ? null : (
              <>
                <th scope="col" className="r">
                  {periods.before}
                </th>
                <th scope="col" className="r">
                  Change
                </th>
                <th scope="col">Verdict</th>
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {metrics.map((line) => (
            <Fragment key={line.metric}>
              <tr>
                <th scope="row">
                  {line.label}
                  {line.basis ? <small>{line.basis}</small> : null}
                </th>
                <td className="r">
                  <b>{line.now.text}</b>
                </td>
                <td className="r">{line.now.range ?? '–'}</td>
                {baseline ? null : (
                  <>
                    <td className="r">{line.before?.text ?? '–'}</td>
                    <td className="r">{line.change ?? '–'}</td>
                    <td>
                      <Verdict pill={line.pill} />
                    </td>
                  </>
                )}
              </tr>
              {comments?.[line.metric] ? (
                <tr className="pbeside">
                  <td colSpan={baseline ? 3 : 6}>
                    <Comment place={line.metric} comments={comments} branding={branding} />
                  </td>
                </tr>
              ) : null}
            </Fragment>
          ))}
        </tbody>
      </ReportTable>
      <p className="pnote">{report.basis}</p>

      <h2>Share of voice by engine</h2>
      <p className="plead">{report.engineNote}</p>
      <EngineBars report={report} />

      <h2>Wins and losses</h2>
      {moves === null ? (
        <p className="plead">
          There is nothing before this report to compare with. Wins and losses start with the next one.
        </p>
      ) : moves.compared === 0 ? (
        <p className="plead">
          No question had answers from the same engine in both periods, so nothing is counted.
        </p>
      ) : (
        <>
          <p className="plead">
            Win: from 0 runs to at least 2 of 3 on a question and engine. Loss: the reverse. The latest check{' '}
            {during(report)} against the latest one before it.
          </p>
          <div className="pmoves">
            <MovedList name="Won" count={moves.won} questions={moves.wins} {...movedProps} />
            <MovedList name="Lost" count={moves.lost} questions={moves.losses} {...movedProps} />
          </div>
        </>
      )}
    </>
  );
}

/** Two bars an engine, the period before over this one, on one scale. */
function EngineBars({ report: { engines, periods, baseline } }: { report: MonthlyReport }) {
  const values = engines.flatMap(({ now, before }) => [now.value ?? 0, before?.value ?? 0]);
  // The scale ends on a round 5%, so the longest bar does not read as "all of it".
  const full = Math.max(0.05, Math.ceil(Math.max(...values) / 0.05 - 1e-9) * 0.05);
  const width = (value: number | null | undefined): string => `${(((value ?? 0) / full) * 100).toFixed(1)}%`;
  return (
    <>
      {baseline ? null : (
        <p className="plegend" aria-hidden="true">
          <span className="then">{periods.before}</span>
          <span className="now">{periods.now}</span>
        </p>
      )}
      <div className="pengines" role="list">
        {engines.map((line) => (
          <div key={line.engine} role="listitem">
            <span>{ENGINE_LABELS[line.engine]}</span>
            <span className="tracks" aria-hidden="true">
              {line.before ? (
                <span className="track then">
                  <span className="fill" style={{ width: width(line.before.value) }} />
                </span>
              ) : null}
              <span className="track">
                <span className="fill" style={{ width: width(line.now.value) }} />
              </span>
            </span>
            <EngineValue line={line} periods={periods} />
          </div>
        ))}
      </div>
    </>
  );
}

function EngineValue({
  line: { now, before, pill },
  periods,
}: {
  line: EngineLine;
  periods: MonthlyReport['periods'];
}) {
  return (
    <span className="v">
      {before ? (
        <>
          <span className="sr">{periods.before} </span>
          {before.text}
          <span aria-hidden="true"> → </span>
          <span className="sr">, {periods.now} </span>
        </>
      ) : null}
      <b>{now.text}</b>
      <small>{[now.range, pill?.text.toLowerCase()].filter(Boolean).join(' · ')}</small>
    </span>
  );
}

function MovedList({
  name,
  count,
  questions,
  printed,
  answerHref,
}: {
  name: 'Won' | 'Lost';
  count: number;
  questions: readonly MovedQuestion[];
  printed: number;
  answerHref: PageProps['answerHref'];
}) {
  const folded = questions.length - MOVED_SHOWN;
  const unprinted = questions.length - printed;
  const list = (shown: readonly MovedQuestion[]) => (
    <ul>
      {shown.map((question) => (
        <li key={question.text} className={questions.indexOf(question) < printed ? undefined : 'pweb'}>
          <Question question={question} cut />
          <small>
            {question.engines.map(({ engine, answer }, index) => (
              <Fragment key={engine}>
                {index > 0 ? ' · ' : ''}
                <AnswerLink link={answer} answerHref={answerHref}>
                  {ENGINE_LABELS[engine]}
                </AnswerLink>
              </Fragment>
            ))}
          </small>
        </li>
      ))}
    </ul>
  );
  return (
    <div>
      <h3 className={name === 'Won' ? 'won' : 'lost'}>
        {name} · {count}
      </h3>
      {questions.length === 0 ? (
        <p className="psoft">None.</p>
      ) : (
        <>
          {list(questions.slice(0, MOVED_SHOWN))}
          {folded > 0 ? (
            <details className="pweb">
              <summary>{plural(folded, 'more question')}</summary>
              {list(questions.slice(MOVED_SHOWN))}
            </details>
          ) : null}
          {unprinted > 0 ? (
            <p className="pnote pprint">And {plural(unprinted, 'more question')}, on the web report.</p>
          ) : null}
        </>
      )}
    </div>
  );
}

/** A tracked question, read aloud in its own language; `cut` to two lines on paper. */
const Question = ({ question, cut = false }: { question: AskedQuestion; cut?: boolean }) => (
  <span className={cut ? 'pcut' : undefined} lang={LANG_ATTRIBUTES[question.language]}>
    {question.text}
  </span>
);

/** An action by its title, cut like a question. */
const Title = ({ children }: { children: ReactNode }) => <span className="pcut">{children}</span>;

// Page 3 --------------------------------------------------------------------------------------------

function WordsPage(props: PageProps) {
  const { report } = props;
  const { periods, short, branded, cited } = report;
  return (
    <>
      <h2 className="ptitle">How AI describes each brand</h2>
      <p className="plead">
        {periods.now}, on the questions that don’t name {short}. Phrases are quoted word for word.
      </p>
      <ReportTable label="How AI describes each brand" kind="brands">
        <thead>
          <tr>
            <th scope="col">Brand</th>
            <th scope="col" className="r">
              Share of voice
            </th>
            <th scope="col" className="r">
              Positive
            </th>
            <th scope="col">Phrases engines use most</th>
          </tr>
        </thead>
        <tbody>
          {report.brands.map((brand) => (
            <tr key={brand.name} className={brand.client ? 'me' : undefined}>
              <th scope="row">{brand.name}</th>
              <FigureCell figure={brand.share} />
              <FigureCell figure={brand.positive} />
              <td>
                {brand.phrases.length === 0
                  ? 'None quoted'
                  : brand.phrases.map((phrase) => (
                      <span key={phrase.text} className="pline">
                        {quote(phrase.text)} ({formatCount(phrase.count)})
                      </span>
                    ))}
              </td>
            </tr>
          ))}
        </tbody>
      </ReportTable>
      <p className="pnote">{report.brandNote}</p>

      <h2>Questions that name {short}</h2>
      {branded === null ? (
        <p className="plead">
          None are tracked, so what AI says when somebody asks about {short} by name is not checked.
        </p>
      ) : (
        <Branded {...props} branded={branded} />
      )}

      <h2>Cited pages</h2>
      <p className="plead">{citedWords(report)}</p>
      {cited.pages.length > 0 ? (
        <>
          <ReportTable label="Cited pages" kind="cited">
            <thead>
              <tr>
                <th scope="col">Page</th>
                <th scope="col" className="r">
                  Answers citing it
                </th>
                <th scope="col" className="r">
                  Engines
                </th>
                {report.baseline ? null : <th scope="col">Change on {periods.before}</th>}
              </tr>
            </thead>
            <tbody>
              {cited.pages.map((page) => (
                <tr key={page.url}>
                  <th scope="row">
                    <a href={page.url} target="_blank" rel={LINK_REL}>
                      {page.label}
                    </a>
                  </th>
                  <td className="r">{formatCount(page.answers)}</td>
                  <td className="r">{page.engines}</td>
                  {report.baseline ? null : (
                    <td>
                      {signed(page.change)}
                      {page.verdict ? (
                        <small>
                          {page.verdict === 'real_change' ? 'real change' : 'within normal swing'}
                        </small>
                      ) : null}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </ReportTable>
          {cited.more > 0 ? (
            <p className="pnote">
              And {plural(cited.more, 'more page', 'more pages')} of {short}’s.
            </p>
          ) : null}
        </>
      ) : null}
    </>
  );
}

const signed = (change: number | null): string =>
  change === null ? '–' : change === 0 ? '0' : `${change > 0 ? '+' : '−'}${formatCount(Math.abs(change))}`;

/** "Corvana’s own pages: 3.5% of all citations in November against 3.3% in October, within normal swing." */
function citedWords(report: MonthlyReport): string {
  const { now, before, pill } = report.cited.share;
  if (now.value === null)
    return `No answer ${during(report)} shows its sources, so there is nothing to count.`;
  return `${report.short}’s own pages: ${now.text} of all citations ${during(report)}${
    before === null
      ? ''
      : ` against ${before.text.toLowerCase()} in ${report.periods.before}${pill ? `, ${pill.text.toLowerCase()}` : ''}`
  }.`;
}

/** What engines say when a question names the client: its own panel, never in the headline (F2-04). */
function Branded({
  report,
  branded,
  answerHref,
}: PageProps & { branded: NonNullable<MonthlyReport['branded']> }) {
  const { questions, named, namedShare, positive, phrases, wrong } = branded;
  const more = questions.length - QUESTIONS_NAMED;
  return (
    <>
      <p className="plead">
        Tracked apart from the headline numbers: naming a brand all but guarantees a mention.
      </p>
      <div className="pframe">
        <p className="pnote pcut">
          {questions.slice(0, QUESTIONS_NAMED).map((question, index) => (
            <Fragment key={question.text}>
              {index > 0 ? ' · ' : ''}
              <span lang={LANG_ATTRIBUTES[question.language]}>{quote(question.text)}</span>
            </Fragment>
          ))}
          {more > 0 ? ` · and ${more} more` : ''}
        </p>
        <div className="pgrid">
          <Fact
            label="Named in"
            value={named.text}
            note={namedShare ? `answers (${namedShare})` : null}
            range={named.range}
          />
          <Fact
            label="Positive"
            value={positive.text}
            note={positive.value === null ? null : 'of mentions'}
            range={positive.range}
          />
          {wrong === null ? (
            <Fact
              label="Wrong facts"
              value="Not checked"
              note={`no facts about ${report.short} are confirmed yet`}
            />
          ) : wrong.length === 0 ? (
            <Fact label="Wrong facts" value="None" note="in answers to these questions" />
          ) : (
            wrong.map((fact) => (
              <Fact
                key={`${fact.engine} ${fact.claim}`}
                label={`Wrong ${fact.field.toLowerCase()} ${quote(fact.claim)}`}
                value={fact.gone ? 'Gone' : 'Still there'}
                note={
                  <AnswerLink link={fact.answer} answerHref={answerHref}>
                    {fact.note}
                  </AnswerLink>
                }
              />
            ))
          )}
        </div>
        {phrases.length > 0 ? (
          <p className="psoft">
            Phrases used most:{' '}
            {phrases.map((phrase) => `${quote(phrase.text)} (${formatCount(phrase.count)})`).join(', ')}.
          </p>
        ) : null}
      </div>
    </>
  );
}

const Fact = ({
  label,
  value,
  note,
  range,
}: {
  label: string;
  value: string;
  note?: ReactNode;
  range?: string | null;
}) => (
  <div>
    <span>{label}</span>
    <b>{value}</b>
    {note ? <p>{note}</p> : null}
    {range ? <small>{range} across runs</small> : null}
  </div>
);

// Page 4 --------------------------------------------------------------------------------------------

const STATUS_WORDS = { done: 'Done', measuring: 'Measuring', won: 'Won' } as const;

function ActionsPage({ report, branding }: PageProps) {
  const { actions, beforeAfter } = report;
  return (
    <>
      <h2 className="ptitle">Actions completed</h2>
      <p className="plead">
        {actions.done === 0
          ? `No action was completed ${during(report)}`
          : `${plural(actions.done, 'action')} done ${during(report)}`}
        {actions.won > 0 ? `; ${actions.won} confirmed as won.` : '.'}
      </p>
      {actions.lines.length > 0 ? (
        <ReportTable label="Actions completed" kind="actions">
          <thead>
            <tr>
              <th scope="col">Action</th>
              <th scope="col">Owner</th>
              <th scope="col">Date</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {actions.lines.map((line) => (
              <tr key={`${line.title} ${line.done}`}>
                <th scope="row">
                  <Title>{line.title}</Title>
                </th>
                <td>{line.owner ?? 'Nobody named'}</td>
                <td>Done {line.done}</td>
                <td>
                  <span className={line.status === 'won' ? 'pchip r' : 'pchip n'}>
                    {STATUS_WORDS[line.status]}
                  </span>
                  {line.note ? <small>{line.note}</small> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </ReportTable>
      ) : null}
      {actions.more > 0 ? <p className="pnote">And {plural(actions.more, 'more action')}.</p> : null}
      {actions.next.length > 0 ? <p className="pnote">Next: {actions.next.join('; ')}.</p> : null}

      <h2>Before and after</h2>
      {beforeAfter.length > 0 ? (
        <>
          <p className="plead">
            Presence on each action’s target questions: the 4 weeks before it against weeks 2 to 5 after it.
          </p>
          <ReportTable label="Before and after" kind="windows">
            <thead>
              <tr>
                <th scope="col">Action, date done</th>
                <th scope="col" className="r">
                  Target questions
                </th>
                <th scope="col" className="r">
                  Before: 4 weeks
                </th>
                <th scope="col" className="r">
                  After: weeks 2 to 5
                </th>
                <th scope="col">Verdict</th>
              </tr>
            </thead>
            <tbody>
              {beforeAfter.map((row) => (
                <tr key={`${row.title} ${row.done}`}>
                  <th scope="row">
                    <Title>
                      {row.title}, {row.done}
                    </Title>
                  </th>
                  <td className="r">{row.questions}</td>
                  <td className="r">{row.before}</td>
                  <td className="r">{row.shares ? <b>{row.after}</b> : row.after}</td>
                  <td>
                    <Verdict pill={row.pill} />
                  </td>
                </tr>
              ))}
            </tbody>
          </ReportTable>
        </>
      ) : (
        <p className="plead">
          Nothing to measure yet: it starts once an action that targets tracked questions is done.
        </p>
      )}

      <h2>How we measured</h2>
      {report.method.map((paragraph) => (
        <p key={paragraph} className="psoft pmethod">
          {paragraph}
        </p>
      ))}
      <CallToAction branding={branding} />
    </>
  );
}
