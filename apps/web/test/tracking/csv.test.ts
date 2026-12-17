import { numberValue } from '@cq/core';
import { describe, expect, it } from 'vitest';
import { csvField, csvFileName, csvLines, metricsCsv } from '../../lib/tracking/csv';
import { CORVANA, PIPELOOP, corvanaTiles, rate, row } from './rows';

const names = new Map([
  [CORVANA, 'Corvana'],
  [PIPELOOP, 'PipeLoop'],
]);

describe('CSV fields', () => {
  it('quotes commas, quotes and line breaks, and defuses formulas', () => {
    expect(csvField('Corvana, Inc.')).toBe('"Corvana, Inc."');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField('two\nlines')).toBe('"two\nlines"');
    expect(csvField('=HYPERLINK("http://x")')).toBe('"\'=HYPERLINK(""http://x"")"');
    expect(csvField('+91 phone')).toBe("'+91 phone");
    expect(csvField('@cmd')).toBe("'@cmd");
    expect(csvField(0.380952380952)).toBe('0.380952');
    expect(csvField(null)).toBe('');
    expect(csvField(Number.NaN)).toBe('');
    expect(
      csvLines([
        ['a', 1],
        ['b', null],
      ]),
    ).toBe('a,1\r\nb,\r\n');
  });

  it('names files with letters, digits and dashes only', () => {
    expect(csvFileName('Corvana CRM', 'metrics', '2026-11-30')).toBe('corvana-crm-metrics-2026-11-30.csv');
    expect(csvFileName('Brindle & Co.', 'métricas')).toBe('brindle-co-metricas.csv');
    expect(csvFileName('')).toBe('export.csv');
  });
});

describe('the metrics CSV (F2-12, SP-33): metrics only, never answers', () => {
  const rows = [
    ...corvanaTiles(),
    // Rows whose detail quotes answers: phrases and the cells behind the gaps.
    row('phrases', numberValue({ value: 2 }), {
      brand_id: PIPELOOP,
      detail: { phrases: [{ text: 'simple pipeline that SMEs love', count: 41 }] },
    }),
    row('share_of_voice', rate(220, 789), {
      brand_id: PIPELOOP,
      detail: { quote: 'PipeLoop is the best CRM in India, says the answer' },
    }),
    // A prompt's own row and an annotation stay out.
    row('mention_rate', rate(2, 3), {
      grain: 'prompt',
      prompt_id: 'p',
      check_id: 'c',
      checked_on: '2026-11-30',
    }),
    row('model_label_changed', numberValue({ value: 1 }), { brand_id: null, engine: 'gemini' }),
  ];
  const csv = metricsCsv(rows, (id) => names.get(id));
  const lines = csv.trimEnd().split('\r\n');

  it('has one line per scope, brand and metric of the week, with its basis and verdict', () => {
    expect(lines[0]).toBe(
      'Week,Prompts,Engine,Intent,Language,Model label,Brand,Metric,Shown,Value,Reason for no value,Numerator,Denominator,Lowest run,Highest run,Runs,Valid answers,Requested answers,Coverage,Change verdict',
    );
    const mention = lines.find((line) => line.startsWith('2026-11-30,') && line.includes(',Mention rate,'));
    expect(mention).toBe(
      '2026-11-30,Non-branded,All engines,All intents,All languages,,Corvana,Mention rate,38.1%,0.380952,,112,294,0.357143,0.397959,3,294,300,,within normal swing',
    );
    expect(lines.some((line) => line.includes(',PipeLoop,Share of voice,27.9%,'))).toBe(true);
    // Both weeks' rows of the tiles are there (8), and PipeLoop's share of voice (1): nothing else.
    expect(lines).toHaveLength(1 + 8 + 1);
  });

  it('carries no answer text, phrase, quote or prompt-level row', () => {
    expect(csv).not.toContain('simple pipeline');
    expect(csv).not.toContain('best CRM in India');
    expect(csv).not.toMatch(/phrases|Model label changed|model_label_changed/i);
    expect(csv.match(/Mention rate/g)).toHaveLength(2);
  });
});
