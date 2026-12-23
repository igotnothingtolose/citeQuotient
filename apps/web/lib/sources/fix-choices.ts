import { BEFORE_AFTER_MIN_RUNS, FIX_OWNER_ROLES, formatCount, targetRuns, type Engine } from '@cq/core';
import type { PromptSchedule } from '../supabase/database';
import { isUuid } from '../workspaces/ids';

/*
 * What the fix list's menus and dialogs choose from (step 12; F5-09). No server imports: the forms use
 * it in the browser, and the actions read their choices back with it.
 */

/** A question a fix can target, as it is asked now. */
export interface Question {
  readonly id: string;
  readonly text: string;
  readonly branded: boolean;
  readonly paused: boolean;
  readonly schedule: PromptSchedule;
}

// Owners --------------------------------------------------------------------------------------------

export interface FixOwner {
  /** A role in words: "Client marketing". */
  readonly role: string | null;
  /** The member linked, if any. */
  readonly person: string | null;
}

/** An owner the menu has no choice for: a role somebody typed, or a role and a person together. */
export const AS_NOW = 'now';

export const roleValue = (role: string): string => `role:${role}`;
export const personValue = (id: string): string => `person:${id}`;

/** The choice of the owner menu that says who a fix belongs to: '' for nobody. */
export function ownerValue({ role, person }: FixOwner, people: readonly { readonly id: string }[]): string {
  if (role === null && person === null) return '';
  if (role !== null && person !== null) return AS_NOW;
  if (role !== null) return FIX_OWNER_ROLES.some((known) => known === role) ? roleValue(role) : AS_NOW;
  return people.some(({ id }) => id === person) ? personValue(person!) : AS_NOW;
}

/** What the owner menu's choice sets; null when it is none of its choices. */
export function ownerOfValue(value: unknown): FixOwner | null {
  if (value === '') return { role: null, person: null };
  if (typeof value !== 'string') return null;
  const [kind, rest] = [value.slice(0, value.indexOf(':')), value.slice(value.indexOf(':') + 1)];
  if (kind === 'person') return isUuid(rest) ? { role: null, person: rest.toLowerCase() } : null;
  return kind === 'role' ? { role: rest, person: null } : null;
}

// Target questions ----------------------------------------------------------------------------------

/**
 * Whether a fix's questions can show a change at all (F5-12): a verdict needs 100 runs in each window of
 * four weeks, which a few weekly questions on one engine never give. Null when they can.
 */
export function measurable(
  chosen: readonly Pick<Question, 'branded' | 'schedule'>[],
  engines: readonly Engine[],
): string | null {
  if (chosen.every((question) => question.branded))
    return `${chosen.length === 0 ? 'Without target questions' : 'Branded questions are not counted, so'} nothing is measured, and “Won” will need a note.`;
  const runs = targetRuns(chosen.map(({ branded, schedule }) => ({ branded, schedule, engines })));
  return runs >= BEFORE_AFTER_MIN_RUNS
    ? null
    : `${formatCount(runs)} runs in 4 weeks, and a before-and-after verdict needs ${BEFORE_AFTER_MIN_RUNS} in each window. Choose more questions or engines, or “Won” will need a note.`;
}
