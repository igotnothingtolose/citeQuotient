import { randomUUID } from 'node:crypto';
import { MemoryRawStore } from '@cq/adapters';
import { ENGINES, storedNewBrandCounts } from '@cq/core';
import { metricProject } from '@cq/db/pipeline';
import postgres from 'postgres';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { PEOPLE, type PersonKey } from '../src/data';
import { LOCAL_DATABASE_URL } from '../src/env';
import {
  demoPrompts,
  extractImported,
  importAnswers,
  readRunFolder,
  type DemoWorkspace,
  type FolderAnswer,
} from '../src/import';
import {
  cellCounts,
  compareWithSummary,
  findProject,
  headlineRow,
  modelAnnotations,
  readStoredSummary,
  recomputeProject,
  storedAnswersWeek,
  storedWeek,
} from '../src/metrics';
import { keepNamesToReview } from '../src/names-to-review';
import { REAL_DATA_DIR, realDataWorkspace } from '../src/real-data';
import { writeWorkspace, type SeedSummary } from '../src/seed';

/*
 * `pnpm metrics:recompute` on the stored answers (step 06 section 8, acceptance criteria 5 and 6):
 * a demo project's 120 answers are imported into a demo workspace made like the seed's real-data
 * one, extracted without the LLM, then computed and stored. The CRM project's values agree with
 * run_test.py's summary.csv except where step 05's matcher test pins a difference; the agency
 * project's Gemini answers carry two model labels in the week. Everything runs in a transaction
 * that is rolled back. Needs Postgres only.
 */

const sql = postgres(process.env.DATABASE_URL?.trim() || LOCAL_DATABASE_URL, {
  max: 1,
  onnotice: () => undefined,
});

afterAll(async () => {
  await sql.end();
});

class RolledBack extends Error {}

type Tx = postgres.TransactionSql;

async function rolledBack(work: (tx: Tx) => Promise<void>): Promise<void> {
  try {
    await sql.begin(async (tx) => {
      await work(tx);
      throw new RolledBack();
    });
  } catch (error) {
    if (!(error instanceof RolledBack)) throw error;
  }
}

/** A demo workspace like the seed's real-data one, under its own name and owner. */
async function demoWorkspace(tx: Tx): Promise<DemoWorkspace> {
  const suffix = randomUUID().slice(0, 8);
  const owner = { id: randomUUID(), email: `metrics-test.${suffix}@example.com` };
  await tx`insert into auth.users (id, email, aud, role)
           values (${owner.id}, ${owner.email}, 'authenticated', 'authenticated')`;
  const people = Object.fromEntries(Object.keys(PEOPLE).map((key) => [key, owner.id])) as Record<
    PersonKey,
    string
  >;
  const summary: SeedSummary = {
    workspaces: 0,
    projects: 0,
    brands: 0,
    aliases: 0,
    facts: 0,
    prompts: 0,
    people: 0,
    reports: [],
  };
  const name = `Metrics test ${suffix}`;
  await writeWorkspace(tx, people, { ...realDataWorkspace(), name }, summary);
  return { name, ownerEmail: owner.email };
}

/**
 * The CRM answers where run_test.py counted a brand that extraction leaves out because it is named
 * only in a link or an image (packages/extraction/test/matcher.test.ts, ONLY_IN_LINKS): one run
 * fewer here for that brand.
 */
const NAMED_ONLY_IN_LINKS = [
  'B01 gemini: Salesforce',
  'B03 chatgpt: monday CRM',
  'B07 ai_mode: Salesforce',
  'B07 ai_overview: Salesforce',
  'B07 gemini: Pipedrive',
];

/**
 * A demo project's stored answers (run_test.py's prompts starting with `prefix`) imported,
 * extracted without the LLM, and computed and stored as `pnpm metrics:recompute` does.
 */
async function recomputed(tx: Tx, prefix: 'A' | 'B', name: 'demo-agency-noida' | 'demo-crm-india') {
  const answers: FolderAnswer[] = readRunFolder(REAL_DATA_DIR).answers.filter((answer) =>
    answer.promptId.startsWith(prefix),
  );
  expect(answers).toHaveLength(120);
  const workspace = await demoWorkspace(tx);
  await importAnswers(tx, answers, await demoPrompts(tx, workspace), new MemoryRawStore());
  const project = (await findProject(tx, name, workspace))!;
  await extractImported(tx, [project.id]);
  const weeks = await recomputeProject(tx, project.id, new Date());
  expect(weeks.map((week) => [week.week, week.skipped])).toEqual([['2026-11-30', false]]);
  const rows = await storedWeek(tx, project.id, storedAnswersWeek());
  expect(rows).toHaveLength(weeks[0]!.rows);
  const client = (await metricProject(tx, project.id))!.clientBrandId!;
  return { project, rows, client };
}

