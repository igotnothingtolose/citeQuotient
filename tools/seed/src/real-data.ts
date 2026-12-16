import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isLanguage } from '@cq/core';
import { parseCsvRecords, REPO_ROOT } from '@cq/fixture-tools';
import {
  REAL_DATA_CLIENTS,
  REAL_DATA_INTENTS,
  type BrandSpec,
  type ProjectSpec,
  type PromptSpec,
  type RealDataCategory,
  type WorkspaceSpec,
} from './data';

/** The stored test data the demo projects come from (fixtures/README.md). */
export const REAL_DATA_DIR = join(REPO_ROOT, 'fixtures', 'dataforseo-2026-12-04');

const CATEGORY_NAMES: Readonly<Record<RealDataCategory, string>> = {
  agency_noida: 'agencies in Noida',
  crm_india: 'CRM software in India',
  skincare_india: 'skincare in India',
};

function isCategory(value: string): value is RealDataCategory {
  return Object.hasOwn(REAL_DATA_CLIENTS, value);
}

/** brands.csv: one row per brand, other names separated by "|", and whether case matters. */
export function readBrands(text: string): Map<RealDataCategory, BrandSpec[]> {
  const byCategory = new Map<RealDataCategory, BrandSpec[]>();
  for (const row of parseCsvRecords(text)) {
    const category = row.category ?? '';
    const name = (row.brand ?? '').trim();
    if (!isCategory(category)) throw new Error(`brands.csv: unknown category "${category}"`);
    if (name === '') throw new Error('brands.csv: a row has no brand name');
    const others = (row.aliases ?? '')
      .split('|')
      .map((alias) => alias.trim())
      .filter((alias) => alias !== '');
    const aliases = [...new Set([name, ...others])];
    const matchCase = (row.match_case ?? 'no').trim().toLowerCase() === 'yes';
    const list = byCategory.get(category) ?? [];
    list.push({ name, aliases, matchCase });
    byCategory.set(category, list);
  }
  return byCategory;
}

/** prompts.csv: the 30 stored prompts, with the intent each one is tagged with in the seed. */
export function readPrompts(text: string): Map<RealDataCategory, PromptSpec[]> {
  const byCategory = new Map<RealDataCategory, PromptSpec[]>();
  for (const row of parseCsvRecords(text)) {
    const id = row.id ?? '';
    const category = row.category ?? '';
    const language = row.language ?? '';
    const intent = REAL_DATA_INTENTS[id];
    if (!isCategory(category)) throw new Error(`prompts.csv: unknown category "${category}" for ${id}`);
    if (!isLanguage(language)) throw new Error(`prompts.csv: unknown language "${language}" for ${id}`);
    if (!intent) throw new Error(`prompts.csv: no intent for ${id}; add it to REAL_DATA_INTENTS`);
    const list = byCategory.get(category) ?? [];
    list.push({ text: (row.prompt ?? '').trim(), intent, language });
    byCategory.set(category, list);
  }
  return byCategory;
}

/**
 * One project per test category, in India: the chosen client brand and every other brand of the
 * category as a rival, with their aliases from brands.csv, and the category's 10 prompts.
 */
export function realDataProjects(brandsCsv: string, promptsCsv: string): ProjectSpec[] {
  const brands = readBrands(brandsCsv);
  const prompts = readPrompts(promptsCsv);
  return (Object.keys(REAL_DATA_CLIENTS) as RealDataCategory[]).map((category) => {
    const all = brands.get(category) ?? [];
    const clientName = REAL_DATA_CLIENTS[category];
    const client = all.find((brand) => brand.name === clientName);
    if (!client) throw new Error(`brands.csv has no ${clientName} in ${CATEGORY_NAMES[category]}`);
    return {
      brandName: client.name,
      market: 'IN',
      language: 'en',
      domains: [],
      client,
      rivals: all.filter((brand) => brand !== client),
      facts: [],
      prompts: prompts.get(category) ?? [],
      source: 'import',
    };
  });
}

/** The name of the workspace that holds them; `pnpm import:fixtures` finds the projects by it. */
export const REAL_DATA_WORKSPACE_NAME = 'Real-data demo';

/** The workspace that holds the three real-data projects; Priya owns it, so she has two. */
export function realDataWorkspace(dir = REAL_DATA_DIR): WorkspaceSpec {
  return {
    type: 'agency',
    name: REAL_DATA_WORKSPACE_NAME,
    billingCountry: 'IN',
    plan: 'starter',
    owner: 'priya',
    members: [],
    pendingInvites: [],
    projects: realDataProjects(
      readFileSync(join(dir, 'brands.csv'), 'utf8'),
      readFileSync(join(dir, 'prompts.csv'), 'utf8'),
    ),
  };
}
