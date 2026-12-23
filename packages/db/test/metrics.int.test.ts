import { randomUUID } from 'node:crypto';
import {
  ENGINES,
  RUNS_PER_CHECK,
  materialiseWeek,
  metricRowOf,
  seriesKey,
  storedNewBrandCounts,
  type Engine,
  type MetricRow,
  type StoredBrand,
  type StoredMetricValue,
} from '@cq/core';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  addWeeks,
  claimMetricRequest,
  computeMetricWeek,
  currentNoiseParams,
  estimateNoiseFromChecks,
  finishMetricRequest,
  metricProject,
  projectWeekInput,
  requestMetricWeeks,
  storeNoiseEstimates,
  weeksReading,
} from '../src/pipeline';
import {
  DATABASE_URL,
  asAnon,
  asUser,
  createUser,
  createWorkspace,
  fillWorkspace,
  inRolledBackTransaction,
  sha256Hex,
  type Tx,
} from './support';

// Step 06's tables (section 4.6; SP-05, SP-34). A check closing, or an extraction of one of its
// answers changing, files one request for the project's week; the metrics job computes the week
// with the metric layer and stores every row, which members read back exactly as computed. Noise
// parameters are stored only after four weeks of data. Every test runs in a transaction that is
// rolled back; weeks are in 2031, away from any seeded data.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const DENIED = /permission denied/;
const WEEK = '2031-01-13';
const NOW = new Date('2031-01-20T08:00:00Z');

async function customer(tx: Tx, name: string, workspace: string) {
  const user = await createUser(tx, name);
  const ws = await createWorkspace(tx, user, 'agency', workspace);
  const rows = await fillWorkspace(tx, user, ws.id, { invite: false });
  return { user, ws, rows };
}

type Customer = Awaited<ReturnType<typeof customer>>;

const MODEL: Readonly<Record<Engine, string | null>> = {
  chatgpt: 'gpt-6',
  gemini: 'gemini-3-pro',
  ai_overview: null,
  ai_mode: null,
};

/** A jsonb parameter: postgres.js encodes the value itself, so it must not be a JSON string already. */
const jsonb = (tx: Tx, value: unknown) => tx.json(value as postgres.JSONValue);

const brand = (position: number, brandId: string, name: string, role: 'client' | 'rival'): StoredBrand => ({
  position,
  brand_id: brandId,
  name,
  role,
  first_offset: position * 10,
  mention_count: 1,
  spans: [],
  sentiment: null,
  phrases: [],
  found_by: 'alias',
});

/**
 * One check of the customer's prompt in a week (Tuesday 06:00 UTC unless `hoursAfter` the Monday
 * says otherwise), with every engine's runs (3 unless `runs`) collected and extracted: the client
 * named where `named` says so, the rival always. Closed as complete unless `open`.
 */
