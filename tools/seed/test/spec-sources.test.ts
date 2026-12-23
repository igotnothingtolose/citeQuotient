import {
  FIX_STATUS_LABELS,
  GAPS_SHOWN,
  SITE_LABEL_NAMES,
  citationsByPrompt,
  citedPages,
  citedSites,
  fixEvidence,
  formatPercent,
  isBrandedPrompt,
  isThirdParty,
  isValid,
  lostPrompts,
  materialiseWeek,
  measuredUntil,
  metricAnswerOf,
  ownCitedPages,
  pageCoverage,
  pageFreshness,
  pageScore,
  rankGaps,
  siteShare,
  sourceWindows,
  storedCellOf,
  suggestsWon,
  type DatedRun,
  type DayWindow,
} from '@cq/core';
import { gapFix, sellsSoftware, sourcePageChecker, suggestedAction, type SourcePage } from '@cq/source-gaps';
import { describe, expect, it } from 'vitest';
import { SPEC_LEARNED_SITES, SPEC_NOISE, specExtractor, specProject } from '../src/spec';
import {
  ALTERNATIVES,
  DIRECTORY,
  DIRECTORY_READ,
  FIXES,
  LISTICLE,
  PAGES_CHECKED,
  PRICING,
  QUESTIONS,
  REAL_ESTATE,
  SOURCES_LEARNED,
  SOURCES_NOW,
  SOURCES_PROJECT,
  SOURCES_WEEKS,
  THREAD,
  WHATSAPP,
  pageCopy,
  sourceChecks,
} from '../src/spec-sources';
import { brandRefs, checkInputs } from '../src/spec-weeks';

/*
 * The acceptance fixture of step 12 (section 5): the twelve weeks `pnpm seed:spec` writes for the
 * Corvana of the source-gaps demo, put through the metric layer as the worker does, and its pages
 * through the worker's page check, give every number and every name section 5 lists.
 */

const brands = brandRefs(SOURCES_PROJECT, 9);
const project = specProject({}, SOURCES_PROJECT, brands);
const client = brands[0]!.id;
const checks = sourceChecks(brands, specExtractor(project, SOURCES_LEARNED));
const text = (question: number): string => QUESTIONS[question]!.text;

const runs = checks
  .filter((check) => !check.branded)
  .flatMap((check) =>
    check.answers.map((answer): DatedRun => ({
      prompt_id: check.prompt,
      engine: answer.engine,
      run: answer.run,
      status: answer.status,
      model_label: answer.modelLabel,
      extraction: answer.extraction,
      at: new Date(`${check.week}T06:00:00Z`),
    })),
  );
const { current, previous } = sourceWindows(SOURCES_NOW);
const within = ({ from, to }: DayWindow): DatedRun[] =>
  runs.filter(({ at }) => at >= new Date(`${from}T00:00:00Z`) && at < new Date(`${to}T00:00:00Z`));
const [now, before] = [within(current), within(previous)];

/** The questions a rival wins, from the cells of the last check. */
const lost = (() => {
  const week = SOURCES_WEEKS.at(-1)!;
  const rows = materialiseWeek({
    clientBrandId: client,
    rivalBrandIds: brands.slice(1).map((brand) => brand.id),
    prompts: new Map(
      SOURCES_PROJECT.prompts.map(({ text: id, intent, language }) => [
        id,
        { id, intent, language, branded: checks.find((check) => check.prompt === id)!.branded },
      ]),
    ),
    noise: SPEC_NOISE,
    week,
    checks: checkInputs(checks, week),
    history: [],
  });
  return lostPrompts(
    rows.flatMap((row) => storedCellOf(row) ?? []),
    client,
  );
})();

const pages = citedPages(now).map((page) => ({
  ...page,
  at: page.url.replace('https://', ''),
  score: pageScore(citationsByPrompt(page.citing), lost),
}));
const page = (at: string) => pages.find((each) => each.at === at)!;
const sites = citedSites(
  now.map((run) => metricAnswerOf(run)),
  client,
);

