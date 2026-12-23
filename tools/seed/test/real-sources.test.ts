import { readFileSync } from 'node:fs';
import path from 'node:path';
import { adapterFor } from '@cq/adapters';
import {
  citedPages,
  citedSites,
  isThirdParty,
  metricAnswerOf,
  ownCitedPages,
  type StoredRun,
} from '@cq/core';
import { ProjectExtractor, extractionRecord, siteOf } from '@cq/extraction';
import { parseCsvRecords } from '@cq/fixture-tools';
import { pageKey } from '@cq/worker/sources';
import { beforeAll, describe, expect, it } from 'vitest';
import { readRunFolder, type FolderAnswer } from '../src/import';
import { REAL_DATA_DIR, realDataWorkspace } from '../src/real-data';
import { specProject } from '../src/spec';
import { brandRefs } from '../src/spec-weeks';

/*
 * Step 12 section 5's real data: what the stored answers of the CRM and skincare demo projects cite,
 * counted by the functions behind the Sources screen, from the raw files through the adapters and
 * the extraction. run_test.py listed every answer's sources in results.csv, so the sites are held
 * against a count that is not ours. Nothing is fetched: reading the pages themselves is the
 * founders' staging run.
 */

/** The demo clients' own sites are not in brands.csv: onboarding asks a client for them. */
const PROJECTS = [
  {
    client: 'LeadSquared',
    prefix: 'B',
    domains: ['leadsquared.com'],
    labels: { missing: 13, shared: 29, unique: 15, unlabelled: 120 },
    pages: 298,
    toRead: 22,
    first: ['https://www.digisme.in/blog/top-customer-relationship-management-solutions-india/', 8],
    own: ['https://www.leadsquared.com/', 14],
  },
  {
    client: 'Minimalist',
    prefix: 'C',
    domains: ['beminimalist.co'],
    labels: { missing: 2, shared: 22, unique: 15, unlabelled: 77 },
    pages: 232,
    toRead: 2,
    first: ['https://www.mrmed.in/health-library/skin-care/best-moisturizers-for-winter-india', 4],
    own: ['https://beminimalist.co/products/niacinamide-10-with-matmarine', 3],
  },
] as const;

interface RealAnswer {
  readonly file: string;
  readonly run: StoredRun;
}

const folder = readRunFolder(REAL_DATA_DIR);
const spec = realDataWorkspace();

/** The 120 answers of a demo project, extracted without a model as `pnpm import:fixtures` does. */
async function realAnswers({ client, prefix, domains }: (typeof PROJECTS)[number]): Promise<RealAnswer[]> {
  const project = { ...spec.projects.find((each) => each.brandName === client)!, domains };
  const extractor = new ProjectExtractor(specProject({}, project, brandRefs(project, 1)));
  return Promise.all(
    folder.answers
      .filter((answer) => answer.promptId.startsWith(prefix))
      .map(async (answer: FolderAnswer) => {
        const parsed = adapterFor('dataforseo', answer.engine).parse(answer.task);
        const extraction = await extractor.extractNow(
          {
            engine: answer.engine,
            markdown: parsed.markdown,
            citations: parsed.citations,
            providerBrandEntities: parsed.provider_brand_entities,
            capturedOn: '2026-12-04',
          },
          null,
        );
        return {
          file: answer.file,
          run: {
            prompt_id: answer.promptId,
            engine: answer.engine,
            run: answer.run,
            status: parsed.status,
            model_label: parsed.model_label,
            extraction: extractionRecord(extraction),
          },
        };
      }),
  );
}

describe.each(PROJECTS)('what the stored answers of $client’s project cite (section 5)', (project) => {
  const clientId = brandRefs(
    spec.projects.find((each) => each.brandName === project.client)!,
    1,
  )[0]!.id;
  let answers: RealAnswer[];
  beforeAll(async () => {
    answers = await realAnswers(project);
    expect(answers).toHaveLength(120);
  });
  const runs = () => answers.map(({ run }) => run);

  it('are the sites run_test.py listed for each answer (F5-01)', () => {
    const rows = parseCsvRecords(readFileSync(path.join(REAL_DATA_DIR, 'results.csv'), 'utf8'));
    let behindGoogle = 0;
    for (const { file, run } of answers) {
      const listed = new Set(
        (rows.find((row) => row.file === file)!.cited_sources ?? '')
          .split('; ')
          .filter((label) => label !== '' && !label.startsWith('gbp:'))
          .map((label) => siteOf(label).site),
      );
      const ours = new Set(
        citedSites([metricAnswerOf(run)], clientId)
          .filter((site) => site.kind === 'website')
          .map((site) => site.site),
      );
      // A link through google.com/url counts for the page behind it (step 05, F3-13).
      const added = [...ours].filter((site) => !listed.has(site));
      expect(
        [...listed].filter((site) => !ours.has(site)),
        file,
      ).toEqual(added.length > 0 ? ['google.com'] : []);
      behindGoogle += added.length;
    }
    expect(behindGoogle).toBeGreaterThan(0);
  });

  it('are labelled by who they help, and leave few pages to read (F5-02 to F5-04)', () => {
    const websites = citedSites(runs().map(metricAnswerOf), clientId).filter(
      (site) => site.kind === 'website' && isThirdParty(site.class),
    );
    const labelled = (label: string | null) => websites.filter((site) => site.label === label);
    expect({
      missing: labelled('missing').length,
      shared: labelled('shared').length,
      unique: labelled('unique').length,
      unlabelled: labelled(null).length,
    }).toEqual(project.labels);
    expect(labelled(null).every((site) => site.answers < 3)).toBe(true);

    // The worker reads the pages of Missing sites, far fewer than the 200 a month it may (S12-07).
    const pages = citedPages(runs(), pageKey).filter((page) => isThirdParty(page.class));
    const missing = new Set(labelled('missing').map((site) => site.site));
    const toRead = pages.filter((page) => missing.has(page.site));
    expect(pages).toHaveLength(project.pages);
    expect(toRead).toHaveLength(project.toRead);
    expect([toRead[0]!.url, toRead[0]!.answers]).toEqual(project.first);
    // Nobody who answered from one of them named the client.
    for (const page of toRead)
      for (const run of page.citing)
        expect(run.extraction!.brands.some((brand) => brand.brand_id === clientId)).toBe(false);
  });

  it('include the client’s own pages, with no change to tell from one check (F5-03)', () => {
    const checked = runs().map((run) => ({ ...run, at: new Date('2026-12-04T17:53:00Z') }));
    const own = ownCitedPages(checked, [], pageKey);
    expect([own[0]!.url, own[0]!.answers]).toEqual(project.own);
    expect(own.every((page) => page.verdict === 'too_early_to_tell')).toBe(true);
  });
});
