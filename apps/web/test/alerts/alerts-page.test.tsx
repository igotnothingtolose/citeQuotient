import { ENGINES } from '@cq/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceSummary } from '../../lib/workspaces/access';
import type { ProjectSummary } from '../../lib/workspaces/projects';
import { fakeDb, filterValue, type FakeDb, type Query } from '../workspaces/fake-db';
import {
  CORVANA,
  DROP,
  GEMINI_CHANGED,
  HALVORA,
  LEDGERLY,
  OLD_PRICE,
  PRIYA,
  SANA,
  SENT,
  TO_SLACK,
  W,
} from './rows';

/* The Alerts page (step 14 sections 4.4 to 4.7; F7-05 to F7-11), as the server renders it. */

const access = vi.hoisted(() => ({ requireWorkspace: vi.fn() }));
const server = vi.hoisted(() => ({ createClient: vi.fn() }));
const projects = vi.hoisted(() => ({ listProjects: vi.fn() }));
vi.mock('../../lib/workspaces/access', () => access);
vi.mock('../../lib/supabase/server', () => server);
vi.mock('../../lib/workspaces/projects', () => projects);
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('../../app/(app)/actions', () => ({
  addRivalAction: vi.fn(),
  alertSettingsAction: vi.fn(),
  connectSlackAction: vi.fn(),
  disconnectSlackAction: vi.fn(),
  fileNameCheckAction: vi.fn(),
  fileSiteCheckAction: vi.fn(),
  mergeNameAction: vi.fn(),
  readSetupAction: vi.fn(),
}));

const { default: AlertsPage } = await import('../../app/(app)/w/[workspaceId]/alerts/page');

const NOW = new Date('2026-12-05T10:00:00Z');
const project = (id: string, name: string, over: Partial<ProjectSummary> = {}): ProjectSummary => ({
  id,
  name,
  market: 'IN',
  language: 'en',
  status: 'active',
  domain: null,
  activePrompts: 25,
  nonBrandedPrompts: 25,
  ...over,
});
const settings = (id: string, over: object = {}) => ({
  project_id: id,
  sov_drop: true,
  new_rival: true,
  wrong_fact: true,
  quiet_from: 21,
  slack_channel_id: null,
  slack_channel_name: null,
  slack_failure: null,
  slack_failed_at: null,
  muted_until: null,
  ...over,
});
const member = (id: string, name: string, email: string, status = 'active') => ({
  user_id: id,
  full_name: name,
  email,
  role: 'member',
  status,
});