async function weekCheck(
  tx: Tx,
  c: Customer,
  week: string,
  named: (engine: Engine, run: number) => boolean,
  { open = false, hoursAfter = 30, runs = RUNS_PER_CHECK } = {},
): Promise<{ readonly checkId: string; readonly answerIds: string[] }> {
  const scheduled = new Date(Date.parse(`${week}T00:00:00Z`) + hoursAfter * 3_600_000).toISOString();
  const [check] = await tx<{ id: string }[]>`
    insert into public.checks (workspace_id, project_id, prompt_version_id, scheduled_for, runs_expected)
    values (${c.ws.id}, ${c.rows.projectId}, ${c.rows.promptId}, ${scheduled}::timestamptz,
            ${ENGINES.length * runs})
    returning id`;
  const answerIds: string[] = [];
  for (const engine of ENGINES) {
    const cacheKey = sha256Hex(randomUUID());
    for (let run = 1; run <= runs; run += 1) {
      const [task] = await tx<{ id: string }[]>`
        insert into public.tasks (unique_key, provider_task_id, engine, queue, run_index, cache_key, prompt_text,
                                  location_code, language_code, device, state, posted_at, fetched_at, status_code)
        values (${`${cacheKey}.r${run}.a1`}, ${randomUUID()}, ${engine}, 'standard', ${run}, ${cacheKey},
                'best crm for small business in india', 2356, 'en', 'desktop', 'collected', now(), now(), 20000)
        returning id`;
      const [answer] = await tx<{ id: string }[]>`
        insert into public.answers (task_id, provider, engine, model_label, location_code, language_code, device,
                                    captured_at, prompt_text, cache_key, run_index, status, markdown, raw_object_key,
                                    raw_bytes)
        values (${task!.id}, 'dataforseo', ${engine}, ${MODEL[engine]}, 2356, 'en', 'desktop', now(),
                'best crm for small business in india', ${cacheKey}, ${run}, 'ok', 'An answer.',
                ${`raw/dataforseo/${engine}/2031/01/${randomUUID()}.json`}, 100)
        returning id`;
      await tx`
        insert into public.answer_links (workspace_id, project_id, prompt_version_id, check_id, engine, run_index,
                                         cache_key, task_id, answer_id, answered_at)
        values (${c.ws.id}, ${c.rows.projectId}, ${c.rows.promptId}, ${check!.id}, ${engine}, ${run}, ${cacheKey},
                ${task!.id}, ${answer!.id}, now())`;
      const brands = named(engine, run)
        ? [
            brand(1, c.rows.clientBrandId, 'Corvana', 'client'),
            brand(2, c.rows.rivalBrandId, 'PipeLoop', 'rival'),
          ]
        : [brand(1, c.rows.rivalBrandId, 'PipeLoop', 'rival')];
      await tx`
        insert into public.extractions (workspace_id, project_id, answer_id, extractor_version, status, brands,
                                        no_sources, cited_not_named, named_not_cited, llm, facts_hash)
        values (${c.ws.id}, ${c.rows.projectId}, ${answer!.id}, '05.1', 'complete',
                ${jsonb(tx, brands)}, true, false, false, '{}', 'none')`;
      answerIds.push(answer!.id);
    }
  }
  if (!open)
    await tx`update public.checks set status = 'complete', runs_returned = runs_expected, closed_at = now()
             where id = ${check!.id}`;
  return { checkId: check!.id, answerIds };
}

const requests = (tx: Tx, projectId: string) =>
  tx<{ week: string; reasons: string[]; started: boolean }[]>`
    select to_char(week, 'YYYY-MM-DD') as week, reasons, started_at is not null as started
    from public.metric_requests where project_id = ${projectId} order by id`;

/** The rows as the Data API returns them: JSON, dates as `YYYY-MM-DD`. */
async function storedRows(as: Tx, projectId: string, week: string): Promise<MetricRow[]> {
  const rows = await as<{ row: StoredMetricValue }[]>`
    select to_jsonb(m) - 'id' - 'computed_at' as row from public.metric_values m
    where project_id = ${projectId} and week = ${week}::date`;
  return rows.map(({ row }) => metricRowOf(row));
}

/**
 * A number as the database prints a double on these connections: 15 significant digits
 * (extra_float_digits 0). Values are stored exactly but read back so, so a value read can differ from
 * the computed one after its 15th digit, far below anything a screen, report or alert shows.
 */
const printed = (value: number): number => Number(value.toPrecision(15));

/** Every number in a value, as `printed`. */
function asPrinted(value: unknown): unknown {
  if (typeof value === 'number') return printed(value);
  if (Array.isArray(value)) return value.map((entry: unknown) => asPrinted(entry));
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, asPrinted(entry)]));
  return value;
}

const rowKey = (row: MetricRow): string =>
  [row.grain, row.check_id ?? '', row.prompt_id ?? '', seriesKey(row)].join('|');
const sorted = (rows: readonly MetricRow[]): MetricRow[] =>
  [...rows].sort((a, b) => rowKey(a).localeCompare(rowKey(b)));

