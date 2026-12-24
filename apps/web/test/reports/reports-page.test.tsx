import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MadeReport } from '../../lib/reports/reads';
import type { WorkspaceSummary } from '../../lib/workspaces/access';
import { fakeDb, filterValue, type FakeDb, type Query } from '../workspaces/fake-db';
import { usageRow } from '../workspaces/plan-rows';
import { DELIVERY, HELD_WEEKLY, MADE, RECIPIENT, REPORT, WEEKLY } from './rows';

/* The Reports page (step 13 sections 4.3 and 4.5; F6-06, F6-11, F6-14), as the server renders it. */

const access = vi.hoisted(() => ({ requireWorkspace: vi.fn() }));
const server = vi.hoisted(() => ({ createClient: vi.fn() }));
const domain = vi.hoisted(() => ({ domainRecords: vi.fn() }));
const storage = vi.hoisted(() => ({ canReadFiles: vi.fn() }));
vi.mock('../../lib/workspaces/access', () => access);
vi.mock('../../lib/supabase/server', () => server);
vi.mock('../../lib/email/domain', async (original) => ({ ...(await original<object>()), ...domain }));
vi.mock('../../lib/storage', () => storage);
const visited = vi.hoisted(() => ({ host: 'app.example' }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers({ host: visited.host, 'x-forwarded-proto': 'https' })),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not found');
  },
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock('../../app/(app)/actions', () => ({
  generateReportAction: vi.fn(),
  recipientAction: vi.fn(),
  reportAction: vi.fn(),
  reportCommentAction: vi.fn(),
  reportScheduleAction: vi.fn(),
}));

const { default: ReportsPage } =
  await import('../../app/(app)/w/[workspaceId]/projects/[projectId]/reports/page');

const W = '6f1c2a3b-0000-4000-8000-000000000001';
const PROJECT = '6f1c2a3b-0000-4000-8000-0000000000c1';
const BASE = `/w/${W}/projects/${PROJECT}`;
// A token's shape (43 base64url characters), not a real one.
const TOKEN = 'test-client-report-token'.padEnd(43, '0');
// 14:30 in India on the 30th of November: the November report is still to come.
const NOW = new Date('2026-11-30T09:00:00Z');

let db: FakeDb;
/** The project's reports, the newest first, answered whole, by kind or by id as they are asked for. */
function reportsAre(...reports: Partial<MadeReport>[]) {
  const rows = reports.map((report) => ({ ...MADE, ...report }));
  db.on('client_reports', 'select', (query: Query) => {
    const kind = filterValue(query, 'eq', 'kind');
    const id = filterValue(query, 'eq', 'id');
    const states = filterValue(query, 'in', 'state') as string[] | undefined;
    const [from, to] = (filterValue(query, 'range', 'range') as [number, number] | undefined) ?? [0, 999];
    return {
      data: rows
        .filter((row) => !kind || row.kind === kind)
        .filter((row) => !id || row.id === id)
        .filter((row) => !states || states.includes(row.state))
        .slice(from, to + 1),
      error: null,
    };
  });
  db.on('client_links', 'select', {
    data: rows.map((row) => ({
      report_id: row.id,
      token: TOKEN,
      agency_path: 'northlight-digital',
      views: 7,
      last_viewed_at: null,
    })),
    error: null,
  });
}
const rows = (table: string, data: unknown) => db.on(table, 'select', { data, error: null });
const planIs = (plan: string, over = {}) =>
  db.onRpc('plan_usage', { data: [{ ...usageRow(plan, '2026-11-01T00:00:00Z'), ...over }], error: null });
const projectIs = (over = {}) =>
  rows('projects', [
    { id: PROJECT, brand_name: 'Corvana CRM', market: 'IN', language: 'en', status: 'active', ...over },
  ]);

