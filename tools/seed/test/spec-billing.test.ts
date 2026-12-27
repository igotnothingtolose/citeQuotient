import { dayOf } from '@cq/billing';
import { describe, expect, it } from 'vitest';
import { NORTHLIGHT } from '../src/data';
import { METER, METER_WORKSPACE, monthOnDay18 } from '../src/spec-billing-seed';

/* Step 15's part of `pnpm seed:spec`: what it writes, whatever day it is run on. */

describe('the month of a plan that is on day 18', () => {
  const month = (today: string) => {
    const { start, end } = monthOnDay18(today);
    return [dayOf(start), dayOf(end)];
  };

  it('began 17 days ago and is as long as the calendar has it', () => {
    // The sample's own: 21 November to 20 December.
    expect(month('2026-12-08')).toEqual(['2026-11-21', '2026-12-21']);
    expect(month('2026-12-27')).toEqual(['2026-12-10', '2027-01-10']);
    expect(month('2027-02-17')).toEqual(['2027-01-31', '2027-02-28']);
  });
});

describe('the workspace of the usage meter', () => {
  it('has Northlight’s four clients with 86 weekly questions', () => {
    const { projects, plan } = METER_WORKSPACE;
    expect(plan).toBe('starter');
    expect(projects.map(({ brandName }) => brandName)).toEqual(
      NORTHLIGHT.projects.map(({ brandName }) => brandName),
    );
    const prompts = projects.flatMap((project) => project.prompts);
    expect(prompts).toHaveLength(METER.prompts);
    expect(prompts.filter(({ schedule }) => schedule === 'daily')).toEqual([]);
    expect(projects.every((project) => project.prompts.length > 0)).toBe(true);
  });
});
