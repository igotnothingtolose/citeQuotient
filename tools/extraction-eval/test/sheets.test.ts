import { ENGINES } from '@cq/core';
import { parseCsvRecords } from '@cq/fixture-tools';
import { toCsv } from '@cq/week1/csv';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Extraction } from '@cq/extraction';
import {
  BRAND_SHEET_FIELDS,
  BrandNames,
  brandSheet,
  excerpt,
  readBrandLabels,
  readSentimentLabels,
  SAMPLE_NON_ENGLISH,
  SAMPLE_PER_ENGINE,
  sentimentSample,
} from '../src/labels';
import { EvalSet } from '../src/set';

const set = new EvalSet();
let aliasStage: Map<string, Extraction>;

beforeAll(async () => {
  aliasStage = await set.aliasStage();
});

describe('the stored answers', () => {
  it('reads all 360, 90 per engine, with the 144 Hindi and Hinglish answers of prompts A07–A10, B07–B10 and C07–C10', () => {
    expect(set.answers).toHaveLength(360);
    for (const engine of ENGINES) expect(set.answers.filter((a) => a.engine === engine)).toHaveLength(90);
    const other = set.answers.filter((answer) => answer.language !== 'en');
    expect(other).toHaveLength(144);
    expect([...new Set(other.map((answer) => answer.promptId))].sort()).toEqual([
      'A07',
      'A08',
      'A09',
      'A10',
      'B07',
      'B08',
      'B09',
      'B10',
      'C07',
      'C08',
      'C09',
      'C10',
    ]);
  });

  it('builds one project per category, with the step 03 client', () => {
    expect([...set.projects.keys()].sort()).toEqual(['agency_noida', 'crm_india', 'skincare_india']);
    const clients = [...set.projects.values()].map((p) => p.brands.find((b) => b.role === 'client')?.name);
    expect(clients).toEqual(['EZ Rankings', 'LeadSquared', 'Minimalist']);
  });
});

describe('the brand sheet', () => {
  it('has one row per answer, the brands.csv matches pre-filled in order of first mention', () => {
    const rows = brandSheet(set.answers, aliasStage);
    expect(rows).toHaveLength(360);
    const first = rows.find((row) => row.answer_id === 'A01_ai_mode_r1');
    expect(first?.matched).toBe('Adsdad Digital; DigiStreet Media; PraharX Technologies; Bliss Marcom');
    expect(first?.brands).toBe(first?.matched);
    expect(first?.checked).toBe('');
    // ChatGPT's own brand list is there to help, and only for ChatGPT.
    expect(rows.some((row) => row.engine === 'chatgpt' && row.chatgpt_brands !== '')).toBe(true);
    expect(rows.filter((row) => row.engine !== 'chatgpt').every((row) => row.chatgpt_brands === '')).toBe(
      true,
    );
  });

  it('comes back from a spreadsheet as it went in, Devanagari included', () => {
    const rows = brandSheet(set.answers, aliasStage);
    const read = parseCsvRecords(toCsv(rows, BRAND_SHEET_FIELDS));
    expect(read).toHaveLength(360);
    const hindi = set.answers.find((answer) => answer.language === 'hi');
    expect(read.find((row) => row.answer_id === hindi?.id)?.answer).toBe(hindi?.parsed.markdown);
  });
});