beforeEach(() => {
  vi.clearAllMocks();
  visited.host = 'app.example';
  vi.useFakeTimers({ now: NOW });
  vi.stubEnv('RESEND_API_KEY', 're_test');
  vi.stubEnv('EMAIL_FROM', 'CiteQuotient <invites@mail.example.com>');
  db = fakeDb();
  server.createClient.mockResolvedValue(db.client);
  domain.domainRecords.mockResolvedValue({ SPF: true, DKIM: true, DMARC: true });
  storage.canReadFiles.mockReturnValue(true);
  projectIs();
  rows('brands', [{ id: 'b1', name: 'Corvana CRM', role: 'client', parent_brand_id: null, source: 'setup' }]);
  rows('metric_values', [{ week: '2026-11-23' }, { week: '2026-11-16' }]);
  rows('workspace_branding', {
    display_name: 'Northlight Digital',
    sender_name: 'Northlight reports',
    reply_to: 'hello@northlight.example',
  });
  rows('report_schedules', [{ kind: 'monthly', enabled: true, send_on: 'first_of_month', hold: true }]);
  rows('report_recipients', [RECIPIENT]);
  rows('report_deliveries', [DELIVERY]);
  planIs('starter');
  reportsAre();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function page(
  search: Record<string, string> = {},
  overrides: Partial<WorkspaceSummary> = {},
): Promise<string> {
  const workspace: WorkspaceSummary = {
    id: W,
    name: 'Northlight',
    type: 'agency',
    status: 'active',
    billingCountry: 'IN',
    planId: 'starter',
    deletionScheduledFor: null,
    createdAt: '2026-11-01T00:00:00Z',
    role: 'admin',
    ...overrides,
  };
  access.requireWorkspace.mockResolvedValue({ workspace });
  return renderToStaticMarkup(
    await ReportsPage({
      params: Promise.resolve({ workspaceId: W, projectId: PROJECT }),
      searchParams: Promise.resolve(search),
    }),
  );
}
const text = (html: string) =>
  html
    .replace(/<dialog[\s\S]*?<\/dialog>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, '’')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ');

describe('when reports go out and to whom (F6-06, F6-10)', () => {
  it('shows both schedules, one nobody has set yet as off, on Mondays, held for approval', async () => {
    const html = await page();
    expect(text(html)).toContain(
      'Reports Scheduled reports for Corvana CRM in Northlight Digital’s branding, as a link and a PDF. Our product name appears nowhere in them.',
    );
    const toggles = [
      ...html.matchAll(/<input type="checkbox" class="toggle" aria-label="([^"]+)"( checked="")?/g),
    ];
    expect(toggles.map(([, label, on]) => [label, on !== undefined])).toEqual([
      ['Monthly report on', true],
      ['Weekly summary on', false],
    ]);
    expect(html).toContain('<option value="monday" selected="">Mondays</option>');
    expect(html).toContain('<option value="friday">Fridays</option>');
    expect(html).toContain('<option value="second_working_day">2nd working day of each month</option>');
    // Only the schedule that is on has a next day.
    expect(html.match(/Next: /g)).toHaveLength(1);
    expect(text(html)).toContain('Next: Tue 1 Dec, covering November 2026.');
  });

  it('says where our name can still be read: in our own web address (F6-15, S13-21)', async () => {
    visited.host = 'app.citequotient.com';
    expect(text(await page())).toContain(
      'in Northlight Digital’s branding, as a link and a PDF. Our product name appears only in their web address.',
    );
  });

  it('lists the readers with their clocks, and why one gets nothing any more (F6-14)', async () => {
    rows('report_recipients', [
      RECIPIENT,
      {
        ...RECIPIENT,
        id: 'r2',
        email: 'tom@corvana.example',
        name: null,
        time_zone: 'Europe/London',
        paused: 'bounced',
        paused_note: 'No such user.',
      },
      { ...RECIPIENT, id: 'r3', email: 'anika@corvana.example', name: 'Anika Rao', paused: 'unsubscribed' },
    ]);
    const html = text(await page());
    expect(html).toContain(
      'Meera Kulkarni Head of marketing meera@corvana.example meera@corvana.example IST',
    );
    expect(html).toContain(
      'Bounced Emails to this address came back, so none are sent to it. The mail service said: “No such user.” Try it again : tom@corvana.example',
    );
    // Nobody but the reader can start these again.
    expect(html).toContain('Unsubscribed They stopped these emails. Only they can start them again,');
    expect(html.match(/Try it again/g)).toHaveLength(1);
    const [read] = db.queriesOn('report_recipients', 'select');
    expect(filterValue(read!, 'eq', 'project_id')).toBe(PROJECT);
    expect(filterValue(read!, 'is', 'removed_at')).toBeNull();
  });

  it('says who the emails come from, and what a mailbox finds about the domain', async () => {
    const html = text(await page());
    expect(html).toContain('From Northlight reports <reports@mail.example.com>');
    expect(html).toContain('Reply-to hello@northlight.example Change it under Branding');
    expect(html).toContain('Link app.example/r/northlight-digital/… (unguessable)');
    expect(html).toContain('Domain checks SPF DKIM DMARC Template Fixed sections in Phase 1');
    expect(domain.domainRecords).toHaveBeenCalledWith('reports@mail.example.com');

    domain.domainRecords.mockResolvedValue({ SPF: true, DKIM: false, DMARC: null });
    expect(text(await page())).toContain(
      'Domain checks SPF DKIM not found DMARC not checked The domain is ours, so a missing record is ours to put right.',
    );
  });

  it('says that nobody is emailed while the server cannot send', async () => {
    vi.stubEnv('RESEND_API_KEY', '');
    vi.stubEnv('APP_ENV', 'production');
    const html = text(await page());
    expect(html).toContain(
      'Email is not set up on this server yet. Reports are made and their links work, but nobody is emailed.',
    );
    expect(html).toContain('SPF not checked DKIM not checked DMARC not checked');
    expect(domain.domainRecords).not.toHaveBeenCalled();
  });

  it('is in our name on our own plans, and the Owner answers until a reply-to is set', async () => {
    planIs('brand');
    rows('workspace_branding', null);
    const html = text(await page({}, { type: 'brand', name: 'Corvana' }));
    expect(html).toContain('Reports Scheduled reports for your team.');
    expect(html).toContain('From CiteQuotient <reports@mail.example.com>');
    // A brand has no Branding page to be sent to.
    expect(html).toContain('Reply-to The workspace’s Owner Link app.example/r/corvana/…');
    expect(text(await page())).toContain('They carry our branding on your current plan, and yours on a paid');
  });

  it('sends only the Owner and Admins to Branding', async () => {
    expect(await page({}, { role: 'member' })).not.toContain(`/w/${W}/branding`);
    expect(await page({}, { role: 'owner' })).toContain(`<a href="/w/${W}/branding">`);
  });
});

describe('a report that needs somebody (F6-06)', () => {
  it('waits for approval, with what its summary went through and whom it goes to', async () => {
    reportsAre(HELD_WEEKLY);
    const html = await page();
    expect(text(html)).toContain(
      'Weekly summary · week of 23 Nov is waiting for approval. Generated 30 Nov 2026, 01:31 UTC · held for approval. Its summary was put together from the frozen numbers, not by AI. No AI model was available to write the summary. Once approved it goes to its recipient at once. Preview',
    );
    expect(html).toContain(`href="${BASE}/reports?tab=weekly&amp;report=${WEEKLY}"`);
    expect(html).toContain('<input type="hidden" name="intent" value="approve"/>');
    expect(html).toContain('Approve and send');
  });

  it('is made, or could not be, and then can be asked for again', async () => {
    reportsAre({ state: 'preparing', title: null, send_on: null, pdf_state: 'none' });
    expect(text(await page())).toContain(
      'November 2026 report is being made. Its numbers are frozen as they are now and its summary is written and checked.',
    );
    reportsAre({ state: 'preparing', title: null, pdf_state: 'none' });
    expect(text(await page())).toContain(
      'Its numbers are frozen once the period’s last answers are in, for a day at most,',
    );
    reportsAre({ state: 'failed', failure: 'no_answers', title: null, pdf_state: 'none' });
    const html = await page();
    expect(text(html)).toContain(
      'November 2026 report could not be made. No answers came back in this period',
    );
    expect(html).toContain('<input type="hidden" name="period" value="monthly:2026-11-01"/>');
    expect(html).toContain('<input type="hidden" name="intent" value="discard"/>');
  });

  it('is not mentioned when a later one of its kind took its place, or once it is out', async () => {
    reportsAre({}, { ...HELD_WEEKLY, state: 'released' }, { id: 'x', state: 'failed', title: null });
    expect(await page()).not.toContain('class="banner');
  });

  it('takes three banners at most, and points to the rest', async () => {
    reportsAre(...['a', 'b', 'c', 'd', 'e'].map((id) => ({ ...HELD_WEEKLY, id })));
    const html = await page();
    expect(html.match(/is waiting for approval/g)).toHaveLength(3);
    expect(html).toContain(`<a href="${BASE}/reports?tab=sent">2 more under Sent reports</a>`);
  });
});

describe('every report that was made (F6-11)', () => {
  it('has its period, state, opens and link views, and what can be done with it', async () => {
    reportsAre({}, HELD_WEEKLY);
    const html = await page({ tab: 'sent' });
    const [, monthly, weekly] = html.split('<tr>').slice(1);
    expect(text(monthly!)).toContain(
      'November 2026 report Sent 1 Dec 2026, 03:30 UTC · PDF 312 KB 1 email Meera Kulkarni (meera@corvana.example) Sent 1 Dec 2026, 03:30 UTC · opened 3 times 1 Nov to 30 Nov 2026 Sent 3 7 Open',
    );
    expect(monthly).toContain(`href="/api/workspaces/${W}/projects/${PROJECT}/reports/${REPORT}/pdf"`);
    expect(monthly).toContain(`href="${BASE}/reports?tab=monthly&amp;report=${REPORT}"`);
    expect(monthly).toContain(
      'It goes at once to everybody on the list as it is now: meera@corvana.example.',
    );
    // A draft has no opens, no views and nothing to send again.
    expect(text(weekly!)).toContain('Awaiting approval – Nobody was emailed yet – It is not out yet Open');
    expect(weekly).not.toContain('Resend');
  });

  it('says that the PDF is being made, or could not be, and never links to one that is not there', async () => {
    reportsAre({ pdf_state: 'pending', pdf_bytes: null });
    expect(text(await page({ tab: 'sent' }))).toContain('· its PDF is being made');
    reportsAre({ pdf_state: 'failed', pdf_bytes: null });
    const failed = await page({ tab: 'sent' });
    expect(text(failed)).toContain('· its PDF could not be made');
    expect(failed).toContain('<input type="hidden" name="intent" value="print"/>');
    expect(failed).not.toContain('/pdf"');
    reportsAre({});
    storage.canReadFiles.mockReturnValue(false);
    expect(await page({ tab: 'sent' })).not.toContain('/pdf"');
  });

  it('is paged, twenty at a time, without the discarded', async () => {
    reportsAre(...Array.from({ length: 21 }, (_, at) => ({ id: `r${at}` })));
    const html = await page({ tab: 'sent' });
    expect(html.match(/November 2026 report<\/b>/g)).toHaveLength(20);
    expect(html).toContain(`href="${BASE}/reports?tab=sent&amp;page=2">Older reports</a>`);
    const second = await page({ tab: 'sent', page: '2' });
    expect(second.match(/November 2026 report<\/b>/g)).toHaveLength(1);
    expect(second).toContain(`href="${BASE}/reports?tab=sent">Newer reports</a>`);
    expect(second).not.toContain('Older reports');
    for (const read of db.queriesOn('client_reports', 'select'))
      expect(filterValue(read, 'neq', 'state')).toBe('discarded');
  });

  it('says what will be listed before there is one', async () => {
    expect(text(await page({ tab: 'sent' }))).toContain('No reports yet Every report is listed here');
    expect(text(await page({ tab: 'sent', page: '2' }))).toContain(
      'No older reports Back to the latest ones',
    );
  });
});

describe('a report as its client sees it (DR-01, F6-07)', () => {
  it('is the latest of its kind, from the same components as its link, its answers opening in the app', async () => {
    reportsAre({ comments: { mention_rate: 'Two checks ran late.' } });
    const html = await page({ tab: 'monthly' });
    expect(html.match(/data-sheet=""/g)).toHaveLength(4);
    expect(text(html)).toContain('The web link and the PDF come from this same page. Pages are A4.');
    expect(text(html)).toContain('sent 1 December 2026');
    expect(text(html)).toContain('Northlight Digital: Two checks ran late.');
    expect(html).toContain(`href="${BASE}/answers/`);
    // The PDF service prints the shared page alone.
    expect(html).toContain(`href="/api/workspaces/${W}/projects/${PROJECT}/reports/${REPORT}/pdf"`);
    expect(html).toContain('Copy link');
    expect(html).not.toContain('Discard');
    const [, read] = db.queriesOn('client_reports', 'select');
    expect(filterValue(read!, 'eq', 'project_id')).toBe(PROJECT);
    expect(filterValue(read!, 'in', 'state')).toEqual(['held', 'released']);
  });

  it('is a draft with no link and no PDF until somebody approves it', async () => {
    reportsAre({ state: 'held', released_at: null, pdf_state: 'none', pdf_bytes: null });
    const html = await page({ tab: 'monthly' });
    expect(text(html)).toContain('Awaiting approval');
    expect(text(html)).toContain('Its PDF is made once it is approved.');
    expect(html).not.toContain('Copy link');
    expect(html).toContain('Nobody gets this draft, and it leaves the list.');
    expect(text(html)).not.toContain('sent 1 December 2026');
  });

  it('is one screen for the week, link only, on the day its schedule names', async () => {
    reportsAre(HELD_WEEKLY);
    rows('report_schedules', [{ kind: 'weekly', enabled: true, send_on: 'friday', hold: false }]);
    const html = await page({ tab: 'weekly' });
    expect(html.match(/data-sheet=""/g)).toHaveLength(1);
    expect(text(html)).toContain('One screen, sent Fridays. Link only.');
    expect(text(html)).not.toContain('PDF is made');
  });

  it('is the one the address names, or said to be gone', async () => {
    reportsAre({ id: 'newer' }, {});
    const html = await page({ tab: 'monthly', report: REPORT });
    expect(text(html)).toContain('Show the latest');
    expect(html.match(/data-sheet=""/g)).toHaveLength(4);
    const gone = text(await page({ tab: 'monthly', report: WEEKLY }));
    expect(gone).toContain('This report is not here It was discarded, or is being made again.');
    reportsAre();
    expect(text(await page({ tab: 'weekly' }))).toContain('No weekly summary yet Turn its schedule on,');
  });
});

describe('a project that gets no reports', () => {
  const generate = (html: string) => /<button[^>]*>(?:(?!<\/button>).)*Generate now/.exec(html)?.[0] ?? '';

  it('says so, and keeps what was made', async () => {
    reportsAre({});
    expect(generate(await page())).not.toContain('disabled');

    planIs('free');
    let html = await page({ tab: 'sent' });
    expect(text(html)).toContain(
      'Client reports come with a paid plan or a trial. Reports already made stay here.',
    );
    expect(generate(html)).toContain('disabled=""');
    expect(text(html)).toContain('November 2026 report');
    // Turned off only: nothing would go out.
    html = await page();
    expect(text(html)).toContain('No report goes out for now.');
    expect(text(html)).not.toContain('Next: ');
    expect(html).toMatch(/aria-label="Weekly summary on" disabled=""/);
    expect(html).not.toMatch(/aria-label="Monthly report on"[^>]*disabled/);

    planIs('trial', { ended: true });
    expect(generate(await page())).toContain('disabled=""');

    planIs('starter');
    projectIs({ status: 'paused' });
    html = await page();
    expect(text(html)).toContain('This project is paused, so it gets no new reports.');
    expect(generate(html)).toContain('disabled=""');
  });

  it('says what a workspace’s deletion does to its links', async () => {
    const html = await page({}, { status: 'deletion_scheduled' });
    expect(text(html)).toContain(
      'This workspace is scheduled for deletion, so no new reports are made, and the links of sent ones show your contact details instead.',
    );
    expect(generate(html)).toContain('disabled=""');
  });

  it('has nothing to generate before the first numbers', async () => {
    rows('metric_values', []);
    expect(await page()).toContain('There is nothing to report on yet.');
  });
});