// The pages as the worker reads them: those on sites that never name Corvana, and the directory that
// was a gap in October.
const checkPage = sourcePageChecker({
  client: project.brands.filter((brand) => brand.role === 'client'),
  domains: SOURCES_PROJECT.domains,
  rivals: project.brands.filter((brand) => brand.role === 'rival'),
  others: ['Ledgerly'],
});
const read = ({ url, title, class: kind }: (typeof pages)[number], at = PAGES_CHECKED) => {
  const copy = pageCopy(url, at)!;
  const source: SourcePage = {
    ...copy,
    url,
    finalUrl: url,
    title: copy.title ?? title,
    truncated: false,
    community: kind === 'community',
  };
  return checkPage(source);
};
const missing = new Set(sites.filter((site) => site.label === 'missing').map((site) => site.site));
const checked = pages
  .filter((each) => isThirdParty(each.class) && (missing.has(each.site) || each.at === DIRECTORY))
  .map((each) => ({ ...each, ...read(each) }));
const found = (at: string) => checked.find((each) => each.at === at)!;

describe('the answers of the source-gaps demo (step 12 section 5)', () => {
  it('fill both 30 days with 576 valid answers, and keep the questions that name Corvana out', () => {
    expect([current, previous]).toEqual([
      { from: '2026-11-06', to: '2026-12-06' },
      { from: '2026-10-07', to: '2026-11-06' },
    ]);
    for (const window of [now, before])
      expect([window.length, window.filter((run) => isValid(metricAnswerOf(run))).length]).toEqual([
        576, 576,
      ]);
    const aliases = SOURCES_PROJECT.client.aliases.map((alias) => ({ alias, matchCase: false }));
    for (const check of checks) expect(check.branded).toBe(isBrandedPrompt(check.prompt, aliases));
    // Counted by mistake, the branded answers would add 24 to this page's 41 in a week alone.
    const branded = checks.filter((check) => check.branded).flatMap((check) => check.answers);
    expect(branded).toHaveLength(12 * 2 * 12);
    expect(branded.every((answer) => answer.citations[0]?.url === `https://${PRICING}`)).toBe(true);
  });

  it('name the client, and lose their questions, as the plan says', () => {
    const naming = runs.filter((run) => run.extraction?.brands.some((brand) => brand.brand_id === client));
    for (const [index, { named }] of QUESTIONS.entries())
      expect(
        SOURCES_WEEKS.map(
          (week) =>
            naming.filter((run) => run.prompt_id === text(index) && run.at.toISOString().startsWith(week))
              .length,
        ),
      ).toEqual(named);
    expect([...lost].sort()).toEqual(
      QUESTIONS.filter((question) => question.lost)
        .map((question) => question.text)
        .sort(),
    );
  });

  it('are the same every time they are made', { timeout: 30_000 }, () => {
    expect(sourceChecks(brands, specExtractor(project, SOURCES_LEARNED))).toEqual(checks);
  });

  it('know the sites they share with steps 08 and 11 as those do: a site has one class for everybody', () => {
    const known = new Map(SPEC_LEARNED_SITES.map((site) => [site.site, site]));
    const shared = SOURCES_LEARNED.filter(({ site }) => known.has(site));
    expect(shared.length).toBeGreaterThan(0);
    for (const site of shared) expect(site).toEqual(known.get(site.site));
  });
});

describe('the sites, by who they help (F5-02)', () => {
  it('label section 5’s four sites', () => {
    const rows = sites
      .filter(({ site }) =>
        ['saasreviewhub.com', 'reddit.com', 'crmratings.in', 'startupstack.in'].includes(site),
      )
      .map(({ site, answers, naming, label }) => [
        site,
        answers,
        formatPercent(siteShare(answers, naming), 0),
        SITE_LABEL_NAMES[label!],
      ]);
    expect(rows).toEqual([
      ['saasreviewhub.com', 58, '0%', 'Missing'],
      ['reddit.com', 47, '0%', 'Missing'],
      ['crmratings.in', 36, '47%', 'Shared'],
      ['startupstack.in', 21, '100%', 'Unique'],
    ]);
    expect(sites.find((site) => site.site === 'crmratings.in')?.naming).toBe(17);
  });

  it('leave a site cited in two answers without a label', () => {
    expect(sites.find((site) => site.site === 'indiestack.dev')).toMatchObject({ answers: 2, label: null });
    expect(sites.filter((site) => site.label === null)).toHaveLength(1);
  });
});

