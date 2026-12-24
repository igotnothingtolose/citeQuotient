import { z } from 'zod';
import { ALERT_CADENCES, ENGINES, FACT_FIELDS, type AlertRule, type Engine } from '@cq/core';

/**
 * What an alert says, in numbers (step 14; F7-06). A rule's finding is stored with the alert, so the
 * message, the inbox and a later comparison ("did it get worse?") all read the same figures, and a
 * message can be written again word for word.
 */

const day = z.iso.date();
const count = z.number().int().nonnegative();
const share = z.number().min(0).max(1);
const engine = z.enum(ENGINES);

/** The check it was found in: its last day, the Monday of its week, and which prompts it asked. */
const found = { on: day, week: day, cadence: z.enum(ALERT_CADENCES) };

const sovDropFacts = z.object({
  ...found,
  /** Null: over all engines. */
  engine: engine.nullable(),
  /** μ, the mean share of voice of the 4 checks before, and this check's. */
  before: share,
  now: share,
  /** 2σ, what it moves by from week to week on its own. */
  swing: z.number().nonnegative(),
  z_eff: z.number(),
  /** The brand mentions behind this check's share. */
  mentions: count,
  of: count,
  /** Set when the project asks some prompts weekly and some daily: this is about these alone. */
  prompts: z.enum(ALERT_CADENCES).nullable(),
  /** The rival that came into the most prompts meanwhile. */
  gained: z.object({ brand_id: z.string(), name: z.string(), prompts: count }).nullable(),
});
export type SovDropFacts = z.infer<typeof sovDropFacts>;

const newRivalFacts = z.object({
  ...found,
  name: z.string().min(1),
  answers: count,
  valid: count,
  prompts: count,
  /** The weeks before in which it stayed under 1%. */
  quiet_weeks: count,
  /** The tracked brand whose name it contains, or whose site it is: probably one of its products. */
  part_of: z.object({ brand_id: z.string(), name: z.string() }).nullable(),
  /** One of the answers that name it, as step 09 shows an answer; null until one is looked up. */
  link_id: z.string().nullable(),
});
export type NewRivalFacts = z.infer<typeof newRivalFacts>;

const wrongFactFacts = z.object({
  ...found,
  engine,
  field: z.enum(FACT_FIELDS),
  /** The claim in a few words, and the sentence it was said in, word for word. */
  claim: z.string().min(1),
  quote: z.string(),
  /** Runs that say it, of those that answered: the fewest any of its prompts has, unless all are alike. */
  runs: count,
  of: count,
  alike: z.boolean(),
  prompts: count,
  /** The check of the prompt that says it most, whose answers are the evidence. */
  check_id: z.string(),
  /** Whose fact it is, as a sentence names it. */
  about: z.string(),
  /** The lines of the facts sheet it goes against: one, unless nothing tells them apart. */
  sheet: z.array(z.object({ id: z.string(), field: z.enum(FACT_FIELDS), value: z.string() })).min(1),
});
export type WrongFactFacts = z.infer<typeof wrongFactFacts>;

const engineChangedFacts = z.object({
  ...found,
  engine,
  /** The label that grew, its part of the answers now and the week before, and the label it took over from. */
  model: z
    .object({ label: z.string(), now: z.number(), before: z.number(), previous: z.string() })
    .nullable(),
  /** Which way every tracked brand moved on it at once, if they did: up in one project and down in another is mixed. */
  moved: z.enum(['up', 'down', 'mixed']).nullable(),
  /** The projects whose share-of-voice alerts were held for it. */
  projects: z.array(z.object({ id: z.string(), name: z.string() })).min(1),
});
export type EngineChangedFacts = z.infer<typeof engineChangedFacts>;

const FACTS = {
  sov_drop: sovDropFacts,
  new_rival: newRivalFacts,
  wrong_fact: wrongFactFacts,
  engine_changed: engineChangedFacts,
} as const satisfies Record<AlertRule, z.ZodType>;

/** One thing a rule found, with the key that tells whether it is "the same alert" as another (F7-05). */
export type Finding<Rule extends AlertRule = AlertRule> = {
  [R in Rule]: { readonly rule: R; readonly key: string; readonly facts: z.infer<(typeof FACTS)[R]> };
}[Rule];

/** Longest key: a claim in words can be a sentence, and the first words tell two apart. */
export const MAX_ALERT_KEY = 200;

/** A stored finding read back; null when it is not one, so a screen shows nothing rather than guessing. */
export function readFinding(rule: AlertRule, key: string, facts: unknown): Finding | null {
  const read = FACTS[rule].safeParse(facts);
  return read.success ? ({ rule, key, facts: read.data } as Finding) : null;
}

/** The engine an alert is about; null for all of them, or for none in particular. */
export const engineOf = (finding: Finding): Engine | null =>
  finding.rule === 'new_rival' ? null : finding.facts.engine;
