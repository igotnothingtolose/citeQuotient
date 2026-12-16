import type { Device } from './answers';
import { DAILY_RUNS_PER_CHECK, ENGINES, RUNS_PER_CHECK } from './scope';

/*
 * When tracked prompts are checked (step 08 section 4.1; F2-06, F2-07, F2-19, SP-37). Pure rules,
 * shared by the worker's scheduler and the screens that say when the next check is. Every time is
 * UTC; weeks run Monday to Sunday (CLAUDE.md rule 9).
 */

/** Weekly by default; Agency Growth adds daily prompts, up to its plan's limit (F2-02). */
export const PROMPT_SCHEDULES = ['weekly', 'daily'] as const;
export type PromptSchedule = (typeof PROMPT_SCHEDULES)[number];

/** Tracking asks from a desktop at launch (FD-06, F2-19). */
export const TRACKING_DEVICE: Device = 'desktop';

export const HOURS_PER_WEEK = 168;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

/**
 * Daily prompts are checked at this fixed UTC hour every day (F2-06): 07:30 in India, 02:00 or
 * 03:00 in the UK and the evening before in the US, so a day's answers are in before the Indian
 * working day (decision S08-02).
 */
export const DAILY_CHECK_HOUR_UTC = 2;

/**
 * A check's runs are posted this many minutes apart inside its hour (runs 1, 2 and 3 at :00, :20
 * and :40), so DataForSEO's duplicate-task limit never sees one project's runs together (40205,
 * step 04 section 4.6) while every run keeps the hour that makes the answer shareable (SP-16).
 */
export const RUN_SPREAD_MINUTES = 20;

/**
 * The scheduler opens the checks of the current hour and of up to this many hours before it, so
 * a worker that was down catches up; opening a check twice changes nothing.
 */
export const SCHEDULE_CATCH_UP_HOURS = 24;

/** Runs per engine in one check: 3 for weekly prompts, once a day for daily prompts (FD-05). */
export const runsPerCheck = (schedule: PromptSchedule): number =>
  schedule === 'daily' ? DAILY_RUNS_PER_CHECK : RUNS_PER_CHECK;

/** Answers one check asks for: every engine, every run. */
export const answersPerCheck = (schedule: PromptSchedule): number => runsPerCheck(schedule) * ENGINES.length;

/** 32-bit FNV-1a over the text's UTF-16 code units: stable everywhere, with no crypto library. */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * A project's weekly slot, derived from its id (F2-06): an hour of the week, 0 for Monday 00:00
 * UTC up to 167 for Sunday 23:00. Ids are random, so projects spread evenly over the week's days
 * and hours, and a project keeps its slot for good.
 */
export function weeklySlotOf(projectId: string): number {
  return fnv1a(projectId.trim().toLowerCase()) % HOURS_PER_WEEK;
}

/** The hour of the week a time falls in, Monday 00:00 UTC being 0. */
export function hourOfWeek(at: Date): number {
  return ((at.getUTCDay() + 6) % 7) * 24 + at.getUTCHours();
}

/** The start of the UTC hour a time falls in. */
export function hourStart(at: Date): Date {
  return new Date(Math.floor(at.getTime() / HOUR_MS) * HOUR_MS);
}

/** The weekday of a slot, 0 for Monday. */
export const slotWeekday = (slot: number): number => Math.floor(slot / 24);

/** The UTC hour of a slot. */
export const slotHour = (slot: number): number => slot % 24;

/**
 * The weekly slot a prompt takes when no project has asked for the same question yet (F2-07): its
 * project's slot, or, when a daily prompt somewhere asks it, the daily hour on the project's
 * weekday, so the weekly check shares that day's answer. Once taken, every project asking the same
 * question is placed in that slot (the scheduler keeps it, worker-side, in `schedule_slots`).
 */
export function slotForNewQuestion(projectSlot: number, askedDaily: boolean): number {
  return askedDaily ? slotWeekday(projectSlot) * 24 + DAILY_CHECK_HOUR_UTC : projectSlot;
}

/** Whether a prompt is checked in the hour starting at `hour`. */
export function isDueAt(schedule: PromptSchedule, weeklySlot: number, hour: Date): boolean {
  return schedule === 'daily' ? hour.getUTCHours() === DAILY_CHECK_HOUR_UTC : hourOfWeek(hour) === weeklySlot;
}

/** The hours whose checks may still be opened, oldest first: the current hour and the catch-up hours before it. */
export function dueHours(now: Date, catchUpHours: number = SCHEDULE_CATCH_UP_HOURS): Date[] {
  const current = hourStart(now).getTime();
  const hours: Date[] = [];
  for (let back = catchUpHours; back >= 0; back -= 1) hours.push(new Date(current - back * HOUR_MS));
  return hours;
}

/** When a run of a check that starts at `hour` may be posted (1-based run index). */
export function runNotBefore(hour: Date, runIndex: number): Date {
  if (!Number.isInteger(runIndex) || runIndex < 1) throw new RangeError('runIndex starts at 1');
  return new Date(hourStart(hour).getTime() + (runIndex - 1) * RUN_SPREAD_MINUTES * MINUTE_MS);
}

/** The next check of a prompt after `from`: the first slot hour that starts later than it. */
export function nextCheckAt(schedule: PromptSchedule, weeklySlot: number, from: Date): Date {
  const start = hourStart(from).getTime();
  for (let ahead = 1; ahead <= HOURS_PER_WEEK; ahead += 1) {
    const hour = new Date(start + ahead * HOUR_MS);
    if (isDueAt(schedule, weeklySlot, hour)) return hour;
  }
  throw new RangeError('a weekly slot is an hour of the week from 0 to 167');
}
