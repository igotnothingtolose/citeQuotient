import { describe, expect, it } from 'vitest';
import {
  ALERT_RULES,
  ALERT_RULE_LABELS,
  QUIET_FROM_HOURS,
  SWITCHED_RULES,
  afterQuietHours,
  workspaceTimeZone,
  zonedDay,
} from '../src';

const at = (iso: string) => new Date(iso);
const INDIA = 'Asia/Kolkata';

describe('quiet hours (F7-05, step 14 section 4.7)', () => {
  it('holds an alert of a check that finishes at 2 a.m. until 9:00 in the reader’s zone', () => {
    // 20:30 UTC is 02:00 the next day in India.
    expect(afterQuietHours(at('2026-11-30T20:30:00Z'), 21, INDIA)).toEqual(at('2026-12-01T03:30:00Z'));
    // The same moment is the afternoon in New York and the evening in London: neither waits.
    expect(afterQuietHours(at('2026-11-30T20:30:00Z'), 21, 'America/New_York')).toEqual(
      at('2026-11-30T20:30:00Z'),
    );
    expect(afterQuietHours(at('2026-11-30T20:30:00Z'), 21, 'Europe/London')).toEqual(
      at('2026-11-30T20:30:00Z'),
    );
  });

  it('starts at the hour chosen and ends at 9:00 sharp', () => {
    // 21:00 in India is 15:30 UTC.
    expect(afterQuietHours(at('2026-11-30T15:29:59Z'), 21, INDIA)).toEqual(at('2026-11-30T15:29:59Z'));
    expect(afterQuietHours(at('2026-11-30T15:30:00Z'), 21, INDIA)).toEqual(at('2026-12-01T03:30:00Z'));
    expect(afterQuietHours(at('2026-12-01T03:29:59Z'), 21, INDIA)).toEqual(at('2026-12-01T03:30:00Z'));
    expect(afterQuietHours(at('2026-12-01T03:30:00Z'), 21, INDIA)).toEqual(at('2026-12-01T03:30:00Z'));
  });

  it('holds nothing when quiet hours are off', () => {
    expect(afterQuietHours(at('2026-11-30T20:30:00Z'), null, INDIA)).toEqual(at('2026-11-30T20:30:00Z'));
  });

  it('keeps to 9:00 on the clock across a change to summer time', () => {
    // London moves an hour ahead on 29 March 2026: that morning's 9:00 is 08:00 UTC.
    expect(afterQuietHours(at('2026-03-28T23:00:00Z'), 22, 'Europe/London')).toEqual(
      at('2026-03-29T08:00:00Z'),
    );
    expect(afterQuietHours(at('2026-03-27T23:00:00Z'), 22, 'Europe/London')).toEqual(
      at('2026-03-28T09:00:00Z'),
    );
  });

  it.each(QUIET_FROM_HOURS)('never sends before 9:00 or after %i:00', (from) => {
    for (let hour = 0; hour < 48; hour += 1) {
      const sent = afterQuietHours(new Date(Date.UTC(2026, 10, 30, hour, 17)), from, INDIA);
      const clock = Number(
        new Intl.DateTimeFormat('en-GB', { timeZone: INDIA, hour: '2-digit', hourCycle: 'h23' }).format(sent),
      );
      expect(clock).toBeGreaterThanOrEqual(9);
      expect(clock).toBeLessThan(from);
    }
  });

  it('knows which day it is where the reader is', () => {
    expect(zonedDay(at('2026-11-30T20:30:00Z'), INDIA)).toBe('2026-12-01');
    expect(zonedDay(at('2026-11-30T20:30:00Z'), 'America/New_York')).toBe('2026-11-30');
  });
});

describe('whose clock (F7-05)', () => {
  it('is that of the country an agency is billed in, when we serve it', () => {
    expect(workspaceTimeZone('IN', 'US')).toBe('Asia/Kolkata');
    expect(workspaceTimeZone('GB', 'IN')).toBe('Europe/London');
    expect(workspaceTimeZone('US', 'IN')).toBe('America/New_York');
  });

  it('is otherwise that of the project’s market', () => {
    expect(workspaceTimeZone('AE', 'UK')).toBe('Europe/London');
    expect(workspaceTimeZone(null, 'IN')).toBe('Asia/Kolkata');
    expect(workspaceTimeZone('toString', 'IN')).toBe('Asia/Kolkata');
  });
});

it('names every rule, and lets a project switch the three that are rules (F7-07)', () => {
  expect(Object.keys(ALERT_RULE_LABELS)).toEqual([...ALERT_RULES]);
  expect(SWITCHED_RULES).toEqual(['sov_drop', 'new_rival', 'wrong_fact']);
});
