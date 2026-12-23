'use client';

import Link from 'next/link';
import {
  startTransition,
  useActionState,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  QUEUE_BAR,
  mergeWords,
  type QueueLine,
  type QueueView,
} from '../../../../../../../lib/tracking/queue-words';
import { MAX_RIVALS } from '../../../../../../../lib/workspaces/wizard';
import { ignoreNameAction, mergeNameAction, restoreNameAction } from '../../../../../actions';
import { ActionButton } from '../../../../../shell/action-button';
import { Modal } from '../../../../../shell/dialog';
import { NewRivalFields, RivalSiteForm, useNewRival } from '../../../../../shell/new-rival';
import { Empty, Notice, Outcome } from '../../../../../shell/parts';
import type { FormState } from '../../../../../states';

/** Names shown before "Show all": the most used come first, and a long tail is mostly noise. */
const SHOWN = 10;

const NOTHING_YET: FormState = {};

interface DecisionProps {
  readonly line: QueueLine;
  readonly ids: { readonly workspaceId: string; readonly projectId: string };
  readonly dialogRef: RefObject<HTMLDialogElement | null>;
  readonly onClose: () => void;
  /** The name is decided: the card says how it went, as its row is gone. */
  readonly onDone: (state: FormState) => void;
}

/** A decision's dialog: a form that names the project and the name, with Cancel and one button. */
function DecisionDialog({
  line,
  ids,
  dialogRef,
  onClose,
  onDone,
  title,
  confirm,
  action,
  children,
}: DecisionProps & {
  title: string;
  confirm: string;
  action: (previous: FormState, formData: FormData) => Promise<FormState>;
  children: ReactNode;
}) {
  const formId = useId();
  const [state, dispatch, pending] = useActionState(async (previous: FormState, formData: FormData) => {
    const next = await action(previous, formData);
    if (next.notice) onDone(next);
    return next;
  }, NOTHING_YET);
  // Not the form's own action, after which React clears a form: a refused one keeps what was chosen.
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    startTransition(() => dispatch(formData));
  };
  return (
    <Modal
      dialogRef={dialogRef}
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={() => dialogRef.current?.close()}>
            Cancel
          </button>
          <button type="submit" form={formId} className="btn pri" disabled={pending}>
            {confirm}
          </button>
        </>
      }
    >
      <form id={formId} onSubmit={submit}>
        <input type="hidden" name="workspaceId" value={ids.workspaceId} />
        <input type="hidden" name="projectId" value={ids.projectId} />
        <input type="hidden" name="name" value={line.name} />
        {children}
        <Outcome state={state} />
      </form>
    </Modal>
  );
}

/** One of two ways to decide, with what it does. */
function Choice({ title, text, ...input }: { title: string; text?: string } & ComponentProps<'input'>) {
  return (
    <label className="check">
      <input type="radio" {...input} />
      <span>
        {title}
        {text ? (
          <>
            <br />
            <span className="small muted">{text}</span>
          </>
        ) : null}
      </span>
    </label>
  );
}

/**
 * The prototype's "Merge": the name becomes an alias of a brand, or a product kept apart from it,
 * which records whose product it is (section 4.5).
 */
export function MergeDialog({ brands, ...props }: DecisionProps & { brands: QueueView['brands'] }) {
  const { line } = props;
  const id = useId();
  const [brandId, setBrandId] = useState(line.suggestion.brandId ?? '');
  const [apart, setApart] = useState(false);
  const brand = brands.find((choice) => choice.id === brandId) ?? null;
  const product = apart && brand?.product === false;
  return (
    <DecisionDialog {...props} title={`Merge “${line.name}”`} confirm="Merge" action={mergeNameAction}>
      <div className="field">
        <label htmlFor={`${id}-brand`}>Merge into</label>
        <select
          id={`${id}-brand`}
          name="brandId"
          value={brandId}
          required
          onChange={(event) => setBrandId(event.target.value)}
        >
          <option value="">Choose a brand</option>
          {brands.map((choice) => (
            <option key={choice.id} value={choice.id}>
              {choice.label}
            </option>
          ))}
        </select>
      </div>
      {brand && !brand.product ? (
        <>
          <Choice
            name="as"
            value="alias"
            title={`Another name of ${brand.name}`}
            checked={!product}
            onChange={() => setApart(false)}
          />
          <Choice
            name="as"
            value="product"
            title={`A product of ${brand.name}, counted apart`}
            checked={product}
            onChange={() => setApart(true)}
          />
        </>
      ) : null}
      <p className="small muted mt12" aria-live="polite">
        {mergeWords(line, brand, product)}
      </p>
    </DecisionDialog>
  );
}

