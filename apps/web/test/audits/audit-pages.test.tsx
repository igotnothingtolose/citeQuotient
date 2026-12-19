import { reportBranding } from '@cq/audit';
import { corvanaReport } from '@cq/audit/sample';
import { auditLinkPath } from '@cq/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuditRow, PlanUsageRow } from '../../lib/supabase/database';
import type { WorkspaceSummary } from '../../lib/workspaces/access';
import { fakeDb, filterValue, type FakeDb } from '../workspaces/fake-db';
import { NO_PLAN, usageRow } from '../workspaces/plan-rows';
import { AUDIT, AUDIT_PROJECT, ME, TOKEN, WORKSPACE, auditRow, progressRow } from './rows';

/* The audit screens as the server renders them, against the prototype's words (step 10). */

const access = vi.hoisted(() => ({ requireWorkspace: vi.fn() }));
const server = vi.hoisted(() => ({ createClient: vi.fn() }));
const projects = vi.hoisted(() => ({ listProjects: vi.fn() }));
vi.mock('../../lib/workspaces/access', () => access);
vi.mock('../../lib/workspaces/projects', async (actual) => ({ ...(await actual<object>()), ...projects }));
vi.mock('../../lib/supabase/server', () => server);
vi.mock('../../app/(app)/actions', () => ({
  createAuditAction: vi.fn(),
  deleteAuditAction: vi.fn(),
  extendLinkAction: vi.fn(),
  fileSiteCheckAction: vi.fn(),
  printAgainAction: vi.fn(),
  readSetupAction: vi.fn(),
  runAuditAction: vi.fn(),
}));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers({ host: 'app.example.com' })),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not-found');
  },
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));

const { default: AuditsPage } = await import('../../app/(app)/w/[workspaceId]/audits/page');
const { default: NewAuditPage } = await import('../../app/(app)/w/[workspaceId]/audits/new/page');
const { default: AuditPage } = await import('../../app/(app)/w/[workspaceId]/audits/[auditId]/page');

const PERIOD = { period_start: '2026-12-01T00:00:00Z', period_end: '2027-01-01T00:00:00Z' };
const agency = reportBranding({
  whiteLabel: true,
  workspaceName: 'Northlight',
  branding: null,
  product: { name: 'CiteQuotient', url: 'https://app.example.com/sign-up' },
});
const ours = reportBranding({
  whiteLabel: false,
  workspaceName: 'Solo',
  branding: null,
  product: { name: 'CiteQuotient', url: 'https://app.example.com/sign-up' },
});

let db: FakeDb;

function signedIn(
  summary: Partial<WorkspaceSummary> = {},
  usage: Partial<PlanUsageRow> = {},
  plan = 'starter',
) {
  const workspace: WorkspaceSummary = {
    id: WORKSPACE,
    type: 'agency',
    name: 'Northlight',
    status: 'active',
    billingCountry: 'IN',
    planId: plan,
    deletionScheduledFor: null,
    createdAt: '2026-12-01T00:00:00Z',
    role: 'owner',
    ...summary,
  };
  access.requireWorkspace.mockResolvedValue({
    user: { id: ME, email: 'priya@northlight.example', name: 'Priya Shah' },
    workspace,
    workspaces: [workspace],
  });
  db.onRpc('plan_usage', {
    data: [plan === '' ? NO_PLAN : { ...usageRow(plan, PERIOD.period_start), ...PERIOD, ...usage }],
    error: null,
  });
}

const audits = (...rows: AuditRow[]) => db.on('audits', 'select', { data: rows, error: null });

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, '’')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

async function open(page: Promise<React.ReactNode>) {
  const html = renderToStaticMarkup(await page);
  return { html, said: text(html) };
}
const list = () =>
  open(
    AuditsPage({
      params: Promise.resolve({ workspaceId: WORKSPACE }),
      searchParams: Promise.resolve({}),
    }),
  );
const start = (search: Record<string, string> = {}) =>
  open(
    NewAuditPage({
      params: Promise.resolve({ workspaceId: WORKSPACE }),
      searchParams: Promise.resolve(search),
    }),
  );
