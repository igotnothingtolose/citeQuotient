import { SENTIMENT_GATE } from '@cq/core';
import { describe, expect, it } from 'vitest';
import { processedCsv, processedHeader, type ProcessedRun } from '../src';
import { SAMPLE_RECORD } from '../src/sample';

/*
 * The processed CSV (section 4.7; SP-33): each run's brands, labels, sources and flags, worded as
 * the evidence card words them, and nothing of the answer's text. The 360 stored answers are checked
 * for answer text in stored-cards.test.tsx, which extracts them once.
 */

const record = SAMPLE_RECORD;

const SAMPLE_RUN: ProcessedRun = {
  week: '2026-12-07',
  checkedOn: '2026-12-07',
  prompt: record.prompt.text,
  branded: false,
  intent: 'Discovery',
  language: record.prompt.language,
  country: record.prompt.country,
  engine: record.link.engine,
  run: '2 of 3',
  modelLabel: record.answer!.model_label,
  capturedAt: record.answer!.captured_at,
  status: record.answer!.status,
  extraction: record.extraction,
  card: 'https://app.example/w/ws/projects/p/answers/run-2',
};

/** The CSV's rows as header → value records (the test's own small reader: quotes and commas only). */
function rows(csv: string): Record<string, string>[] {
  const lines: string[][] = [];
  let field = '';
  let line: string[] = [];
  let quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const char = csv[i]!;
    if (quoted) {
      if (char === '"' && csv[i + 1] === '"') {
        field += '"';
        i++;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      line.push(field);
      field = '';
    } else if (char === '\r' && csv[i + 1] === '\n') {
      line.push(field);
      lines.push(line);
      line = [];
      field = '';
      i++;
    } else field += char;
  }
  const [header = [], ...body] = lines;
  return body.map((values) => Object.fromEntries(header.map((name, index) => [name, values[index] ?? ''])));
}

