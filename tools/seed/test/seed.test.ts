import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { contrastOnWhite, reportBranding } from '@cq/audit';
import { isBrandedPrompt, LANGUAGES } from '@cq/core';
import { REPO_ROOT } from '@cq/fixture-tools';
import { describe, expect, it } from 'vitest';
import { BRINDLE_BRAND, NORTHLIGHT, PEOPLE, REAL_DATA_INTENTS, type ProjectSpec } from '../src/data';
import { DEMO_PASSWORD, isLocalUrl, localSupabase, requireKey } from '../src/env';
import { realDataWorkspace } from '../src/real-data';
import { brandingRow } from '../src/seed';

const realData = realDataWorkspace();
const allProjects: ProjectSpec[] = [...NORTHLIGHT.projects, ...realData.projects, ...BRINDLE_BRAND.projects];

describe('the real-data demo projects (section 4.8)', () => {
  it('makes one project per test category, with the chosen client', () => {
    expect(realData.projects.map((project) => project.brandName)).toEqual([
      'EZ Rankings',
      'LeadSquared',
      'Minimalist',
    ]);
    expect(realData.projects.every((project) => project.market === 'IN' && project.source === 'import')).toBe(
      true,
    );
  });

  it('takes every brand of brands.csv, its aliases and its match_case', () => {
    expect(realData.projects.map((project) => 1 + project.rivals.length)).toEqual([38, 23, 34]);
    const crm = realData.projects[1]!;
    const zoho = crm.rivals.find((brand) => brand.name === 'Zoho CRM');
    expect(zoho?.aliases).toEqual(['Zoho CRM', 'Zoho Bigin', 'Bigin', 'Zoho']);
    expect(crm.rivals.find((brand) => brand.name === 'WATI')?.matchCase).toBe(true);
    expect(realData.projects[2]!.client).toMatchObject({ name: 'Minimalist', matchCase: true });
  });

  it('takes the 30 stored prompts with their languages and an intent each', () => {
    const prompts = realData.projects.flatMap((project) => project.prompts);
    expect(prompts).toHaveLength(30);
    expect(realData.projects.map((project) => project.prompts.length)).toEqual([10, 10, 10]);
    const languages = Object.fromEntries(
      LANGUAGES.map((l) => [l, prompts.filter((p) => p.language === l).length]),
    );
    expect(languages).toEqual({ en: 18, hi: 3, hinglish: 9 });
    expect(Object.keys(REAL_DATA_INTENTS)).toHaveLength(30);
    expect(prompts.filter((prompt) => prompt.intent === 'price').map((prompt) => prompt.text)).toEqual([
      'affordable digital marketing agency in noida for startups',
      'startup ke liye sasti aur achhi marketing agency delhi ncr',
      'affordable crm with whatsapp integration india',
      'best free crm for startups in india',
      'best vitamin c serum under 1000 in india',
    ]);
  });

  it('leaves the stored prompts unbranded: none names its project’s client', () => {
    for (const project of realData.projects) {
      const aliases = project.client.aliases.map((alias) => ({ alias, matchCase: project.client.matchCase }));
      expect(project.prompts.filter((prompt) => isBrandedPrompt(prompt.text, aliases))).toEqual([]);
    }
  });
});

