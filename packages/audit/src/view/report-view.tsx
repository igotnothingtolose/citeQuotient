import { ENGINES, ENGINE_LABELS, LANGUAGE_LABELS, MARKET_LABELS, formatPercent } from '@cq/core';
import type { CSSProperties } from 'react';
import type { ReportBranding } from '../branding';
import type { BrandedQuestion } from '../report';
import {
  Bar,
  CitedLink,
  ExactAnswerText,
  FigureCell,
  ReportTable,
  Sheet,
  TileView,
  answerMeta,
  langOf,
  type PageProps,
} from './parts';

/*
 * The audit as its prospect reads it (F1-13, F1-14, DR-01; step 10 section 4.4): the twelve blocks
 * and the method on the demo report's six A4 pages. One set of components draws the public link, the
 * app's own page and the PDF, all from the frozen report. No script runs in it: an answer opens in a
 * popover, which the browser handles.
 *
 * Paper has room for less than a screen. Where a block could outgrow its page, the rows that print
 * are the first ones and a line says how many more the web report has. A page that is still too tall
 * the PDF service makes a little smaller; nothing is ever lost.
 */

const NEAR_PRINTED = 5;
/** Rival pages printed beside one wrong fact; each further one takes the place of a page. */
const RIVAL_PAGES_PRINTED = 3;
/** Questions listed under a fix before "and 4 more" on paper. */
const FIX_QUESTIONS_PRINTED = 2;

/**
 * Page 2 on paper: how many lost questions print, and how many lines of the answer under them. Both
 * share what the page's own words leave, in pixels at 96 to the inch: at most twelve questions, fewer
 * when they are long, and the answer gets the rest.
 */
const LOST_PRINTED = 12;
function lostOnPaper(questions: readonly string[]): { readonly rows: number; readonly lines: number } {
  const room = 588;
  let height = 0;
  let rows = 0;
  for (const question of questions.slice(0, LOST_PRINTED)) {
    // About 50 characters fit the question's column.
    const next = height + 10 + 18 * Math.ceil(question.length / 50);
    if (rows > 0 && next > 430) break;
    height = next;
    rows += 1;
  }
  return { rows, lines: Math.min(24, Math.max(2, Math.floor((room - height) / 19))) };
}

export function AuditReportView({ report, branding }: PageProps) {
  const pages = [HeadlinePage, LostPage, SharesPage, AccessPage, BrandsPage, FixesPage];
  return (
    // The PDF service prints only a page that is marked so: never a notice, never a sign-in page.
    <div className="paperwrap" data-printable="" style={accentStyle(branding)}>
      {pages.map((Page, index) => (
        <Sheet key={index} report={report} branding={branding} page={index + 1}>
          <Page report={report} branding={branding} />
        </Sheet>
      ))}
    </div>
  );
}

/** The report's colour, for everything on its pages. */
export const accentStyle = (branding: Pick<ReportBranding, 'accent'>): CSSProperties =>
  ({ '--p-acc': branding.accent }) as CSSProperties;

/** What only a screen can show, and how many rows of it paper leaves out. */
function MoreOnTheWeb({ count, what }: { count: number; what: string }) {
  return count > 0 ? (
    <p className="pnote pprint">
      And {count} more {count === 1 ? what : `${what}s`}, on the web report.
    </p>
  ) : null;
}

// Page 1 -------------------------------------------------------------------------------------------

function HeadlinePage({ report }: PageProps) {
  const { shareOfVoice, fixes } = report;
  const longest = Math.max(0, ...shareOfVoice.rows.map((row) => row.all.value ?? 0));
  return (
    <>
      <p className="peb">AI visibility audit</p>
      <h1>{report.headline}</h1>
      <dl className="pfacts">
        <div>
          <dt>Brand</dt>
          <dd>{report.brand}</dd>
        </div>
        <div>
          <dt>Category</dt>
          <dd>{report.category}</dd>
        </div>
        <div>
          <dt>Market</dt>
          <dd>
            {MARKET_LABELS[report.market]} · {LANGUAGE_LABELS[report.language]}
          </dd>
        </div>
        <div>
          <dt>Answers captured</dt>
          <dd>{report.capturedOn}</dd>
        </div>
      </dl>
      <div className="ptiles">
        {report.tiles.map((tile) => (
          <TileView key={tile.label} {...tile} />
        ))}
      </div>
      <h2>Share of voice</h2>
      <p className="plead">{shareOfVoice.note}</p>
      <div className="pbars">
        {shareOfVoice.rows.map((row) => (
          <Bar
            key={row.name}
            name={row.name}
            note={row.found ? 'found in answers' : null}
            value={row.all.value}
            longest={longest}
            text={row.all.text}
            range={row.all.range}
            accent={row.prospect}
          />
        ))}
      </div>
      {fixes.first ? (
        <div className="pbox">
          <p className="peb">Start here · fix 1 of {fixes.rows.length}</p>
          <h3>{fixes.first.title}</h3>
          <p className="psoft">{fixes.first.detail}</p>
        </div>
      ) : null}
    </>
  );
}