const audit = (search: Record<string, string> = {}) =>
  open(
    AuditPage({
      params: Promise.resolve({ workspaceId: WORKSPACE, auditId: AUDIT }),
      searchParams: Promise.resolve(search),
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: new Date('2026-12-18T12:00:00Z'), toFake: ['Date'] });
  db = fakeDb();
  server.createClient.mockResolvedValue(db.client);
  projects.listProjects.mockResolvedValue([]);
  signedIn();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('the list of audits', () => {
  it('starts with the plan’s allowance and how to run the first one', async () => {
    const { html, said } = await list();
    expect(said).toContain('the conversation starter for every sale.');
    expect(said).toContain('0 of 10 audits used this period');
    expect(said).toContain('1 Dec 2026 – 31 Dec 2026 · day 18 of 31');
    expect(said).not.toContain('at this pace');
    expect(said).toContain('No audits yet');
    expect(html).toContain(`href="/w/${WORKSPACE}/audits/new"`);
    expect(said).toContain('Run your first audit');
  });

  it('warns at four fifths, with the day the audits run out at this pace', async () => {
    signedIn({}, { audits_used: 8 });
    audits(auditRow());
    const { html, said } = await list();
    // 18 days for 8 audits: the tenth falls on day 23, 23 December.
    expect(said).toContain('8 of 10 audits used this period');
    expect(said).toContain('at this pace you run out around day 23 (23 Dec 2026)');
    expect(html).toContain('<span class="tag warn">2 left</span>');
    expect(html).toContain('meter mt12 warn');
    signedIn({}, { audits_used: 10 });
    const full = await list();
    expect(full.html).toContain('meter mt12 full');
    expect(full.said).not.toContain('at this pace');
  });

  it('has no bar where nothing limits the audits, and says whose period it is', async () => {
    signedIn({}, { audits_used: 12 }, 'scale');
    const scale = await list();
    expect(scale.said).toContain('12 audits used this period');
    expect(scale.said).toContain('Not limited');
    expect(scale.html).not.toContain('meter');
    signedIn({ type: 'brand' }, { audits_used: 1 }, 'trial');
    audits(auditRow());
    const trial = await list();
    expect(trial.said).toContain('1 of 1 audit used in your trial');
    expect(trial.said).toContain('In your trial');
    expect(trial.said).toContain('How AI answer engines talk about any domain');
  });

  it('shows each audit with where it stands, its answers, its views and its link', async () => {
    audits(
      auditRow({ id: '7a2b3c4d-0000-4000-8000-00000000000a' }),
      auditRow({
        id: '7a2b3c4d-0000-4000-8000-00000000000b',
        brand_name: 'Corvana CRM',
        tracked_project_id: AUDIT_PROJECT,
        created_at: '2026-12-05T08:00:00Z',
        started_at: '2026-12-05T08:00:00Z',
        published_at: '2026-12-05T08:08:00Z',
        link_expires_at: '2027-06-03T08:08:00Z',
      }),
      auditRow({
        id: '7a2b3c4d-0000-4000-8000-00000000000c',
        brand_name: 'Old Prospect',
        created_at: '2026-09-07T20:00:00Z',
        started_at: '2026-09-07T20:00:00Z',
        published_at: '2026-09-07T20:08:00Z',
        link_expires_at: '2026-12-06T20:08:00Z',
      }),
      auditRow({
        id: '7a2b3c4d-0000-4000-8000-00000000000d',
        brand_name: 'Half Done',
        state: 'review',
        run_at_once: false,
        started_at: null,
        published_at: null,
        link_expires_at: null,
      }),
      auditRow({
        id: '7a2b3c4d-0000-4000-8000-00000000000e',
        brand_name: 'Broken',
        state: 'failed',
        published_at: null,
        link_expires_at: null,
      }),
    );
    const { html } = await list();
    const rows = [...html.matchAll(/<tr class="click">(.*?)<\/tr>/g)].map((row) => text(row[1]!));
    const row = (brand: string) => rows.find((one) => one.includes(brand)) ?? '';
    expect(row('Lakeview Yoga')).toMatch(
      /lakeviewyoga\.in .*Yoga studio India · English .*18 December 2026 .*236 of 240 .*New .*3 .*18 March 2027/,
    );
    expect(row('Corvana CRM')).toMatch(/Tracking as a client .*3 June 2027 extended/);
    // Captured at 20:00 UTC, which is 8 September in India.
    expect(row('Old Prospect')).toMatch(/8 September 2026 .*Ready .*Expired 7 December 2026/);
    expect(row('Half Done')).toMatch(/Not run yet .*Questions to check/);
    expect(row('Broken')).toContain('Did not finish');
    expect(text(html)).toMatch(/This period 4 audits since 1 Dec 2026 .*Earlier Results are reused/);
  });

  it('says which audits are running, and how far they are', async () => {
    audits(auditRow({ state: 'collecting', published_at: null, link_expires_at: null }));
    db.onRpc('audit_progress', { data: progressRow(), error: null });
    const { html, said } = await list();
    expect(said).toContain('Audit running for Lakeview Yoga. 208 answers in so far.');
    expect(html).toContain(`<a class="btn sm" href="/w/${WORKSPACE}/audits/${AUDIT}">Watch it</a>`);
  });

  it('is not there for a brand whose plan has no audits, unless it ran some before', async () => {
    signedIn({ type: 'brand' }, {}, 'brand');
    await expect(list()).rejects.toThrow('not-found');
    audits(auditRow());
    const { html, said } = await list();
    expect(said).toContain('Lakeview Yoga');
    expect(html).not.toContain('/audits/new');
    expect(said).not.toContain('used this period');
    // A brand tracks itself, not a client.
    audits(auditRow({ tracked_project_id: AUDIT_PROJECT }));
    const tracked = (await list()).said;
    expect(tracked).toContain('Tracking');
    expect(tracked).not.toContain('Tracking as a client');
  });
});

describe('a new audit (F1-01, F8-08)', () => {
  it('asks who to audit, says what it costs and runs at once by default', async () => {
    const { html, said } = await start();
    expect(said).toContain(
      'About 10 minutes and about $0.76 of data. Uses 1 of your 10 audits left this period.',
    );
    expect(said).toMatch(/1 Prospect 2 Questions 3 Run/);
    expect(said).toContain('Prospect’s domain');
    expect(html.match(/aria-label="Rival \d"/g)).toHaveLength(3);
    expect(html).toContain('<option value="IN" selected="">India</option>');
    expect(html).not.toContain('checked=""');
    expect(said).toContain('Check site and run audit');
    expect(said).toContain('What the prospect gets The one finding that matters, with its number');
    expect(said).toContain('in Northlight’s branding.');
  });

  it('names the branding the report will carry, and asks for it while it can still be on the first one', async () => {
    const settings = `href="/w/${WORKSPACE}/settings#branding"`;
    expect((await start()).html).toContain(settings);
    signedIn({ role: 'member' });
    expect((await start()).html).not.toContain(settings);
    signedIn();
    db.on('workspace_branding', 'select', {
      data: [
        {
          display_name: 'Northlight Digital',
          accent: null,
          logo: null,
          footer: null,
          cta_label: null,
          cta_url: null,
        },
      ],
      error: null,
    });
    const { html, said } = await start();
    expect(said).toContain('in Northlight Digital’s branding.');
    expect(html).not.toContain(settings);
  });

  it('speaks to a brand of its own report, in our branding where the plan has none', async () => {
    signedIn({ type: 'brand', billingCountry: 'GB' }, { audits_used: 2 }, 'free');
    const { html, said } = await start();
    expect(said).toContain('Uses the last of your audits this period.');
    expect(said).toContain('Domain to audit');
    expect(said).toContain('What the report holds');
    expect(said).toContain('in our branding.');
    expect(html).toContain('<option value="UK" selected="">United Kingdom</option>');
  });

  it('starts from an earlier audit’s details', async () => {
    audits(auditRow({ state: 'failed', run_at_once: false, language: 'hi', rivals: ['Sunrise', 'Prana'] }));
    db.on('project_domains', 'select', {
      data: [{ domain: 'lakeview.yoga' }, { domain: 'lakeviewyoga.in' }],
      error: null,
    });
    const { html, said } = await start({ from: AUDIT });
    expect(html).toContain('value="lakeviewyoga.in"');
    // Its other domain comes back too, once.
    expect(html.match(/aria-label="Another domain of theirs, \d"[^>]*value="[^"]*"/g)).toEqual([
      expect.stringContaining('value="lakeview.yoga"'),
    ]);
    expect(filterValue(db.queriesOn('project_domains')[0]!, 'eq', 'project_id')).toBe(AUDIT_PROJECT);
    expect(html).toContain('value="Yoga studio"');
    expect(html).toContain('value="Sunrise"');
    expect(html).toContain('<option value="hi" selected="">Hindi</option>');
    expect(html).toContain('checked=""');
    expect(said).toContain('Check site and draft questions');
    expect(filterValue(db.queriesOn('audits')[0]!, 'eq', 'workspace_id')).toBe(WORKSPACE);
  });

  it('says why none can start, before anything is typed', async () => {
    signedIn({}, { audits_used: 10 });
    const limit = await start();
    expect(limit.said).toContain(
      'You’ve used all 10 audits this period. Tracking keeps running; new audits wait for an upgrade or 1 Jan 2027. Upgrade',
    );
    expect(limit.html).not.toContain('<form');
    signedIn({ role: 'member' }, { audits_used: 10 });
    expect((await start()).html).not.toContain('/billing');
    signedIn({ type: 'brand' }, { audits_used: 1 }, 'trial');
    expect((await start()).said).toContain('You’ve used your trial’s audit.');
    signedIn({ type: 'brand' }, { audits_used: 3 }, 'free');
    expect((await start()).said).toContain('New audits wait for an upgrade or 1 Jan 2027.');
    signedIn({}, { ended: true }, 'pilot');
    expect((await start()).said).toContain('This workspace’s plan has ended.');
    signedIn({}, {}, '');
    expect((await start()).html).toContain(`href="/workspaces/${WORKSPACE}/plan"`);
    signedIn({ type: 'brand' }, {}, 'brand');
    await expect(start()).rejects.toThrow('not-found');
  });
});

