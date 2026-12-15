import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { adapterFor, type DfsTask, type ParsedAnswer } from '@cq/adapters';
import type { Engine } from '@cq/core';
import type { AnswerInput, ExtractionProject, TrackedBrand } from '@cq/extraction';
import { ANSWER_FILE, parseCsvRecords, REPO_ROOT } from '@cq/fixture-tools';

/*
 * The model test's inputs (step 05 section 4.6): the 360 stored answers of 4 December 2026, read
 * through the step 04 adapters, and one project per category built from brands.csv. Each brand's
 * id is its brands.csv name, so labels, extractions and the live check all name brands alike.
 */

export const REAL_DIR = path.join(REPO_ROOT, 'fixtures', 'dataforseo-2026-12-04');
export const LABELS_DIR = path.join(REPO_ROOT, 'fixtures', 'labels');

/** How an answer's prompt is written: English, Hindi in Devanagari, or Hinglish (prompts.csv). */
export type PromptLanguage = 'en' | 'hi' | 'hinglish';
export const PROMPT_LANGUAGES: readonly PromptLanguage[] = ['en', 'hi', 'hinglish'];

export interface StoredAnswer {
  /** The raw file's name without `.json`: `A01_chatgpt_r1`. */
  readonly id: string;
  readonly promptId: string;
  readonly engine: Engine;
  readonly run: number;
  readonly category: string;
  readonly language: PromptLanguage;
  readonly prompt: string;
  readonly parsed: ParsedAnswer;
}

const isLanguage = (value: string): value is PromptLanguage => (PROMPT_LANGUAGES as string[]).includes(value);

/** The stored answers, in file order. */
export function storedAnswers(dir = REAL_DIR): StoredAnswer[] {
  const prompts = new Map(
    parseCsvRecords(readFileSync(path.join(dir, 'prompts.csv'), 'utf8')).map((row) => [row.id ?? '', row]),
  );
  return readdirSync(path.join(dir, 'raw'))
    .sort()
    .flatMap((file) => {
      const match = ANSWER_FILE.exec(file);
      if (!match) return [];
      const engine = match[2] as Engine;
      const promptId = match[1] ?? '';
      const prompt = prompts.get(promptId);
      const language = prompt?.language ?? '';
      if (!prompt || !isLanguage(language))
        throw new Error(`${file}: prompt ${promptId} is not in prompts.csv`);
      const task = JSON.parse(readFileSync(path.join(dir, 'raw', file), 'utf8')) as DfsTask;
      return [
        {
          id: file.replace(/\.json$/, ''),
          promptId,
          engine,
          run: Number(match[3]),
          category: prompt.category ?? '',
          language,
          prompt: prompt.prompt ?? '',
          parsed: adapterFor('dataforseo', engine).parse(task),
        },
      ];
    });
}

/** The answer as the extractor reads it. */
export function answerInput(answer: StoredAnswer): AnswerInput {
  return {
    engine: answer.engine,
    markdown: answer.parsed.markdown,
    citations: answer.parsed.citations,
    providerBrandEntities: answer.parsed.provider_brand_entities,
    capturedOn: answer.parsed.captured_at?.slice(0, 10) ?? null,
  };
}

/**
 * The client of each category, as step 03's real-data demo projects have it (`REAL_DATA_CLIENTS`
 * in tools/seed), with its own site and the rivals' sites the source classes need.
 */
export const CATEGORY_SETUP: Readonly<
  Record<
    string,
    {
      readonly client: string;
      readonly own: readonly string[];
      readonly rivals: Readonly<Record<string, string>>;
    }
  >
> = {
  agency_noida: { client: 'EZ Rankings', own: ['ezrankings.com'], rivals: {} },
  crm_india: {
    client: 'LeadSquared',
    own: ['leadsquared.com'],
    rivals: { 'Zoho CRM': 'zoho.com', HubSpot: 'hubspot.com', Salesforce: 'salesforce.com' },
  },
  skincare_india: {
    client: 'Minimalist',
    own: ['beminimalist.co'],
    rivals: { 'The Derma Co': 'thedermaco.com', Foxtale: 'foxtale.in', Plum: 'plumgoodness.com' },
  },
};

/** brands.csv as tracked brands per category: the client and every other brand as a rival. */
export function categoryProjects(dir = REAL_DIR): Map<string, ExtractionProject> {
  const brands = new Map<string, TrackedBrand[]>();
  for (const row of parseCsvRecords(readFileSync(path.join(dir, 'brands.csv'), 'utf8'))) {
    const category = row.category ?? '';
    const setup = CATEGORY_SETUP[category];
    if (!setup) throw new Error(`brands.csv: unknown category "${category}"`);
    const name = (row.brand ?? '').trim();
    const matchCase = (row.match_case ?? '').trim().toLowerCase() === 'yes';
    const aliases = [name, ...(row.aliases ?? '').split('|')]
      .map((alias) => alias.trim())
      .filter((alias) => alias !== '')
      .map((alias) => ({ alias, matchCase }));
    const list = brands.get(category) ?? [];
    list.push({ id: name, name, role: name === setup.client ? 'client' : 'rival', aliases });
    brands.set(category, list);
  }
  const projects = new Map<string, ExtractionProject>();
  for (const [category, setup] of Object.entries(CATEGORY_SETUP)) {
    const list = brands.get(category) ?? [];
    if (!list.some((brand) => brand.role === 'client'))
      throw new Error(`brands.csv: ${setup.client} is missing`);
    projects.set(category, {
      brands: list,
      // The stored clients have no facts sheet: claims are not part of the week-1 model test.
      facts: [],
      ownDomains: setup.own,
      rivalDomains: Object.entries(setup.rivals).map(([brandId, domain]) => ({ brandId, domain })),
      labels: [],
    });
  }
  return projects;
}