// Page 2 -------------------------------------------------------------------------------------------

function LostPage({ report }: PageProps) {
  const { lost, short, language } = report;
  const { rows } = lost;
  const first = rows.find((row) => row.answer !== null)?.answer ?? null;
  const printed = lostOnPaper(rows.map((row) => row.question));
  const lang = langOf(language);
  return (
    <>
      <h2 className="ptitle">Questions you lose</h2>
      <p className="plead">{lost.intro}</p>
      {rows.length > 0 ? (
        <>
          <ReportTable label="Questions you lose">
            <thead>
              <tr>
                <th scope="col">Question buyers ask</th>
                <th scope="col">Winner</th>
                {ENGINES.map((engine) => (
                  <th key={engine} scope="col" className="c">
                    {ENGINE_LABELS[engine]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={index} className={index >= printed.rows ? 'pweb' : undefined}>
                  <td lang={lang}>
                    {row.answer ? (
                      <button type="button" className="pask" popoverTarget={`answer-${index + 1}`}>
                        {row.question}
                      </button>
                    ) : (
                      row.question
                    )}
                  </td>
                  <td>
                    <b>{row.winner}</b>
                  </td>
                  {ENGINES.map((engine) => (
                    <td key={engine} className="c">
                      {row.engines.includes(engine) ? (
                        <span className="pdot" role="img" aria-label={`${row.winner} wins`} />
                      ) : (
                        '–'
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </ReportTable>
          <MoreOnTheWeb count={rows.length - printed.rows} what="question" />
          <p className="pnote">
            A dot marks an engine where the winner is named in at least 2 of 3 runs with the best average
            position. {short} is not named on any marked engine.
            <span className="pweb"> Click a question to read the answer.</span>
          </p>
        </>
      ) : null}
      {first ? (
        <div className="pbox">
          <p className="peb">The exact answer · {answerMeta(first, report)}</p>
          <p className="pquestion" lang={lang}>
            “{first.question}”
          </p>
          <ExactAnswerText answer={first} language={language} opening={printed.lines} />
        </div>
      ) : null}
      {rows.map((row, index) =>
        row.answer ? (
          <div
            key={index}
            id={`answer-${index + 1}`}
            popover="auto"
            role="dialog"
            aria-labelledby={`answer-${index + 1}-question`}
            className="ppop"
          >
            <div className="ppop-h">
              <p className="pquestion" id={`answer-${index + 1}-question`} lang={lang}>
                “{row.answer.question}”
              </p>
              <button
                type="button"
                className="ppop-x"
                popoverTarget={`answer-${index + 1}`}
                popoverTargetAction="hide"
              >
                Close
              </button>
            </div>
            <p className="pnote">{answerMeta(row.answer, report)}</p>
            <ExactAnswerText answer={row.answer} language={language} />
          </div>
        ) : null,
      )}
    </>
  );
}

// Page 3 -------------------------------------------------------------------------------------------

const LABEL_CHIPS: Readonly<Record<string, string>> = { missing: 'm', shared: 's', unique: 'u' };

function SharesPage({ report }: PageProps) {
  const { shareOfVoice, sources, sites, short } = report;
  const longest = Math.max(0, ...sources.types.map((type) => type.share));
  return (
    <>
      <h2 className="ptitle">Share of voice by engine</h2>
      <p className="plead">{shareOfVoice.engineNote}</p>
      <ReportTable kind="list" label="Share of voice by engine">
        <thead>
          <tr>
            <th scope="col">Brand</th>
            <th scope="col" className="r">
              All engines
            </th>
            {ENGINES.map((engine) => (
              <th key={engine} scope="col" className="r">
                {ENGINE_LABELS[engine]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shareOfVoice.rows.map((row) => (
            <tr key={row.name} className={row.prospect ? 'me' : undefined}>
              <th scope="row">
                {row.name}
                {row.found ? <small>found in answers</small> : null}
              </th>
              <FigureCell figure={row.all} />
              {row.engines.map((figure, index) => (
                <FigureCell key={ENGINES[index]} figure={figure} />
              ))}
            </tr>
          ))}
          <tr className="pquiet">
            <th scope="row">Answers returned</th>
            <td className="r">{shareOfVoice.returned.all}</td>
            {shareOfVoice.returned.engines.map((returned, index) => (
              <td key={ENGINES[index]} className="r">
                {returned}
              </td>
            ))}
          </tr>
        </tbody>
      </ReportTable>
      <p className="pnote">Under each share: the lowest and the highest of the 3 runs.</p>

      <h3 className="psub">Sources AI cited</h3>
      <p className="psoft">{sources.note}</p>
      <div className="pbars pwide">
        {sources.types.map((type) => (
          <Bar
            key={type.name}
            name={type.name}
            value={type.share}
            longest={longest}
            text={formatPercent(type.share, 0)}
            accent={type.own}
          />
        ))}
      </div>

      <h3 className="psub">Most-cited third-party sites</h3>
      {sites.length > 0 ? (
        <>
          <ReportTable label="Most-cited third-party sites">
            <thead>
              <tr>
                <th scope="col">Site</th>
                <th scope="col">Type</th>
                <th scope="col" className="r">
                  Citations
                </th>
                <th scope="col">Names {short}?</th>
                <th scope="col">Label</th>
              </tr>
            </thead>
            <tbody>
              {sites.map((site) => (
                <tr key={site.site}>
                  <td>{site.site}</td>
                  <td>{site.type}</td>
                  <td className="r">{site.answers}</td>
                  <td>{site.named ? 'Yes' : 'No'}</td>
                  <td>
                    <span className={`pchip ${LABEL_CHIPS[site.label ?? ''] ?? 'n'}`}>{site.labelText}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </ReportTable>
          <p className="pnote">
            Missing sites are cited only in answers that don’t name {short}, Unique sites only in answers that
            do, and Shared sites in both. A site cited in fewer than 3 answers gets no label.
          </p>
        </>
      ) : (
        <p className="psoft">The answers cite no third-party site.</p>
      )}
    </>
  );
}

// Page 4 -------------------------------------------------------------------------------------------

const CRAWLER_TONE: Readonly<Record<string, string>> = {
  allowed: 'pok',
  blocked: 'pwarn',
  partly: 'pwarn',
};

function AccessPage({ report }: PageProps) {
  const { rivalPages, wrongFacts, crawlers, short, language } = report;
  const lang = langOf(language);
  const [first, ...others] = wrongFacts.rows;
  const pagesPrinted = first ? RIVAL_PAGES_PRINTED - others.length : rivalPages.rows.length;
  const reach = crawlers.rows.filter((row) => !row.information);
  const information = crawlers.rows.filter((row) => row.information);
  return (
    <>
      <h2 className="ptitle">Pages that list rivals, not you</h2>
      <p className="plead">{rivalPages.note}</p>
      {rivalPages.rows.length > 0 ? (
        <>
          <ReportTable kind="proof" label="Pages that list rivals, not you">
            <thead>
              <tr>
                <th scope="col">Page, with the proof</th>
                <th scope="col">Cited in</th>
                <th scope="col">Rivals named</th>
              </tr>
            </thead>
            <tbody>
              {rivalPages.rows.map((page, index) => (
                <tr key={page.url} className={index >= pagesPrinted ? 'pweb' : undefined}>
                  <td>
                    <b>
                      <CitedLink href={page.url}>{page.title}</CitedLink>
                    </b>
                    <span className="phost">{page.host}</span>
                    <q className="pproof">{page.snippet}</q>
                  </td>
                  <td>{page.cited}</td>
                  <td>{page.named.join(', ')}</td>
                </tr>
              ))}
            </tbody>
          </ReportTable>
          <MoreOnTheWeb count={rivalPages.rows.length - pagesPrinted} what="page" />
          {rivalPages.more > 0 ? (
            <p className="pnote pweb">
              {rivalPages.more} more {rivalPages.more === 1 ? 'page does' : 'pages do'} the same.
            </p>
          ) : null}
        </>
      ) : null}

      <h3 className="psub">Wrong facts</h3>
      {first ? (
        <>
          <p className="psoft">Claims AI makes about {short} that differ from your website.</p>
          <p className="psoft" lang={lang}>
            <span lang="en">{first.questions.length === 1 ? 'Question' : 'Questions'}: </span>
            {first.questions.map((question) => `“${question}”`).join(', ')}
          </p>
          <div className="ptiles three">
            <TileView words label={`${first.engine} says`} value={first.says} note={first.saysNote} />
            <TileView words label="Your website says" value={first.website} note={first.websiteNote} />
            <TileView words label="Still on your site" value={first.still ?? 'No'} note={first.stillNote} />
          </div>
          {others.length > 0 ? (
            <ReportTable label="More wrong facts">
              <thead>
                <tr>
                  <th scope="col">Also wrong</th>
                  <th scope="col">AI says</th>
                  <th scope="col">Your website says</th>
                </tr>
              </thead>
              <tbody>
                {others.map((fact, index) => (
                  <tr key={index}>
                    <td>{fact.label.replace(/^Wrong (.)/, (_, letter: string) => letter.toUpperCase())}</td>
                    <td>
                      <b>{fact.says}</b>
                      <small>
                        {fact.engine}, {fact.saysNote.replace(/^In /, 'in ')}
                      </small>
                    </td>
                    <td>
                      <b>{fact.website}</b>
                      <small>{fact.websiteNote}</small>
                    </td>
                  </tr>
                ))}
              </tbody>
            </ReportTable>
          ) : null}
        </>
      ) : (
        <p className="psoft">{wrongFacts.none}</p>
      )}

      <h3 className="psub">AI crawler access</h3>
      <p className="psoft">What your robots.txt allows. Search crawlers decide if an engine can show you.</p>
      <ReportTable kind="list" label="AI crawler access">
        <thead>
          <tr>
            <th scope="col">Crawler</th>
            <th scope="col">What it is for</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        {[reach, information].map((rows, group) => (
          <tbody key={group}>
            {group === 1 ? (
              <tr className="pgroup">
                <th scope="colgroup" colSpan={3}>
                  For information
                </th>
              </tr>
            ) : null}
            {rows.map((row) => (
              <tr key={row.token}>
                <th scope="row">{row.token}</th>
                <td>{row.purpose}</td>
                <td>
                  <b className={CRAWLER_TONE[row.status] ?? 'pmute'}>{row.statusText}</b>
                </td>
              </tr>
            ))}
          </tbody>
        ))}
      </ReportTable>
      <p className="pnote">{crawlers.note}</p>
    </>
  );
}

// Page 5 -------------------------------------------------------------------------------------------

function BrandsPage({ report }: PageProps) {
  const { perception, near, branded, short, language } = report;
  const lang = langOf(language);
  return (
    <>
      <h2 className="ptitle">How AI describes each brand</h2>
      <p className="plead">
        Answers to the questions that don’t name {short}. Phrases are quoted word for word.
      </p>
      <ReportTable label="How AI describes each brand">
        <thead>
          <tr>
            <th scope="col">Brand</th>
            <th scope="col" className="r">
              Positive
            </th>
            <th scope="col" className="r">
              Neutral
            </th>
            <th scope="col" className="r">
              Negative
            </th>
            <th scope="col">Phrases engines use most</th>
          </tr>
        </thead>
        <tbody>
          {perception.rows.map((row) => (
            <tr key={row.name} className={row.prospect ? 'me' : undefined}>
              <th scope="row">
                {row.name}
                <small>
                  {row.mentions} {row.mentions === 1 ? 'mention' : 'mentions'}
                </small>
              </th>
              <td className="r">{row.positive ?? '–'}</td>
              <td className="r">{row.neutral ?? '–'}</td>
              <td className="r">{row.negative ?? '–'}</td>
              <td lang={lang}>
                {row.phrases.length > 0
                  ? row.phrases.map((phrase) => `“${phrase.text}” (${phrase.count})`).join(' · ')
                  : '–'}
              </td>
            </tr>
          ))}
        </tbody>
      </ReportTable>
      <p className="pnote">{perception.note}</p>

      <h3 className="psub">Questions you nearly win</h3>
      {near.rows.length > 0 ? (
        <>
          <p className="psoft">
            A rival wins each of these, but the engine already names {short} in at least one run.
          </p>
          <ReportTable label="Questions you nearly win">
            <thead>
              <tr>
                <th scope="col">Question buyers ask</th>
                <th scope="col">Engine</th>
                <th scope="col">{short} named</th>
                <th scope="col">Winner</th>
              </tr>
            </thead>
            <tbody>
              {near.rows.map((row, index) => (
                <tr key={index} className={index >= NEAR_PRINTED ? 'pweb' : undefined}>
                  <td lang={lang}>{row.question}</td>
                  <td>{row.engine}</td>
                  <td>{row.named}</td>
                  <td>{row.winner}</td>
                </tr>
              ))}
            </tbody>
          </ReportTable>
          <MoreOnTheWeb count={near.rows.length - NEAR_PRINTED} what="question" />
        </>
      ) : null}
      {near.note ? <p className={near.rows.length > 0 ? 'pnote' : 'psoft'}>{near.note}</p> : null}

      <h3 className="psub">
        {branded.rows.length > 1 ? `The questions that name ${short}` : `The question that names ${short}`}
      </h3>
      {branded.rows.length > 0 ? (
        <>
          <p className="psoft">
            Kept out of the headline numbers: naming a brand all but guarantees a mention.
          </p>
          <BrandedQuestions rows={branded.rows} lang={lang} />
        </>
      ) : (
        <p className="psoft">{branded.none}</p>
      )}
    </>
  );
}

const positiveOf = (row: BrandedQuestion): string =>
  row.positive === null ? 'Not read' : `${row.positive} of ${row.named}`;

function BrandedQuestions({ rows, lang }: { rows: readonly BrandedQuestion[]; lang: string }) {
  const [only] = rows;
  if (rows.length === 1 && only)
    return (
      <>
        <p className="psoft">
          Question: <span lang={lang}>“{only.question}”</span>
        </p>
        <div className="ptiles three">
          <TileView
            words
            label="Named in"
            value={`${only.named} of ${only.answers}`}
            note={`answers, ${only.engines}`}
          />
          <TileView words label="Positive" value={positiveOf(only)} note="mentions" />
          <TileView
            words
            label="Wrong fact"
            value={only.wrong ?? 'None'}
            note={only.wrongNote ?? 'No contradiction found'}
          />
        </div>
      </>
    );
  return (
    <ReportTable label="Questions that name the brand">
      <thead>
        <tr>
          <th scope="col">Question</th>
          <th scope="col">Named in</th>
          <th scope="col">Positive</th>
          <th scope="col">Wrong fact</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => (
          <tr key={index}>
            <td lang={lang}>{row.question}</td>
            <td>
              {row.named} of {row.answers} answers
            </td>
            <td>{positiveOf(row)}</td>
            <td>
              {row.wrong ?? 'None'}
              {row.wrongNote ? <small>{row.wrongNote}</small> : null}
            </td>
          </tr>
        ))}
      </tbody>
    </ReportTable>
  );
}

// Page 6 -------------------------------------------------------------------------------------------

function FixesPage({ report, branding }: PageProps) {
  const { fixes, method, language } = report;
  const { cta } = branding;
  const lang = langOf(language);
  return (
    <>
      <h2 className="ptitle">{fixes.title}</h2>
      <p className="plead">
        {fixes.rows.length > 0
          ? 'Ranked by the questions each fix should move, weighed against the effort.'
          : 'Nothing in these answers points to a change that should move them.'}
      </p>
      {fixes.rows.length > 0 ? (
        <ol className="pfixes">
          {fixes.rows.map((fix, index) => (
            <li key={index}>
              <i aria-hidden="true">{index + 1}</i>
              <div>
                <b>{fix.title}</b>
                <p className="psoft">{fix.detail}</p>
                <div className="ptargets">
                  <p>
                    Targets: <b>{fix.targets}</b> · Effort: <b>{fix.effort}</b>
                  </p>
                  {!fix.everyQuestion && fix.questions.length > 0 ? (
                    <p lang={lang}>
                      {fix.questions.map((question, at) => (
                        <span key={at} className={at >= FIX_QUESTIONS_PRINTED ? 'pweb' : undefined}>
                          {at > 0 ? ' · ' : ''}
                          {question}
                        </span>
                      ))}
                      {fix.questions.length > FIX_QUESTIONS_PRINTED ? (
                        <span className="pprint" lang="en">
                          {' '}
                          · and {fix.questions.length - FIX_QUESTIONS_PRINTED} more
                        </span>
                      ) : null}
                    </p>
                  ) : null}
                </div>
              </div>
            </li>
          ))}
        </ol>
      ) : null}

      <h3 className="psub">How we measured</h3>
      <p className="pmethod">
        <b>{method.line}</b>
      </p>
      {method.notes.map((note) => (
        <p key={note} className="psoft pmethod">
          {note}
        </p>
      ))}

      <div className="pcta">
        <div>
          <b>{cta.title}</b>
          <span>{cta.text}</span>
        </div>
        {cta.label ? (
          cta.url ? (
            <a href={cta.url} target="_blank" rel="noopener noreferrer">
              {cta.label}
              {/* A printed link says where it goes. */}
              <span className="pprint">
                : {cta.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}
              </span>
            </a>
          ) : (
            <b>{cta.label}</b>
          )
        ) : null}
      </div>
    </>
  );
}
