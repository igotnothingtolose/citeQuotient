import { ENGINE_NAMES, engineWords, listWords, plural } from '@cq/audit';
import {
  ENGINES,
  cutText,
  formatPercent,
  type AlertCadence,
  type AlertTelling,
  type FactField,
} from '@cq/core';
import type { EngineChangedFacts, Finding, NewRivalFacts, SovDropFacts, WrongFactFacts } from './finding';
import { amountIn, amountWords, type Amount } from './money';

/**
 * An alert in words (F7-06): what happened with its numbers, the swing it was judged against, and what
 * can be done about it. The three rules' sentences are the ones the requirements give as samples.
 */

/** Something a reader can go to: a page of the app, from its own root. */
export interface AlertLink {
  readonly label: string;
  readonly path: string;
}

export interface AlertWords {
  /** Whom it is about: "Corvana CRM · Google AI Mode". */
  readonly head: string;
  /** What happened, as it follows the head and a colon: "share of voice fell from 18% to 9% …". */
  readonly text: string;
  /** What we ask about it, when it is a question. */
  readonly ask: string | null;
  /** The evidence first, then the place to act. */
  readonly links: readonly AlertLink[];
  /** The subject of an email that tells this alone. */
  readonly subject: string;
}

/** Where an alert was found; an engine's note belongs to the agency and to no one project. */
export interface AlertPlace {
  readonly workspace: string;
  readonly project: { readonly id: string; readonly name: string } | null;
}

export const SEE_ANSWERS = 'See the answers';

/** "18%", "5.4%": one decimal, when it says something. */
const percent = (share: number): string => formatPercent(share).replace('.0%', '%');
/** "4 points", "4.5 points", "1 point". */
const points = (share: number): string => {
  const shown = Number((share * 100).toFixed(1));
  return `${shown} ${shown === 1 ? 'point' : 'points'}`;
};
const quoted = (text: string, max = 200): string =>
  `“${text.length > max ? `${cutText(text, max).trimEnd()}…` : text}”`;

/** A sentence on its own: "Share of voice fell …". */
export const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** The whole alert as one line, the way the requirements write their samples. */
export const alertLine = ({ head, text, ask, links }: AlertWords): string =>
  `${head}: ${text} ${ask ?? `${links[0]?.label ?? SEE_ANSWERS}.`}`;

const workspacePath = (place: AlertPlace): string => `/w/${place.workspace}`;
const projectPath = (place: AlertPlace): string =>
  `${workspacePath(place)}${place.project ? `/projects/${place.project.id}` : ''}`;
const queryOf = (query: Readonly<Record<string, string | null>>): string =>
  new URLSearchParams(
    Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== null),
  ).toString();

export const INBOX_PATH = '/alerts';
/** Where a project's facts sheet, and the rules and channels of its alerts, are changed. */
export const factsSheetPath = (project: string): string => `${project}/setup#facts`;
export const alertSettingsPath = (workspace: string, project: string | null): string =>
  `${workspace}${INBOX_PATH}?${queryOf({ tab: 'rules', project })}`;

export function alertWords(finding: Finding, place: AlertPlace, told: AlertTelling = 'new'): AlertWords {
  switch (finding.rule) {
    case 'sov_drop':
      return sovWords(finding.facts, place, told);
    case 'new_rival':
      return rivalWords(finding.facts, place);
    case 'wrong_fact':
      return factWords(finding.facts, place, told);
    case 'engine_changed':
      return engineChangedWords(finding.facts, place);
  }
}

/** An alert in a few words, for a list of them: "Google AI Mode 18% → 9%", "Ledgerly". */
export function shortWords(finding: Finding): string {
  switch (finding.rule) {
    case 'sov_drop': {
      const { engine, before, now } = finding.facts;
      return `${engine === null ? 'All engines' : ENGINE_NAMES[engine]} ${percent(before)} → ${percent(now)}`;
    }
    case 'new_rival':
      return finding.facts.name;
    case 'wrong_fact':
      return `${ENGINE_NAMES[finding.facts.engine]}: ${quoted(finding.facts.claim, 60)}`;
    case 'engine_changed':
      return ENGINE_NAMES[finding.facts.engine];
  }
}

const nameOf = (place: AlertPlace): string => place.project?.name ?? '';

// Share of voice ------------------------------------------------------------------------------------

const DURING: Readonly<Record<AlertCadence, string>> = {
  weekly: 'this week',
  daily: 'over its last 3 daily checks, the second drop in a row',
};