/** "Ignore" asks which of its two meanings is meant, because one of them changes the numbers (S11-09). */
export function IgnoreDialog({ countsFor, ...props }: DecisionProps & { countsFor: string | null }) {
  const { line } = props;
  const publisher = line.suggestion.action === 'ignore';
  return (
    <DecisionDialog {...props} title={`Ignore “${line.name}”`} confirm="Ignore" action={ignoreNameAction}>
      {countsFor ? (
        <>
          <input type="hidden" name="reason" value="not_tracked" />
          <p>
            It leaves this queue and won’t be queued again. Its answers keep counting for {countsFor}, whose
            name is part of it.
          </p>
        </>
      ) : (
        <>
          <Choice
            name="reason"
            value="not_a_brand"
            defaultChecked={publisher}
            title="It isn’t a brand"
            text="A publisher, a marketplace or a generic word. It leaves the list of brands of every answer, past ones included, so positions, winners and share of voice are counted without it."
          />
          <Choice
            name="reason"
            value="not_tracked"
            defaultChecked={!publisher}
            title="It’s a brand you don’t want to track"
            text="It only leaves this queue. Share of voice keeps counting it, like every brand an answer names."
          />
        </>
      )}
    </DecisionDialog>
  );
}

type Decision = 'rival' | 'merge' | 'ignore';

/**
 * The prototype's "New brands found in answers" (step 11 section 4.4; F4-07, F4-08, F4-11): each name
 * the answers use that is no tracked brand's, with what it probably is and why, and three decisions.
 * Under it, the matches too doubtful to count (section 4.6) and the names ignored so far.
 */