describe('metric requests (section 4.6)', () => {
  it('are filed when a check closes, and joined by its extractions; open checks file none', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const { checkId, answerIds } = await weekCheck(tx, alice, WEEK, () => true, { open: true });
      expect(await requests(tx, alice.rows.projectId)).toEqual([]);

      await tx`update public.checks set status = 'partial', runs_returned = 11, closed_at = now() where id = ${checkId}`;
      expect(await requests(tx, alice.rows.projectId)).toEqual([
        { week: WEEK, reasons: ['checks'], started: false },
      ]);

      await tx`update public.extractions set status = 'llm_failed' where answer_id = ${answerIds[0]!}`;
      expect(await requests(tx, alice.rows.projectId)).toEqual([
        { week: WEEK, reasons: ['checks', 'extractions'], started: false },
      ]);
    });
  });

  it('are claimed once quiet, oldest week first, and finished with their outcome', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      // Requests a local database already holds are set aside for this transaction.
      await tx`update public.metric_requests set started_at = now(), finished_at = now() where finished_at is null`;
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const project = { projectId: alice.rows.projectId, workspaceId: alice.ws.id };
      await requestMetricWeeks(tx, project, [WEEK, addWeeks(WEEK, -1)], 'recompute');
      const now = new Date();
      const options = { staleBefore: new Date(now.getTime() - 3_600_000), now };
      expect(
        await claimMetricRequest(tx, { ...options, quietBefore: new Date(now.getTime() - 3_600_000) }),
      ).toBeNull();
      const claimed = await claimMetricRequest(tx, {
        ...options,
        quietBefore: new Date(now.getTime() + 60_000),
      });
      expect(claimed).toMatchObject({ projectId: alice.rows.projectId, week: addWeeks(WEEK, -1) });
      await finishMetricRequest(tx, claimed!.id, { rows: 12, error: null }, now);
      const [row] = await tx<{ rows_written: number; finished: boolean }[]>`
        select rows_written, finished_at is not null as finished from public.metric_requests where id = ${claimed!.id}`;
      expect(row).toEqual({ rows_written: 12, finished: true });
    });
  });
});

