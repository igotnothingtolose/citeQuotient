import {
  ENGINES,
  WIN_SOURCE_LABELS,
  changeWithVerdict,
  clientLabelCounts,
  findMetric,
  formatMetric,
  formatPercent,
  formatRange,
  latestCells,
  leadingSources,
  materialiseWeek,
  mdcWords,
  metricAnswerOf,
  rivalSummary,
  storedCellOf,
  storedNewBrandCounts,
  winnerOf,
  type CheckInput,
  type Engine,
  type HistoryRow,
  type MetricName,
  type MetricRow,
  type PromptInfo,
  type StoredCell,
} from '@cq/core';
import { extractionRecord, readLlmRecord } from '@cq/extraction';
import { describe, expect, it } from 'vitest';
import { NORTHLIGHT, type ProjectSpec } from '../src/data';
import {
  SPEC_CLIENTS,
  SPEC_NOISE,
  SPEC_WEEKS,
  specChecks,
  specExtractor,
  specProject,
  type SpecBrandRef,
  type SpecCheck,
  type SpecClient,
} from '../src/spec';

/*
 * The acceptance fixtures of steps 08 and 11 (section 5 of each): the answers `pnpm seed:spec`
 * writes, put through the metric layer exactly as the metrics job does (the week before first, so
 * the verdicts read it), give every number section 5 lists, in the words the screens use.
 */

const [LAST_WEEK, WEEK] = SPEC_WEEKS;

interface Computed {
  readonly client: SpecClient;
  readonly project: ProjectSpec;
  readonly brands: readonly SpecBrandRef[];
  readonly checks: readonly SpecCheck[];
  readonly rows: readonly MetricRow[];
}

const idOf = (project: number, brand: number) =>
  `5bec0000-0000-4000-8000-${String(project).padStart(4, '0')}${String(brand).padStart(8, '0')}`;

function brandRefs(project: ProjectSpec, index: number): SpecBrandRef[] {
  return [
    { id: idOf(index, 0), name: project.client.name, role: 'client', domains: project.domains },
    ...project.rivals.map((rival, at): SpecBrandRef => ({
      id: idOf(index, at + 1),
      name: rival.name,
      role: 'rival',
      domains: rival.domains ?? [],
    })),
  ];
}

/** A week's checks as the metrics job reads them: prompt ids are the texts here. */
function checkInputs(checks: readonly SpecCheck[], week: string): CheckInput[] {
  return checks
    .filter((check) => check.week === week)
    .map((check) => ({
      id: `${week}|${check.prompt}`,
      prompt_id: check.prompt,
      checked_on: week,
      status: 'complete',
      branded: check.branded,
      answers: check.answers.map((answer) =>
        metricAnswerOf({
          prompt_id: check.prompt,
          engine: answer.engine,
          run: answer.run,
          status: answer.status,
          model_label: answer.modelLabel,
          extraction: answer.extraction,
        }),
      ),
    }));
}

const historyOf = (rows: readonly MetricRow[]): HistoryRow[] =>
  rows
    .filter((row) => row.grain === 'week')
    .map((row) => ({
      week: row.week,
      engine: row.engine,
      intent: row.intent,
      language: row.language,
      branded: row.branded,
      brand_id: row.brand_id,
      model_label: row.model_label,
      metric: row.metric,
      value: row.result.value,
      numerator: row.result.numerator,
      denominator: row.result.denominator,
      detail: row.detail,
    }));

function compute(client: SpecClient): Computed {
  const index = NORTHLIGHT.projects.findIndex((project) => project.brandName === client.project);
  const project = NORTHLIGHT.projects[index]!;
  const brands = brandRefs(project, index);
  const checks = specChecks(client, project, brands);
  const prompts = new Map<string, PromptInfo>(
    project.prompts.map((prompt) => [
      prompt.text,
      {
        id: prompt.text,
        intent: prompt.intent,
        language: prompt.language,
        branded: checks.find((check) => check.prompt === prompt.text)!.branded,
      },
    ]),
  );
  const base = {
    clientBrandId: brands[0]!.id,
    // As the database lists them: by name.
    rivalBrandIds: brands
      .filter((brand) => brand.role === 'rival')
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((brand) => brand.id),
    prompts,
    noise: SPEC_NOISE,
  };
  const before = materialiseWeek({
    ...base,
    week: LAST_WEEK,
    checks: checkInputs(checks, LAST_WEEK),
    history: [],
  });
  const lastWeek = new Map(
    checks
      .filter((check) => check.week === LAST_WEEK)
      .map((check) => [check.prompt, { headline: !check.branded, branded: check.branded }] as const),
  );
  const rows = materialiseWeek({
    ...base,
    week: WEEK,
    checks: checkInputs(checks, WEEK),
    history: historyOf(before),
    lastWeek,
  });
  return { client, project, brands, checks, rows: [...before, ...rows] };
}

