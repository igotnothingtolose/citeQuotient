'use client';

import { namesToCheck, type AliasInput } from '@cq/onboarding/aliases';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import { WORKSPACE_MESSAGES } from '../../../lib/workspaces/messages';
import type { RivalDraft } from '../../../lib/workspaces/rivals';
import type { SiteCheckView } from '../../../lib/workspaces/setup';
import {
  NEEDS_CONTEXT,
  UNREACHABLE,
  aliasRows,
  askWorker,
  checksFor,
  confirmedAliases,
  lacksContext,
  namesOf,
  siteOf,
  type AliasChoice,
  type AliasRow,
  type Asked,
} from '../../../lib/workspaces/wizard';
import { addRivalAction, fileNameCheckAction, fileSiteCheckAction, readSetupAction } from '../actions';
import type { FormState, SetupFiledState } from '../states';
import { AliasList, NameCheckState } from './alias-list';
import { Modal } from './dialog';
import { CheckResult } from './site-check';

/*
 * Adding a rival to a tracked project (step 11; F4-07, F8-03, F8-04), as guided setup does it: its
 * website is checked by the worker before it can be saved, and the names that count as it are
 * suggested and confirmed first, because a missed or loose name makes every gap wrong.
 */

const pause = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));
const tidy = (value: string) => value.trim().replace(/\s+/g, ' ');

/** Asks the worker. A newer question drops an older one's answer, and so does leaving the page. */
function useWorker(workspaceId: string) {
  const turn = useRef(0);
  useEffect(
    () => () => {
      turn.current += 1;
    },
    [],
  );
  return (file: () => Promise<SetupFiledState>, show: (asked: Asked) => void): Promise<Asked | null> => {
    turn.current += 1;
    const mine = turn.current;
    return askWorker(
      file,
      {
        read: (ids) => readSetupAction(workspaceId, ids),
        wait: pause,
        live: () => turn.current === mine,
      },
      show,
    );
  };
}

/** A rival's website once its check accepted it. */
export interface CheckedSite {
  readonly requestId: string;
  readonly site: SiteCheckView;
}

/** The prototype's "rival.com, Check and add": what was typed is checked like the client's own domain. */
export function RivalSiteForm({
  workspaceId,
  label,
  button = 'Check and add',
  initial = '',
  taken,
  onAsked,
  onAccepted,
}: {
  workspaceId: string;
  label: string;
  button?: string;
  /** A website to start with: the one the answers cite by the rival's name. */
  initial?: string;
  /** Websites that cannot be this rival's, with why: the client's own, and other rivals'. */
  taken: Readonly<Record<string, string>>;
  /** A check starts, so what the card said about the last change is out of date. */
  onAsked?: () => void;
  onAccepted: (checked: CheckedSite) => void;
}) {
  const ask = useWorker(workspaceId);
  const [typed, setTyped] = useState(initial);
  const [check, setCheck] = useState<{ readonly input: string; readonly asked: Asked } | null>(null);
  const site = check ? siteOf(check.asked.filed, check.asked.answers) : null;
  const refusal = site?.host ? taken[site.host] : undefined;
  const busy = check?.asked.status === 'filing' || check?.asked.status === 'waiting';

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = tidy(typed);
    if (input === '' || busy) return;
    onAsked?.();
    const asked = await ask(
      () => fileSiteCheckAction(workspaceId, 'rival', input),
      (now) => setCheck({ input, asked: now }),
    );
    const answer = asked && siteOf(asked.filed, asked.answers);
    if (!asked?.filed.id || !answer || answer.verdict === 'blocked') return;
    if (answer.host && taken[answer.host]) return;
    onAccepted({ requestId: asked.filed.id, site: answer });
  };

  return (
    <>
      <form className="row nowrap mt12" onSubmit={(event) => void submit(event)}>
        <input
          type="text"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          placeholder="rival.com"
          aria-label={label}
          maxLength={500}
          autoComplete="off"
          spellCheck={false}
          required
        />
        <button type="submit" className="btn" style={{ flex: 'none' }} disabled={busy}>
          {button}
        </button>
      </form>
      {refusal ? (
        <div className="banner bad mt12" role="alert">
          <div className="t">{refusal}</div>
        </div>
      ) : check ? (
        <CheckResult status={check.asked.status} filed={check.asked.filed} site={site} input={check.input} />
      ) : null}
    </>
  );
}