describe('metric values (section 4.6, criteria 6 and 8)', () => {
  it('hold per-prompt values, the F4 cells and the roll-ups of a closed check, as the metric layer computes them', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      // The client in runs 1 and 2 on every engine: a mention rate of 2 of 3 per engine.
      const { checkId } = await weekCheck(tx, alice, WEEK, (_, run) => run <= 2);
      const project = await metricProject(tx, alice.rows.projectId);
      const input = await projectWeekInput(tx, project!, WEEK);
      const expected = materialiseWeek(input!);

      const computed = await computeMetricWeek(tx, alice.rows.projectId, WEEK, NOW);
      expect(computed).toEqual({ week: WEEK, rows: expected.length, skipped: false });

      // Members read exactly the computed rows: the app, a report snapshot and the alert rules all
      // start from these (criterion 8).
      const read = await asUser(tx, alice.user, (as) => storedRows(as, alice.rows.projectId, WEEK));
      expect(asPrinted(sorted(read))).toEqual(asPrinted(sorted(expected)));

      const perPrompt = read.filter((row) => row.grain === 'prompt');
      expect(perPrompt.every((row) => row.check_id === checkId && row.checked_on === '2031-01-14')).toBe(
        true,
      );
      const chatgpt = perPrompt.find(
        (row) =>
          row.metric === 'mention_rate' &&
          row.engine === 'chatgpt' &&
          row.brand_id === alice.rows.clientBrandId,
      );
      expect(chatgpt?.result).toMatchObject({ value: printed(2 / 3), numerator: 2, denominator: 3, runs: 3 });
      expect(chatgpt?.result.model_labels).toEqual([{ engine: 'chatgpt', label: 'gpt-6' }]);
      expect(perPrompt.filter((row) => row.metric === 'cell').map((row) => row.engine)).toEqual(
        expect.arrayContaining([...ENGINES]),
      );
      const rollups = read.filter((row) => row.grain === 'week' && row.metric === 'mention_rate');
      for (const scope of [
        { engine: null, intent: null, language: null },
        { engine: 'gemini', intent: null, language: null },
        { engine: null, intent: 'discovery', language: null },
        { engine: null, intent: null, language: 'en' },
      ])
        expect(
          rollups.some((row) => Object.entries(scope).every(([k, v]) => row[k as keyof MetricRow] === v)),
        ).toBe(true);
      const headline = rollups.find(
        (row) =>
          row.engine === null &&
          row.intent === null &&
          row.language === null &&
          row.brand_id === alice.rows.clientBrandId,
      );
      expect(headline?.result).toMatchObject({
        value: printed(8 / 12),
        n_valid: 12,
        n_requested: 12,
        verdict: 'baseline',
      });
    });
  });

  it('count the names that match no tracked brand, for the new-brand queue (step 11, F4-07)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const { answerIds } = await weekCheck(tx, alice, WEEK, () => true);
      const ledgerly = { name: 'Ledgerly', first_offset: 40, seen_by: ['llm', 'chatgpt'] };
      for (const id of answerIds.slice(0, 4))
        await tx`update public.extractions set new_brands = ${jsonb(tx, [ledgerly])} where answer_id = ${id}`;
      // One name waits for a person: none of its context words stood near it (F4-12).
      const doubt = {
        alias: 'Loop',
        start: 4,
        end: 8,
        brand_id: alice.rows.clientBrandId,
        reason: 'no_context_word',
      };
      await tx`update public.extractions set review = ${jsonb(tx, [doubt])} where answer_id = ${answerIds[0]!}`;
      await computeMetricWeek(tx, alice.rows.projectId, WEEK, NOW);
      const rows = await asUser(tx, alice.user, (as) => storedRows(as, alice.rows.projectId, WEEK));
      const row = rows.find((entry) => entry.metric === 'new_brands');
      expect(row && storedNewBrandCounts(row)).toEqual({
        valid: 12,
        names: [
          {
            key: 'name:ledgerly',
            name: 'Ledgerly',
            answers: 4,
            prompts: 1,
            seen_by: ['chatgpt', 'llm'],
            counts_for: null,
            site: null,
            queued: true,
          },
        ],
        doubtful: [
          {
            key: 'name:loop',
            name: 'Loop',
            reason: 'no_context_word',
            brand_ids: [alice.rows.clientBrandId],
            answers: 1,
            prompts: 1,
          },
        ],
      });
    });
  });

  it('keep each workspace to itself and leave writing to the workers', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const bob = await customer(tx, 'bob', 'Rival Agency');
      await weekCheck(tx, alice, WEEK, () => true);
      await computeMetricWeek(tx, alice.rows.projectId, WEEK, NOW);
      expect(await asUser(tx, bob.user, (as) => as`select id from public.metric_values`)).toEqual([]);
      expect(await asUser(tx, bob.user, (as) => as`select id from public.metric_requests`)).toEqual([]);
      await expect(
        asUser(tx, alice.user, (as) => as`update public.metric_values set value = 1`),
      ).rejects.toThrow(DENIED);
      await expect(asUser(tx, alice.user, (as) => as`delete from public.metric_values`)).rejects.toThrow(
        DENIED,
      );
      await expect(
        asUser(tx, alice.user, (as) => as`select error from public.metric_requests`),
      ).rejects.toThrow(DENIED);
      expect(await asUser(tx, alice.user, (as) => as`select id from public.noise_params`)).toEqual([]);
    });
  });

  it('replace a week as a whole, and give verdicts against the week before', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const before = addWeeks(WEEK, -1);
      await weekCheck(tx, alice, before, () => true);
      await weekCheck(tx, alice, WEEK, () => true);
      const first = await computeMetricWeek(tx, alice.rows.projectId, before, NOW);
      const again = await computeMetricWeek(tx, alice.rows.projectId, before, NOW);
      expect(again.rows).toBe(first.rows);
      await computeMetricWeek(tx, alice.rows.projectId, WEEK, NOW);
      expect(await weeksReading(tx, alice.rows.projectId, before)).toEqual([WEEK]);

      const verdicts = await tx<{ week: string; verdict: string | null }[]>`
        select to_char(week, 'YYYY-MM-DD') as week, verdict from public.metric_values
        where project_id = ${alice.rows.projectId} and grain = 'week' and metric = 'mention_rate'
          and engine is null and intent is null and language is null and brand_id = ${alice.rows.clientBrandId}
        order by week`;
      // The same 12 of 12 both weeks: no significant move.
      expect(verdicts).toEqual([
        { week: before, verdict: 'baseline' },
        { week: WEEK, verdict: 'within_normal_swing' },
      ]);
      const [count] = await tx<{ rows: number }[]>`
        select count(*)::int as rows from public.metric_values
        where project_id = ${alice.rows.projectId} and week = ${before}::date`;
      expect(count?.rows).toBe(first.rows);
    });
  });
});