const computed = new Map(SPEC_CLIENTS.map((client) => [client.project, compute(client)]));
const of = (name: string) => computed.get(name)!;

/** A week-grain row of the headline numbers (or the branded panel), all engines unless given. */
function at(
  data: Computed,
  metric: MetricName,
  brand: string | null,
  options: { week?: string; engine?: Engine; branded?: boolean } = {},
): MetricRow {
  const brandId = brand === null ? null : data.brands.find((each) => each.name === brand)!.id;
  const row = findMetric(data.rows, {
    week: options.week ?? WEEK,
    metric,
    brand_id: brandId,
    engine: options.engine ?? null,
    branded: options.branded ?? false,
  });
  if (!row) throw new Error(`no ${metric} row for ${brand ?? 'the answers'}`);
  return row;
}

/** A tile as the overview shows it: the value, its range, its basis, last week and the change. */
function tile(data: Computed, metric: MetricName) {
  const client = data.brands[0]!.name;
  const now = at(data, metric, client);
  const before = at(data, metric, client, { week: LAST_WEEK });
  return {
    value: formatMetric(metric, now.result),
    range: formatRange(metric, now.result.range),
    basis: [now.result.numerator, now.result.denominator],
    lastWeek: formatMetric(metric, before.result),
    change: changeWithVerdict(metric, now.result, before.result),
  };
}

