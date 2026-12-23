import { describe, expect, it } from 'vitest';
import {
  EvidenceBody,
  RunComparisonView,
  captureTime,
  evidenceCard,
  runComparison,
  type EvidenceRecord,
} from '../src';
import { SAMPLE_RECORD, SAMPLE_RUN_1, SAMPLE_RUNS } from '../src/sample';
import { expectSafe, html, unescapeHtml } from './support';

/* The evidence card (step 09 sections 4.1 and 5; F3-01 to F3-13). */

/** The page's words, a space between elements. */
const text = (markup: string) => unescapeHtml(markup.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');

describe('F3’s sample card (section 5)', () => {
  const card = evidenceCard(SAMPLE_RECORD);

  it('has the header: prompt · ChatGPT · run 2 of 3 · 7 December 2026, 10:42 IST · gpt-6 · India · English', () => {
    expect(card.header).toEqual({
      prompt: 'best CRM for small business in India',
      engine: 'ChatGPT',
      run: 'run 2 of 3',
      capturedAt: '2026-12-07T05:12:00Z',
      model: 'gpt-6',
      country: 'India',
      language: 'English',
      branded: false,
    });
    expect(captureTime(card.header.capturedAt!, 'Asia/Kolkata')).toBe('7 December 2026, 10:42 IST');
  });

  it('lists the brands in order with their role, description and phrases', () => {
    expect(
      card.brands?.map((brand) => [
        brand.position,
        brand.name,
        brand.role,
        brand.sentimentText,
        brand.phrases,
      ]),
    ).toEqual([
      [1, 'PipeLoop', 'Rival', 'Positive', ['popular pick', 'simple pipeline']],
      [2, 'Briskly', 'Rival', 'Positive', ['generous free plan']],
      [3, 'Salesmint', 'Rival', 'Neutral', ['GST-ready invoicing']],
      [4, 'Corvana', 'Client', 'Neutral', ['affordable option for small teams']],
      [5, 'Ledgerly', 'Unknown, sent to review', 'Neutral', []],
    ]);
  });

  it('lists every source with its type', () => {
    expect(card.sources?.map((source) => [source.position, source.label, source.type])).toEqual([
      [1, 'bestcrmguide.in/top-crm-india', 'Third party'],
      [2, 'pipeloop.com/pricing', 'Rival'],
      [3, 'reddit.com/r/IndianStartups/comments/1abcde/best_crm_for_a_small_team/', 'Community'],
      [4, 'corvana.com/features/whatsapp', 'Own'],
      [5, 'Google Business Profile: Briskly Technologies', 'Rival profile'],
    ]);
    // Only http(s) addresses link; a profile without an address is text.
    expect(card.sources?.map((source) => source.href)).toEqual([
      'https://bestcrmguide.in/top-crm-india',
      'https://pipeloop.com/pricing',
      'https://www.reddit.com/r/IndianStartups/comments/1abcde/best_crm_for_a_small_team/',
      'https://corvana.com/features/whatsapp',
      null,
    ]);
  });

  it('flags what matters, and shows ChatGPT’s three searches', () => {
    expect(card.flags.map((flag) => flag.text)).toEqual(['Corvana is named and its own page is cited.']);
    expect(card.fanout).toEqual([
      'best CRM software India 2026',
      'CRM with WhatsApp integration small business',
      'affordable CRM for Indian startups',
    ]);
    // Run 1 of the same prompt cites Corvana's page without naming Corvana (section 4.1, item 4).
    expect(evidenceCard(SAMPLE_RUN_1).flags.map((flag) => [flag.tone, flag.text])).toEqual([
      ['warn', 'Your page corvana.com/features/whatsapp was cited, but this answer never names Corvana.'],
    ]);
  });

  it('renders the answer with the client in the accent mark, rivals in grey, the unknown brand underlined and the phrases underlined', () => {
    const markup = html(<EvidenceBody card={card} />);
    expectSafe(markup);
    expect(markup).toContain('<span class="bm c" title="Corvana · client">Corvana</span>');
    expect(markup).toContain('<span class="bm r" title="PipeLoop · rival">PipeLoop</span>');
    expect(markup).toContain('<span class="bm u" title="Ledgerly · unknown brand">Ledgerly</span>');
    expect(markup).toContain(
      '<span class="phr" title="How Corvana is described">affordable option for small teams</span>',
    );
    expect(markup).toContain('<span class="phr" title="How Briskly is described">generous free plan</span>');
    const page = text(markup);
    expect(page).toContain('Brands in order # Brand Role How it’s described Phrases');
    expect(page).toContain('4 Corvana Client Neutral “affordable option for small teams”');
    expect(page).toContain('5 Ledgerly Unknown, sent to review Neutral No phrase kept');
    expect(page).toContain('Sources (5)');
    expect(page).toContain('5 Google Business Profile: Briskly Technologies Rival profile');
    expect(page).toContain(
      'Searches ChatGPT ran behind this answer best CRM software India 2026 CRM with WhatsApp integration small business affordable CRM for Indian startups',
    );
    // Sources open in a new tab without passing the page on (F3-02).
    expect(markup).toContain(
      '<a class="url" href="https://corvana.com/features/whatsapp" target="_blank" rel="nofollow noopener noreferrer">corvana.com/features/whatsapp</a>',
    );
  });

  it('compares the three runs: “Corvana named in 2 of 3 runs; sources overlap 40%”', () => {
    const comparison = runComparison(SAMPLE_RUNS, SAMPLE_RECORD.client, 'chatgpt', SAMPLE_RECORD.prompt.id);
    // Run 3 shows no sources, so only runs 1 and 2 overlap: {corvana.com, pipeloop.com} against
    // five sources, 2 of 5 = 40% (step 06's Jaccard).
    expect(comparison.summary).toBe('Corvana named in 2 of 3 runs; sources overlap 40%.');
    expect(comparison.runs.map((run) => [run.label, run.pill, run.domains])).toEqual([
      ['Run 1', 'Not named', ['corvana.com', 'pipeloop.com']],
      [
        'Run 2',
        'Named #4',
        [
          'bestcrmguide.in',
          'pipeloop.com',
          'reddit.com',
          'corvana.com',
          'Business profile: Briskly Technologies',
        ],
      ],
      ['Run 3', 'Named #1', null],
    ]);
    const markup = html(<RunComparisonView comparison={comparison} />);
    expectSafe(markup);
    const page = text(markup);
    expect(page).toContain('Corvana named in 2 of 3 runs; sources overlap 40%.');
    expect(page).toContain('Run 3 Named #1 Corvana PipeLoop No sources shown');
  });
});

describe('what a run returned instead of an answer (SP-35)', () => {
  const without = (answer: EvidenceRecord['answer'], extraction: EvidenceRecord['extraction'] = null) =>
    evidenceCard({ ...SAMPLE_RECORD, answer, extraction });

  it('says so in words, with no brands, sources or searches', () => {
    const missing = without(null);
    expect(missing.state).toBe('not_returned');
    expect(missing.stateText).toBe('No answer came back for this run. It is left out of every percentage.');
    expect([missing.brands, missing.sources, missing.fanout]).toEqual([null, null, null]);
    expect(html(<EvidenceBody card={missing} />)).toContain(
      '<div class="ans ans-empty">No answer came back for this run. It is left out of every percentage.</div>',
    );
    const overview = evidenceCard({
      ...SAMPLE_RECORD,
      link: { ...SAMPLE_RECORD.link, engine: 'ai_overview' },
      answer: { ...SAMPLE_RECORD.answer!, status: 'no_ai_overview', markdown: '' },
    });
    expect(overview.stateText).toContain('Google showed no AI Overview for this search.');
    expect(overview.header.model).toBe('gpt-6');
  });

  it('says what the extraction has not checked', () => {
    const pending = without(SAMPLE_RECORD.answer);
    expect(pending.notes).toEqual(['Brands and sources are not extracted yet.']);
    expect(pending.brands).toBeNull();
    const batch = without(SAMPLE_RECORD.answer, { ...SAMPLE_RECORD.extraction!, status: 'pending_llm' });
    expect(batch.notes[0]).toMatch(/^Sentiment and phrases are not checked yet/);
    const failed = without(SAMPLE_RECORD.answer, {
      ...SAMPLE_RECORD.extraction!,
      status: 'llm_failed',
      brands: SAMPLE_RECORD.extraction!.brands.map((brand) => ({ ...brand, sentiment: null, phrases: [] })),
    });
    expect(failed.notes[0]).toMatch(/^The extraction model failed on this answer/);
    expect(failed.brands?.map((brand) => brand.sentimentText)).toEqual(Array(5).fill('Not checked'));
  });

  it('says when the brands are ChatGPT’s own list, in an answer the model was not asked about (S11-29)', () => {
    const [, , , , unknown] = SAMPLE_RECORD.extraction!.brands;
    const listed = without(SAMPLE_RECORD.answer, {
      ...SAMPLE_RECORD.extraction!,
      brands: [{ ...unknown!, position: 1, sentiment: null, phrases: [], found_by: 'chatgpt' }],
    });
    expect(listed.notes).toEqual([
      'The extraction model has not read this answer, which named no brand you tracked when it came in. Its unknown brands are from ChatGPT’s own list; sentiment and phrases are not checked.',
    ]);
    expect(listed.brands).toMatchObject([
      { kind: 'unknown', role: 'Unknown, sent to review', sentimentText: 'Not checked' },
    ]);
  });

  it('holds sentiment labels back on an engine below step 05’s accuracy bar, keeping the phrases', () => {
    const held = evidenceCard(SAMPLE_RECORD, {
      sentimentGate: { chatgpt: 'failed', gemini: 'passed', ai_overview: 'passed', ai_mode: 'passed' },
    });
    expect(held.brands?.map((brand) => [brand.sentiment, brand.sentimentText])[0]).toEqual([
      null,
      'Held back',
    ]);
    expect(held.brands?.[0]?.phrases).toEqual(['popular pick', 'simple pipeline']);
    expect(held.notes).toEqual([
      'Sentiment labels on ChatGPT are held back: they missed step 05’s accuracy bar.',
    ]);
  });

  it('shows no fan-out section off ChatGPT, and says when ChatGPT ran no search', () => {
    const gemini = evidenceCard({ ...SAMPLE_RECORD, link: { ...SAMPLE_RECORD.link, engine: 'gemini' } });
    expect(gemini.fanout).toBeNull();
    expect(text(html(<EvidenceBody card={gemini} />))).not.toContain('Searches ChatGPT ran');
    const none = evidenceCard({ ...SAMPLE_RECORD, answer: { ...SAMPLE_RECORD.answer!, fanout_queries: [] } });
    expect(text(html(<EvidenceBody card={none} />))).toContain('No searches recorded for this answer.');
  });

  it('marks a daily prompt’s run as a daily check, a branded check with its badge, and a missing model label', () => {
    const daily = evidenceCard({
      ...SAMPLE_RECORD,
      prompt: { ...SAMPLE_RECORD.prompt, schedule: 'daily', language: 'hinglish' },
      check: { ...SAMPLE_RECORD.check!, is_branded: true },
      answer: { ...SAMPLE_RECORD.answer!, model_label: ' ' },
    });
    expect(daily.header).toMatchObject({
      run: 'daily check',
      branded: true,
      model: 'No model label disclosed',
      language: 'Hinglish',
    });
    expect(daily.lang).toBe('hi-Latn');
  });

  it('counts runs without an answer out of “k of 3”, and says when the overlap cannot be measured', () => {
    const [first, second] = SAMPLE_RUNS;
    const comparison = runComparison(
      [
        first!,
        { ...second!, status: 'no_answer', brands: null, citations: null, extractionStatus: null },
        { ...first!, linkId: 'x', label: 'Run 3', run: 3, extractionStatus: 'pending_llm' },
      ],
      SAMPLE_RECORD.client,
      'chatgpt',
      SAMPLE_RECORD.prompt.id,
    );
    expect(comparison.summary).toBe(
      'Corvana named in 0 of 1 run; sources overlap not measured: fewer than two runs show sources.',
    );
    expect(comparison.runs.map((run) => [run.pill, run.note !== null])).toEqual([
      ['Not named', false],
      ['No answer', false],
      ['Not named', true],
    ]);
  });
});

describe('the card’s markup', () => {
  it('escapes everything the engine wrote, including brand names and source titles', () => {
    const card = evidenceCard({
      ...SAMPLE_RECORD,
      extraction: {
        ...SAMPLE_RECORD.extraction!,
        citations: [
          {
            ...SAMPLE_RECORD.extraction!.citations[0]!,
            title: '<img src=x onerror=alert(1)>',
            url: 'javascript:alert(1)',
          },
        ],
      },
    });
    const markup = html(<EvidenceBody card={card} />);
    expectSafe(markup);
    expect(markup).not.toContain('<img');
    expect(unescapeHtml(markup)).toContain('<img src=x onerror=alert(1)>');
    expect(card.sources?.[0]?.href).toBeNull();
  });
});
