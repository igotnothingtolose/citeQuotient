import type { FixQuestion } from '@cq/audit';
import type { AuditRunRow, Db } from '@cq/db/pipeline';
import type { ExtractionProject } from '@cq/extraction';
import { describe, expect, it } from 'vitest';
import { readAuditAnswers } from '../src/audit/reading';

// How an audit's stored answers become its report's runs (step 10 section 4.1, stages 6 and 9;
// F1-17), without a database: no site was classified by the model before.

const db = Object.assign(() => Promise.resolve([]), { array: (value: unknown) => value }) as unknown as Db;

const CLIENT = 'c0000000-0000-4000-8000-000000000001';
const RIVAL = 'c0000000-0000-4000-8000-000000000002';
const project = (rivals: readonly string[] = []): ExtractionProject => ({
  brands: [
    { id: CLIENT, name: 'Corvana', role: 'client', aliases: [{ alias: 'Corvana' }] },
    ...rivals.map((name) => ({ id: RIVAL, name, role: 'rival' as const, aliases: [{ alias: name }] })),
  ],
  facts: [],
  ownDomains: ['corvana.com'],
  rivalDomains: [],
  labels: [],
});

const questions: FixQuestion[] = [
  { id: 'q1', text: 'best crm for small teams', intent: 'discovery', branded: false },
  { id: 'q2', text: 'is corvana any good', intent: 'brand', branded: true },
];

const llm = (...names: string[]) => ({
  skipped: false,
  calls: [],
  output: {
    brands: names.map((name) => ({ name, brand_id: null, sentiment: 'positive', phrases: [] })),
    claims: [],
  },
  facts_hash: 'none',
  failure: null,
  answered_by: null,
});

let id = 0;
const row = (
  promptId: string,
  run: number,
  markdown: string | null,
  extraction: AuditRunRow['extraction'],
  urls: readonly string[] = [],
): AuditRunRow => ({
  promptId,
  engine: 'gemini',
  run,
  answer:
    markdown === null
      ? null
      : {
          id: `answer-${++id}`,
          engine: 'gemini',
          status: 'ok',
          markdown,
          citations: urls.map((url, index) => ({ url, title: null, kind: 'website', position: index + 1 })),
          providerBrandEntities: [],
          capturedOn: '2026-12-18',
          capturedAt: '2026-12-18T10:03:00.000Z',
          modelLabel: 'gemini-3',
        },
  extraction,
});

const read = (text: string, ...names: string[]) => ({
  status: 'complete' as const,
  llm: llm(...names),
  text,
});
const noNames = () => Promise.reject(new Error('no names to look up'));

describe('an audit’s answers, read for its report', () => {
  it('take their rivals from the answers when none were given, with every spelling and their own sites', async () => {
    const said = read('1. Zoho CRM\n2. Corvana\n3. Freshsales', 'Zoho CRM', 'Corvana', 'Freshsales');
    const again = read('Zoho is the safe pick, then Freshsales.', 'Zoho', 'Freshsales');
    const rows = [
      row('q1', 1, said.text, said, ['https://www.zoho.com/crm/', 'https://www.g2.com/categories/crm']),
      row('q1', 2, again.text, again, ['https://www.corvana.com/compare/zoho']),
      row('q1', 3, null, null),
      // The question that names the prospect never picks its rivals.
      row('q2', 1, 'Corvana is better than Onlyhere.', read('', 'Corvana', 'Onlyhere')),
    ];
    const asked: unknown[] = [];
    const reading = await readAuditAnswers(db, project(), rows, {
      category: 'CRM software',
      questions,
      namesOf: (rivals) => {
        asked.push(...rivals);
        return Promise.resolve({
          names: rivals.map((rival) =>
            [rival.name, ...(rival.answerNames ?? [])].map((alias) => ({
              alias,
              script: 'latin' as const,
              source: 'brand_name' as const,
              matchCase: true,
              generic: false,
              contextWords: [],
            })),
          ),
          calls: [],
        });
      },
    });
    expect(asked).toEqual([
      { name: 'Freshsales', answerNames: [] },
      { name: 'Zoho', answerNames: ['Zoho CRM'] },
    ]);
    expect(reading.rivals).toEqual([
      { id: 'found-1', found: true },
      { id: 'found-2', found: true },
    ]);
    const [first, second, missing] = reading.runs;
    expect(first!.extraction!.brands.map((brand) => [brand.name, brand.role, brand.position])).toEqual([
      ['Zoho', 'rival', 1],
      ['Corvana', 'client', 2],
      ['Freshsales', 'rival', 3],
    ]);
    // Its own site is the rival's, not a third party's, and the prospect's own is its own.
    expect(first!.extraction!.citations.map((citation) => [citation.site, citation.class])).toEqual([
      ['zoho.com', 'rival'],
      ['g2.com', 'third_party'],
    ]);
    expect(second!.extraction!.citations[0]).toMatchObject({ class: 'own' });
    expect(missing).toMatchObject({ status: null, extraction: null, markdown: null });
  });

  it('keep the rivals typed, whoever the answers name most', async () => {
    const said = read('', 'Freshsales', 'PipeLoop');
    const rows = [1, 2, 3].map((run) => row('q1', run, 'Freshsales first, PipeLoop second.', said));
    const reading = await readAuditAnswers(db, project(['PipeLoop']), rows, {
      category: 'CRM software',
      questions,
      namesOf: noNames,
    });
    expect(reading.rivals).toEqual([{ id: RIVAL, found: false }]);
    expect(reading.runs[0]!.extraction!.brands.map((brand) => [brand.name, brand.role])).toEqual([
      ['Freshsales', 'unknown'],
      ['PipeLoop', 'rival'],
    ]);
  });

  it('count an answer the model never got to for the known names alone, and say so (SP-35)', async () => {
    const rows = [row('q1', 1, 'PipeLoop, Freshsales and Corvana.', null)];
    const { runs } = await readAuditAnswers(db, project(['PipeLoop']), rows, {
      category: 'CRM software',
      questions,
      namesOf: noNames,
    });
    expect(runs[0]!.extraction).toMatchObject({ status: 'llm_failed' });
    expect(runs[0]!.extraction!.brands.map((brand) => [brand.name, brand.sentiment])).toEqual([
      ['PipeLoop', null],
      ['Corvana', null],
    ]);
  });
});
