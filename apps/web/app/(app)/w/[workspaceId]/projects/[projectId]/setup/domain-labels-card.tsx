'use client';

import { useActionState, useId, useRef, useState } from 'react';
import { domainLabelAction } from '../../../../../actions';
import { Icon } from '../../../../../shell/icons';
import { LocalTime } from '../../../../../shell/local-time';
import type {
  CitedDomainItem,
  DomainLabelItem,
  LabelOption,
  RecomputeState,
} from '../../../../../../../lib/workspaces/domain-labels';
import type { FormState } from '../../../../../states';

const NOTHING_YET: FormState = {};

/** How many cited domains show before "Show more". */
const SHOWN = 30;

function Outcome({ state }: { state: FormState }) {
  if (state.error)
    return (
      <div className="banner bad mt12" role="alert">
        <div className="t">{state.error}</div>
      </div>
    );
  if (state.notice)
    return (
      <div className="banner info mt12" role="status">
        <Icon name="info" />
        <div className="t">{state.notice}</div>
      </div>
    );
  return null;
}

function DomainRows({
  rows,
  relabel,
}: {
  rows: readonly CitedDomainItem[];
  relabel: (row: CitedDomainItem) => void;
}) {
  return rows.map((row) => (
    <tr key={row.key}>
      <td className="url">{row.site}</td>
      <td>
        <span className={`tag ${row.own ? 'acc' : ''}`}>{row.words}</span>
      </td>
      <td className="small muted">{row.why}</td>
      <td className="num">{row.answers}</td>
      <td>
        <button type="button" className="btn sm ghost" onClick={() => relabel(row)}>
          Relabel<span className="sr"> {row.site}</span>
        </button>
      </td>
    </tr>
  ));
}

/**
 * The prototype's Domain labels card (Project setup; step 09 section 4.6, F3-14): every site the
 * project's answers cite, how it counts and why, the project's own labels, and a form to relabel a
 * domain or add an own or rival domain. A change has step 05 classify the past answers again and
 * step 06 recompute their weeks.
 */
export function DomainLabelsCard({
  workspaceId,
  projectId,
  cited,
  capped,
  labels,
  options,
  recompute,
  start,
}: {
  workspaceId: string;
  projectId: string;
  cited: readonly CitedDomainItem[];
  /** More sites are cited than the list holds. */
  capped: boolean;
  labels: readonly DomainLabelItem[];
  options: readonly LabelOption[];
  recompute: RecomputeState | null;
  /** A domain to relabel, from an evidence card's "Relabel". */
  start: { readonly domain: string; readonly choice: string } | null;
}) {
  const [state, formAction, pending] = useActionState(domainLabelAction, NOTHING_YET);
  const [domain, setDomain] = useState(start?.domain ?? '');
  const [choice, setChoice] = useState(start?.choice ?? 'third_party');
  const picker = useRef<HTMLSelectElement>(null);
  const domainId = useId();
  const choiceId = useId();
  const relabel = (row: CitedDomainItem) => {
    setDomain(row.site);
    setChoice(row.choice);
    picker.current?.focus();
  };

  return (
    <div className="card" id="domain-labels">
      <div className="card-h">
        <div className="t">
          <h3>Domain labels</h3>
          <p>How sources are classified for this project. Changes recompute past answers.</p>
        </div>
      </div>
      {recompute ? (
        <p className="small muted mb12" role="status">
          {recompute.running ? (
            <>
              Updating past answers with the project’s labels and lists, asked for{' '}
              <LocalTime iso={recompute.at} />. The numbers follow when it is done.
            </>
          ) : (
            <>
              Past answers last updated <LocalTime iso={recompute.at} />
              {recompute.updated === null
                ? '.'
                : `: ${recompute.updated} ${recompute.updated === 1 ? 'answer' : 'answers'} changed.`}
            </>
          )}
        </p>
      ) : null}
      {labels.length > 0 ? (
        <>
          <div className="mt16 small strong mb8">Your labels</div>
          <div className="tblwrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Domain</th>
                  <th>Counts as</th>
                  <th>
                    <span className="sr">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {labels.map((label) => (
                  <tr key={label.id}>
                    <td className="url">{label.domain}</td>
                    <td>
                      <span className="tag">{label.words}</span>
                    </td>
                    <td>
                      <form action={formAction}>
                        <input type="hidden" name="workspaceId" value={workspaceId} />
                        <input type="hidden" name="projectId" value={projectId} />
                        <input type="hidden" name="intent" value="remove" />
                        <input type="hidden" name="labelId" value={label.id} />
                        <button type="submit" className="btn sm ghost" disabled={pending}>
                          Remove label<span className="sr"> of {label.domain}</span>
                        </button>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
      <div className="mt16 small strong mb8">Cited domains</div>
      {cited.length > 0 ? (
        <div className="tblwrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>Domain</th>
                <th>Label</th>
                <th>Why</th>
                <th className="num">Answers</th>
                <th>
                  <span className="sr">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              <DomainRows rows={cited.slice(0, SHOWN)} relabel={relabel} />
            </tbody>
          </table>
        </div>
      ) : (
        <p className="small muted">No answer cites a website yet. Domains show here after the first check.</p>
      )}
      {cited.length > SHOWN ? (
        <details className="mt8">
          <summary className="small">Show {cited.length - SHOWN} more cited domains</summary>
          <div className="tblwrap mt8">
            <table className="tbl">
              <tbody>
                <DomainRows rows={cited.slice(SHOWN)} relabel={relabel} />
              </tbody>
            </table>
          </div>
        </details>
      ) : null}
      {capped ? (
        <p className="small muted mt8">
          The {cited.length} most cited domains are listed. Type any other domain below to label it.
        </p>
      ) : null}
      <form action={formAction} className="mt16">
        <input type="hidden" name="workspaceId" value={workspaceId} />
        <input type="hidden" name="projectId" value={projectId} />
        <input type="hidden" name="intent" value="set" />
        <div className="grid g2">
          <div className="field">
            <label htmlFor={domainId}>Domain</label>
            <input
              id={domainId}
              type="text"
              name="domain"
              placeholder="example.com"
              value={domain}
              onChange={(event) => setDomain(event.target.value)}
              maxLength={300}
              required
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <div className="field">
            <label htmlFor={choiceId}>Counts as</label>
            <select
              id={choiceId}
              ref={picker}
              name="label"
              value={choice}
              onChange={(event) => setChoice(event.target.value)}
            >
              {options.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        <button type="submit" className="btn pri" disabled={pending}>
          Save label
        </button>
      </form>
      <Outcome state={state} />
      <p className="small muted mt8">
        A label counts for the domain and its subdomains, over every other rule: a rival that is also a
        partner, a site that is really a marketplace, or an own or rival domain not listed yet. Past answers
        are classified again, so citation rate and source mix stay consistent everywhere.
      </p>
    </div>
  );
}