describe('pnpm metrics:recompute on the stored answers (step 06 section 8)', () => {
  it('stores per-prompt values and roll-ups that agree with summary.csv', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    expect(storedAnswersWeek()).toBe('2026-11-30');

    await rolledBack(async (tx) => {
      const { project, rows, client } = await recomputed(tx, 'B', 'demo-crm-india');
      expect(project.brandName).toBe('LeadSquared');

      // Criterion 6: per prompt, engine and check, and the roll-ups by engine, intent, language and week.
      const perPrompt = rows.filter(
        ({ row }) => row.grain === 'prompt' && row.metric === 'mention_rate' && row.brand_id === client,
      );
      expect(perPrompt).toHaveLength(10 * (ENGINES.length + 1));
      expect(perPrompt.every(({ row }) => row.checked_on === '2026-12-04' && row.check_id !== null)).toBe(
        true,
      );
      const rollups = rows
        .map(({ row }) => row)
        .filter((row) => row.grain === 'week' && row.metric === 'mention_rate' && row.brand_id === client);
      for (const engine of [null, ...ENGINES])
        expect(
          rollups.some((row) => row.engine === engine && row.intent === null && row.language === null),
        ).toBe(true);
      expect(rollups.some((row) => row.engine === null && row.intent !== null)).toBe(true);
      // English, Hinglish and Hindi in Devanagari (B10) each have their own roll-up.
      expect(
        rollups.filter((row) => row.engine === null && row.language !== null).map((row) => row.language),
      ).toEqual(expect.arrayContaining(['en', 'hi', 'hinglish']));

      // The headline counts every valid non-branded run: summary.csv's answers present, summed.
      const summary = readStoredSummary();
      const crmSummary = summary.filter((cell) => cell.promptId.startsWith('B'));
      const headline = headlineRow(rows, 'mention_rate', client);
      expect(headline?.result).toMatchObject({
        n_requested: 120,
        n_valid: crmSummary.reduce((sum, cell) => sum + cell.runs, 0),
        numerator: crmSummary.reduce((sum, cell) => sum + (cell.brands.get('LeadSquared') ?? 0), 0),
        verdict: 'baseline',
      });

      // Every prompt and engine, every brand, against run_test.py's counts.
      const compared = compareWithSummary(cellCounts(rows), summary);
      expect(compared).toHaveLength(40);
      expect(compared.every((cell) => cell.runs.ours === cell.runs.summary)).toBe(true);
      const differences = compared.flatMap((cell) =>
        cell.brands
          .filter((brand) => brand.ours !== brand.summary)
          .map((brand) => ({
            at: `${cell.promptId} ${cell.engine}: ${brand.name}`,
            fewer: brand.summary - brand.ours,
          })),
      );
      expect(differences.map((difference) => difference.at).sort()).toEqual(NAMED_ONLY_IN_LINKS);
      // B07 on AI Overviews names Salesforce only in links in two runs.
      expect(differences.map((difference) => difference.fewer)).toEqual(
        differences.map((difference) => (difference.at === 'B07 ai_overview: Salesforce' ? 2 : 1)),
      );
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  it('fills the CRM project’s new-brand queue from summary.csv when asked (step 11 section 5)', async () => {
    await rolledBack(async (tx) => {
      const { project, rows } = await recomputed(tx, 'B', 'demo-crm-india');
      const queued = (from: typeof rows) =>
        storedNewBrandCounts(from.find(({ row }) => row.metric === 'new_brands')!.row)!
          .names.filter((name) => name.queued)
          .map(({ name, answers, prompts }) => `${name}: ${answers}, ${prompts}`);
      // Without a model nobody reported an unknown brand in 2% of the answers.
      expect(queued(rows)).toEqual([]);

      // Every answer but the 3 to B07 on ChatGPT, where run_test.py left no name.
      expect(await keepNamesToReview(tx, project.id, readStoredSummary())).toBe(117);
      expect(await keepNamesToReview(tx, project.id, readStoredSummary())).toBe(0);
      await recomputeProject(tx, project.id, new Date());
      const again = await storedWeek(tx, project.id, storedAnswersWeek());
      const names = queued(again);
      // Brands first, then the noise a person clears; the generic words are on the global list.
      expect(names.slice(0, 4)).toEqual([
        'AiSensy: 14, 3',
        'Antoc: 8, 2',
        'PropFlo: 8, 2',
        'ExtraaEdge: 8, 1',
      ]);
      expect(names).toContain('Large sales team: 4, 2');
      expect(names.some((name) => /^(CRM Software|CRM Platform|Platform):/i.test(name))).toBe(false);
      // The tracked brands' counts are the same as before.
      const tracked = (from: typeof rows) =>
        compareWithSummary(cellCounts(from), readStoredSummary()).map((cell) =>
          cell.brands.filter((brand) => brand.summary > 0),
        );
      expect(tracked(again)).toEqual(tracked(rows));
    });
  });

  it("splits Gemini by its two model labels in the agency project's week, and annotates it (SP-36)", async () => {
    await rolledBack(async (tx) => {
      const { project, rows, client } = await recomputed(tx, 'A', 'demo-agency-noida');
      expect(project.brandName).toBe('EZ Rankings');
      // 11 of the agency prompts' 30 Gemini answers came from "3.5 Flash-Lite", 19 from "4 Hydrogen".
      const annotation = rows.find(({ row }) => row.metric === 'model_two_labels')?.row;
      expect(annotation).toMatchObject({
        engine: 'gemini',
        detail: { kind: 'two_labels', labels: ['3.5 Flash-Lite', '4 Hydrogen'] },
      });
      expect(modelAnnotations(rows)).toEqual([
        'gemini answered with two model labels this week (3.5 Flash-Lite, 4 Hydrogen): its numbers are also kept per label.',
      ]);
      const gemini = rows
        .map(({ row }) => row)
        .filter(
          (row) =>
            row.grain === 'week' &&
            !row.branded &&
            row.engine === 'gemini' &&
            // Gemini's own rows, not its rows by intent or language (step 08's filters).
            row.intent === null &&
            row.language === null &&
            row.metric === 'mention_rate' &&
            row.brand_id === client,
        );
      expect(
        Object.fromEntries(gemini.map((row) => [row.model_label ?? 'every label', row.result.n_valid])),
      ).toEqual({ 'every label': 30, '3.5 Flash-Lite': 11, '4 Hydrogen': 19 });
      expect(rows.some(({ row }) => row.engine !== 'gemini' && row.model_label !== null)).toBe(false);
    });
  });
});
