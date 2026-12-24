import { answering } from '@cq/audit';
import {
  ENGINES,
  claimKey,
  cutText,
  repeatedWrongFacts,
  type AlertCadence,
  type ClaimsOfAnswer,
  type Engine,
  type FactField,
  type RepeatedClaim,
  type StoredClaim,
} from '@cq/core';
import { MAX_ALERT_KEY, type Finding, type WrongFactFacts } from './finding';
import { moneyFigures } from './money';

/**
 * The wrong-fact rule (F7-04): a claim that contradicts the facts sheet in at least 2 of the 3 runs of
 * a question on an engine. What the runs say is counted by step 06's function; here one price said of
 * several questions becomes one alert, and a claim the sheet bears out after all becomes none.
 */

/** A line of the client's facts sheet. */
export interface SheetLine {
  readonly id: string;
  readonly field: FactField;
  readonly value: string;
}

/** The claims of one valid answer, with the check behind its question's numbers. */
export interface ClaimsRead extends ClaimsOfAnswer {
  readonly check_id: string;
}

/**
 * A plan is told apart by its price as often as by its name, so the extraction files the same claim
 * under either: the two are one kind of fact here.
 */
const kindOf = (field: FactField): FactField => (field === 'plan' ? 'price' : field);

/** Prices and plan names first, then services; a founding year or an office count last (section 4.2). */
const RANK: Readonly<Record<FactField, number>> = {
  price: 0,
  plan: 0,
  service: 1,
  other: 1,
  location: 2,
  founding_year: 2,
};
export const factRank = (field: FactField): number => RANK[field];

/** What makes two claims the same: a price by its amounts, whatever else its few words say. */
function sameAs(claim: Pick<StoredClaim, 'fact_field' | 'claimed_value'>): string {
  const kind = kindOf(claim.fact_field);
  const amounts = kind === 'price' ? moneyFigures(claim.claimed_value) : [];
  return amounts.length > 0 ? amounts.join(' ') : claimKey(kind, claim.claimed_value);
}

/** The numbers of a key, so that "499" and "499.00" are one. */
const figuresIn = (key: string): number[] => (key.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);

/**
 * Whether the sheet bears a claim out: it says the same in words, or every amount or year of the claim
 * stands on one of its lines. The sheet may have been corrected since the answer was read, and another
 * plan's price is that plan's.
 */
function onSheet(key: string, field: FactField, lines: readonly SheetLine[]): boolean {
  const kind = kindOf(field);
  const known = lines.map((line) => claimKey(kind, line.value));
  if (known.includes(key)) return true;
  if (kind !== 'price' && kind !== 'founding_year') return false;
  const figures = figuresIn(key);
  const written = new Set(known.flatMap(figuresIn));
  return figures.length > 0 && figures.every((figure) => written.has(figure));
}

const cellOf = (at: { readonly prompt_id: string; readonly engine: Engine }): string =>
  `${at.prompt_id}\u0000${at.engine}`;

/**
 * The wrong facts these answers repeat, prices and plans first. The answers are one check's: 3 runs of
 * each weekly question, or a daily question's last 3 days, each as a run.
 */
export function wrongFactFindings(input: {
  readonly on: string;
  readonly week: string;
  readonly cadence: AlertCadence;
  readonly client: string;
  readonly answers: readonly ClaimsRead[];
  readonly sheet: readonly SheetLine[];
}): Finding<'wrong_fact'>[] {
  const originals = new Map<string, StoredClaim>();
  const answers = input.answers.map((answer) => ({
    ...answer,
    claims: answer.claims.map((claim) => {
      const kind = kindOf(claim.fact_field);
      const key = sameAs(claim);
      const id = `${cellOf(answer)}\u0000${kind}\u0000${key}`;
      if (claim.contradicts && !originals.has(id)) originals.set(id, claim);
      return { ...claim, fact_field: kind, claimed_value: key };
    }),
  }));

  const told = new Map<string, { readonly kind: FactField; readonly key: string; said: RepeatedClaim[] }>();
  for (const claim of repeatedWrongFacts(answers)) {
    const lines = input.sheet.filter((line) => kindOf(line.field) === claim.fact_field);
    if (lines.length === 0 || onSheet(claim.claimed_value, claim.fact_field, lines)) continue;
    const id = `${claim.engine}\u0000${claim.fact_field}\u0000${claim.claimed_value}`;
    const entry = told.get(id) ?? { kind: claim.fact_field, key: claim.claimed_value, said: [] };
    entry.said.push(claim);
    told.set(id, entry);
  }

  return [...told.values()]
    .flatMap(({ kind, key, said }): Finding<'wrong_fact'>[] => {
      const [most] = said;
      const original = most && originals.get(`${cellOf(most)}\u0000${kind}\u0000${key}`);
      const evidence = most && input.answers.find((answer) => cellOf(answer) === cellOf(most));
      if (!most || !original || !evidence) return [];
      const facts: WrongFactFacts = {
        on: input.on,
        week: input.week,
        cadence: input.cadence,
        engine: most.engine,
        field: original.fact_field,
        claim: original.claimed_value.trim(),
        quote: original.quote.trim(),
        runs: Math.min(...said.map((claim) => claim.runs)),
        of: Math.max(...said.map((claim) => claim.of)),
        alike: said.every((claim) => claim.runs === most.runs && claim.of === most.of),
        prompts: new Set(said.map((claim) => claim.prompt_id)).size,
        check_id: evidence.check_id,
        about: input.client,
        sheet: answering(
          { claimed_value: original.claimed_value, quote: said.map((claim) => claim.quote).join(' ') },
          input.sheet.filter((line) => kindOf(line.field) === kind),
        ).map(({ id, field, value }) => ({ id, field, value })),
      };
      return [
        {
          rule: 'wrong_fact',
          key: cutText(`wrong_fact:${most.engine}:${kind}:${key}`, MAX_ALERT_KEY),
          facts,
        },
      ];
    })
    .sort(
      ({ facts: a }, { facts: b }) =>
        factRank(a.field) - factRank(b.field) ||
        b.prompts - a.prompts ||
        b.runs - a.runs ||
        ENGINES.indexOf(a.engine) - ENGINES.indexOf(b.engine) ||
        a.claim.localeCompare(b.claim),
    );
}

/** The engines that answered some question at least twice: only there does not saying it mean anything. */
export function enginesHeard(answers: readonly ClaimsOfAnswer[]): Set<Engine> {
  const runs = new Map<string, number>();
  for (const answer of answers) runs.set(cellOf(answer), (runs.get(cellOf(answer)) ?? 0) + 1);
  return new Set(
    answers.filter((answer) => (runs.get(cellOf(answer)) ?? 0) >= 2).map(({ engine }) => engine),
  );
}
