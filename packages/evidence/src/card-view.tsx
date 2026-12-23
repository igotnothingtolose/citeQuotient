import type { ReactNode } from 'react';
import type { CardBrand, CardFlag, CardSource, EvidenceCard, RunComparison } from './card';
import { AnswerView, LINK_REL } from './render';

/*
 * The evidence card's body (step 09 section 4.1, items 1 to 5) and the runs compared (item 6), as
 * the prototype lays them out: the rendered answer, the flags, brands in order, sources and
 * ChatGPT's searches. The page around it draws the header, the run tabs and the actions, so the app
 * and the read-only client view share this part.
 */

const MARK: Readonly<Record<CardBrand['kind'], string>> = { client: 'c', rival: 'r', unknown: 'u' };

const SENTIMENT_PILL: Readonly<Record<string, string>> = {
  positive: 'p-up',
  neutral: 'p-flat',
  negative: 'p-down',
};

export function EvidenceBody({
  card,
  sourceAction,
  flagIcon,
}: {
  card: EvidenceCard;
  /** A control for each source, such as "Relabel" in the app; none on the client view. */
  sourceAction?: (source: CardSource) => ReactNode;
  /** The page's icon for a flag of this tone. */
  flagIcon?: (tone: CardFlag['tone']) => ReactNode;
}) {
  return (
    <div className="ev">
      {card.state === 'answer' ? (
        <AnswerView markdown={card.markdown} highlights={card.highlights} lang={card.lang} />
      ) : (
        <div className="ans ans-empty">{card.stateText}</div>
      )}
      {card.notes.map((note) => (
        <p key={note} className="small muted mt8">
          {note}
        </p>
      ))}
      {card.flags.map((flag) => (
        <div key={flag.kind} className={`flag ${flag.tone} mt8`}>
          {flagIcon?.(flag.tone)}
          <span>{flag.text}</span>
        </div>
      ))}
      {card.brands ? (
        <>
          <h4 className="ev-h">Brands in order</h4>
          {card.brands.length > 0 ? (
            <div className="tblwrap">
              <table className="tbl ev-brands" lang={card.lang}>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Brand</th>
                    <th>Role</th>
                    <th>How it’s described</th>
                    <th>Phrases</th>
                  </tr>
                </thead>
                <tbody>
                  {card.brands.map((brand) => (
                    <tr key={`${brand.position}-${brand.name}`}>
                      <td className="num">{brand.position}</td>
                      <td>
                        <span className={`bm ${MARK[brand.kind]}`}>{brand.name}</span>
                      </td>
                      <td>{brand.reviewHref ? <a href={brand.reviewHref}>{brand.role}</a> : brand.role}</td>
                      <td>
                        <span
                          className={`pill ${brand.sentiment ? SENTIMENT_PILL[brand.sentiment] : 'p-dash'}`}
                        >
                          {brand.sentimentText}
                        </span>
                      </td>
                      <td className="small">
                        {brand.phrases.length > 0 ? (
                          brand.phrases.map((phrase) => `“${phrase}”`).join(', ')
                        ) : (
                          <span className="muted">No phrase kept</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted small">No brands named.</p>
          )}
        </>
      ) : null}
      {card.sources ? (
        <>
          <h4 className="ev-h">Sources ({card.sources.length})</h4>
          {card.sources.length > 0 ? (
            <div className="tblwrap">
              <table className="tbl ev-sources">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Source</th>
                    <th>Type</th>
                    {sourceAction ? (
                      <th>
                        <span className="sr">Actions</span>
                      </th>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {card.sources.map((source, index) => (
                    <tr key={`${source.position}-${index}`}>
                      <td className="num">{source.position}</td>
                      <td>
                        {source.href ? (
                          <a className="url" href={source.href} target="_blank" rel={LINK_REL}>
                            {source.label}
                          </a>
                        ) : (
                          <span className="url">{source.label}</span>
                        )}
                        {source.title ? <div className="small muted">{source.title}</div> : null}
                      </td>
                      <td>
                        <span className={`tag ${source.own ? 'acc' : ''}`}>{source.type}</span>
                      </td>
                      {sourceAction ? <td>{sourceAction(source)}</td> : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted small">No sources shown. Left out of citation rate.</p>
          )}
        </>
      ) : null}
      {card.fanout ? (
        <>
          <h4 className="ev-h">Searches ChatGPT ran behind this answer</h4>
          {card.fanout.length > 0 ? (
            <div className="row" lang={card.lang}>
              {card.fanout.map((query, index) => (
                <span key={`${index}-${query}`} className="tag b">
                  {query}
                </span>
              ))}
            </div>
          ) : (
            <p className="muted small">No searches recorded for this answer.</p>
          )}
        </>
      ) : null}
    </div>
  );
}

/** Runs side by side with a summary line (F3-09, F3-11); the page's run tabs open each run's card. */
export function RunComparisonView({ comparison }: { comparison: RunComparison }) {
  return (
    <div className="ev">
      <div className="callout mb16">
        <strong>{comparison.summary}</strong>
        <br />
        <span className="small muted">
          Overlap is the average Jaccard index of cited domains between pairs of runs that show sources.
        </span>
      </div>
      <div className="runcols">
        {comparison.runs.map((run) => (
          <div key={run.linkId} className="runcol">
            <div className="row between mb8">
              <strong>{run.label}</strong>
              <span className={`pill ${run.tone}`}>{run.pill}</span>
            </div>
            {run.answered ? (
              <>
                {run.brands.length > 0 ? (
                  <ol className="ev-runbrands">
                    {run.brands.map((brand, index) => (
                      <li key={`${index}-${brand.name}`}>
                        <span className={`bm ${MARK[brand.kind]}`}>{brand.name}</span>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="small muted">No brands named</p>
                )}
                <div className="small muted mt8">
                  {run.domains ? run.domains.join(' · ') : 'No sources shown'}
                </div>
              </>
            ) : null}
            {run.note ? <div className="small muted mt8">{run.note}</div> : null}
          </div>
        ))}
      </div>
    </div>
  );
}
