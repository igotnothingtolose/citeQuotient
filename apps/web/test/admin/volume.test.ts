import { slotWeekday, weeklySlotOf } from '@cq/core';
import { describe, expect, it } from 'vitest';
import { DAILY_CHECK_WORDS, volumeLine, volumeView, weeklyCheckWords } from '../../lib/admin/volume';
import type { AdminTrackingVolumeRow } from '../../lib/supabase/database';

/*
 * The planned tracking volume on /admin (step 08 section 7's cost check; F2-18): the volume formula
 * of the metric layer, per project and in total, with each project's weekly hour.
 */

const row = (id: string, weekly: number, daily: number, tracking = true): AdminTrackingVolumeRow => ({
  workspace_id: '6f1c2a3b-0000-4000-8000-000000000009',
  workspace_name: 'Fernhill Growth Partners',
  workspace_type: 'agency',
  plan_name: 'Agency Growth',
  tracking,
  project_id: id,
  project_name: 'Ledgerline',
  weekly_prompts: weekly,
  daily_prompts: daily,
});

const ids = Array.from(
  { length: 20 },
  (_, index) => `7a2b3c4d-0000-4000-8000-${String(index).padStart(12, '0')}`,
);

describe('the planned volume (F2-18)', () => {
  it('plans a Growth-sized project at 17,629 answers, $29.97 a month, and 24,829 and $42.21 as sized', () => {
    expect(volumeLine(row(ids[0]!, 270, 30))).toMatchObject({
      answers: '17,629',
      cost: '$29.97',
      asSized: { answers: '24,829', cost: '$42.21' },
    });
    // 25 weekly prompts: 300 answers a week (step 08 section 8), 1,299 a month.
    expect(volumeLine(row(ids[1]!, 25, 0))).toMatchObject({ answers: '1,299', cost: '$2.21', asSized: null });
  });

  it('names each project’s weekly hour from its id, and the daily hour', () => {
    expect(weeklyCheckWords(ids[0]!)).toMatch(/^(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day \d\d:00 UTC$/);
    expect(weeklyCheckWords(ids[0]!)).toBe(weeklyCheckWords(ids[0]!.toUpperCase()));
    expect(volumeLine(row(ids[0]!, 0, 30)).weeklyCheck).toBeNull();
    expect(DAILY_CHECK_WORDS).toBe('every day at 02:00 UTC');
  });

  it('adds up only the projects whose plan tracks, and counts the weekdays their checks fall on', () => {
    const view = volumeView([...ids.map((id) => row(id, 25, 0)), row(ids[0]!, 300, 0, false)]);
    expect(view.tracked).toBe(20);
    expect(view.answers).toBe('25,980');
    expect(view.weekdays).toBe(new Set(ids.map((id) => slotWeekday(weeklySlotOf(id)))).size);
    expect(view.weekdays).toBeGreaterThanOrEqual(5);
  });
});