describe('re-marked prompts (step 08 section 4.2, F2-03)', () => {
  it('keep each check’s mark, and restart the series with a marker in the week the prompt moved', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const before = addWeeks(WEEK, -1);
      await weekCheck(tx, alice, before, () => true);
      // Between the two checks an alias made the prompt branded.
      await tx`update public.prompts set is_branded = true where id = ${alice.rows.promptId}`;
      await weekCheck(tx, alice, WEEK, () => true);
      const marks = await tx<{ is_branded: boolean }[]>`
        select is_branded from public.checks where project_id = ${alice.rows.projectId} order by scheduled_for`;
      expect(marks).toEqual([{ is_branded: false }, { is_branded: true }]);

      await computeMetricWeek(tx, alice.rows.projectId, before, NOW);
      await computeMetricWeek(tx, alice.rows.projectId, WEEK, NOW);
      const rows = await tx<
        {
          week: string;
          metric: string;
          branded: boolean;
          state: string | null;
          verdict: string | null;
          detail: unknown;
        }[]
      >`
        select to_char(week, 'YYYY-MM-DD') as week, metric::text as metric, branded, state::text as state, verdict,
               case when metric = 'branded_remarked' then detail end as detail
        from public.metric_values
        where project_id = ${alice.rows.projectId} and grain = 'week' and engine is null and intent is null
          and language is null and model_label is null
          and (metric = 'branded_remarked' or (metric = 'mention_rate' and brand_id = ${alice.rows.clientBrandId}))
        order by week, metric::text, branded`;
      expect(rows).toEqual([
        {
          week: before,
          metric: 'mention_rate',
          branded: false,
          state: null,
          verdict: 'baseline',
          detail: null,
        },
        {
          week: WEEK,
          metric: 'branded_remarked',
          branded: false,
          state: null,
          verdict: null,
          detail: { left: [alice.rows.promptId], joined: [] },
        },
        // Its only prompt is branded now: the headline says so rather than showing a number (F2-04).
        {
          week: WEEK,
          metric: 'mention_rate',
          branded: false,
          state: 'no_non_branded_prompts',
          verdict: null,
          detail: null,
        },
        { week: WEEK, metric: 'mention_rate', branded: true, state: null, verdict: 'baseline', detail: null },
      ]);
    });
  });
});