let db: FakeDb;
const rows = (table: string, data: unknown) => db.on(table, 'select', { data, error: null });
/** The inbox's alerts, a page of them as it is asked for; a rule's last one, when a rule is asked for. */
function alertsAre(...alerts: readonly object[]) {
  db.on('alerts', 'select', (query: Query) => {
    const rule = filterValue(query, 'eq', 'rule');
    const [from, to] = (filterValue(query, 'range', 'range') as [number, number] | undefined) ?? [0, 0];
    const own = alerts.filter((alert) => rule === undefined || (alert as { rule: string }).rule === rule);
    return { data: own.slice(from, to + 1), error: null };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: NOW });
  db = fakeDb();
  server.createClient.mockResolvedValue(db.client);
  projects.listProjects.mockResolvedValue([
    project(CORVANA, 'Corvana CRM'),
    project(HALVORA, 'Halvora Skincare'),
  ]);
  db.onRpc('client_alerts_on', { data: true, error: null });
  db.onRpc('workspace_people', {
    data: [
      { user_id: PRIYA, name: 'Priya Nair' },
      { user_id: SANA, name: 'Sana Qureshi' },
    ],
    error: null,
  });
  db.onRpc('list_workspace_members', {
    data: [
      member(PRIYA, 'Priya Nair', 'priya@northlight.example'),
      member(SANA, 'Sana Qureshi', 'sana@northlight.example'),
      member('left', 'Arjun Mehta', 'arjun@northlight.example', 'suspended'),
    ],
    error: null,
  });
  rows('alert_settings', [settings(CORVANA), settings(HALVORA)]);
  rows('alert_recipients', [
    { project_id: CORVANA, user_id: PRIYA },
    { project_id: CORVANA, user_id: SANA },
  ]);
  rows('members', [{ time_zone: null }]);
  rows('brands', [
    { id: 'b1', name: 'Corvana', role: 'client', parent_brand_id: null, source: 'user' },
    { id: 'b2', name: 'PipeLoop', role: 'rival', parent_brand_id: null, source: 'user' },
  ]);
  rows('project_domains', [{ domain: 'corvana.com', final_domain: null, is_primary: true }]);
  alertsAre();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const agency: WorkspaceSummary = {
  id: W,
  name: 'Northlight Digital',
  type: 'agency',
  status: 'active',
  billingCountry: 'IN',
  planId: 'starter',
  deletionScheduledFor: null,
  createdAt: '2026-11-01T00:00:00Z',
  role: 'admin',
};
async function page(search: Record<string, string> = {}, over: Partial<WorkspaceSummary> = {}) {
  const workspace = { ...agency, ...over };
  access.requireWorkspace.mockResolvedValue({
    user: { id: PRIYA, email: 'priya@northlight.example', name: 'Priya Nair' },
    workspace,
    workspaces: [workspace],
  });
  return renderToStaticMarkup(
    await AlertsPage({
      params: Promise.resolve({ workspaceId: W }),
      searchParams: Promise.resolve(search),
    }),
  );
}
const text = (html: string) =>
  html
    .replace(/<dialog[\s\S]*?<\/dialog>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, '’')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ');

describe('the inbox (F7-05, F7-11)', () => {
  it('lists what the rules found, whom each was told, and what to do about it', async () => {
    alertsAre(DROP, LEDGERLY, OLD_PRICE, GEMINI_CHANGED);
    rows('alert_notices', [SENT, { ...SENT, user_id: SANA }, TO_SLACK]);
    const html = await page();
    const words = text(html);
    expect(words).toContain(
      'Alerts Email and Slack when something real changes: a share-of-voice drop beyond normal swing, a new rival, or an engine stating a wrong fact. One message per project per check.',
    );
    expect(words).toContain('Share-of-voice drop · Corvana CRM · 3 Dec 2026, 08:40 UTC');
    expect(words).toContain('Slack #client-corvana and email to 2 people');
    expect(words).toContain('Add it as a rival?');
    expect(words).toContain('Add as rival It’s a sub-brand: make it an alias See an answer Other choices');
    expect(words).toContain('Update facts sheet See the answers');
    expect(words).toContain('Engine changed · All projects');
    expect(html.match(/<span class="pill p-down"[^>]*>Open<\/span>/g)).toHaveLength(3);
    expect(html.match(/<span class="pill p-flat"[^>]*>Closed<\/span>/g)).toHaveLength(1);
    expect(html.match(/Mute project for 7 days/g)).toHaveLength(3);
    // One click merges the name into the client (section 4.7).
    expect(html).toContain('<input type="hidden" name="brandId" value="b1"/>');
    expect(html).toContain('<input type="hidden" name="name" value="Ledgerly"/>');
    expect(html).toContain('<input type="hidden" name="as" value="alias"/>');
    expect(words).not.toContain('not on yet');
  });

  it('asks for the alerts of the projects it lists, and for the workspace’s own notes', async () => {
    await page({ page: '2' });
    const [inbox] = db.queriesOn('alerts');
    expect(filterValue(inbox!, 'eq', 'workspace_id')).toBe(W);
    expect(filterValue(inbox!, 'or', 'or')).toBe(`project_id.is.null,project_id.in.(${CORVANA},${HALVORA})`);
    expect(filterValue(inbox!, 'range', 'range')).toEqual([30, 60]);
  });

  it('offers a name to the rival it is a part of, and a full project no other rival', async () => {
    alertsAre({
      ...LEDGERLY,
      facts: { ...LEDGERLY.facts, name: 'PipeLoop Mail', part_of: { brand_id: 'b2', name: 'PipeLoop' } },
    });
    rows(
      'brands',
      ['PipeLoop', 'Briskly', 'Sundrift', 'Vellmora', 'Torvane'].map((name, index) => ({
        id: `b${index + 2}`,
        name,
        role: 'rival',
        parent_brand_id: null,
        source: 'user',
      })),
    );
    const html = await page();
    expect(text(html)).toContain('It’s part of PipeLoop: make it an alias');
    expect(html).toContain('<input type="hidden" name="brandId" value="b2"/>');
    expect(html).toContain('<button type="button" class="btn sm pri" disabled="">Add as rival</button>');
    expect(text(html)).toContain(
      'Projects track up to 5 rivals. Remove one on Project setup to add another.',
    );
  });

  it('leaves muting to the Owner and the Admins, and says until when a project is muted', async () => {
    alertsAre(DROP);
    expect(text(await page({}, { role: 'member' }))).not.toContain('Mute project');
    rows('alert_settings', [settings(CORVANA, { muted_until: '2026-12-10T09:00:00Z' }), settings(HALVORA)]);
    const muted = text(await page());
    expect(muted).toContain('Project muted until 10 Dec 2026');
    expect(muted).toContain('In the inbox only: the project is muted');
    expect(muted).not.toContain('Mute project for');
    // A mute that has run out is none.
    rows('alert_settings', [settings(CORVANA, { muted_until: '2026-12-05T09:00:00Z' }), settings(HALVORA)]);
    expect(text(await page())).toContain('Mute project for 7 days');
  });

  it('turns its pages, 30 alerts to one', async () => {
    alertsAre(...Array.from({ length: 31 }, (_, index) => ({ ...DROP, id: `a${index}` })));
    const first = await page();
    expect(first.match(/<article/g)).toHaveLength(30);
    expect(first).toContain(`href="/w/${W}/alerts?page=2"`);
    const second = await page({ page: '2' });
    expect(second.match(/<article/g)).toHaveLength(1);
    expect(second).toContain(`href="/w/${W}/alerts"`);
    expect(text(second)).toContain('Newer alerts');
    expect(text(await page({ page: '3' }))).toContain('No older alerts Back to the latest ones');
  });

  it('is empty in words, also while alerts are off for everybody (S14-20)', async () => {
    expect(text(await page())).toContain('No alerts No rule has found a real change so far.');
    db.onRpc('client_alerts_on', { data: false, error: null });
    const off = text(await page());
    expect(off).toContain('Alerts are not on yet. The rules already look at every check');
    expect(off).toContain('What the rules find is listed here once alerts are on.');
  });
});

describe('rules and channels (F7-07, F7-08)', () => {
  const learning = (checks_left: number) => ({
    cadence: 'weekly',
    checked_on: '2026-12-03',
    outcome: {
      live: true,
      muted: false,
      series: [null, ...ENGINES].map((engine) => ({
        engine,
        outcome: 'learning',
        checks_left,
        swing_unknown: true,
      })),
      found: [],
    },
  });
  /** The table of rules, a line each: name, state, last alert. */
  const table = (html: string) => {
    const [, body] = /<table class="tbl alert-rules">[\s\S]*?<tbody>([\s\S]*?)<\/tbody>/.exec(html)!;
    return body!.split('</tr>').slice(0, -1);
  };

  it('shows each rule with its state, its channels and the last alert sent', async () => {
    db.on('alert_checks', 'select', (query: Query) => ({
      data: filterValue(query, 'eq', 'cadence') === 'weekly' ? [learning(3)] : [],
      error: null,
    }));
    alertsAre({ ...LEDGERLY, told_facts: LEDGERLY.facts });
    const html = await page({ tab: 'rules' });
    const [drop, rival, fact] = table(html);
    expect(text(drop!)).toContain('Learning');
    expect(text(drop!)).toContain(
      'Available after 3 more checks and once each engine’s normal swing is measured.',
    );
    expect(text(drop!)).toMatch(/None $/);
    // A learning rule keeps its switch: off, it says nothing once it has learnt either.
    expect(drop).toMatch(
      /<input type="checkbox" class="toggle" aria-label="Share-of-voice drop" checked=""\/>/,
    );
    expect(text(rival!)).toContain('3 Dec · Ledgerly');
    expect(text(rival!)).not.toContain('Learning');
    expect(text(fact!)).toMatch(/None $/);
    expect(text(html)).toContain('What any rule finds goes by email to 2 people.');
    expect(text(html)).toContain('New-rival and wrong-fact alerts work from day one');
  });

  it('shows the project of the address, and the first one without', async () => {
    const html = await page({ tab: 'rules', project: HALVORA });
    expect(html).toContain(
      `<option value="/w/${W}/alerts?tab=rules&amp;project=${HALVORA}" selected="">Halvora Skincare</option>`,
    );
    // Nobody is on its list.
    expect(text(html)).toContain('Nobody is told about Halvora Skincare’s alerts. They wait in the inbox.');
    expect(text(html)).toContain('What any rule finds stays in the inbox.');
    for (const project of ['', W])
      expect(await page({ tab: 'rules', project })).toContain(
        `<option value="/w/${W}/alerts?tab=rules&amp;project=${CORVANA}" selected="">Corvana CRM</option>`,
      );
  });

  it('lets the Owner and the Admins set everything', async () => {
    rows('alert_settings', [settings(CORVANA, { sov_drop: false, quiet_from: null })]);
    const html = await page({ tab: 'rules' });
    expect(html).toMatch(/aria-label="Share-of-voice drop"\/>/);
    expect(text(html)).not.toContain('Learning');
    expect(html).toContain('<option value="" selected="">Off</option>');
    expect(text(html)).toContain('Priya Nair priya@northlight.example');
    expect(text(html)).toContain('Sana Qureshi sana@northlight.example');
    expect(text(html)).not.toContain('Arjun Mehta');
    expect(html).not.toContain('disabled=""');
    expect(text(html)).toContain('Mute for 7 days');
  });

  it('leaves a Member their own place on the list and their own clock (S14-15)', async () => {
    rows('members', [{ time_zone: 'Europe/London' }]);
    const html = await page({ tab: 'rules' }, { role: 'member' });
    expect(db.rpcCalls.map(({ name }) => name)).not.toContain('list_workspace_members');
    expect(html.match(/class="toggle"[^>]*disabled=""/g)).toHaveLength(3);
    expect(html).toMatch(/<select aria-label="Quiet hours"[^>]*disabled=""/);
    expect(text(html)).toContain('Priya Nair priya@northlight.example');
    expect(text(html)).toContain(
      'Also on the list: Sana Qureshi. The Owner and the Admins choose who else gets them.',
    );
    expect(text(html)).not.toContain('sana@northlight.example');
    expect(text(html)).not.toContain('Mute for 7 days');
    expect(html).toContain('<option value="Europe/London" selected="">London</option>');
  });

  it('goes by the workspace’s clock until somebody sets their own (S14-19)', async () => {
    const html = await page({ tab: 'rules' });
    expect(html).toContain('<option value="Asia/Kolkata" selected="">Kolkata</option>');
    expect(text(html)).toContain('People who have not set theirs go by IST.');
    expect(text(html)).toContain('Several clients’ alerts from one check go out as one digest.');
  });

  it('says that a project is muted or paused', async () => {
    rows('alert_settings', [settings(CORVANA, { muted_until: '2026-12-10T09:00:00Z' })]);
    projects.listProjects.mockResolvedValue([project(CORVANA, 'Corvana CRM', { status: 'paused' })]);
    const words = text(await page({ tab: 'rules' }));
    expect(words).toContain('Corvana CRM is muted until 10 Dec 2026, 09:00 UTC');
    expect(words).toContain('Unmute');
    expect(words).not.toContain('Mute for 7 days');
    expect(words).toContain('Corvana CRM is paused. No check runs');
  });

  it('has nothing to set without a project', async () => {
    projects.listProjects.mockResolvedValue([]);
    expect(text(await page({ tab: 'rules' }))).toContain('No projects yet');
  });
});

describe('Slack on the rules tab (section 4.4; F7-06, SP-30)', () => {
  const CONNECTED = {
    team_name: 'Northlight',
    connected_by: PRIYA,
    connected_at: '2026-09-21T09:30:00Z',
    lost_at: null,
    lost_reason: null,
  };
  const LOST = { ...CONNECTED, lost_at: '2026-12-02T07:00:00Z', lost_reason: 'app_uninstalled' };
  const TO_CHANNEL = { slack_channel_id: 'C0CORV', slack_channel_name: 'client-corvana' };
  const setUp = () => {
    vi.stubEnv('SLACK_CLIENT_ID', '1234.5678');
    vi.stubEnv('SLACK_CLIENT_SECRET', 'client-secret');
    vi.stubEnv('TOKEN_ENCRYPTION_KEY', Buffer.alloc(32, 7).toString('base64'));
  };
  const tab = (search: Record<string, string> = {}, over: Partial<WorkspaceSummary> = {}) =>
    page({ tab: 'rules', ...search }, over);
  /** The channel's select: its options, and whether it can be changed. */
  const channels = (html: string) => {
    const [, attributes, options] = /<select aria-label="Slack channel"([^>]*)>([\s\S]*?)<\/select>/.exec(
      html,
    )!;
    return { open: !attributes!.includes('disabled'), options: options! };
  };

  it('offers to connect it to the Owner and the Admins, once our app is set up', async () => {
    const before = await tab();
    expect(text(before)).toContain('Slack Not connected');
    expect(text(before)).toContain('Slack is not set up here yet, so alerts go by email.');
    expect(text(before)).not.toContain('Connect Slack');
    setUp();
    const html = await tab();
    expect(text(html)).toContain(
      'The app asks only to post and to list your channels: it cannot read messages.',
    );
    expect(html).toMatch(/<button type="submit" class="btn pri">Connect Slack<\/button>/);
    expect(html).not.toContain('aria-label="Slack channel"');
    const member = text(await tab({}, { role: 'member' }));
    expect(member).toContain('The Owner and the Admins connect it.');
    expect(member).not.toContain('Connect Slack');
  });

  it('shows the connection, the channels in use and the project’s own', async () => {
    setUp();
    rows('slack_connections', [CONNECTED]);
    rows('alert_settings', [settings(CORVANA, TO_CHANNEL), settings(HALVORA)]);
    const html = await tab();
    const words = text(html);
    expect(words).toContain('Connected to the Northlight Slack workspace through our Slack app');
    expect(words).toContain('Channels in use #client-corvana');
    expect(words).toContain('Connected 21 Sept 2026 by Priya Nair');
    expect(words).toContain('Token Stored encrypted; revocable from Slack too');
    expect(words).toContain('What any rule finds goes to Slack #client-corvana and by email to 2 people.');
    expect(words).toContain(
      'Through our Slack app, connected to Northlight Slack. If access is revoked, alerts fall back to email.',
    );
    expect(words).toContain('Slack and people who have not set theirs go by IST.');
    expect(channels(html)).toEqual({
      open: true,
      options:
        '<option value="">Off (email only)</option><option value="C0CORV" selected="">#client-corvana</option>',
    });
    // The browser asks for the rest of the list, so the page does not wait for Slack.
    expect(db.rpcCalls.map(({ name }) => name)).not.toContain('slack_token_box');
    // The project without one says so.
    const other = await tab({ project: HALVORA });
    expect(channels(other).options).toContain('<option value="" selected="">Off (email only)</option>');
    expect(text(other)).toContain('Nobody is told about Halvora Skincare’s alerts.');
  });

  it('lets a Member see the channel, not change it or the connection', async () => {
    setUp();
    rows('slack_connections', [{ ...CONNECTED, connected_by: 'somebody-who-left' }]);
    rows('alert_settings', [settings(CORVANA, TO_CHANNEL)]);
    const html = await tab({}, { role: 'member' });
    expect(channels(html).open).toBe(false);
    expect(text(html)).not.toContain('Look again');
    expect(html).not.toContain('Disconnect');
    expect(text(html)).toContain('Connected 21 Sept 2026 Token');
    expect(text(html)).toContain(
      'If access is revoked, alerts fall back to email and the Owner and the Admins are told.',
    );
  });

  it('needs nobody on the list while a channel is told', async () => {
    rows('slack_connections', [CONNECTED]);
    rows('alert_settings', [settings(CORVANA), settings(HALVORA, TO_CHANNEL)]);
    const html = await tab({ project: HALVORA });
    expect(text(html)).toContain('What any rule finds goes to Slack #client-corvana.');
    expect(text(html)).not.toContain('Nobody is told');
    // Disconnecting would leave that project with its inbox alone.
    expect(html).toContain('Nobody is on the list of Halvora Skincare: alerts there will wait in the inbox.');
  });

  it('says that Slack took our access back, and what happens meanwhile', async () => {
    setUp();
    rows('slack_connections', [LOST]);
    rows('alert_settings', [settings(CORVANA, TO_CHANNEL), settings(HALVORA, TO_CHANNEL)]);
    const html = await tab();
    const words = text(html);
    expect(words).toContain(
      'Slack takes no alerts: our app was removed from your Slack. They come by email until Slack is connected again.',
    );
    expect(words).toContain('No longer connected to the Northlight Slack workspace');
    expect(words).toContain('Lost 2 Dec 2026: our app was removed from your Slack');
    expect(words).toContain(
      'What any rule finds goes by email to 2 people until Slack takes it in #client-corvana again.',
    );
    expect(html.match(/Connect Slack again/g)).toHaveLength(2);
    expect(channels(html)).toMatchObject({ open: true });
    expect(words).not.toContain('Asking your Slack');
    // With nobody on the list, the Owner and the Admins are emailed.
    expect(text(await tab({ project: HALVORA }))).toContain(
      'What any rule finds goes by email to the Owner and the Admins until Slack takes it in #client-corvana again.',
    );
    const member = text(await tab({}, { role: 'member' }));
    expect(member).toContain('Slack takes no alerts');
    expect(member).not.toContain('Connect Slack again');
  });

  it('says why one channel takes no alerts, and tries it again', async () => {
    rows('slack_connections', [CONNECTED]);
    rows('alert_settings', [settings(CORVANA, { ...TO_CHANNEL, slack_failure: 'is_archived' })]);
    const html = await tab();
    expect(text(html)).toContain(
      'Slack took no alert in #client-corvana: the channel is archived. Corvana CRM’s alerts come by email until another channel is chosen.',
    );
    expect(text(html)).toContain('Try #client-corvana again');
    expect(html).toContain('<input type="hidden" name="intent" value="channel"/>');
    expect(html).toContain('<input type="hidden" name="channel" value="C0CORV"/>');
    expect(text(await tab({}, { role: 'member' }))).not.toContain('Try #client-corvana again');
  });

  it('says how connecting went, while that is still so', async () => {
    const connected = 'Slack is connected. Choose the channel of each project.';
    expect(text(await tab({ slack: 'declined' }))).toContain(
      'Slack was not connected: our app was not approved',
    );
    expect(text(await tab({ slack: 'disconnected' }))).toContain(
      'Slack is disconnected. Alerts now go by email.',
    );
    expect(text(await tab({ slack: 'connected' }))).not.toContain(connected);
    expect(text(await tab({ slack: '<b>hello</b>' }))).not.toContain('hello');
    rows('slack_connections', [CONNECTED]);
    expect(text(await tab({ slack: 'connected' }))).toContain(connected);
    expect(text(await tab({ slack: 'left' }))).not.toContain('Slack is disconnected here');
  });
});

describe('the message preview (F7-06)', () => {
  it('shows the sample until the workspace has an alert of its own', async () => {
    const words = text(await page({ tab: 'preview' }));
    expect(words).toContain('An example with made-up numbers: no rule has found anything here yet.');
    expect(words).toContain(
      'Corvana CRM · Google AI Mode Share of voice fell from 18% to 9% this week. Normal weekly swing is about 4 points. PipeLoop gained 6 prompts. See the answers · Competitors',
    );
    expect(words).toContain('From: CiteQuotient alerts · To: everybody on the project’s list');
    expect(words).toContain('Corvana CRM: share of voice fell on Google AI Mode');
    expect(words).toContain(
      'A share-of-voice drop is judged against the previous 4 checks, with a clustered test and the normal swing from repeat runs.',
    );
  });

  it('shows the latest one, to the people it goes to', async () => {
    alertsAre(LEDGERLY);
    const words = text(await page({ tab: 'preview' }));
    expect(words).toContain('Your latest alert, as each channel shows it.');
    expect(words).toContain('From: CiteQuotient alerts · To: Priya Nair, Sana Qureshi');
    expect(words).toContain('Add it as a rival?');
    expect(words).not.toContain('made-up');
    expect(words).not.toContain('clustered test');
  });
});