export function NewBrandsCard({
  workspaceId,
  projectId,
  setupHref,
  view,
  taken,
  devanagari,
  full,
}: {
  workspaceId: string;
  projectId: string;
  /** Project setup, where names get their rules and rivals are removed. */
  setupHref: string;
  view: QueueView;
  /** Websites a rival cannot be given, with why. */
  taken: Readonly<Record<string, string>>;
  /** Whether answers may be in Hindi, so Devanagari spellings are suggested. */
  devanagari: boolean;
  /** The project tracks as many rivals as it can. */
  full: boolean;
}) {
  const [state, setState] = useState<FormState>({});
  const [doing, setDoing] = useState<{ readonly what: Decision; readonly line: QueueLine } | null>(null);
  const [all, setAll] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (doing && dialogRef.current?.open === false) dialogRef.current.showModal();
  }, [doing]);
  // Closing it, however that happens, takes the dialog off the page; the focus goes back by itself.
  const done = (result: FormState) => {
    setState(result);
    dialogRef.current?.close();
  };
  const rival = useNewRival({
    workspaceId,
    projectId,
    devanagari,
    onAdded: (notice) => done({ notice }),
  });
  const decide = (what: Decision, line: QueueLine) => {
    setState({});
    if (what === 'rival') rival.begin({ name: line.name, checked: null });
    setDoing({ what, line });
  };
  const closed = () => {
    rival.cancel();
    setDoing(null);
  };
  // The name goes back with its row, so the card says how it went.
  const restore = async (previous: FormState, formData: FormData): Promise<FormState> => {
    const result = await restoreNameAction(previous, formData);
    if (result.notice) setState(result);
    return result;
  };

  const ids = { workspaceId, projectId };
  const shown = view.lines.filter((line, index) => all || index < SHOWN || line.key === view.focus);
  const dialog = doing ? { line: doing.line, ids, dialogRef, onDone: done, onClose: closed } : null;

  return (
    <div className="card mt16" id="new-brands">
      <div className="card-h">
        <div className="t">
          <h3>New brands found in answers</h3>
          <p>
            Names found in the answers that match no alias, ranked by answers and prompts
            {view.valid ? `, out of ${view.valid} valid answers on every engine` : null}. Decisions apply to
            past answers too.
          </p>
        </div>
      </div>
      {view.settled ? (
        <div className="mb12">
          <Notice tone="info" icon="info">
            {view.settled}
          </Notice>
        </div>
      ) : null}
      {shown.length > 0 ? (
        <div className="tblwrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>Name found</th>
                <th className="r">Answers this week</th>
                <th className="r">Prompts</th>
                <th>Suggested</th>
                <th>Decide</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((line) => (
                <tr key={line.key} className={line.key === view.focus ? 'asked' : undefined}>
                  <td style={{ minWidth: 220 }}>
                    <b>{line.name}</b>
                    <br />
                    <span className="small muted">{line.why}</span>
                  </td>
                  <td className="r num" style={{ whiteSpace: 'nowrap' }}>
                    {line.answers}
                  </td>
                  <td className="r num" style={{ whiteSpace: 'nowrap' }}>
                    {line.prompts}
                  </td>
                  <td>
                    <span className={line.suggestion.action === 'ignore' ? 'tag' : 'tag acc'}>
                      {line.suggestion.text}
                    </span>
                  </td>
                  <td>
                    <div className="row nowrap" style={{ gap: 6 }}>
                      <button
                        type="button"
                        className="btn sm"
                        style={{ flex: 'none' }}
                        disabled={full}
                        onClick={() => decide('rival', line)}
                      >
                        Add as rival<span className="sr">: {line.name}</span>
                      </button>
                      <button
                        type="button"
                        className="btn sm"
                        style={{ flex: 'none' }}
                        onClick={() => decide('merge', line)}
                      >
                        Merge…<span className="sr"> {line.name}</span>
                      </button>
                      <button
                        type="button"
                        className="btn sm ghost"
                        style={{ flex: 'none' }}
                        onClick={() => decide('ignore', line)}
                      >
                        Ignore<span className="sr"> {line.name}</span>
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : view.valid === null ? (
        <Empty title="Not counted yet">
          This week was computed before new names were counted. They come with its next update, after a check
          or a change of the project’s brands.
        </Empty>
      ) : view.valid === 0 ? (
        <Empty title="Not checked">No answer of this week could be read, so no name was counted.</Empty>
      ) : (
        <Empty title="Queue is clear">A name enters the queue when it reaches {QUEUE_BAR}.</Empty>
      )}
      {view.lines.length > SHOWN ? (
        <button type="button" className="btn sm ghost mt12" onClick={() => setAll(!all)}>
          {all ? `Show the first ${SHOWN}` : `Show all ${view.lines.length} names`}
        </button>
      ) : null}
      {full && view.lines.length > 0 ? (
        <p className="small mt12">
          Projects track up to {MAX_RIVALS} rivals.{' '}
          <Link href={`${setupHref}#rivals`}>Remove one on Project setup</Link> to add another.
        </p>
      ) : null}
      <Outcome state={state} />

      {view.doubtful.length > 0 ? (
        <div className="mt16">
          <div className="strong small">Matches in doubt</div>
          {view.doubtful.slice(0, SHOWN).map((doubt) => (
            <div key={doubt.key} className="row between nowrap alias-row">
              <span className="small">
                <b>{doubt.name}</b> {doubt.text}
              </span>
              <Link href={`${setupHref}#${doubt.card}`} className="btn sm ghost" style={{ flex: 'none' }}>
                Edit names<span className="sr"> behind {doubt.name}</span>
              </Link>
            </div>
          ))}
        </div>
      ) : null}
      {view.ignored.length > 0 ? (
        <details className="mt16">
          <summary className="small">Ignored for this project ({view.ignored.length})</summary>
          {view.ignored.map((item) => (
            <div key={item.id} className="row between nowrap alias-row">
              <span className="small">
                <b>{item.name}</b>{' '}
                <span className="muted">
                  {item.reason === 'not_a_brand'
                    ? 'Not a brand, so in no count'
                    : 'Not tracked, still counted'}
                </span>
              </span>
              <ActionButton
                action={restore}
                fields={{ ...ids, ignoredId: item.id }}
                label="Put back"
                className="btn sm ghost"
              />
            </div>
          ))}
        </details>
      ) : null}

      {dialog && doing?.what === 'merge' ? <MergeDialog {...dialog} brands={view.brands} /> : null}
      {dialog && doing?.what === 'ignore' ? (
        <IgnoreDialog
          {...dialog}
          countsFor={view.brands.find((brand) => brand.id === doing.line.countsFor)?.name ?? null}
        />
      ) : null}
      {dialog && doing?.what === 'rival' ? (
        <Modal
          dialogRef={dialogRef}
          title={`Add “${doing.line.name}” as a rival`}
          onClose={closed}
          footer={
            <>
              <button type="button" className="btn" onClick={() => dialogRef.current?.close()}>
                Cancel
              </button>
              <button
                type="button"
                className="btn pri"
                disabled={!rival.ready}
                onClick={() => void rival.save()}
              >
                Add as rival
              </button>
            </>
          }
        >
          <NewRivalFields rival={rival}>
            <div className="small strong mt16">Website, if you know it</div>
            {rival.site ? (
              <p className="small">
                {rival.site.host} <span className="muted">passed its check</span>
              </p>
            ) : (
              <>
                <RivalSiteForm
                  workspaceId={workspaceId}
                  label={`Website of ${doing.line.name}`}
                  button="Check"
                  initial={doing.line.site ?? ''}
                  taken={taken}
                  onAccepted={rival.addSite}
                />
                <p className="small muted mt8">
                  {doing.line.site ? 'The answers cite this site. ' : null}
                  It is saved once it is checked. Without one, pages on the rival’s own site read as other
                  sites’; you can add it later on Project setup.
                </p>
              </>
            )}
          </NewRivalFields>
        </Modal>
      ) : null}
    </div>
  );
}