describe('daily prompts (step 08 section 4.4, decision S06-06)', () => {
  it('read their last 3 days, the days before the week included, and weigh like a weekly prompt', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      await tx`update public.prompts set schedule = 'daily' where id = ${alice.rows.promptId}`;
      // Friday, Saturday and Sunday before the week, then Monday and Tuesday, at 02:00 UTC with
      // one run a day: the client named on Saturday, Monday and Tuesday.
      const days: [number, boolean][] = [
        [-70, true],
        [-46, true],
        [-22, false],
        [2, true],
        [26, true],
      ];
      const ids: string[] = [];
      for (const [hoursAfter, named] of days)
        ids.push((await weekCheck(tx, alice, WEEK, () => named, { hoursAfter, runs: 1 })).checkId);

      const project = await metricProject(tx, alice.rows.projectId);
      const input = await projectWeekInput(tx, project!, WEEK);
      expect(input!.prompts.get(alice.rows.promptId)?.schedule).toBe('daily');
      expect(input!.earlier?.map((check) => check.id)).toEqual([ids[1], ids[2]]);
      expect(input!.checks.map((check) => check.id)).toEqual([ids[3], ids[4]]);

      const rows = materialiseWeek(input!);
      const monday = rows.find(
        (row) =>
          row.grain === 'prompt' &&
          row.check_id === ids[3] &&
          row.engine === 'chatgpt' &&
          row.metric === 'mention_rate' &&
          row.brand_id === alice.rows.clientBrandId,
      );
      // Saturday (named), Sunday (not), Monday (named), the days as runs.
      expect(monday?.result).toMatchObject({ numerator: 2, denominator: 3, runs: 3 });
      expect(rows.some((row) => row.check_id === ids[1] || row.check_id === ids[2])).toBe(false);
      // The week reads the prompt's last 3 days of the week itself, Monday and Tuesday so far, with
      // the days as runs on every engine.
      const week = rows.find(
        (row) =>
          row.grain === 'week' &&
          !row.branded &&
          row.engine === null &&
          row.intent === null &&
          row.language === null &&
          row.model_label === null &&
          row.metric === 'mention_rate' &&
          row.brand_id === alice.rows.clientBrandId,
      );
      expect(week?.result).toMatchObject({ numerator: 4 * 2, denominator: 4 * 2, runs: 2 });
    });
  });
});