describe('the Corvana overview (section 5)', () => {
  const corvana = of('Corvana CRM');

  it('shows the four tiles with their ranges, bases, last week and verdicts', () => {
    expect(tile(corvana, 'mention_rate')).toEqual({
      value: '38.1%',
      range: '35.7% to 39.8%',
      basis: [112, 294],
      lastWeek: '30.8%',
      change: '+7.3 points, within normal swing',
    });
    expect(at(corvana, 'mention_rate', 'Corvana').result).toMatchObject({
      n_valid: 294,
      n_requested: 300,
      runs: 3,
    });
    expect(tile(corvana, 'share_of_voice')).toEqual({
      value: '14.2%',
      range: '13.1% to 15.0%',
      basis: [112, 789],
      lastWeek: '13.6%',
      change: '+0.6 points, within normal swing',
    });
    expect(tile(corvana, 'average_position')).toEqual({
      value: '3.1',
      range: '2.9 to 3.4',
      basis: [347, 112],
      lastWeek: '3.4',
      change: '0.3 places higher, within normal swing',
    });
    expect(tile(corvana, 'citation_rate')).toEqual({
      value: '25.6%',
      range: '23.0% to 27.6%',
      basis: [67, 262],
      lastWeek: '12.9%',
      change: '+12.7 points, real change',
    });
  });

  it('fills the prompt table’s cells as k of 3 per engine, with No AI Overview where there was none', () => {
    const cells = (prompt: string) =>
      ENGINES.map((engine) => {
        const row = corvana.rows.find(
          (each) =>
            each.grain === 'prompt' &&
            each.week === WEEK &&
            each.prompt_id === prompt &&
            each.engine === engine &&
            each.metric === 'mention_rate' &&
            each.brand_id === corvana.brands[0]!.id,
        )!;
        return row.result.value === null
          ? formatMetric('mention_rate', row.result)
          : `${row.result.numerator} of ${row.result.denominator}`;
      });
    expect(cells('best CRM for small business in India')).toEqual(['2 of 3', '0 of 3', '3 of 3', '1 of 3']);
    expect(cells('Corvana vs PipeLoop')).toEqual(['3 of 3', '3 of 3', '3 of 3', '2 of 3']);
    expect(cells('CRM with WhatsApp integration')).toEqual(['0 of 3', '0 of 3', 'No AI Overview', '1 of 3']);
    expect(cells('CRM under ₹1,000 a month')).toEqual(['1 of 3', '0 of 3', '2 of 3', '0 of 3']);
  });

  it('describes each brand: share of voice, sentiment and the phrases used most', () => {
    const line = (brand: string) => ({
      voice: formatMetric('share_of_voice', at(corvana, 'share_of_voice', brand).result),
      sentiment: (['sentiment_positive', 'sentiment_neutral', 'sentiment_negative'] as const)
        .map((metric) => formatPercent(at(corvana, metric, brand).result.value ?? Number.NaN, 0))
        .join('/'),
      phrases: (at(corvana, 'phrases', brand).detail?.phrases as { text: string; count: number }[])
        .slice(0, 2)
        .map((phrase) => `${phrase.text} (${phrase.count})`),
    });
    expect(line('PipeLoop')).toEqual({
      voice: '27.9%',
      sentiment: '64%/32%/4%',
      phrases: ['simple pipeline (41)', 'WhatsApp integration (37)'],
    });
    expect(line('Briskly')).toMatchObject({ voice: '20.5%', sentiment: '58%/36%/6%' });
    expect(line('Salesmint')).toMatchObject({ voice: '16.1%', sentiment: '48%/45%/7%' });
    expect(line('Corvana')).toEqual({
      voice: '14.2%',
      sentiment: '41%/53%/6%',
      phrases: ['affordable (21)', 'basic reporting (9)'],
    });
  });

  it('keeps the branded prompts in their own panel', () => {
    const mentions = at(corvana, 'mention_rate', 'Corvana', { branded: true });
    expect([mentions.result.numerator, mentions.result.denominator]).toEqual([34, 35]);
    expect(formatMetric('mention_rate', mentions.result)).toBe('97.1%');
    expect(at(corvana, 'prompt_count', null, { branded: true }).result.value).toBe(3);
    expect(
      formatPercent(at(corvana, 'sentiment_positive', 'Corvana', { branded: true }).result.value!, 0),
    ).toBe('71%');
    const phrases = at(corvana, 'phrases', 'Corvana', { branded: true }).detail?.phrases as {
      text: string;
      count: number;
    }[];
    expect(phrases.slice(0, 2)).toEqual([
      { text: 'WhatsApp integration', count: 14 },
      { text: 'good value', count: 9 },
    ]);
    // None of it is in the headline numbers (F2-04).
    expect(at(corvana, 'prompt_count', null).result.value).toBe(25);
  });
});

describe('Northlight’s all-clients screen (section 5)', () => {
  const nonBranded = (data: Computed) =>
    data.checks.filter((check) => check.week === WEEK && !check.branded).length;

  it('gives Halvora its real drop and every client the change its prompts need', () => {
    const halvora = of('Halvora Skincare');
    const now = at(halvora, 'mention_rate', 'Halvora');
    const before = at(halvora, 'mention_rate', 'Halvora', { week: LAST_WEEK });
    expect(formatMetric('mention_rate', now.result)).toBe('21.4%');
    expect(changeWithVerdict('mention_rate', now.result, before.result, 'table')).toBe(
      'down 11.9 points: real change',
    );
    expect(
      SPEC_CLIENTS.map((client) => {
        const prompts = nonBranded(of(client.project));
        return [client.project, prompts, mdcWords(prompts)];
      }),
    ).toEqual([
      ['Halvora Skincare', 30, '10.4 points'],
      ['Corvana CRM', 25, '11.4 points'],
      ['Brindle Pet Foods', 20, '12.8 points'],
      ['Quillmark Legal', 10, '18.1 points'],
    ]);
  });

  it('has no real drop for the other three, so Halvora alone comes first', () => {
    for (const name of ['Corvana CRM', 'Brindle Pet Foods', 'Quillmark Legal']) {
      const data = of(name);
      const client = data.brands[0]!.name;
      for (const metric of ['mention_rate', 'share_of_voice', 'average_position', 'citation_rate'] as const) {
        const now = at(data, metric, client);
        const before = at(data, metric, client, { week: LAST_WEEK });
        const worse =
          metric === 'average_position'
            ? now.result.value! > before.result.value!
            : now.result.value! < before.result.value!;
        expect(now.result.verdict === 'real_change' && worse, `${name} ${metric}`).toBe(false);
      }
    }
  });

  it('marks no week where every brand moved at once: section 5’s moves are the brands’ own (F2-20)', () => {
    for (const client of SPEC_CLIENTS)
      expect(
        of(client.project).rows.filter((row) => row.metric === 'brands_moved'),
        client.project,
      ).toEqual([]);
  });
});