describe('the sentiment sample', () => {
  it('takes 50 mentions per engine, 20 of them Hindi or Hinglish, at most two per answer, the same every time', () => {
    const rows = sentimentSample(set.answers, aliasStage);
    expect(rows).toHaveLength(4 * SAMPLE_PER_ENGINE);
    for (const engine of ENGINES) {
      const mine = rows.filter((row) => row.engine === engine);
      expect(mine).toHaveLength(SAMPLE_PER_ENGINE);
      expect(mine.filter((row) => row.language !== 'en')).toHaveLength(SAMPLE_NON_ENGLISH);
    }
    const perAnswer = new Map<string, number>();
    for (const row of rows)
      perAnswer.set(String(row.answer_id), (perAnswer.get(String(row.answer_id)) ?? 0) + 1);
    expect(Math.max(...perAnswer.values())).toBeLessThanOrEqual(2);
    expect(new Set(rows.map((row) => `${row.answer_id} ${row.brand}`)).size).toBe(rows.length);
    expect(sentimentSample(set.answers, aliasStage)).toEqual(rows);
    expect(sentimentSample(set.answers, aliasStage, 7)).not.toEqual(rows);
    for (const row of rows) expect(String(row.excerpt)).toMatch(/«.+»/);
  });

  it('shows the mention with its line, and the next lines when the line is short', () => {
    const text = 'Intro line.\n1. **Corvana**\n   Good for small teams.\n2. PipeLoop';
    const at = text.indexOf('Corvana');
    expect(excerpt(text, at, at + 7)).toBe('1. **«Corvana»** Good for small teams. 2. PipeLoop');
    const long = `${'a '.repeat(150)}Corvana is slow.${' b'.repeat(200)}`;
    const start = long.indexOf('Corvana');
    const cut = excerpt(long, start, start + 7, 20, 30);
    expect(cut).toBe(`…${'a '.repeat(10).trimStart()}«Corvana» is slow.${' b'.repeat(10)}…`);
  });
});

describe('reading the labels', () => {
  const known = new Set(set.answers.map((answer) => answer.id));

  it('reads only the brand rows marked checked, names split on ";"', () => {
    const text = [
      'answer_id,brands,checked,notes',
      'A01_chatgpt_r1,ROI Hunt; Promotion Adda ;Some Agency,yes,',
      'A01_chatgpt_r2,ROI Hunt,,not read yet',
      'A01_chatgpt_r3,,Yes,names no brand',
    ].join('\n');
    const labels = readBrandLabels(text, known);
    expect([...labels.keys()]).toEqual(['A01_chatgpt_r1', 'A01_chatgpt_r3']);
    expect(labels.get('A01_chatgpt_r1')?.brands).toEqual(['ROI Hunt', 'Promotion Adda', 'Some Agency']);
    expect(labels.get('A01_chatgpt_r3')?.brands).toEqual([]);
  });

  it('refuses an unknown answer or one labelled twice', () => {
    expect(() => readBrandLabels('answer_id,brands,checked\nZ99_chatgpt_r1,X,yes', known)).toThrow(
      /unknown answer/,
    );
    expect(() =>
      readBrandLabels('answer_id,brands,checked\nA01_chatgpt_r1,X,yes\nA01_chatgpt_r1,Y,yes', known),
    ).toThrow(/labelled twice/);
  });

  it('reads sentiment rows that have a label and refuses anything but the three', () => {
    const text = 'answer_id,brand,sentiment\nA01_chatgpt_r1,ROI Hunt,Positive\nA01_chatgpt_r1,ViralBulls,\n';
    expect(readSentimentLabels(text, known)).toEqual([
      { answerId: 'A01_chatgpt_r1', brand: 'ROI Hunt', sentiment: 'positive' },
    ]);
    expect(() =>
      readSentimentLabels('answer_id,brand,sentiment\nA01_chatgpt_r1,ROI Hunt,great', known),
    ).toThrow(/not positive, neutral or negative/);
  });

  it("scores any of a listed brand's names as that brand, and other names as written", () => {
    const names = new BrandNames(
      set.projects.get('agency_noida') ?? {
        brands: [],
        facts: [],
        ownDomains: [],
        rivalDomains: [],
        labels: [],
      },
    );
    expect(names.canonical('Promotion Adda')).toBe('PromotionAdda');
    expect(names.key('promotionadda')).toBe(names.key('PromotionAdda'));
    expect(names.tracked('Viral Bulls')).toBe(true);
    expect(names.canonical('  Some Agency ')).toBe('Some Agency');
    expect(names.tracked('Some Agency')).toBe(false);
  });
});