describe('the fictional data (section 4.8)', () => {
  it('gives Northlight Digital its four clients and the rivals the requirements name', () => {
    expect(NORTHLIGHT.projects.map((project) => project.brandName)).toEqual([
      'Corvana CRM',
      'Halvora Skincare',
      'Brindle Pet Foods',
      'Quillmark Legal',
    ]);
    expect(NORTHLIGHT.projects[0]!.rivals.map((rival) => rival.name)).toEqual([
      'PipeLoop',
      'Briskly',
      'Salesmint',
    ]);
    expect(NORTHLIGHT.pendingInvites.map((invite) => invite.email)).toEqual(['kabir@northlight.example']);
  });

  it('gives Northlight its own branding, which its demo audit carries as set (F1-13)', () => {
    expect(NORTHLIGHT.corvanaAudit).toBe(true);
    expect([realData, BRINDLE_BRAND].some((spec) => spec.branding || spec.corvanaAudit)).toBe(false);
    const row = brandingRow(NORTHLIGHT.branding!);
    expect(contrastOnWhite(row.accent)).toBeGreaterThanOrEqual(4.5);
    const carried = reportBranding({
      whiteLabel: true,
      workspaceName: NORTHLIGHT.name,
      branding: row,
      product: { name: 'CiteQuotient', url: 'http://localhost:3000/sign-up' },
    });
    expect(carried).toMatchObject({
      owner: 'agency',
      name: 'Northlight Digital',
      accent: '#3a49b8',
      footer: 'Northlight Digital · Pune · northlight.example',
      cta: { label: 'Book a walkthrough', url: 'https://northlight.example/walkthrough' },
    });
    expect(JSON.stringify(carried)).not.toContain('CiteQuotient');
  });

  it('gives the brand workspace exactly one project', () => {
    expect(BRINDLE_BRAND.type).toBe('brand');
    expect(BRINDLE_BRAND.projects).toHaveLength(1);
  });

  it('puts a row in every table of both workspaces the RLS suite compares', () => {
    for (const spec of [NORTHLIGHT, BRINDLE_BRAND]) {
      expect(spec.members.length).toBeGreaterThan(0);
      expect(spec.pendingInvites.length).toBeGreaterThan(0);
      const [project] = spec.projects;
      expect(project!.domains.length).toBeGreaterThan(0);
      expect(project!.rivals.some((rival) => (rival.domains ?? []).length > 0)).toBe(true);
      expect(project!.facts.length).toBeGreaterThan(0);
      expect(project!.prompts.length).toBeGreaterThan(0);
    }
  });

  it('marks the prototype’s questions that name the client as branded, and only those', () => {
    const branded = NORTHLIGHT.projects.map((project) => {
      const aliases = project.client.aliases.map((alias) => ({ alias, matchCase: project.client.matchCase }));
      return project.prompts.map((prompt) => isBrandedPrompt(prompt.text, aliases));
    });
    // Corvana 25 + 3, Halvora 30 + 2, Brindle 20 + 2, Quillmark 10 + 1; the branded ones come last.
    expect(branded.map((flags) => [flags.filter((f) => !f).length, flags.filter(Boolean).length])).toEqual([
      [25, 3],
      [30, 2],
      [20, 2],
      [10, 1],
    ]);
    for (const flags of branded) expect(flags.indexOf(true)).toBe(flags.lastIndexOf(false) + 1);
  });

  it('uses addresses that can never receive mail', () => {
    expect(Object.values(PEOPLE).every((person) => person.email.endsWith('.example'))).toBe(true);
    expect(NORTHLIGHT.pendingInvites.every((invite) => invite.email.endsWith('.example'))).toBe(true);
  });
});

describe('what the database accepts (step 03 schema checks)', () => {
  const host = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
  it('keeps names, aliases, domains and prompts within the column checks', () => {
    for (const project of allProjects) {
      for (const brand of [project.client, ...project.rivals]) {
        expect(brand.name.trim().length).toBeGreaterThan(0);
        expect(brand.name.length).toBeLessThanOrEqual(120);
        expect(new Set(brand.aliases).size).toBe(brand.aliases.length);
        for (const alias of brand.aliases) expect(alias.trim().length).toBeLessThanOrEqual(120);
        for (const domain of brand.domains ?? []) expect(domain).toMatch(host);
      }
      const names = [project.client, ...project.rivals].map((brand) => brand.name.toLowerCase());
      expect(new Set(names).size, project.brandName).toBe(names.length);
      for (const domain of project.domains) expect(domain).toMatch(host);
      for (const prompt of project.prompts) expect(prompt.text.trim().length).toBeLessThanOrEqual(500);
    }
  });
});

describe('the local-only guard (decision S03-09)', () => {
  it('accepts the local Supabase and its defaults, at the ports config.toml gives it (S01-26)', () => {
    const config = readFileSync(join(REPO_ROOT, 'packages/db/supabase/config.toml'), 'utf8');
    const port = (section: string) =>
      new RegExp(`^\\[${section}\\][^[]*?^port = (\\d+)`, 'm').exec(config)?.[1];
    expect(localSupabase({})).toEqual({
      databaseUrl: `postgresql://postgres:postgres@127.0.0.1:${port('db')}/postgres`,
      supabaseUrl: `http://127.0.0.1:${port('api')}`,
      password: DEMO_PASSWORD,
    });
    expect(isLocalUrl('http://localhost:24321')).toBe(true);
  });

  it('refuses anything that is not this machine, and staging or production', () => {
    expect(() => localSupabase({ SUPABASE_URL: 'https://abcd.supabase.co' })).toThrow(
      /SUPABASE_URL does not point/,
    );
    expect(() =>
      localSupabase({ DATABASE_URL: 'postgresql://postgres:secret-value@db.abcd.supabase.co:5432/postgres' }),
    ).toThrow(/DATABASE_URL does not point/);
    expect(() => localSupabase({ APP_ENV: 'staging' })).toThrow(/local Supabase/);
    expect(() => localSupabase({ DATABASE_URL: 'postgresql://x:secret-value@db.example.com/x' })).not.toThrow(
      /secret-value/,
    );
  });

  it('names a missing key without printing any value', () => {
    expect(() => requireKey({}, 'SUPABASE_SERVICE_ROLE_KEY')).toThrow(/pnpm db:status.*SERVICE_ROLE_KEY/);
    expect(requireKey({ SUPABASE_ANON_KEY: ' key ' }, 'SUPABASE_ANON_KEY')).toBe('key');
  });
});
