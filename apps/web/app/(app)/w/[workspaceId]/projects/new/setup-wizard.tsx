'use client';

import {
  FACT_FIELDS,
  FACT_FIELD_LABELS,
  LANGUAGE_LABELS,
  MARKETS,
  MARKET_LABELS,
  type FactField,
  type Language,
  type LimitKind,
  type Market,
} from '@cq/core';
import { namesToCheck, type AliasInput } from '@cq/onboarding/aliases';
import { INTENT_LABELS, PROMPT_INTENTS, type PromptInput, type PromptIntent } from '@cq/onboarding/prompts';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { AuditStart } from '../../../../../../lib/audits/start';
import { WORKSPACE_MESSAGES } from '../../../../../../lib/workspaces/messages';
import type { SiteCheckView } from '../../../../../../lib/workspaces/setup';
import {
  LANGUAGE_CHOICES,
  MAX_DOMAINS,
  POLL_MS,
  UNREACHABLE,
  aliasRows,
  checksFor,
  displayUrl,
  factRows,
  factsOf,
  fileRequest,
  freshFiled,
  languagesOf,
  namesOf,
  promptKey,
  promptRows,
  questionsFit,
  setupDraft,
  siteOf,
  statusOf,
  tallyPrompts,
  waitingIds,
  wantsDevanagari,
  type AddedPrompt,
  type AliasChoice,
  type AliasRow,
  type Answers,
  type FactChoice,
  type Filed,
  type LanguageChoice,
  type PlanRoom,
  type PromptChoice,
  type RequestStatus,
  type Schedule,
} from '../../../../../../lib/workspaces/wizard';
import {
  fileFactsReadAction,
  fileNameCheckAction,
  fileSiteCheckAction,
  readSetupAction,
  saveSetupAction,
} from '../../../../actions';
import { Icon } from '../../../../shell/icons';
import { Notice } from '../../../../shell/parts';
import { CheckResult, Line, Steps, Waiting } from '../../../../shell/site-check';
import type { SetupFiledState } from '../../../../states';

const STAGES = ['Domain', 'Rivals', 'Aliases', 'Facts sheet', 'Prompts'] as const;
type Stage = 1 | 2 | 3 | 4 | 5;

const MAX_RIVALS = 5;
const CLIENT = 'client';

interface SiteEntry {
  readonly key: string;
  readonly input: string;
  readonly filed: Filed;
}

interface RivalEntry extends SiteEntry {
  /** The name as typed; null keeps the one the check suggests. */
  readonly name: string | null;
  /** The audit's rival it is, by the audit's name for it. */
  readonly from: string | null;
}

/** A domain the audit has had checked: its answer is there from the start. */
const checkedEntry = (key: string, input: string, id: string): SiteEntry => ({
  key,
  input,
  filed: { id, error: null, filedAt: 0 },
});

const PAGE_WORDS: Readonly<Record<string, string>> = { home: 'home', about: 'about', pricing: 'pricing' };
const REASON_WORDS: Readonly<Record<string, string>> = {
  not_found: 'not found',
  robots: 'robots.txt asks us not to read it',
  robots_disallowed: 'robots.txt asks us not to read it',
  timeout: 'it took too long',
  not_html: 'not a web page',
};
const reasonWords = (reason: string | null): string =>
  reason ? (REASON_WORDS[reason] ?? reason.replace(/_/g, ' ')) : 'not read';

function Nav({ onBack, children }: { onBack?: () => void; children: ReactNode }) {
  return (
    <>
      <hr />
      <div className="row between">
        {onBack ? (
          <button type="button" className="btn" onClick={onBack}>
            Back
          </button>
        ) : (
          <span />
        )}
        {children}
      </div>
    </>
  );
}