describe('the Corvana Competitors page (step 11 section 5)', () => {
  const corvana = of('Corvana CRM');
  const idFor = (name: string) => corvana.brands.find((brand) => brand.name === name)!.id;
  const client = idFor('Corvana');
  const cells: StoredCell[] = latestCells(
    corvana.rows.filter((row) => row.week === WEEK).flatMap((row) => storedCellOf(row) ?? []),
  );
  const counted = cells.filter((cell) => !cell.branded);

  it('labels the 100 cells of the 25 non-branded prompts: missing 42, weak 34, strong 13, open 11', () => {
    expect([cells.length, counted.length]).toEqual([112, 100]);
    expect(clientLabelCounts(counted, client)).toEqual({ missing: 42, weak: 34, strong: 13, open: 11 });
    // The same numbers as the metrics job stored with the week.
    expect(at(corvana, 'client_labels', 'Corvana').detail?.counts).toEqual({
      missing: 42,
      weak: 34,
      strong: 13,
      open: 11,
    });
    expect(at(corvana, 'open_questions', null).result).toMatchObject({ numerator: 11, denominator: 100 });
  });

  it('names who wins each question, or nobody, or that there was no AI Overview', () => {
    const winners = (prompt: string) =>
      ENGINES.map((engine) => {
        const cell = cells.find((each) => each.prompt_id === prompt && each.engine === engine)!;
        if (cell.state !== null) return cell.state;
        return winnerOf(cell)?.brands.map((brand) => brand.name) ?? 'nobody';
      });
    expect(winners('best CRM for small business in India')).toEqual([
      ['PipeLoop'],
      ['Briskly'],
      ['PipeLoop'],
      ['PipeLoop'],
    ]);
    expect(winners('CRM with WhatsApp integration')).toEqual([
      ['Briskly'],
      'nobody',
      'no_ai_overview',
      ['Briskly'],
    ]);
    expect(winners('CRM under ₹1,000 a month')).toEqual([
      ['Salesmint'],
      'nobody',
      ['Corvana'],
      ['Salesmint'],
    ]);
    // Branded: in the matrix, marked, and counted nowhere (F4-04).
    expect(winners('Corvana vs PipeLoop')).toEqual([['Corvana'], ['Corvana'], ['Corvana'], ['PipeLoop']]);
    expect(cells.filter((cell) => cell.branded).map((cell) => cell.prompt_id)).toHaveLength(12);
  });

  it('gives each rival its gaps, head-to-head and the sources behind its wins', () => {
    const line = (rival: string) => {
      const summary = rivalSummary(counted, idFor(rival), client);
      const { rival_higher: higher, client_higher: lower, both } = summary.record;
      return {
        gaps: [summary.gaps.length, summary.gap_prompts],
        ahead:
          higher > lower ? `${rival} ahead in ${higher} of ${both}` : `Corvana ahead in ${lower} of ${both}`,
        sources: leadingSources(summary.win_sources)
          .map((source) => `${WIN_SOURCE_LABELS[source.kind]} ${formatPercent(source.share, 0)}`)
          .join(', '),
      };
    };
    expect(line('PipeLoop')).toEqual({
      gaps: [23, 14],
      ahead: 'PipeLoop ahead in 17 of 24',
      sources: 'review sites 46%, own site 28%, YouTube 11%',
    });
    expect(line('Briskly')).toEqual({
      gaps: [15, 9],
      ahead: 'Briskly ahead in 12 of 21',
      sources: 'listicles 39%, Reddit 22%, own site 20%',
    });
    expect(line('Salesmint')).toEqual({
      gaps: [9, 6],
      ahead: 'Corvana ahead in 11 of 18',
      sources: 'own site 41%, news 19%',
    });
    // F4's own worked numbers: a 23% gap rate, and 97 of 210 citations to review sites.
    const pipeloop = rivalSummary(counted, idFor('PipeLoop'), client);
    expect(formatMetric('gap_rate', pipeloop.gap_rate)).toBe('23.0%');
    expect([
      pipeloop.win_sources.total,
      pipeloop.win_sources.sources.find((source) => source.kind === 'review_site')?.count,
    ]).toEqual([210, 97]);
    expect(at(corvana, 'gap_rate', 'PipeLoop').result).toMatchObject({ numerator: 23, denominator: 100 });
    expect(at(corvana, 'head_to_head', 'Salesmint').detail).toMatchObject({ both: 18, client_higher: 11 });
  });

  it('queues three names: a new rival, a rival’s product name and a review site', () => {
    const names = storedNewBrandCounts(at(corvana, 'new_brands', null))!;
    expect(names.valid).toBe(294);
    expect(
      names.names.map(({ name, answers, prompts, queued, counts_for }) => [
        name,
        answers,
        prompts,
        queued,
        counts_for,
      ]),
    ).toEqual([
      ['Ledgerly', 16, 6, true, null],
      ['PipeLoop CRM', 12, 4, true, idFor('PipeLoop')],
      ['SaaSReviewHub', 9, 7, true, null],
    ]);
    expect(formatPercent(names.names[0]!.answers / names.valid)).toBe('5.4%');
    // None of them was in the answers of the week before.
    expect(storedNewBrandCounts(at(corvana, 'new_brands', null, { week: LAST_WEEK }))!.names).toEqual([]);
  });
});