/** What a new rival starts from: its checked website and the name its page suggests. */
export interface RivalStart {
  readonly name: string;
  readonly checked: CheckedSite | null;
}

/** A rival about to be added: its name, and the names that will count as it. */
export function useNewRival({
  workspaceId,
  projectId,
  devanagari,
  onAdded,
}: {
  workspaceId: string;
  projectId: string;
  /** Whether answers may be in Hindi, so Devanagari spellings matter. */
  devanagari: boolean;
  onAdded: (notice: string) => void;
}) {
  const ask = useWorker(workspaceId);
  const [start, setStart] = useState<RivalStart | null>(null);
  const [name, setName] = useState('');
  /** The name as it is now, for a website whose check comes back later. */
  const typed = useRef('');
  const [check, setCheck] = useState<{ readonly name: string; readonly asked: Asked } | null>(null);
  const [choices, setChoices] = useState<Readonly<Record<string, AliasChoice>>>({});
  const [added, setAdded] = useState<readonly string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const inputFor = (named: string, from: RivalStart | null): AliasInput => ({
    name: named,
    site: from?.checked?.site.site ?? null,
    title: from?.checked?.site.title ?? null,
  });
  const checkNames = (named: string, from: RivalStart | null) => {
    const names = namesToCheck(inputFor(named, from));
    if (names.length === 0) return;
    void ask(
      () => fileNameCheckAction(workspaceId, named, names, null),
      (now) => setCheck({ name: named, asked: now }),
    );
  };
  const rename = (next: string) => {
    typed.current = next;
    setName(next);
  };
  const begin = (from: RivalStart | null) => {
    setStart(from);
    rename(from?.name ?? '');
    setCheck(null);
    setChoices({});
    setAdded([]);
    setSaving(false);
    setError(null);
    if (from) checkNames(tidy(from.name), from);
  };

  const input = inputFor(tidy(name), start);
  const answer = check ? namesOf(check.asked.filed, check.asked.answers) : null;
  const rows: readonly AliasRow[] =
    input.name === '' ? [] : aliasRows(input, checksFor(input, answer), { devanagari }, choices, added);
  const checking = check?.asked.status === 'filing' || check?.asked.status === 'waiting';

  const save = async () => {
    if (lacksContext(rows)) {
      setError(NEEDS_CONTEXT);
      return;
    }
    const draft: RivalDraft = {
      name: input.name,
      requestId: start?.checked?.requestId ?? null,
      aliases: confirmedAliases(rows),
    };
    setSaving(true);
    setError(null);
    const result = await addRivalAction(workspaceId, projectId, draft).catch((): FormState => ({
      error: UNREACHABLE,
    }));
    if (result.notice) {
      begin(null);
      onAdded(result.notice);
    } else {
      setSaving(false);
      setError(result.error ?? WORKSPACE_MESSAGES.unavailable);
    }
  };

  return {
    open: start !== null,
    begin,
    cancel: () => begin(null),
    /** Its checked website, which comes after its name when a rival starts from an answer. */
    site: start?.checked?.site ?? null,
    addSite: (checked: CheckedSite) => {
      const named = tidy(typed.current);
      const from = { name: named, checked };
      setStart(from);
      // Its address and title may suggest names nobody has checked yet.
      const asked = namesToCheck(inputFor(named, null));
      if (namesToCheck(inputFor(named, from)).some((suggested) => !asked.includes(suggested)))
        checkNames(named, from);
    },
    name,
    rename,
    /** Once another name is typed, its own spellings are checked. */
    settle: () => {
      if (input.name !== '' && input.name !== check?.name) checkNames(input.name, start);
    },
    rows,
    nameCheck: check
      ? {
          status: check.asked.status,
          error: check.asked.filed.error,
          checked: answer === null || answer.llm === 'ok',
        }
      : null,
    choose: (key: string, change: AliasChoice) =>
      setChoices((current) => ({ ...current, [key]: { ...current[key], ...change } })),
    addName: (alias: string) => setAdded((current) => [...current, alias]),
    ready: input.name !== '' && !checking && !saving,
    save,
    error,
  };
}