describe('an audit before it runs (F1-02)', () => {
  const draft = { run_at_once: false, started_at: null, published_at: null, link_expires_at: null };

  it('shows the questions being drafted', async () => {
    audits(auditRow({ ...draft, state: 'drafting', questions: [] }));
    const { html, said } = await audit();
    expect(said).toContain('Reading the home, about and pricing pages and drafting buyer questions…');
    expect(html.match(/class="skel/g)).toHaveLength(8);
  });

  it('lists the drafted questions by intent, marks the branded ones and says what they cost', async () => {
    audits(auditRow({ ...draft, state: 'review' }));
    // A name the site gave: a question with it is branded, though its draft did not say so.
    db.on('brands', 'select', { data: [{ id: 'b1', name: 'Lakeview Yoga' }], error: null });
    db.on('brand_aliases', 'select', { data: [{ alias: 'Prana House', match_case: false }], error: null });
    const { html, said } = await audit();
    expect(said).toContain('15 questions · Discovery 5 · Comparison 3 · Problem 3 · Price 3 · Brand 1');
    expect(html.match(/aria-label="Question \d+"/g)).toHaveLength(15);
    for (const branded of ['is lakeview yoga good', 'prana house or om shanti yoga'])
      expect(html).toMatch(new RegExp(`value="${branded}"/?>(<[^>]+>)*Names the brand · reported apart`));
    expect(html.match(/Names the brand · reported apart/g)).toHaveLength(2);
    // 15 × 4 × 3 answers at $0.0024, $0.065 for the pages and the model, and nothing else.
    expect(said).toMatch(
      /15 questions × 4 engines × 3 runs = 180 answers · about \$0\.\d\d of data on the priority queue/,
    );
    expect(html).toContain(`href="/w/${WORKSPACE}/audits/new?from=${AUDIT}"`);
    expect(said).toContain('Run audit');
  });
});

describe('an audit while it runs (F1-08, F1-19)', () => {
  const running = { state: 'collecting', published_at: null, link_expires_at: null } as const;

  it('shows the clock, the stages, each engine’s answers and the list price', async () => {
    audits(auditRow(running));
    db.onRpc('audit_progress', {
      data: progressRow({ timing: { drafted: 24, site: 31, submitted: 33 } }),
      error: null,
    });
    const { html, said } = await audit();
    expect(said).toContain('Auditing Lakeview Yoga');
    expect(said).toContain('20 questions × 4 engines × 3 runs = 240 answers');
    expect(html).toContain('role="timer">4:00<');
    expect(said).toMatch(/Questions drafted 20 buyer questions across five intents 0:24/);
    expect(said).toContain('208 of 240 so far');
    expect(said).toContain('AI Overviews 60 of 60 · 7 without an AI Overview');
    expect(said).toContain('About $0.76 Priority queue at $0.0024 an answer');
    // Nothing is promised that is not built: there is no e-mail when the report is ready.
    expect(said).toContain('the report will be in your list of audits');
    expect(said).not.toMatch(/email/i);
  });

  it('is nobody else’s', async () => {
    audits(auditRow(running));
    db.onRpc('audit_progress', { data: null, error: null });
    await expect(audit()).rejects.toThrow('not-found');
    audits();
    await expect(audit()).rejects.toThrow('not-found');
  });
});

describe('an audit that did not finish', () => {
  it('says why, that it does not count, and starts again with the same details', async () => {
    audits(auditRow({ state: 'failed', failure: 'answers', published_at: null, link_expires_at: null }));
    const { html, said } = await audit();
    expect(said).toContain('This audit did not finish.');
    expect(said).toContain('This audit does not count against your plan.');
    expect(html).toContain(`href="/w/${WORKSPACE}/audits/new?from=${AUDIT}"`);
  });
});

describe('a published audit (F1-13, F1-14)', () => {
  const published = (overrides: Partial<AuditRow> = {}) =>
    auditRow({ report: corvanaReport, branding: agency, ...overrides });

  it('puts the link, the PDF and the prospect’s view above the report', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    audits(published());
    const { html, said } = await audit();
    expect(said).toContain(
      'lakeviewyoga.in · Yoga studio · India · English · captured 18 December 2026 · 236 of 240 answers · 3 link views',
    );
    expect(html).toContain(`href="/api/workspaces/${WORKSPACE}/audits/${AUDIT}/pdf"`);
    expect(html).toContain(`href="${auditLinkPath(TOKEN)}" target="_blank" rel="noopener"`);
    expect(said).toContain('Open as the prospect sees it');
    expect(said).toContain('Link expires 18 March 2027');
    expect(said).toContain('No login needed to view · Northlight’s branding on every page, ours on none');
    expect(html.match(/data-sheet/g)).toHaveLength(6);
    expect(said).toContain('AI recommends PipeLoop in 14 of 19 buyer questions.');
  });

  it('leads to tracking the brand, and to its client once it is tracked (F8-01)', async () => {
    const setup = `href="/w/${WORKSPACE}/projects/new?audit=${AUDIT}"`;
    audits(published());
    const fresh = await audit();
    expect(fresh.html).toContain(setup);
    expect(fresh.said).toContain('Start tracking this brand');

    audits(published({ tracked_project_id: AUDIT_PROJECT }));
    const tracked = await audit();
    expect(tracked.html).toContain(`href="/w/${WORKSPACE}/projects/${AUDIT_PROJECT}"`);
    expect(tracked.said).toContain('Open client');
    expect(tracked.html).not.toContain(setup);

    // A brand workspace tracks one brand: offered until it does.
    signedIn({ type: 'brand' }, {}, 'trial');
    audits(published());
    projects.listProjects.mockResolvedValue([]);
    expect((await audit()).html).toContain(setup);
    projects.listProjects.mockResolvedValue([{ id: AUDIT_PROJECT, name: 'Lakeview Yoga' }]);
    expect((await audit()).html).not.toContain(setup);
  });

  it('offers no dead link: an expired one is extended first, and then printed', async () => {
    audits(published({ link_expires_at: '2026-12-17T00:00:00Z', pdf_state: 'failed' }));
    const { html, said } = await audit();
    expect(said).toContain('Link expired 17 December 2026');
    expect(said).toContain('Extend 90 days');
    expect(said).toContain('Extend the link to make the PDF.');
    expect(html).not.toContain(auditLinkPath(TOKEN));
    expect(said).not.toContain('Copy link');
  });

  it('says where the PDF stands', async () => {
    audits(published({ pdf_state: 'pending' }));
    expect((await audit()).said).toContain('Making the PDF…');
    audits(published({ pdf_state: 'failed' }));
    expect((await audit()).said).toContain('Make the PDF again');
    audits(published({ pdf_state: 'none' }));
    expect((await audit()).said).toContain('Make the PDF');
    // Printed, but this server was given no access to the storage.
    audits(published());
    expect((await audit()).said).toContain('this server cannot read the storage it is in');
  });

  it('is deleted by an Owner, an Admin or whoever ran it', async () => {
    const other = { created_by: '5d6e7f80-0000-4000-8000-000000000009' };
    for (const [role, row, allowed] of [
      ['owner', other, true],
      ['admin', other, true],
      ['member', {}, true],
      ['member', other, false],
    ] as const) {
      signedIn({ role });
      audits(published(row));
      expect((await audit()).said.includes('Delete the audit of'), `${role} ${allowed}`).toBe(allowed);
    }
  });

  it('carries our name on the Free plan, and says when today’s earlier audit answered', async () => {
    signedIn({ type: 'brand', name: 'Solo' }, {}, 'free');
    audits(published({ branding: ours, link_views: 1 }));
    const { said } = await audit({ reused: '' });
    expect(said).toContain('Our branding on every page');
    expect(said).toContain('1 link view ');
    expect(said).toContain('Open as others see it');
    expect(said).toContain('This is today’s earlier audit of the same details.');
  });

  it('reads nothing of another workspace', async () => {
    audits(published());
    await audit();
    const [query] = db.queriesOn('audits');
    expect(filterValue(query!, 'eq', 'workspace_id')).toBe(WORKSPACE);
    expect(filterValue(query!, 'eq', 'id')).toBe(AUDIT);
  });
});