describe('the gaps (F5-04 to F5-06, F5-13)', () => {
  const software = sellsSoftware(QUESTIONS.map((question) => question.text));
  const card = (at: string) => {
    const { answers, prompts, engines, score, title, check, ...rest } = found(at);
    const gap = { ...rest, title, page_kind: check.kind };
    return {
      title,
      cited: [answers, prompts.length, engines.length],
      score,
      names: check.named.map((brand) => brand.name),
      verdict: check.verdict,
      proof: check.snippet,
      suggested: suggestedAction(gap, software),
      fix: gapFix(gap, 'Corvana').title,
    };
  };

  it('are section 5’s three pages, with their counts, names, scores and what to do', () => {
    expect(card(LISTICLE)).toEqual({
      title: 'Top 10 CRM tools for Indian SMEs',
      cited: [9, 6, 3],
      score: 17,
      names: ['PipeLoop', 'Briskly', 'Salesmint', 'Ledgerly'],
      verdict: 'rivals_not_you',
      proof: '#1 PipeLoop, best for growing sales teams',
      suggested: 'Pitch for inclusion',
      fix: FIXES[5]!.title,
    });
    expect(card(ALTERNATIVES)).toEqual({
      title: 'PipeLoop alternatives',
      cited: [6, 4, 2],
      score: 10,
      names: ['Briskly', 'Salesmint'],
      verdict: 'rivals_not_you',
      proof: 'Briskly and Salesmint are the closest picks for small teams.',
      suggested: 'Request a listing and offer a demo account',
      fix: FIXES[0]!.title,
    });
    expect(card(THREAD)).toEqual({
      title: 'Which CRM do you use for a small sales team?',
      cited: [5, 3, 2],
      score: 9,
      names: ['PipeLoop', 'Briskly'],
      verdict: 'rivals_not_you',
      proof: 'We moved from spreadsheets to PipeLoop last year and would not go back.',
      suggested: 'Not editable; a disclosed founder reply where the community allows it',
      fix: 'Reply in “Which CRM do you use for a small sales team?”, disclosed as Corvana',
    });
  });

  it('weigh the citations as section 5 adds them up', () => {
    const weights = (at: string) =>
      [...citationsByPrompt(page(at).citing)]
        .map(([prompt, count]) => [
          QUESTIONS.findIndex((question) => question.text === prompt),
          count,
          lost.has(prompt),
        ])
        .sort(([a], [b]) => Number(a) - Number(b))
        .map(([, ...weight]) => weight);
    expect(weights(LISTICLE)).toEqual([
      [2, true],
      [2, true],
      [1, true],
      [1, true],
      [2, true],
      [1, false],
    ]);
    expect(weights(ALTERNATIVES)).toEqual([
      [2, true],
      [2, true],
      [1, false],
      [1, false],
    ]);
  });

  it('list the 20 strongest of 23, section 5’s three first, and archive the rest', () => {
    const listed = checked.filter(({ check }) =>
      ['rivals_not_you', 'not_sure', 'not_checked'].includes(check.verdict),
    );
    const { shown, archived } = rankGaps(listed, ({ check }) => check.verdict === 'rivals_not_you');
    expect(shown.slice(0, 3).map(({ at }) => at)).toEqual([LISTICLE, ALTERNATIVES, THREAD]);
    const gaps = (list: typeof listed) => list.filter(({ check }) => check.verdict === 'rivals_not_you');
    expect([gaps(shown).length, gaps(archived).length]).toEqual([GAPS_SHOWN, 3]);
  });

  it('cover 11 of 48 checked pages, 22.9%', () => {
    const coverage = pageCoverage(checked.map(({ check }) => check.verdict));
    expect(coverage).toMatchObject({ numerator: 11, denominator: 48 });
    expect(formatPercent(coverage.value!)).toBe('22.9%');
    // Every claim that a page leaves Corvana out has its proof, and no page needs a model to settle it.
    for (const { check, question } of checked) {
      if (check.verdict === 'rivals_not_you') expect(check.snippet).not.toBeNull();
      expect(question).toBeNull();
    }
  });

  it('say “not checked” of what is blocked, kept out by robots.txt or behind a paywall', () => {
    const closed = checked.filter(({ check }) => check.verdict === 'not_checked');
    expect(closed.map(({ site, check }) => [site, check.reason]).sort()).toEqual([
      ['crmcompare.co', 'blocked'],
      ['suitefinder.in', 'robots'],
      ['techledger.news', 'paywall'],
    ]);
  });

  it('note a place that seems to be sold, and a video of which only the words were read', () => {
    expect(checked.filter(({ check }) => check.paymentNote !== null).map(({ at }) => at)).toEqual([
      'smbtools.in/crm-directory',
    ]);
    expect(found('youtube.com/watch?v=k3Crm5Tools').check).toMatchObject({
      kind: 'video',
      reason: 'title_only',
    });
  });

  it('show the directory as a gap on 1 October and closed on the 14th', () => {
    expect(DIRECTORY_READ.map((at) => read(page(DIRECTORY), at).check.verdict)).toEqual([
      'rivals_not_you',
      'names_you',
    ]);
  });

  it('have a copy of each of the 51 pages the worker reads', () => {
    expect(checked).toHaveLength(51);
  });
});