describe('the answers behind a number (step 08, F2-17)', () => {
  interface Behind {
    check_id: string;
    engine: Engine;
    run_index: number;
    status: string;
    model_label: string | null;
    markdown: string;
    extraction_status: string;
    brands: StoredBrand[];
    total: string;
  }
  const behind = (
    as: Tx,
    projectId: string,
    checkIds: readonly string[],
    {
      engine = null as Engine | null,
      brand = null as string | null,
      phrase = null as string | null,
      limit = 25,
      offset = 0,
    } = {},
  ) =>
    as<Behind[]>`
      select check_id, engine, run_index, status, model_label, markdown, extraction_status, brands, total::text
      from public.answers_behind(${projectId}, ${as.array([...checkIds])}::uuid[], ${engine}::public.engine,
                                 ${brand}::uuid, ${phrase}, ${limit}, ${offset})`;

  it('lists the given checks’ answers to members only, filtered by engine, brand and phrase', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const bob = await customer(tx, 'bob', 'Rival Agency');
      // Run 1 of each engine names the client; the rival is named in every run.
      const { checkId, answerIds } = await weekCheck(tx, alice, WEEK, (_engine, run) => run === 1);
      const other = await weekCheck(tx, alice, addWeeks(WEEK, 1), () => true);
      // ChatGPT's first answer calls the client "Affordable  pricing", spaced and capitalised its own way.
      await tx`
        update public.extractions
        set brands = jsonb_set(brands, '{0,phrases}', '["Affordable  pricing", "basic reporting"]')
        where answer_id = ${answerIds[0]!}`;

      const all = await asUser(tx, alice.user, (as) => behind(as, alice.rows.projectId, [checkId]));
      expect(all).toHaveLength(ENGINES.length * RUNS_PER_CHECK);
      expect(new Set(all.map((row) => row.check_id))).toEqual(new Set([checkId]));
      expect(all.every((row) => row.total === String(ENGINES.length * RUNS_PER_CHECK))).toBe(true);
      expect(all.find((row) => row.engine === 'gemini')).toMatchObject({
        status: 'ok',
        model_label: 'gemini-3-pro',
        markdown: 'An answer.',
        extraction_status: 'complete',
      });

      const page = await asUser(tx, alice.user, (as) =>
        behind(as, alice.rows.projectId, [checkId], { limit: 5, offset: 10 }),
      );
      expect(page.map((row) => row.total)).toEqual(['12', '12']);
      const gemini = await asUser(tx, alice.user, (as) =>
        behind(as, alice.rows.projectId, [checkId], { engine: 'gemini' }),
      );
      expect(gemini.map((row) => row.run_index).sort()).toEqual([1, 2, 3]);
      const named = await asUser(tx, alice.user, (as) =>
        behind(as, alice.rows.projectId, [checkId], { brand: alice.rows.clientBrandId }),
      );
      expect(named.map((row) => row.run_index)).toEqual(ENGINES.map(() => 1));
      const phrase = await asUser(tx, alice.user, (as) =>
        behind(as, alice.rows.projectId, [checkId], {
          brand: alice.rows.clientBrandId,
          phrase: 'affordable pricing',
        }),
      );
      expect(phrase.map((row) => [row.engine, row.run_index])).toEqual([['chatgpt', 1]]);
      const both = await asUser(tx, alice.user, (as) =>
        behind(as, alice.rows.projectId, [checkId, other.checkId], { engine: 'chatgpt' }),
      );
      expect(both).toHaveLength(2 * RUNS_PER_CHECK);

      // Another workspace's member sees nothing, even with the right ids; without a session it is refused.
      expect(await asUser(tx, bob.user, (as) => behind(as, alice.rows.projectId, [checkId]))).toEqual([]);
      expect(await asUser(tx, bob.user, (as) => behind(as, bob.rows.projectId, [checkId]))).toEqual([]);
      await expect(asAnon(tx, (as) => behind(as, alice.rows.projectId, [checkId]))).rejects.toThrow(DENIED);
    });
  });
});

describe('noise parameters (section 4.4, criterion 7)', () => {
  it('are estimated from four weeks of tracked checks and stored only then', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const weeks = [-3, -2, -1, 0].map((offset) => addWeeks(WEEK, offset));
      // The client is named in 1, 2, 3 and then 1 of the 3 runs: σ has changes to measure.
      for (const [index, week] of weeks.entries())
        await weekCheck(tx, alice, week, (_, run) => run <= ([1, 2, 3, 1][index] ?? 0));

      const three = await estimateNoiseFromChecks(tx, { until: weeks[3]! });
      expect(three.weeks).toEqual(weeks.slice(0, 3));
      await expect(storeNoiseEstimates(tx, three.estimates, 'tracking', NOW)).rejects.toThrow(/4 weeks/);

      const four = await estimateNoiseFromChecks(tx, { until: addWeeks(WEEK, 1) });
      expect(four.weeks).toEqual(weeks);
      expect(four.projects).toBe(1);
      expect(four.estimates).toHaveLength((ENGINES.length + 1) * 5);
      const chatgpt = four.estimates.find((e) => e.engine === 'chatgpt' && e.metric === 'mention_rate');
      expect(chatgpt?.sigma_changes).toBeGreaterThan(0);
      expect(await storeNoiseEstimates(tx, four.estimates, 'tracking', NOW)).toBe(four.estimates.length);
      expect((await currentNoiseParams(tx)).sigma('chatgpt', 'mention_rate')).toBe(asPrinted(chatgpt?.sigma));

      // A later estimate takes over.
      const later = four.estimates.map((e) => ({ ...e, sigma: 0.123 }));
      await storeNoiseEstimates(tx, later, 'repeat', new Date(NOW.getTime() + 86_400_000));
      expect((await currentNoiseParams(tx)).sigma('chatgpt', 'mention_rate')).toBe(0.123);
    });
  });
});