describe('the fixture’s answers', () => {
  it('are stored as a recompute would store them, so one changes nothing (F4-07)', () => {
    for (const { client, project, brands, checks } of computed.values()) {
      const extractor = specExtractor(specProject(client, project, brands));
      const answers = checks.flatMap(({ week, answers: own }) => own.map((answer) => ({ week, ...answer })));
      // One in 7 of the 2,200: every client, week, engine and run, in reach of a busy CI runner.
      const sample = answers.filter((_, index) => index % 7 === 0);
      expect(new Set(sample.map(({ week, engine, run }) => `${week} ${engine} ${run}`)).size).toBe(24);
      for (const { week, engine, markdown, citations, extraction } of sample) {
        if (!extraction) continue;
        expect(extraction.review).toEqual([]);
        const answer = { engine, markdown, citations, providerBrandEntities: [], capturedOn: week };
        const stored = readLlmRecord(JSON.parse(JSON.stringify(extraction.llm)));
        expect(extractor.needsNewCall(answer, stored)).toBe(false);
        expect(extractionRecord(extractor.remap(answer, stored, 'complete'))).toEqual(extraction);
      }
    }
  });

  it('name each brand where extraction says, and use every phrase word for word (SP-20)', () => {
    for (const data of computed.values()) {
      for (const check of data.checks) {
        for (const answer of check.answers) {
          if (!answer.extraction) {
            expect(answer.markdown).toBe('');
            continue;
          }
          expect(answer.markdown.length).toBeGreaterThan(0);
          for (const brand of answer.extraction.brands) {
            const span = brand.spans[0]!;
            expect(answer.markdown.slice(span.start, span.end)).toBe(brand.name);
            for (const phrase of brand.phrases) expect(answer.markdown).toContain(phrase);
          }
          expect(answer.extraction.brands.map((brand) => brand.position)).toEqual(
            answer.extraction.brands.map((_, index) => index + 1),
          );
        }
      }
    }
  });

  it('carry the model labels the stored answers report, and none for Google’s engines (SP-36)', () => {
    const labels = new Set(
      of('Corvana CRM').checks.flatMap((check) =>
        check.answers.map((answer) => `${answer.engine}:${answer.modelLabel}`),
      ),
    );
    expect([...labels].sort()).toEqual([
      'ai_mode:null',
      'ai_overview:null',
      'chatgpt:gpt-6',
      'gemini:4 Hydrogen',
    ]);
  });

  it('are the same on every run of the generator', () => {
    const { client, project, brands, checks } = of('Corvana CRM');
    expect(specChecks(client, project, brands)).toEqual(checks);
  });
});