function sovWords(facts: SovDropFacts, place: AlertPlace, told: AlertTelling): AlertWords {
  const where = facts.engine === null ? engineWords(ENGINES) : ENGINE_NAMES[facts.engine];
  const what = `share of voice${facts.prompts === null ? '' : ` on ${facts.prompts} prompts`}`;
  const [before, now] = [percent(facts.before), percent(facts.now)];
  const during = DURING[facts.cadence];
  const moved = {
    new: `${what} fell from ${before} to ${now} ${during}.`,
    worse: `${what} fell further, to ${now} ${during}, from a usual ${before}.`,
    still: `${what} is still down: ${now} ${facts.cadence === 'weekly' ? during : 'over its last 3 daily checks'}, against a usual ${before}.`,
  }[told];
  const swing = facts.cadence === 'weekly' ? 'Normal weekly swing' : 'Normal swing';
  return {
    head: `${nameOf(place)} · ${where}`,
    text: [
      moved,
      `${swing} is about ${points(facts.swing)}.`,
      ...(facts.gained ? [`${facts.gained.name} gained ${plural(facts.gained.prompts, 'prompt')}.`] : []),
    ].join(' '),
    ask: null,
    links: [
      {
        label: SEE_ANSWERS,
        path: `${projectPath(place)}/answers?${queryOf({ week: facts.week, engine: facts.engine })}`,
      },
      {
        label: 'Competitors',
        path: `${projectPath(place)}/competitors?${queryOf({ week: facts.week, engine: facts.engine })}`,
      },
    ],
    subject: `${nameOf(place)}: share of voice ${told === 'still' ? 'is still down' : 'fell'}${
      facts.engine === null ? '' : ` on ${where}`
    }`,
  };
}

// A new rival ---------------------------------------------------------------------------------------

function rivalWords(facts: NewRivalFacts, place: AlertPlace): AlertWords {
  const share = percent(facts.answers / facts.valid);
  const queue = `${projectPath(place)}/competitors?${queryOf({ week: facts.week, name: facts.name })}#new-brands`;
  return {
    head: nameOf(place),
    text:
      `a new brand, ${facts.name}, appeared in ${facts.answers} of ${facts.valid} answers (${share}) ` +
      `across ${plural(facts.prompts, 'prompt')}, after staying under 1% for ${plural(facts.quiet_weeks, 'week')}.`,
    ask: facts.part_of ? `Is it part of ${facts.part_of.name}, or a rival to add?` : 'Add it as a rival?',
    links: [
      ...(facts.link_id
        ? [{ label: 'See an answer', path: `${projectPath(place)}/answers/${facts.link_id}` }]
        : []),
      { label: 'Decide what it is', path: queue },
    ],
    subject: `${nameOf(place)}: ${facts.name} is a new brand in ${share} of answers`,
  };
}

// A wrong fact --------------------------------------------------------------------------------------

/** "3 of 3 runs, 2 prompts"; a daily question is asked once a day, so its runs are days. */
function runsWords(facts: WrongFactFacts): string {
  const runs = facts.cadence === 'daily' ? 'daily checks' : 'runs';
  const count = `${facts.runs} of ${facts.of} ${runs}`;
  return `${facts.alike ? '' : 'at least '}${count}, ${plural(facts.prompts, 'prompt')}`;
}

const PLAN_WORD = /(?:^|\s)(?:plan|tier|package|pack|edition|subscription|membership|licen[cs]e)s?$/i;
/** Words that lead up to an amount and say nothing else. */
const LEADING =
  /(?:[\s:=|(\-–—,]|(?<![\p{L}\p{M}])(?:is|are|costs?|priced|prices?|pricing|at|from|for|just|only|about|around|approximately|roughly|starts?|starting|charges?|now|currently))+$/iu;
const words = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean);
const FILLER = new Set(
  'the a an is are of for at from and its it has with on in plan plans price prices priced pricing cost costs start starts starting just only about around approximately roughly now currently charge charges per'.split(
    ' ',
  ),
);

/** What a line of the sheet puts a price on: "Starter plan" of "Starter plan: ₹799 a month". */
const pricedThing = (amount: Amount): string => amount.before.replace(LEADING, '').trim();

/** "Starter plan" within a sentence reads "starter plan"; a brand's name and an acronym stay as they are. */
function inSentence(thing: string, about: string): string {
  const [first = ''] = thing.split(/\s/);
  const plain = /^\p{Lu}[\p{Ll}\p{M}]+$/u.test(first) && !words(about).includes(first.toLowerCase());
  return plain ? first.toLowerCase() + thing.slice(first.length) : thing;
}

/** "the starter plan", "12 kg adult dry food", or the client itself. */
function subjectOf(amount: Amount, field: FactField, about: string): string {
  const thing = pricedThing(amount);
  if (thing === '') return about;
  const name = inSentence(thing, about);
  // A plan may be listed among the prices too: "Starter plan ₹799/month".
  if (PLAN_WORD.test(name)) return `the ${name}`;
  return field === 'plan' ? `the ${name} plan` : name;
}

/** "from ₹499 a month" keeps the "from" it was said with. */
const hedge = (before: string): string =>
  /(?:^|\s)(?:from|starts?|starting)(?:\s|$)/i.test(before)
    ? 'from '
    : /(?:^|\s)(?:about|around|approximately|roughly)(?:\s|$)/i.test(before)
      ? 'about '
      : '';

/**
 * A wrong price as one sentence: "the starter plan costs ₹499 a month" against "₹799". Only when both
 * sides state one amount each, and the claim says nothing else that would be lost.
 */