describe('the processed CSV of the answers behind a number (section 4.7)', () => {
  it('words the F3 sample card’s run as the card does: brands, labels, sources and flags', () => {
    const csv = processedCsv([SAMPLE_RUN], { client: 'Corvana' });
    expect(rows(csv)).toEqual([
      {
        Week: '2026-12-07',
        'Checked on': '2026-12-07',
        Prompt: 'best CRM for small business in India',
        'Branded prompt': 'No',
        Intent: 'Discovery',
        Language: 'English',
        Country: 'India',
        Engine: 'ChatGPT',
        Run: '2 of 3',
        'Model label': 'gpt-6',
        'Captured (UTC)': '2026-12-07 05:12',
        Answer: 'Answered',
        Extraction: 'Extracted',
        'Corvana named': 'Yes',
        'Corvana position': '4',
        'Corvana sentiment': 'Neutral',
        'Brands in order':
          '1. PipeLoop (Rival · Positive); 2. Briskly (Rival · Positive); 3. Salesmint (Rival · Neutral); ' +
          '4. Corvana (Client · Neutral); 5. Ledgerly (Unknown, sent to review · Neutral)',
        Sources: '5',
        'Sources in order':
          '1. bestcrmguide.in/top-crm-india (Third party); 2. pipeloop.com/pricing (Rival); ' +
          '3. reddit.com/r/IndianStartups/comments/1abcde/best_crm_for_a_small_team/ (Community); ' +
          '4. corvana.com/features/whatsapp (Own); 5. Google Business Profile: Briskly Technologies (Rival profile)',
        'Cited but not named': 'No',
        'Named but not cited': 'No',
        'No sources shown': 'No',
        'Evidence card': 'https://app.example/w/ws/projects/p/answers/run-2',
      },
    ]);
    // Never the answer, its phrases, the cited pages' titles or ChatGPT's searches (SP-33).
    expect(csv).not.toContain(record.answer!.markdown.slice(0, 60));
    for (const phrase of record.extraction!.brands.flatMap((brand) => brand.phrases))
      expect(csv).not.toContain(phrase);
    for (const citation of record.extraction!.citations.filter((each) => each.kind === 'website'))
      if (citation.title) expect(csv).not.toContain(citation.title);
    for (const query of record.answer!.fanout_queries) expect(csv).not.toContain(query);
    expect(csv.startsWith('Week,Checked on,Prompt,')).toBe(true);
    expect(csv.endsWith('\r\n')).toBe(true);
  });

  it('says what a run returned instead of an answer, and leaves the derived columns empty', () => {
    const states = rows(
      processedCsv(
        [
          { ...SAMPLE_RUN, status: null, modelLabel: null, capturedAt: null, extraction: null },
          { ...SAMPLE_RUN, status: 'no_answer', extraction: null },
          { ...SAMPLE_RUN, engine: 'ai_overview', status: 'no_ai_overview', extraction: null },
          { ...SAMPLE_RUN, status: 'error', extraction: null },
        ],
        { client: 'Corvana' },
      ),
    );
    expect(states.map((row) => row.Answer)).toEqual([
      'Not returned',
      'No answer',
      'No AI Overview',
      'Engine error',
    ]);
    // No model label on a run that never came back; never a zero for what was not measured (SP-35).
    expect(states[0]!['Model label']).toBe('');
    for (const row of states) {
      for (const column of [
        'Extraction',
        'Corvana named',
        'Brands in order',
        'Sources',
        'Cited but not named',
      ])
        expect(row[column], column).toBe('');
    }
  });

  it('says “not checked” for an answer not extracted yet, and what the extraction could not check', () => {
    const [waiting, pending, failed] = rows(
      processedCsv(
        [
          { ...SAMPLE_RUN, extraction: null },
          { ...SAMPLE_RUN, extraction: { ...record.extraction!, status: 'pending_llm' } },
          {
            ...SAMPLE_RUN,
            extraction: {
              ...record.extraction!,
              status: 'llm_failed',
              brands: record.extraction!.brands.map((brand) => ({ ...brand, sentiment: null })),
            },
          },
        ],
        { client: 'Corvana' },
      ),
    );
    expect(waiting).toMatchObject({
      Answer: 'Answered',
      Extraction: 'Not extracted yet',
      'Corvana named': 'Not checked',
      'Brands in order': 'Not checked',
      'Sources in order': 'Not checked',
      'No sources shown': 'Not checked',
    });
    expect(pending!.Extraction).toBe('Brands from the alias match; sentiment not checked yet');
    expect(failed).toMatchObject({
      Extraction: 'Model failed: brands from the alias match only',
      'Corvana sentiment': 'Not checked',
    });
    expect(failed!['Brands in order']).toContain('4. Corvana (Client · Not checked)');
  });

  it('holds sentiment back on an engine below step 05’s bar, as the card does', () => {
    const gate = { ...SENTIMENT_GATE, chatgpt: 'failed' as const };
    const [row] = rows(processedCsv([SAMPLE_RUN], { client: 'Corvana', sentimentGate: gate }));
    expect(row!['Corvana sentiment']).toBe('Held back');
    expect(row!['Brands in order']).toContain('1. PipeLoop (Rival · Held back)');
  });

  it('lists no sources as such, and a client not named as no', () => {
    const [row] = rows(
      processedCsv(
        [
          {
            ...SAMPLE_RUN,
            extraction: {
              ...record.extraction!,
              brands: record.extraction!.brands.filter((brand) => brand.role !== 'client'),
              citations: [],
              no_sources: true,
            },
          },
        ],
        { client: 'Corvana' },
      ),
    );
    expect(row).toMatchObject({
      'Corvana named': 'No',
      'Corvana position': '',
      'Corvana sentiment': '',
      Sources: '0',
      'Sources in order': 'No sources shown',
      'No sources shown': 'Yes',
    });
  });

  it('keeps a prompt a spreadsheet would read as a formula as text, and quotes what needs it', () => {
    const csv = processedCsv([{ ...SAMPLE_RUN, prompt: '=HYPERLINK("x","best, CRM")' }], { client: null });
    expect(csv).toContain(`,"'=HYPERLINK(""x"",""best, CRM"")",`);
    expect(processedHeader({ client: null }).slice(13, 16)).toEqual([
      'Client named',
      'Client position',
      'Client sentiment',
    ]);
  });
});
