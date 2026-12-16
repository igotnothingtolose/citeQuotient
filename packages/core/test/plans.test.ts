import { describe, expect, it } from 'vitest';
import {
  FREE_PLAN_KINDS,
  LIMIT_KINDS,
  PLAN_AUDIENCES,
  PLAN_KINDS,
  TIMED_PLAN_KINDS,
  atLimit,
  auditsLeft,
  countOf,
  daysLeft,
  formatPlanPrice,
  limitOfHint,
  limitPrompt,
  planEnded,
  remaining,
} from '../src/plans';

describe('plans: the vocabulary (step 07 section 4.3)', () => {
  it('names the kinds and audiences the plans table uses', () => {
    expect(PLAN_KINDS).toEqual(['free', 'paid', 'custom', 'trial', 'pilot']);
    expect(PLAN_AUDIENCES).toEqual(['agency', 'brand', 'any']);
    expect(FREE_PLAN_KINDS).toEqual(['free', 'trial']);
    expect(TIMED_PLAN_KINDS).toEqual(['trial', 'pilot']);
    expect(LIMIT_KINDS).toEqual(['projects', 'prompts', 'daily_prompts', 'audits']);
  });
});

describe('plans: limits (section 4.4, F8-08)', () => {
  it('counts what is left, never below zero, and treats a null limit as unlimited', () => {
    expect(remaining(5, 4)).toBe(1);
    expect(remaining(5, 7)).toBe(0);
    expect(remaining(null, 400)).toBeNull();
    expect(atLimit(5, 4)).toBe(false);
    expect(atLimit(5, 5)).toBe(true);
    expect(atLimit(0, 0)).toBe(true);
    expect(atLimit(null, 10_000)).toBe(false);
  });

  it('reads the limit from the database’s refusal', () => {
    expect(limitOfHint('limit_projects')).toBe('projects');
    expect(limitOfHint('limit_daily_prompts')).toBe('daily_prompts');
    expect(limitOfHint('limit_audits')).toBe('audits');
    expect(limitOfHint('limit_seats')).toBeNull();
    expect(limitOfHint('no_plan')).toBeNull();
    expect(limitOfHint(undefined)).toBeNull();
  });

  it('words counts as the screens show them, an agency’s projects as its clients', () => {
    expect(countOf('projects', 5, true)).toBe('5 client projects');
    expect(countOf('projects', 1)).toBe('1 project');
    expect(countOf('prompts', 300)).toBe('300 prompts');
    expect(countOf('daily_prompts', 30)).toBe('30 daily prompts');
    expect(countOf('audits', 1)).toBe('1 audit');
    expect(countOf('prompts', 1500)).toBe('1,500 prompts');
  });

  it('explains the gate and says tracking keeps running, in the prototype’s words', () => {
    expect(limitPrompt('projects', 5, 'Agency Starter', true)).toEqual({
      title: 'You’ve reached 5 client projects',
      body: 'Agency Starter includes 5 client projects. Upgrade to add more; tracking for your current projects keeps running either way.',
    });
    expect(limitPrompt('daily_prompts', 0, 'Agency Starter', true)).toEqual({
      title: 'Agency Starter has no daily prompts',
      body: 'Agency Starter does not include daily prompts. Upgrade to add them; tracking for your current projects keeps running either way.',
    });
  });

  it('says how many audits are left, over the trial or pilot or the month', () => {
    expect(auditsLeft(2, 'paid')).toBe('2 audits left this month');
    expect(auditsLeft(1, 'trial')).toBe('1 audit left in your trial');
    expect(auditsLeft(0, 'free')).toBe('No audits left this month');
    expect(auditsLeft(0, 'pilot')).toBe('No audits left in your pilot');
  });
});

describe('plans: trials and pilots (section 4.8)', () => {
  const now = new Date('2026-12-16T10:00:00Z');

  it('counts whole days left, rounded up, and zero once ended', () => {
    expect(daysLeft('2026-12-30T10:00:00Z', now)).toBe(14);
    expect(daysLeft('2026-12-16T10:00:01Z', now)).toBe(1);
    expect(daysLeft(new Date('2026-12-17T09:00:00Z'), now)).toBe(1);
    expect(daysLeft('2026-12-01T00:00:00Z', now)).toBe(0);
  });

  it('ends a plan at its end date, and never a plan without one', () => {
    expect(planEnded('2026-12-16T10:00:00Z', now)).toBe(true);
    expect(planEnded('2026-12-16T10:00:01Z', now)).toBe(false);
    expect(planEnded(null, now)).toBe(false);
  });
});

describe('plans: prices (F8-20)', () => {
  it('formats minor units in the plan’s currency, Free at zero and Custom without a price', () => {
    expect(formatPlanPrice(999_900, 'INR')).toBe('₹9,999');
    expect(formatPlanPrice(2_499_900, 'INR')).toBe('₹24,999');
    expect(formatPlanPrice(11_900, 'USD')).toBe('$119');
    expect(formatPlanPrice(3_950, 'GBP')).toBe('£39.50');
    expect(formatPlanPrice(0, 'USD')).toBe('Free');
    expect(formatPlanPrice(null, 'INR')).toBe('Custom');
  });
});