function priceWords(facts: WrongFactFacts): { readonly says: string; readonly sheet: string } | null {
  const [line, ...others] = facts.sheet;
  if (!line || others.length > 0) return null;
  const said = amountIn(facts.claim);
  const listed = amountIn(line.value);
  if (!said || !listed) return null;
  const known = new Set([...words(pricedThing(listed)), ...words(facts.about), ...FILLER]);
  if (words(said.before).some((word) => !known.has(word))) return null;
  const alike = said.per === listed.per && said.after.trim() === listed.after.trim();
  return {
    says: `${subjectOf(listed, line.field, facts.about)} costs ${hedge(said.before)}${amountWords(said)}`,
    sheet: alike ? listed.money : amountWords(listed),
  };
}

const yearIn = (text: string): string | null => {
  const years = text.match(/(?<!\d)(?:1[89]|20)\d{2}(?!\d)/g) ?? [];
  return years.length === 1 ? (years[0] ?? null) : null;
};

function foundedWords(facts: WrongFactFacts): { readonly says: string; readonly sheet: string } | null {
  if (facts.field !== 'founding_year') return null;
  const [line, ...others] = facts.sheet;
  const [said, listed] = [yearIn(facts.claim), yearIn(line?.value ?? '')];
  if (said === null || listed === null || others.length > 0) return null;
  return { says: `${facts.about} was founded in ${said}`, sheet: listed };
}

const WRONG: Readonly<Record<FactField, string>> = {
  price: 'price',
  plan: 'price',
  location: 'location',
  service: 'fact about a service',
  founding_year: 'founding year',
  other: 'fact',
};

/** The lines a claim goes against, three at most: which one is meant shows on the facts sheet. */
const sheetWords = (lines: readonly string[]): string =>
  listWords([
    ...lines.slice(0, 3).map((line) => quoted(line)),
    ...(lines.length > 3 ? [plural(lines.length - 3, 'more line')] : []),
  ]);

function factWords(facts: WrongFactFacts, place: AlertPlace, told: AlertTelling): AlertWords {
  const engine = ENGINE_NAMES[facts.engine];
  const plain = facts.field === 'price' || facts.field === 'plan' ? priceWords(facts) : foundedWords(facts);
  const says = plain?.says ?? quoted(facts.quote || facts.claim);
  const sheet = plain?.sheet ?? sheetWords(facts.sheet.map((line) => line.value));
  // "Google AI Overviews say", "ChatGPT says".
  const verb = facts.engine === 'ai_overview' ? 'say' : 'says';
  const also = told === 'worse' ? ', on more prompts than before' : '';
  return {
    head: nameOf(place),
    text:
      `${engine} ${told === 'still' ? 'still ' : ''}${verb} ${says} (${runsWords(facts)}${also}). ` +
      `Your facts sheet says ${/[.!?]”?$/.test(sheet) ? sheet : `${sheet}.`}`,
    ask: null,
    links: [
      {
        label: SEE_ANSWERS,
        path: `${projectPath(place)}/answers?${queryOf({ engine: facts.engine, check: facts.check_id })}`,
      },
      { label: 'Update facts sheet', path: factsSheetPath(projectPath(place)) },
    ],
    subject: `${nameOf(place)}: ${engine} ${facts.engine === 'ai_overview' ? 'state' : 'states'} a wrong ${WRONG[facts.field]}`,
  };
}

// The engine changed --------------------------------------------------------------------------------

const MOVED = { up: 'rose', down: 'fell', mixed: 'moved' } as const;

/** One model in place of another, or a growing part of the answers from one of several. */
function modelWords(model: NonNullable<EngineChangedFacts['model']>): string {
  const label = quoted(model.label, 80);
  return model.now >= 0.9 && model.before <= 0.1
    ? `its model label changed from ${quoted(model.previous, 80)} to ${label}.`
    : `its answers labelled ${label} went from ${percent(model.before)} to ${percent(model.now)} in a week.`;
}

function engineChangedWords(facts: EngineChangedFacts, place: AlertPlace): AlertWords {
  const engine = ENGINE_NAMES[facts.engine];
  const what = facts.model
    ? modelWords(facts.model)
    : 'every tracked brand moved the same way at once, so the engine most likely changed.';
  const moved =
    facts.model && facts.moved ? ` Every tracked brand ${MOVED[facts.moved]} on it in the same check.` : '';
  const projects = facts.projects.map((project) => project.name);
  const held = projects.length > 3 ? plural(projects.length, 'project') : listWords(projects);
  const [only] = facts.projects;
  const base = `${workspacePath(place)}/projects`;
  return {
    head: engine,
    text: `${what}${moved} Share-of-voice alerts were held for ${held} in this check.`,
    ask: null,
    links: [
      facts.projects.length === 1 && only
        ? {
            label: 'See the week',
            path: `${base}/${only.id}?${queryOf({ week: facts.week, engine: facts.engine })}`,
          }
        : { label: 'See your projects', path: base },
    ],
    subject: `${engine} changed: share-of-voice alerts held for this check`,
  };
}