/** An extra domain or a rival: what was checked, its verdict, and a way to remove it. */
function SiteRow({
  entry,
  status,
  site,
  problem,
  name,
  onRemove,
  removeLabel,
}: {
  entry: SiteEntry;
  status: RequestStatus;
  site: SiteCheckView | null;
  problem: string | null;
  name?: ReactNode;
  onRemove: () => void;
  removeLabel: string;
}) {
  const done = status === 'done' && site !== null;
  const pill =
    problem !== null ? (
      <span className="pill p-down">{problem}</span>
    ) : done ? (
      site.verdict === 'blocked' ? (
        <span className="pill p-down">{site.summary}</span>
      ) : (
        <span className={site.verdict === 'ok' ? 'pill p-up' : 'tag warn'}>
          {site.verdict === 'ok' ? <Icon name="check" size={12} /> : null}
          {site.summary}
        </span>
      )
    ) : status === 'refused' ? (
      <span className="pill p-down">Not checked</span>
    ) : status === 'failed' ? (
      <span className="tag warn">Not checked</span>
    ) : (
      <span className="small muted">{status === 'slow' ? 'Still checking…' : 'Checking…'}</span>
    );
  const notes =
    done && site.verdict !== 'ok'
      ? site.lines.filter((line) => line.tone !== 'ok')
      : status === 'refused'
        ? [{ tone: 'bad' as const, text: entry.filed.error ?? WORKSPACE_MESSAGES.unavailable }]
        : status === 'failed'
          ? [{ tone: 'warn' as const, text: 'We could not check it just now. Remove it and add it again.' }]
          : [];
  return (
    <div style={{ padding: '9px 0', borderBottom: '1px solid var(--line2)' }}>
      <div className="row between">
        <span className="row">
          {name}
          <span className="small muted">
            {site?.host ?? entry.input}
            {site?.path ? ` · product page ${site.path}` : ''}
            {site?.finalHost && site.host && site.finalHost !== site.host
              ? ` · goes to ${site.finalHost}`
              : ''}
          </span>
        </span>
        <span className="row">
          {pill}
          <button type="button" className="iconbtn" aria-label={removeLabel} onClick={onRemove}>
            <Icon name="x" size={16} />
          </button>
        </span>
      </div>
      {notes.length > 0 ? (
        <div className="mt8" aria-live="polite">
          {notes.map((line) => (
            <Line key={line.text} tone={line.tone} text={line.text} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** A rival the audit compared with: setup has its name, and tracking needs its site, checked. */
function AuditRival({
  name,
  site,
  onAdd,
}: {
  name: string;
  site: string | null;
  onAdd: (site: string) => void;
}) {
  const id = useId();
  const [typed, setTyped] = useState(site ?? '');
  return (
    <form
      style={{ padding: '9px 0', borderBottom: '1px solid var(--line2)' }}
      onSubmit={(event) => {
        event.preventDefault();
        if (typed.trim() !== '') onAdd(typed.trim());
      }}
    >
      <label htmlFor={id}>
        <b>{name}</b> <span className="small muted">from the audit</span>
      </label>
      <div className="row nowrap mt8">
        <input
          id={id}
          type="text"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          placeholder="Its domain"
          autoComplete="off"
        />
        <button type="submit" className="btn">
          Check and add
        </button>
      </div>
    </form>
  );
}

/** One brand's aliases: tick boxes, context words for everyday words, and a way to add one. */
function AliasList({
  brand,
  rows,
  onToggle,
  onContext,
  onAdd,
}: {
  brand: string;
  rows: readonly AliasRow[];
  onToggle: (key: string, on: boolean) => void;
  onContext: (key: string, text: string) => void;
  onAdd: (alias: string) => void;
}) {
  const id = useId();
  const [typed, setTyped] = useState('');
  const add = (event: FormEvent) => {
    event.preventDefault();
    const alias = typed.trim().replace(/\s+/g, ' ');
    if (alias === '' || alias.length > 120) return;
    onAdd(alias);
    setTyped('');
  };
  return (
    <>
      {rows.map((row) => (
        <div key={row.key}>
          <label className="check">
            <input
              type="checkbox"
              checked={row.on}
              disabled={row.own}
              onChange={(event) => onToggle(row.key, event.target.checked)}
            />
            <span className={row.devanagari ? 'dev' : undefined} lang={row.devanagari ? 'hi' : undefined}>
              <b>{row.alias}</b>
              <br />
              <span className="small muted" lang="en">
                {row.generic
                  ? `${row.source}. An everyday word: counted only near one of its context words`
                  : row.source}
                {row.matchCase && !row.generic ? ', with this capitalisation' : ''}
              </span>
            </span>
          </label>
          {row.generic && row.on ? (
            <div className="field" style={{ margin: '0 0 8px 28px', maxWidth: 420 }}>
              <label htmlFor={`${id}-${row.key}`} className="small">
                Context words for {row.alias}
              </label>
              <input
                id={`${id}-${row.key}`}
                type="text"
                value={row.contextText}
                placeholder="skincare, moisturiser"
                aria-invalid={row.contextWords.length === 0 ? true : undefined}
                onChange={(event) => onContext(row.key, event.target.value)}
              />
              {row.contextWords.length === 0 ? (
                <span className="err">Add at least one word, or untick it.</span>
              ) : (
                <span className="hint">Separate words with commas.</span>
              )}
            </div>
          ) : null}
        </div>
      ))}
      <form className="row nowrap mt8" onSubmit={add}>
        <input
          type="text"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          placeholder="Another name it goes by"
          aria-label={`Add an alias for ${brand}`}
          maxLength={120}
        />
        <button type="submit" className="btn">
          Add
        </button>
      </form>
    </>
  );
}

/**
 * The prototype's new-project wizard (F8-02 to F8-06): each domain and rival is checked by the
 * worker before it can be saved, aliases and facts are suggested and confirmed, and prompts start
 * from intent templates within the plan's limits. Nothing is saved until "Start tracking". A brand
 * that was audited starts from what the audit knows: its details and checked domains, the rivals, the
 * names its answers use, and its questions as prompts (step 10).
 */
export function SetupWizard({
  workspaceId,
  agency,
  room,
  billingHref,
  audit = null,
}: {
  workspaceId: string;
  agency: boolean;
  room: PlanRoom;
  billingHref: string | null;
  audit?: AuditStart | null;
}) {
  const router = useRouter();
  const ids = useId();
  const nextKey = useRef(0);
  const newKey = () => {
    nextKey.current += 1;
    return `k${nextKey.current}`;
  };
  // The latest of each one-off request: a late answer to an older one is dropped.
  const latest = useRef<{ primary: string | null; names: string | null; facts: string | null }>({
    primary: null,
    names: null,
    facts: null,
  });

  const [stage, setStage] = useState<Stage>(1);
  const [tried, setTried] = useState(false);
  const [domainInput, setDomainInput] = useState(audit?.domains[0] ?? '');
  const [brandName, setBrandName] = useState(audit?.brandName ?? '');
  const [category, setCategory] = useState(audit?.category ?? '');
  const [market, setMarket] = useState<Market>(audit?.market ?? 'IN');
  const [languageChoice, setLanguageChoice] = useState<LanguageChoice>(audit?.language ?? 'en');
  const [audited] = useState<readonly SiteEntry[]>(() =>
    (audit?.checks ?? []).map((check, index) =>
      checkedEntry(`audit${index}`, audit?.domains[index] ?? '', check.id),
    ),
  );
  const [primary, setPrimary] = useState<SiteEntry | null>(audited[0] ?? null);
  const [extras, setExtras] = useState<readonly SiteEntry[]>(audited.slice(1));
  const [extraInput, setExtraInput] = useState('');
  const [rivals, setRivals] = useState<readonly RivalEntry[]>([]);
  const [rivalInput, setRivalInput] = useState('');
  const [nameCheck, setNameCheck] = useState<{ key: string; filed: Filed } | null>(null);
  const [factsRead, setFactsRead] = useState<{ site: string; filed: Filed } | null>(null);
  const [answers, setAnswers] = useState<Answers>(() =>
    Object.fromEntries((audit?.checks ?? []).map((check) => [check.id, check])),
  );
  const [now, setNow] = useState(() => Date.now());
  const [aliasChoices, setAliasChoices] = useState<Record<string, Record<string, AliasChoice>>>({});
  const [aliasAdded, setAliasAdded] = useState<Record<string, string[]>>({});
  const [factChoices, setFactChoices] = useState<Record<string, FactChoice>>({});
  const [factsAdded, setFactsAdded] = useState<{ field: FactField; value: string }[]>([]);
  const [newFact, setNewFact] = useState<{ field: FactField; value: string }>({ field: 'price', value: '' });
  const [promptChoices, setPromptChoices] = useState<Record<string, PromptChoice>>({});
  const [promptsAdded, setPromptsAdded] = useState<AddedPrompt[]>([]);
  const [newPrompt, setNewPrompt] = useState<{
    text: string;
    intent: PromptIntent;
    language: Language | null;
  }>({
    text: '',
    intent: 'discovery',
    language: null,
  });
  const [stageError, setStageError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<{ error: string; limit?: LimitKind } | null>(null);

  // Asking the worker, and asking again every two seconds until each request is answered.
  const file = (run: () => Promise<SetupFiledState>, store: (filed: Filed) => void) =>
    fileRequest(run, store, setNow);

  const tracked = [
    primary?.filed,
    ...extras.map((entry) => entry.filed),
    ...rivals.map((entry) => entry.filed),
  ];
  const waiting = waitingIds([...tracked, nameCheck?.filed ?? null, factsRead?.filed ?? null], answers, now);
  const waitingKey = waiting.join(',');
  useEffect(() => {
    if (waitingKey === '') return;
    let live = true;
    const timer = window.setTimeout(() => {
      void readSetupAction(workspaceId, waitingKey.split(','))
        .then((result) => {
          const fresh = result.answers;
          if (live && fresh) {
            setAnswers((previous) => ({
              ...previous,
              ...Object.fromEntries(fresh.map((answer) => [answer.id, answer])),
            }));
          }
        })
        .catch(() => undefined)
        .finally(() => {
          if (live) setNow(Date.now());
        });
    }, POLL_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [waitingKey, now, workspaceId]);

  // Stage 1: the domain -------------------------------------------------------------------------------
  const languages = languagesOf(languageChoice);
  const primaryStatus = primary ? statusOf(primary.filed, answers, now) : null;
  const primarySite = primary ? siteOf(primary.filed, answers) : null;
  const primaryAccepted =
    primaryStatus === 'done' && primarySite !== null && primarySite.verdict !== 'blocked';
  const brand = brandName.trim().replace(/\s+/g, ' ') || (primaryAccepted ? (primarySite.name ?? '') : '');
  const categoryText = category.trim().replace(/\s+/g, ' ');

  /** A list's new entry shows at once; its answer lands only while it is still listed. */
  const fileInto = <T extends SiteEntry>(
    setList: (update: (current: readonly T[]) => readonly T[]) => void,
    entry: T,
    run: () => Promise<SetupFiledState>,
  ) => {
    setList((current) => [...current, entry]);
    void file(run, (filed) =>
      setList((current) => current.map((item) => (item.key === entry.key ? { ...item, filed } : item))),
    );
  };

  const fileExtra = (typed: string) =>
    fileInto(setExtras, { key: newKey(), input: typed, filed: freshFiled() }, () =>
      fileSiteCheckAction(workspaceId, 'domain', typed),
    );

  const checkDomain = () => {
    const typed = domainInput.trim();
    if (typed === '') {
      setStageError(WORKSPACE_MESSAGES.setupSite);
      return;
    }
    setStageError(null);
    const key = newKey();
    latest.current.primary = key;
    void file(
      () => fileSiteCheckAction(workspaceId, 'domain', typed),
      (filed) => {
        if (latest.current.primary === key) setPrimary({ key, input: typed, filed });
      },
    );
    // An older audit's checks are gone, so its other domains are checked again along with the first.
    if (audit?.checks.length === 0 && typed === audit.domains[0] && extras.length === 0) {
      for (const domain of audit.domains.slice(1)) fileExtra(domain);
    }
  };

  const addExtra = (event: FormEvent) => {
    event.preventDefault();
    const typed = extraInput.trim();
    if (typed === '' || extras.length >= MAX_DOMAINS - 1) return;
    setExtraInput('');
    fileExtra(typed);
  };

  const ownHosts = new Set<string>();
  if (primarySite?.host) ownHosts.add(primarySite.host);
  const extraViews = extras.map((entry) => {
    const status = statusOf(entry.filed, answers, now);
    const site = siteOf(entry.filed, answers);
    let problem: string | null = null;
    if (site?.host && ownHosts.has(site.host)) problem = 'Already added';
    else if (site?.host) ownHosts.add(site.host);
    const ready = status === 'done' && site !== null && site.verdict !== 'blocked' && problem === null;
    return { entry, status, site, problem, ready };
  });

  const checking = (status: RequestStatus) =>
    status === 'filing' || status === 'waiting' || status === 'slow';
  const stage1Problems = {
    domain: !primaryAccepted ? 'Check the domain, and choose the live site if it is blocked.' : null,
    brand: brand === '' || brand.length > 120 ? 'Enter the brand’s name.' : null,
    category:
      categoryText === '' || categoryText.length > 100
        ? 'Enter what the brand sells, such as CRM software.'
        : null,
    extras: extraViews.some((view) => checking(view.status))
      ? 'Wait for the other domains’ checks to finish.'
      : extraViews.some((view) => !view.ready)
        ? 'Remove the other domains that did not pass their check.'
        : null,
  };

  const continueFrom1 = () => {
    setTried(true);
    if (Object.values(stage1Problems).some((problem) => problem !== null) || !primarySite) return;
    const readSite = primarySite.finalHost ?? primarySite.host;
    if (readSite && factsRead?.site !== readSite) {
      setFactChoices({});
      latest.current.facts = readSite;
      void file(
        () => fileFactsReadAction(workspaceId, readSite),
        (filed) => {
          if (latest.current.facts === readSite) setFactsRead({ site: readSite, filed });
        },
      );
    }
    setTried(false);
    setStage(2);
  };

  // Stage 2: rivals --------------------------------------------------------------------------------------
  const fileRival = (typed: string, from: string | null) => {
    if (typed === '' || rivals.length >= MAX_RIVALS) return;
    fileInto(setRivals, { key: newKey(), input: typed, filed: freshFiled(), name: from, from }, () =>
      fileSiteCheckAction(workspaceId, 'rival', typed),
    );
  };
  const addRival = (event: FormEvent) => {
    event.preventDefault();
    const typed = rivalInput.trim();
    if (typed === '' || rivals.length >= MAX_RIVALS) return;
    setRivalInput('');
    fileRival(typed, null);
  };
  /** The audit's rivals that are not on the list, while there is room for them. */
  const waitingRivals =
    rivals.length >= MAX_RIVALS
      ? []
      : (audit?.rivals ?? []).filter((rival) => !rivals.some((entry) => entry.from === rival.name));

  const rivalHosts = new Set<string>();
  const rivalNames = new Set<string>([brand.toLowerCase()]);
  const rivalViews = rivals.map((entry) => {
    const status = statusOf(entry.filed, answers, now);
    const site = siteOf(entry.filed, answers);
    const name = (entry.name ?? site?.name ?? '').trim().replace(/\s+/g, ' ');
    let problem: string | null = null;
    if (site?.host && ownHosts.has(site.host))
      problem = agency ? 'The client’s own domain' : 'Your own domain';
    else if (site?.host && rivalHosts.has(site.host)) problem = 'Already added';
    else if (site?.host) rivalHosts.add(site.host);
    let nameProblem: string | null = null;
    if (status === 'done' && site?.verdict !== 'blocked') {
      if (name === '' || name.length > 120) nameProblem = 'Enter the rival’s name.';
      else if (rivalNames.has(name.toLowerCase())) nameProblem = 'Each brand needs its own name.';
      else rivalNames.add(name.toLowerCase());
    }
    const ready =
      status === 'done' &&
      site !== null &&
      site.verdict !== 'blocked' &&
      problem === null &&
      nameProblem === null;
    return { entry, status, site, name, problem, nameProblem, ready };
  });

  const aliasInputFor = (
    name: string,
    site: SiteCheckView | null,
    answerNames: readonly string[] = [],
  ): AliasInput => ({
    name,
    site: site?.site ?? null,
    title: site?.title ?? null,
    category: categoryText,
    answerNames,
  });
  const clientInput = aliasInputFor(brand, primarySite, audit?.names);
  const rivalInputs = rivalViews.map((view) => ({
    key: view.entry.key,
    input: aliasInputFor(
      view.name,
      view.site,
      audit?.rivals.find((rival) => rival.name === view.entry.from)?.names,
    ),
  }));

  const continueFrom2 = () => {
    if (rivalViews.some((view) => checking(view.status))) {
      setStageError('Wait for the rivals’ checks to finish.');
      return;
    }
    if (rivalViews.some((view) => !view.ready)) {
      setStageError('Fix or remove the flagged rivals first.');
      return;
    }
    setStageError(null);
    const names = [
      ...new Set(
        [clientInput, ...rivalInputs.map((rival) => rival.input)].flatMap((input) => namesToCheck(input)),
      ),
    ].slice(0, 40);
    const key = JSON.stringify({ names, category: categoryText });
    if (names.length > 0 && nameCheck?.key !== key) {
      latest.current.names = key;
      void file(
        () => fileNameCheckAction(workspaceId, brand, names, categoryText),
        (filed) => {
          if (latest.current.names === key) setNameCheck({ key, filed });
        },
      );
    }
    setStage(3);
  };

  // Stage 3: aliases ---------------------------------------------------------------------------------------
  const nameStatus = nameCheck ? statusOf(nameCheck.filed, answers, now) : null;
  const nameResult = namesOf(nameCheck?.filed ?? null, answers);
  const devanagari = wantsDevanagari(market, languages);
  const rowsFor = (key: string, input: AliasInput) =>
    aliasRows(
      input,
      checksFor(input, nameResult),
      { devanagari },
      aliasChoices[key] ?? {},
      aliasAdded[key] ?? [],
    );
  const clientAliases = rowsFor(CLIENT, clientInput);
  const rivalAliases = rivalInputs.map((rival) => ({
    key: rival.key,
    rows: rowsFor(rival.key, rival.input),
  }));
  const choose = (brandKey: string, aliasKey: string, change: AliasChoice) =>
    setAliasChoices((current) => ({
      ...current,
      [brandKey]: { ...current[brandKey], [aliasKey]: { ...current[brandKey]?.[aliasKey], ...change } },
    }));
  const addAlias = (brandKey: string, alias: string) =>
    setAliasAdded((current) => ({ ...current, [brandKey]: [...(current[brandKey] ?? []), alias] }));
  const nameCheckBusy = nameStatus === 'filing' || nameStatus === 'waiting';

  const continueFrom3 = () => {
    const all = [clientAliases, ...rivalAliases.map((rival) => rival.rows)].flat();
    if (all.some((row) => row.on && row.generic && row.contextWords.length === 0)) {
      setStageError('Give each everyday word at least one context word, or untick it.');
      return;
    }
    setStageError(null);
    setStage(4);
  };

  // Stage 4: the facts sheet ----------------------------------------------------------------------------
  const factsStatus = factsRead ? statusOf(factsRead.filed, answers, now) : null;
  const factsResult = factsOf(factsRead?.filed ?? null, answers);
  const facts = factRows(factsResult, factChoices, factsAdded);
  const factsBusy = factsStatus === 'filing' || factsStatus === 'waiting';
  const factsSite = factsRead?.site ?? primarySite?.host ?? 'the site';
  const addFact = (event: FormEvent) => {
    event.preventDefault();
    const value = newFact.value.trim().replace(/\s+/g, ' ');
    if (value === '' || value.length > 500) return;
    setFactsAdded((current) => [...current, { field: newFact.field, value }]);
    setNewFact({ field: newFact.field, value: '' });
  };

  // Stage 5: prompts -----------------------------------------------------------------------------------------
  const promptInput: PromptInput = {
    brand,
    category: categoryText,
    market,
    languages,
    rivals: rivalViews.map((view) => view.name).filter((name) => name !== ''),
    aliases: clientAliases
      .filter((row) => row.on)
      .map((row) => ({ alias: row.alias, matchCase: row.matchCase })),
  };
  const prompts = promptRows(promptInput, promptChoices, promptsAdded, audit);
  const tally = tallyPrompts(prompts, room);
  const choosePrompt = (key: string, change: PromptChoice) =>
    setPromptChoices((current) => ({ ...current, [key]: { ...current[key], ...change } }));
  const addPrompt = (event: FormEvent) => {
    event.preventDefault();
    const text = newPrompt.text.trim().replace(/\s+/g, ' ');
    if (text === '' || text.length > 500) return;
    const language = newPrompt.language ?? languages[0] ?? 'en';
    setPromptsAdded((current) => [...current, { text, intent: newPrompt.intent, language }]);
    choosePrompt(promptKey(text), { on: true });
    setNewPrompt({ ...newPrompt, text: '' });
  };

  const startTracking = async () => {
    setSaving(true);
    setSaveError(null);
    const draft = setupDraft({
      brandName: brand,
      market,
      languages,
      domains: [primary?.filed.id, ...extraViews.map((view) => view.entry.filed.id)].filter(
        (id): id is string => typeof id === 'string',
      ),
      aliases: clientAliases,
      rivals: rivalViews.map((view, index) => ({
        name: view.name,
        requestId: view.entry.filed.id ?? '',
        aliases: rivalAliases[index]?.rows ?? [],
      })),
      facts,
      prompts,
    });
    try {
      const result = await saveSetupAction(workspaceId, draft, audit?.auditId);
      if (result.projectId) {
        router.push(`/w/${workspaceId}/projects/${result.projectId}`);
        return;
      }
      setSaveError({ error: result.error ?? WORKSPACE_MESSAGES.unavailable, limit: result.limit });
    } catch {
      setSaveError({ error: UNREACHABLE });
    }
    setSaving(false);
  };

  const go = (next: Stage) => {
    setStageError(null);
    setStage(next);
  };
  const error = stageError ? (
    <div className="banner bad mt12" role="alert">
      <Icon name="warn" />
      <div className="t">{stageError}</div>
    </div>
  ) : null;

  let body: ReactNode;
  if (stage === 1) {
    const marked = (problem: string | null) => tried && problem !== null;
    body = (
      <div className="card">
        <div className="grid g2">
          <div className="field">
            <label htmlFor={`${ids}-domain`}>Domain</label>
            <input
              id={`${ids}-domain`}
              type="text"
              value={domainInput}
              placeholder="brand.com"
              autoComplete="off"
              aria-invalid={marked(stage1Problems.domain) ? true : undefined}
              onChange={(event) => {
                setDomainInput(event.target.value);
                latest.current.primary = null;
                setPrimary(null);
              }}
            />
          </div>
          <div className="field">
            <label htmlFor={`${ids}-brand`}>Brand name</label>
            <input
              id={`${ids}-brand`}
              type="text"
              value={brandName}
              placeholder={primaryAccepted && primarySite.name ? primarySite.name : 'Brand'}
              maxLength={120}
              aria-invalid={marked(stage1Problems.brand) ? true : undefined}
              onChange={(event) => setBrandName(event.target.value)}
            />
            {marked(stage1Problems.brand) ? <span className="err">{stage1Problems.brand}</span> : null}
          </div>
        </div>
        <div className="grid g3">
          <div className="field">
            <label htmlFor={`${ids}-category`}>Category</label>
            <input
              id={`${ids}-category`}
              type="text"
              value={category}
              placeholder="CRM software"
              maxLength={100}
              aria-invalid={marked(stage1Problems.category) ? true : undefined}
              onChange={(event) => setCategory(event.target.value)}
            />
            {marked(stage1Problems.category) ? <span className="err">{stage1Problems.category}</span> : null}
          </div>
          <div className="field">
            <label htmlFor={`${ids}-market`}>Market</label>
            <select
              id={`${ids}-market`}
              value={market}
              onChange={(event) => setMarket(event.target.value as Market)}
            >
              {MARKETS.map((option) => (
                <option key={option} value={option}>
                  {MARKET_LABELS[option]}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`${ids}-language`}>Language</label>
            <select
              id={`${ids}-language`}
              value={languageChoice}
              onChange={(event) => setLanguageChoice(event.target.value as LanguageChoice)}
            >
              {LANGUAGE_CHOICES.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        {primary && primary === audited[0] ? (
          <Notice tone="acc" icon="check">
            {primary.input} was checked for the audit, so it needs no new check.
          </Notice>
        ) : null}
        {primary && primaryStatus ? (
          <CheckResult
            status={primaryStatus}
            filed={primary.filed}
            site={primarySite}
            input={primary.input}
          />
        ) : null}
        <div className="row mt12">
          <button
            type="button"
            className="btn"
            onClick={checkDomain}
            disabled={primaryStatus === 'filing' || primaryStatus === 'waiting'}
          >
            <Icon name="globe" size={16} />
            Check domain
          </button>
          <span className="small muted">
            DNS lookup, then an HTTPS fetch that follows redirects and records the final domain.
          </span>
        </div>
        {primaryAccepted ? (
          <div className="mt16">
            <p className="small muted">
              Other domains that are {agency ? 'the client’s' : 'yours'}, such as country sites. Optional;
              each is checked the same way.
            </p>
            {extraViews.map((view) => (
              <SiteRow
                key={view.entry.key}
                entry={view.entry}
                status={view.status}
                site={view.site}
                problem={view.problem}
                removeLabel={`Remove ${view.site?.host ?? view.entry.input}`}
                onRemove={() =>
                  setExtras((current) => current.filter((entry) => entry.key !== view.entry.key))
                }
              />
            ))}
            <form className="row nowrap mt8" onSubmit={addExtra}>
              <input
                type="text"
                value={extraInput}
                onChange={(event) => setExtraInput(event.target.value)}
                placeholder="brand.co.uk"
                aria-label="Another domain"
                autoComplete="off"
              />
              <button type="submit" className="btn" disabled={extras.length >= MAX_DOMAINS - 1}>
                Check and add
              </button>
            </form>
            {marked(stage1Problems.extras) ? (
              <p className="small mt8" style={{ color: 'var(--bad)' }}>
                {stage1Problems.extras}
              </p>
            ) : null}
          </div>
        ) : null}
        {error}
        <Nav>
          <button type="button" className="btn pri" onClick={continueFrom1} disabled={!primaryAccepted}>
            Continue
          </button>
        </Nav>
      </div>
    );
  } else if (stage === 2) {
    body = (
      <div className="card">
        <p className="small muted mb12">
          Up to 5 rivals. Each is checked like your domain: paths become product pages, typos are flagged, and
          social profiles are rejected.
        </p>
        {rivalViews.length === 0 && waitingRivals.length === 0 ? (
          <p className="muted small">
            No rivals yet. Rivals are optional; answers are still read for every brand they name.
          </p>
        ) : (
          rivalViews.map((view) => (
            <div key={view.entry.key}>
              <SiteRow
                entry={view.entry}
                status={view.status}
                site={view.site}
                problem={view.problem}
                removeLabel={`Remove ${view.name || view.entry.input}`}
                onRemove={() =>
                  setRivals((current) => current.filter((entry) => entry.key !== view.entry.key))
                }
                name={
                  view.status === 'done' && view.site?.verdict !== 'blocked' ? (
                    <input
                      type="text"
                      value={view.entry.name ?? view.site?.name ?? ''}
                      aria-label={`Name of the rival at ${view.site?.host ?? view.entry.input}`}
                      aria-invalid={view.nameProblem ? true : undefined}
                      maxLength={120}
                      style={{
                        width: 200,
                        minHeight: 34,
                        padding: '5px 10px',
                        fontSize: 14,
                        fontWeight: 600,
                      }}
                      onChange={(event) =>
                        setRivals((current) =>
                          current.map((entry) =>
                            entry.key === view.entry.key ? { ...entry, name: event.target.value } : entry,
                          ),
                        )
                      }
                    />
                  ) : (
                    <b>{view.entry.input}</b>
                  )
                }
              />
              {view.nameProblem ? (
                <p className="small" style={{ color: 'var(--bad)' }}>
                  {view.nameProblem}
                </p>
              ) : null}
            </div>
          ))
        )}
        {waitingRivals.map((rival) => (
          <AuditRival
            key={rival.name}
            name={rival.name}
            site={rival.site}
            onAdd={(site) => fileRival(site, rival.name)}
          />
        ))}
        <form className="row nowrap mt12" onSubmit={addRival}>
          <input
            type="text"
            value={rivalInput}
            onChange={(event) => setRivalInput(event.target.value)}
            placeholder="rival.com, or https://rival.com/product"
            aria-label="Rival domain"
            autoComplete="off"
          />
          <button type="submit" className="btn" disabled={rivals.length >= MAX_RIVALS}>
            Check and add
          </button>
        </form>
        {error}
        <Nav onBack={() => go(1)}>
          <button type="button" className="btn pri" onClick={continueFrom2}>
            Continue
          </button>
        </Nav>
      </div>
    );
  } else if (stage === 3) {
    body = (
      <div className="card">
        <p className="small muted mb12">
          Suggested from the site title
          {audit ? ', the brand name and the audit’s answers' : ' and the brand name'}
          {devanagari ? ', plus Devanagari transliterations' : ''}. Confirm the ones that should count as{' '}
          {brand}.
        </p>
        {nameCheckBusy ? (
          <div className="callout mb12" aria-live="polite">
            <Waiting text="Checking the names for Devanagari spellings and everyday words…" />
          </div>
        ) : nameStatus === 'slow' ? (
          <div className="callout mb12" aria-live="polite">
            <Waiting text="Still checking the names. You can wait, or continue without these suggestions." />
          </div>
        ) : nameStatus === 'refused' ? (
          <Notice tone="warn" icon="warn">
            {nameCheck?.filed.error ?? WORKSPACE_MESSAGES.unavailable}
          </Notice>
        ) : nameStatus === 'failed' || (nameResult && nameResult.llm !== 'ok') ? (
          <Notice tone="warn" icon="warn">
            Devanagari spellings and the everyday-word check are not available right now, so they are not
            checked. Add any spellings you know below.
          </Notice>
        ) : null}
        <AliasList
          brand={brand}
          rows={clientAliases}
          onToggle={(key, on) => choose(CLIENT, key, { on })}
          onContext={(key, text) => choose(CLIENT, key, { contextText: text })}
          onAdd={(alias) => addAlias(CLIENT, alias)}
        />
        {rivalViews.map((view, index) => (
          <div key={view.entry.key} className="mt16">
            <hr />
            <h3 className="mb8">{view.name}</h3>
            <AliasList
              brand={view.name}
              rows={rivalAliases[index]?.rows ?? []}
              onToggle={(key, on) => choose(view.entry.key, key, { on })}
              onContext={(key, text) => choose(view.entry.key, key, { contextText: text })}
              onAdd={(alias) => addAlias(view.entry.key, alias)}
            />
          </div>
        ))}
        <p className="small muted mt12">
          Any prompt containing a confirmed alias is branded and kept out of the headline numbers.
        </p>
        {error}
        <Nav onBack={() => go(2)}>
          <button type="button" className="btn pri" onClick={continueFrom3} disabled={nameCheckBusy}>
            Continue
          </button>
        </Nav>
      </div>
    );
  } else if (stage === 4) {
    const notRead = factsResult?.pages.filter((page) => page.status === 'not_checked') ?? [];
    body = (
      <div className="card">
        <p className="small muted mb12">
          Pre-filled by AI from {factsSite}. Wrong-fact alerts compare engine answers with these, so confirm
          or correct each one. Facts the model was unsure of start unchecked.
        </p>
        {factsBusy || factsStatus === 'slow' ? (
          <div className="callout mb12" aria-live="polite">
            <Waiting
              text={
                factsStatus === 'slow'
                  ? `Still reading ${factsSite}. You can wait, or continue and add facts yourself.`
                  : `Reading ${factsSite}’s home, about and pricing pages…`
              }
            />
          </div>
        ) : factsStatus === 'refused' ? (
          <Notice tone="warn" icon="warn">
            {factsRead?.filed.error ?? WORKSPACE_MESSAGES.unavailable}
          </Notice>
        ) : factsStatus === 'failed' ||
          factsResult?.llm === 'unavailable' ||
          factsResult?.llm === 'invalid' ? (
          <Notice tone="warn" icon="warn">
            The facts could not be pre-filled just now, so none are checked. Add the ones you know below.
          </Notice>
        ) : factsResult?.llm === 'no_pages' ? (
          <Notice tone="warn" icon="warn">
            We could not read {factsSite}’s pages, so nothing is pre-filled. Add the facts you know below.
          </Notice>
        ) : factsResult && factsResult.facts.length === 0 ? (
          <Notice tone="info" icon="info">
            Nothing on {factsSite}’s pages read as a price, plan, location, service or founding year. Add the
            facts you know below.
          </Notice>
        ) : null}
        {notRead.length > 0 && factsResult?.llm !== 'no_pages' ? (
          <p className="small muted mb8">
            Not checked:{' '}
            {notRead
              .map((page) => `the ${PAGE_WORDS[page.page] ?? page.page} page (${reasonWords(page.reason)})`)
              .join('; ')}
            .
          </p>
        ) : null}
        {facts.length > 0 ? (
          <div className="tblwrap">
            <table className="tbl">
              <tbody>
                {facts.map((fact, index) => (
                  <tr key={fact.key}>
                    <td style={{ width: 40 }}>
                      <input
                        type="checkbox"
                        aria-label={`Confirm ${FACT_FIELD_LABELS[fact.field]}: ${fact.value}`}
                        checked={fact.on}
                        style={{ width: 18, height: 18, accentColor: 'var(--acc)' }}
                        onChange={(event) =>
                          fact.manual
                            ? setFactsAdded((current) =>
                                event.target.checked
                                  ? current
                                  : current.filter((_, at) => `added:${at}` !== fact.key),
                              )
                            : setFactChoices((current) => ({
                                ...current,
                                [fact.key]: { ...current[fact.key], on: event.target.checked },
                              }))
                        }
                      />
                    </td>
                    <td className="small muted">
                      {FACT_FIELD_LABELS[fact.field]}
                      {!fact.sure ? (
                        <>
                          <br />
                          <span className="tag warn">Not sure: check</span>
                        </>
                      ) : null}
                    </td>
                    <td>
                      <input
                        type="text"
                        value={fact.value}
                        aria-label={`${FACT_FIELD_LABELS[fact.field]} ${index + 1}`}
                        maxLength={500}
                        style={{ minHeight: 36, padding: '6px 10px', fontSize: 14 }}
                        onChange={(event) =>
                          fact.manual
                            ? setFactsAdded((current) =>
                                current.map((added, at) =>
                                  `added:${at}` === fact.key
                                    ? { ...added, value: event.target.value }
                                    : added,
                                ),
                              )
                            : setFactChoices((current) => ({
                                ...current,
                                [fact.key]: { ...current[fact.key], value: event.target.value },
                              }))
                        }
                      />
                    </td>
                    <td className="small muted url">
                      {fact.sourceUrl
                        ? `from ${displayUrl(fact.sourceUrl)}`
                        : fact.manual
                          ? 'Added by you'
                          : 'Edited by you'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        <form className="row nowrap mt12" onSubmit={addFact}>
          <select
            aria-label="Kind of fact"
            value={newFact.field}
            style={{ width: 160 }}
            onChange={(event) => setNewFact({ ...newFact, field: event.target.value as FactField })}
          >
            {FACT_FIELDS.map((field) => (
              <option key={field} value={field}>
                {FACT_FIELD_LABELS[field]}
              </option>
            ))}
          </select>
          <input
            type="text"
            value={newFact.value}
            maxLength={500}
            placeholder="₹1,499 a month"
            aria-label="Fact"
            onChange={(event) => setNewFact({ ...newFact, value: event.target.value })}
          />
          <button type="submit" className="btn">
            Add fact
          </button>
        </form>
        <Nav onBack={() => go(3)}>
          <button type="button" className="btn pri" onClick={() => go(5)} disabled={factsBusy}>
            Continue
          </button>
        </Nav>
      </div>
    );
  } else {
    const languageWords = languages.map((language) => LANGUAGE_LABELS[language]).join(' and ');
    body = (
      <div className="card">
        <div className="row between mb12">
          <p className="small muted">
            {questionsFit(promptInput, audit)
              ? 'Imported from the audit’s questions.'
              : `Suggested by intent, for ${MARKET_LABELS[market]} in ${languageWords}.`}{' '}
            Each runs weekly
            {room.daily ? ' unless you make it daily' : ''}.
          </p>
          <span className="small">
            <b>{tally.selected}</b> selected ·{' '}
            {room.promptsLeft === null ? 'no limit' : `${room.promptsLeft} left`} on {room.name}
            {room.daily && room.dailyLeft !== null ? ` · ${room.dailyLeft} daily left` : ''}
          </span>
        </div>
        <div
          style={{
            maxHeight: 380,
            overflow: 'auto',
            border: '1px solid var(--line)',
            borderRadius: 10,
            padding: '2px 12px',
          }}
        >
          {prompts.map((prompt) => (
            <div key={prompt.key} className="row between nowrap">
              <label className="check" style={{ flex: 1 }}>
                <input
                  type="checkbox"
                  checked={prompt.on}
                  onChange={(event) => choosePrompt(prompt.key, { on: event.target.checked })}
                />
                <span lang={prompt.language === 'hi' ? 'hi' : undefined}>
                  {prompt.text}{' '}
                  <span className="tag b" lang="en">
                    {INTENT_LABELS[prompt.intent]}
                  </span>
                  {prompt.branded ? (
                    <>
                      {' '}
                      <span className="tag info" lang="en">
                        Branded
                      </span>
                    </>
                  ) : null}
                  {languages.length > 1 ? (
                    <>
                      {' '}
                      <span className="tag" lang="en">
                        {LANGUAGE_LABELS[prompt.language]}
                      </span>
                    </>
                  ) : null}
                </span>
              </label>
              {room.daily && prompt.on ? (
                <select
                  aria-label={`Schedule for “${prompt.text}”`}
                  value={prompt.schedule}
                  style={{ width: 110, minHeight: 34, padding: '4px 8px', fontSize: 14 }}
                  onChange={(event) => choosePrompt(prompt.key, { schedule: event.target.value as Schedule })}
                >
                  <option value="weekly">Weekly</option>
                  <option value="daily">Daily</option>
                </select>
              ) : null}
            </div>
          ))}
        </div>
        <form className="row nowrap mt12" onSubmit={addPrompt}>
          <input
            type="text"
            value={newPrompt.text}
            maxLength={500}
            placeholder="A question buyers ask"
            aria-label="Add a prompt"
            onChange={(event) => setNewPrompt({ ...newPrompt, text: event.target.value })}
          />
          <select
            aria-label="Intent"
            value={newPrompt.intent}
            style={{ width: 150 }}
            onChange={(event) => setNewPrompt({ ...newPrompt, intent: event.target.value as PromptIntent })}
          >
            {PROMPT_INTENTS.map((intent) => (
              <option key={intent} value={intent}>
                {INTENT_LABELS[intent]}
              </option>
            ))}
          </select>
          {languages.length > 1 ? (
            <select
              aria-label="Language"
              value={newPrompt.language ?? languages[0]}
              style={{ width: 130 }}
              onChange={(event) => setNewPrompt({ ...newPrompt, language: event.target.value as Language })}
            >
              {languages.map((language) => (
                <option key={language} value={language}>
                  {LANGUAGE_LABELS[language]}
                </option>
              ))}
            </select>
          ) : null}
          <button type="submit" className="btn">
            Add
          </button>
        </form>
        <div className={`banner ${tally.nonBranded < 25 ? 'warn' : 'acc'} mt12`}>
          <Icon name={tally.nonBranded < 25 ? 'warn' : 'info'} />
          <div className="t">
            <b>
              {tally.nonBranded} non-branded prompts
              {tally.mdcPoints === null
                ? '.'
                : `: changes under about ${tally.mdcPoints.toFixed(1)} points will read as normal swing.`}
            </b>{' '}
            {tally.nonBranded < 25 ? 'Add prompts later to see smaller moves.' : ''}
          </div>
        </div>
        {tally.over > 0 ? (
          <div className="banner bad" role="alert">
            <Icon name="warn" />
            <div className="t">
              That’s {tally.over} more than your plan has left. Deselect some, or upgrade.
            </div>
            {billingHref ? (
              <Link href={billingHref} className="btn sm">
                See plans
              </Link>
            ) : null}
          </div>
        ) : null}
        {tally.dailyOver > 0 ? (
          <div className="banner bad" role="alert">
            <Icon name="warn" />
            <div className="t">
              That’s {tally.dailyOver} more daily prompts than your plan has left. Make some weekly.
            </div>
          </div>
        ) : null}
        {saveError ? (
          <div className="banner bad" role="alert">
            <Icon name="warn" />
            <div className="t">{saveError.error}</div>
            {saveError.limit && billingHref ? (
              <Link href={billingHref} className="btn sm">
                See plans
              </Link>
            ) : null}
          </div>
        ) : null}
        <Nav onBack={() => go(4)}>
          <button
            type="button"
            className="btn pri"
            onClick={() => void startTracking()}
            disabled={saving || tally.selected === 0 || tally.over > 0 || tally.dailyOver > 0}
          >
            {saving ? 'Starting…' : 'Start tracking'}
          </button>
        </Nav>
      </div>
    );
  }

  return (
    <>
      <Steps label="Setup steps" stages={STAGES} stage={stage} />
      {body}
    </>
  );
}