/** What a rival is added with: its name and the names that count as it (F8-04). */
export function NewRivalFields({
  rival,
  children,
}: {
  rival: ReturnType<typeof useNewRival>;
  /** What else can be settled before it is added. */
  children?: ReactNode;
}) {
  const nameId = useId();
  const named = tidy(rival.name);
  return (
    <>
      <div className="field">
        <label htmlFor={nameId}>Name</label>
        <input
          id={nameId}
          type="text"
          value={rival.name}
          maxLength={120}
          autoComplete="off"
          onChange={(event) => rival.rename(event.target.value)}
          onBlur={rival.settle}
        />
      </div>
      {rival.nameCheck ? <NameCheckState {...rival.nameCheck} /> : null}
      {named === '' ? null : (
        <>
          <p className="small muted">Confirm the names that should count as {named}.</p>
          <AliasList
            brand={named}
            rows={rival.rows}
            onToggle={(key, on) => rival.choose(key, { on })}
            onContext={(key, contextText) => rival.choose(key, { contextText })}
            onAdd={rival.addName}
          />
        </>
      )}
      {children}
      {rival.error ? (
        <div className="banner bad mt12" role="alert">
          <div className="t">{rival.error}</div>
        </div>
      ) : null}
    </>
  );
}

/** The step before a rival is added on Project setup, once its website passed its check. */
export function NewRivalPanel({
  rival,
  onCancel,
}: {
  rival: ReturnType<typeof useNewRival>;
  onCancel: () => void;
}) {
  return (
    <div className="callout mt12">
      <NewRivalFields rival={rival} />
      <div className="row mt12">
        <button type="button" className="btn pri" disabled={!rival.ready} onClick={() => void rival.save()}>
          Add {tidy(rival.name) || 'rival'}
        </button>
        <button type="button" className="btn ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/**
 * "Add “Ledgerly” as a rival": a name the answers use becomes a rival, from the new-brand queue (step 11
 * section 4.4) and from its alert (step 14; F7-03). Its website can wait, so it is asked for last.
 */
export function RivalDialog({
  dialogRef,
  workspaceId,
  name,
  site = null,
  taken,
  rival,
  onClose,
}: {
  dialogRef: RefObject<HTMLDialogElement | null>;
  workspaceId: string;
  /** The name as the answers use it. */
  name: string;
  /** The website the answers cite by that name. */
  site?: string | null;
  /** Websites it cannot be given, with why. */
  taken: Readonly<Record<string, string>>;
  rival: ReturnType<typeof useNewRival>;
  onClose: () => void;
}) {
  return (
    <Modal
      dialogRef={dialogRef}
      title={`Add “${name}” as a rival`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={() => dialogRef.current?.close()}>
            Cancel
          </button>
          <button type="button" className="btn pri" disabled={!rival.ready} onClick={() => void rival.save()}>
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
              label={`Website of ${name}`}
              button="Check"
              initial={site ?? ''}
              taken={taken}
              onAccepted={rival.addSite}
            />
            <p className="small muted mt8">
              {site ? 'The answers cite this site. ' : null}
              It is saved once it is checked. Without one, pages on the rival’s own site read as other sites’;
              you can add it later on Project setup.
            </p>
          </>
        )}
      </NewRivalFields>
    </Modal>
  );
}
