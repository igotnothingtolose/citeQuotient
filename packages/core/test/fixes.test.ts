import { describe, expect, it } from 'vitest';
import {
  FIX_STATUSES,
  FIX_TYPES,
  FIX_TYPE_LABELS,
  SOURCES_MONTH,
  formatDollars,
  isOpenFix,
  sourcesMonthMicros,
} from '../src';

describe('the fix list’s vocabulary (F5-09)', () => {
  it('has a label for every type and counts the open statuses', () => {
    expect(FIX_TYPES.map((type) => FIX_TYPE_LABELS[type])).toHaveLength(8);
    expect(FIX_STATUSES.filter(isOpenFix)).toEqual(['todo', 'in_progress']);
  });
});

describe('the planned month of a project’s sources (F5, section 4.10)', () => {
  it('is 200 pages, half read by a model, 10 site pages and 8 briefs: about $0.26', () => {
    const month = sourcesMonthMicros(SOURCES_MONTH);
    // 200 × (0.85 × $0.00015 + 0.15 × $0.0015) + 100 × $0.00039 + 10 × $0.00055 + 8 × $0.018.
    expect(month).toBe(25_500 + 45_000 + 39_000 + 5_500 + 144_000);
    expect(formatDollars(month)).toBe('$0.26');
    // Starter's 5 projects and Growth's 15.
    expect(formatDollars(5 * month)).toMatch(/^\$1\.(29|30)$/);
    expect(formatDollars(15 * month)).toMatch(/^\$3\.(88|89)$/);
  });
});
