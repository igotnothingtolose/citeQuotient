import { describe, expect, it } from 'vitest';
import { clientRow, clientsCsv, latestWeek, mdcTable, sortClients } from '../../lib/tracking/clients';
import { CORVANA, LAST_WEEK, WEEK, corvanaTiles, rate, row, state } from './rows';

/*
 * The all-clients screen's rows (step 08 sections 4.7 and 5, F2-16): Northlight's four clients with
 * their numbers, change words, prompts and the change needed to count as real, real drops first.
 */

const HALVORA = '0d0d0d0d-0000-4000-8000-000000000001';
const BRINDLE = '0d0d0d0d-0000-4000-8000-000000000002';
const QUILLMARK = '0d0d0d0d-0000-4000-8000-000000000003';

const project = (id: string, name: string, nonBranded: number, paused = false) => ({
  id,
  name,
  detail: `${name.toLowerCase().split(' ')[0] ?? ''}.com · India`,
  paused,
  nonBranded,
});

/** Halvora's mention rate fell from 33.3% to 21.4%: a real change (section 5). */
const halvora = [
  row(
    'mention_rate',
    rate(77, 360, { runs: 3, n_valid: 360, n_requested: 360, range: [0.2, 0.23], verdict: 'real_change' }),
    {
      brand_id: HALVORA,
    },
  ),
  row('mention_rate', rate(120, 360), { brand_id: HALVORA, week: LAST_WEEK }),
  row('share_of_voice', rate(77, 520, { verdict: 'within_normal_swing' }), { brand_id: HALVORA }),
  row('share_of_voice', rate(80, 515), { brand_id: HALVORA, week: LAST_WEEK }),
  row('average_position', state('not_enough_mentions'), { brand_id: HALVORA }),
  row('citation_rate', rate(40, 300, { verdict: 'too_early_to_tell' }), { brand_id: HALVORA }),
];

const steady = (brand: string) => [
  row('mention_rate', rate(100, 240, { verdict: 'within_normal_swing' }), { brand_id: brand }),
  row('mention_rate', rate(98, 240), { brand_id: brand, week: LAST_WEEK }),
];

function northlight() {
  return sortClients([
    clientRow(project(QUILLMARK, 'Quillmark Legal', 10), QUILLMARK, steady(QUILLMARK)),
    clientRow(project(BRINDLE, 'Brindle Pet Foods', 20), BRINDLE, steady(BRINDLE)),
    clientRow(project(CORVANA, 'Corvana CRM', 25), CORVANA, corvanaTiles()),
    clientRow(project(HALVORA, 'Halvora Skincare', 30), HALVORA, halvora),
  ]);
}

describe('the all-clients rows (F2-16, section 5)', () => {
  it('lists Halvora first for its real drop, then by non-branded prompts, with the change each needs', () => {
    const rows = northlight();
    expect(rows.map((each) => [each.name, each.nonBranded, each.mdc, each.thin])).toEqual([
      ['Halvora Skincare', 30, '10.4 points', false],
      ['Corvana CRM', 25, '11.4 points', false],
      ['Brindle Pet Foods', 20, '12.8 points', true],
      ['Quillmark Legal', 10, '18.1 points', true],
    ]);
    expect(rows[0]).toMatchObject({ drop: true, rise: false, week: WEEK });
  });

  it('gives each of the four numbers its value, runs, change in words and verdict', () => {
    const [halvoraRow, corvanaRow] = northlight();
    expect(halvoraRow?.metrics[0]).toEqual({
      metric: 'mention_rate',
      label: 'Mention rate',
      value: '21.4%',
      range: 'Runs: 20.0% to 23.0%',
      change: 'down 11.9 points: real change',
      pill: { text: 'Real change', tone: 'worse' },
    });
    // A number without one says why (SP-35); a week without the week before has no comparison.
    expect(halvoraRow?.metrics[2]).toMatchObject({ value: 'Not enough mentions', change: null, pill: null });
    expect(halvoraRow?.metrics[3]).toMatchObject({
      value: '13.3%',
      change: null,
      pill: { text: 'No comparison', tone: 'none' },
    });
    expect(corvanaRow?.metrics.map((metric) => [metric.value, metric.change])).toEqual([
      ['38.1%', 'up 7.3 points: within normal swing'],
      ['14.2%', 'up 0.6 points: within normal swing'],
      ['3.1', '0.3 places higher: within normal swing'],
      ['25.6%', 'up 12.7 points: real change'],
    ]);
    expect(corvanaRow).toMatchObject({ drop: false, rise: true });
  });

  it('puts clients waiting for their first check last, with no numbers rather than zeros', () => {
    const waiting = clientRow(project('n', 'New Client', 40), 'b', []);
    expect(waiting).toMatchObject({ week: null, metrics: [], drop: false });
    expect(sortClients([waiting, ...northlight()]).at(-1)?.name).toBe('New Client');
    expect(latestWeek(halvora, HALVORA)).toBe(WEEK);
    expect(latestWeek(halvora, 'other')).toBeNull();
  });
});

describe('how a change counts as real (F2-05, F2-16)', () => {
  it('needs 11.4 points at 25 prompts and less with more prompts', () => {
    expect(mdcTable().slice(0, 4)).toEqual([
      { prompts: 10, answers: 120, change: '18.1 points' },
      { prompts: 20, answers: 240, change: '12.8 points' },
      { prompts: 25, answers: 300, change: '11.4 points' },
      { prompts: 30, answers: 360, change: '10.4 points' },
    ]);
    expect(mdcTable().map((line) => line.prompts)).toEqual([10, 20, 25, 30, 50, 100]);
  });
});

describe('the all-clients CSV (SP-33)', () => {
  it('carries each client’s numbers with their runs and change words, and nothing else', () => {
    const lines = clientsCsv(northlight()).split('\r\n');
    expect(lines[0]).toBe(
      'Client,Week,Non-branded prompts,Change needed to count as real,Mention rate,Mention rate runs,Mention rate change,Share of voice,Share of voice runs,Share of voice change,Average position,Average position runs,Average position change,Citation rate,Citation rate runs,Citation rate change',
    );
    expect(lines[1]).toBe(
      `Halvora Skincare,${WEEK},30,10.4 points,21.4%,20.0% to 23.0%,down 11.9 points: real change,14.8%,,down 0.7 points: within normal swing,Not enough mentions,,,13.3%,,`,
    );
  });
});