describe('Corvana’s own pages (F5-03, F5-07, F5-08)', () => {
  it('have section 5’s answers, engines and changes, each within normal swing', () => {
    const own = ownCitedPages(now, before, undefined, SPEC_NOISE.rho);
    expect(own.map(({ url, answers, engines, change }) => [url, answers, engines.length, change])).toEqual([
      [`https://${WHATSAPP}`, 64, 4, 22],
      [`https://${PRICING}`, 41, 3, 9],
      [`https://${REAL_ESTATE}`, 6, 1, -3],
    ]);
    expect(own.map(({ verdict }) => verdict)).toEqual(Array.from({ length: 3 }, () => 'within_normal_swing'));
  });

  it('hold one page of 13 months, and one without a date', () => {
    const dated = (at: string) => {
      const date = pageCopy(`https://${at}`, PAGES_CHECKED)!.lastModified;
      return pageFreshness(date === null ? null : new Date(date), PAGES_CHECKED);
    };
    expect([REAL_ESTATE, WHATSAPP, PRICING].map(dated)).toEqual(['stale', 'unknown', 'fresh']);
  });
});

describe('the fix list (F5-09 to F5-12)', () => {
  it('holds section 5’s four, with owner, status, date and questions', () => {
    expect(
      FIXES.slice(0, 4).map(({ title, questions, ownerRole, status, dueOn }) => [
        title,
        questions.length,
        ownerRole,
        FIX_STATUS_LABELS[status],
        dueOn,
      ]),
    ).toEqual([
      ['Get listed on “PipeLoop alternatives”', 4, 'Agency content lead', 'In progress', '2026-12-20'],
      ['Publish a Corvana vs PipeLoop comparison page', 4, 'Client marketing', 'To do', '2027-01-10'],
      ['Add FAQ schema to the pricing page', 3, 'Agency developer', 'Done', '2026-11-10'],
      ['Correct the old ₹499 price on the About page', 2, 'Client', 'Won', null],
    ]);
  });

  const evidence = (at: number) => {
    const { doneAt, questions } = FIXES[at]!;
    return fixEvidence({
      done: new Date(doneAt!),
      targets: questions.map((question) => ({ prompt_id: text(question), engines: null })),
      clientKey: client,
      answers: runs.map((run) => ({
        at: run.at,
        branded: false,
        version: run.prompt_id,
        answer: metricAnswerOf(run),
      })),
      rho: SPEC_NOISE.rho,
    });
  };

  it('suggests “Won” where presence went from 17 of 288 to 49 of 288', () => {
    const listed = evidence(4);
    expect([listed.before, listed.after]).toEqual([
      { mentions: 17, runs: 288, weeks: 4 },
      { mentions: 49, runs: 288, weeks: 4 },
    ]);
    expect([17 / 288, 49 / 288].map((share) => formatPercent(share))).toEqual(['5.9%', '17.0%']);
    expect([listed.z?.toFixed(2), listed.z_eff?.toFixed(2)]).toEqual(['4.19', '2.82']);
    expect(listed.verdict).toBe('real_change');
    expect(suggestsWon(listed)).toBe(true);
  });

  it('is too early to tell for the FAQ markup, with two of its four weeks in', () => {
    const markup = evidence(2);
    expect([markup.before, markup.after]).toEqual([
      { mentions: 22, runs: 144, weeks: 4 },
      { mentions: 18, runs: 72, weeks: 2 },
    ]);
    expect(markup.verdict).toBe('too_early_to_tell');
    expect(measuredUntil(new Date(FIXES[2]!.doneAt!))).toBe('2026-12-20');
    expect(suggestsWon(markup)).toBe(false);
  });

  it('has a person’s note where a fix was called Won without the numbers', () => {
    expect(suggestsWon(evidence(3))).toBe(false);
    expect(FIXES[3]!.won?.note).not.toBe('');
  });
});
