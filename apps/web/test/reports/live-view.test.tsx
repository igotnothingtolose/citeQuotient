import { VIEW_SECTIONS, liveViewPath, type ViewSection } from '@cq/core';
import { PRODUCT } from '@cq/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { liveView } from '../../lib/reports/live-view';
import type { SharedView, ViewUnlocked } from '../../lib/supabase/database';
import { addWeeks } from '../../lib/tracking/filters';
import { LAST_WEEK, WEEK, corvanaTiles } from '../tracking/rows';
import { fakeDb, type FakeDb } from '../workspaces/fake-db';
import { AGENCY, PATH, QUESTIONS, openView, rows, stored } from './shared-view';

/*
 * The live client view (step 13 section 4.7; F6-12, F6-15), as the server renders it from `shared_view`,
 * and its passcode. The database's side (what it gives, the pass, when a link stops) is in packages/db.
 */

const server = vi.hoisted(() => ({ createClient: vi.fn() }));
const jar = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));
vi.mock('../../lib/supabase/server', () => server);
vi.mock('next/headers', () => ({ cookies: () => Promise.resolve(jar) }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not-found');
  },
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));

const route = await import('../../app/(shared)/live/[agency]/[token]/page');
const { unlockView } = await import('../../app/(shared)/live/[agency]/[token]/actions');
const { POST } = await import('../../app/(shared)/live/[agency]/[token]/view/route');

// A token's shape (43 base64url characters), not a real one.
const TOKEN = 'test-live-view-token'.padEnd(43, '0');

const params = (token = TOKEN, agency = PATH) => ({
  params: Promise.resolve({ agency, token }),
  searchParams: Promise.resolve({}),
});
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, '’')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

let db: FakeDb;
const answers = (shared: SharedView | null) => db.onRpc('shared_view', { data: shared, error: null });
const render = async (token?: string, agency?: string) =>
  renderToStaticMarkup(await route.default(params(token, agency)));

beforeEach(() => {
  vi.clearAllMocks();
  db = fakeDb();
  server.createClient.mockResolvedValue(db.client);
  answers(openView());
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the live view a client opens (F6-12)', () => {
  it('shows this week in the agency’s branding, with no sign-in, no way in and nothing of ours', async () => {
    const html = await render();
    expect(db.rpcCalls).toEqual([{ name: 'shared_view', args: { p_token: TOKEN, p_pass: null } }]);
    const page = text(html);
    expect(page).toContain(
      'Northlight Digital Corvana CRM · AI visibility · updated after every check Book a call ' +
        'Corvana CRM 30 Nov to 6 Dec 2026 · last check 3 Dec 2026 · India',
    );
    expect(html).toContain('<main class="wrap branded live" style="--p-acc:#3a49b8">');
    expect(page).toContain('Questions? Contact Northlight Digital at hello@northlight.example .');
    expect(html.toLowerCase()).not.toContain(PRODUCT.name.toLowerCase());
    expect(html).not.toMatch(/\/w\/|\/sign-in|\/e\/|<script|<iframe|<form/);
    // Only the agency's own two addresses lead anywhere.
    expect([...html.matchAll(/href="([^"]+)"/g)].map(([, href]) => href)).toEqual([
      'https://northlight.example/call',
      'mailto:hello@northlight.example',
    ]);
  });

  it('gives every number its range, what it rests on and its change in words (DR-02)', async () => {
    const page = text(await render());
    expect(page).toContain(
      'Mention rate 38.1% Runs: 35.7% to 39.8% 294 valid answers of 300 +7.3 points on last week Within normal swing',
    );
    expect(page).toContain(
      'Average position 3.1 Runs: 2.9 to 3.4 112 answers naming Corvana 0.3 places higher on last week Within normal swing',
    );
    expect(page).toContain(
      'Citation rate 25.6% Runs: 23.0% to 27.6% 262 answers that show sources +12.7 points on last week Real change',
    );
    expect(page).toContain('“Within normal swing” means the move is the size AI answers vary by');
    // Which models answered (SP-36).
    expect(page).toContain(
      'Models as the engines name them: ChatGPT gpt-6; Gemini gemini-3-pro. AI Overviews and AI Mode do not say which model answers.',
    );
  });

  it('says what a change without a verdict means, and nothing of one where last week has no number', async () => {
    const unmeasured = rows().map((each) =>
      each.result.verdict ? { ...each, result: { ...each.result, verdict: 'baseline' as const } } : each,
    );
    answers(openView({ sections: ['tiles'], rows: unmeasured.map(stored) }));
    expect(text(await render())).toContain('+7.3 points on last week Baseline Share of voice 14.2%');
    expect(text(await render())).toContain('“Baseline” means no verdict yet');

    const first = corvanaTiles().filter((each) => each.week === WEEK);
    answers(openView({ sections: ['tiles'], rows: first.map(stored) }));
    const page = text(await render());
    expect(page.match(/Nothing last week to compare with/g)).toHaveLength(4);
    expect(page).not.toContain('Baseline');
  });

  it('draws the weeks since the first number, says where the line breaks and why, and dates its events', async () => {
    const page = text(await render());
    expect(page).toContain(
      'Line: the week’s value over 3 runs. Band: lowest to highest run. Letters mark events.',
    );
    const { trend } = liveView(openView());
    expect(trend?.points.map((point) => point.week)).toEqual(
      Array.from({ length: 12 }, (_, index) => addWeeks(WEEK, index - 11)),
    );
    expect(page).toContain('The line breaks where a week has no number: 12 Oct (not checked).');
    expect(page).toContain('A 16 Nov Gemini’s model label changed from gemini-2.5-pro to gemini-3-pro.');
    // A question that names the client is counted, never quoted: it is no part of this view.
    expect(page).toContain('B 23 Nov 1 question now names Corvana and left the headline.');

    const young = rows().filter((each) => each.metric !== 'share_of_voice' || each.week >= LAST_WEEK);
    expect(liveView(openView({ rows: young.map(stored) })).trend?.points).toHaveLength(2);
  });

  it('lists the questions with the runs naming the client, or why there are none (SP-35)', async () => {
    const html = await render();
    const page = text(html);
    expect(page).toContain(
      'Question ChatGPT Gemini AI Overviews AI Mode best crm for small business in india 2 of 3 0 of 3 No AI Overview 1 of 3',
    );
    expect(page).toContain('crm with whatsapp 3 of 3 1 of 3 No AI Overview Not checked');
    expect(page).toContain('cheapest crm for freelancers Not asked yet this week');
    expect(html).toContain('<span class="dev" lang="hi">छोटे व्यापार के लिए सबसे अच्छा सीआरएम</span>');
  });

  it('shows how each brand is described, and who wins, in words beside the colours', async () => {
    const html = await render();
    const page = text(html);
    expect(page).toContain('PipeLoop 28.1% 64% 26% 10% “powerful pipelines” (21)');
    expect(page).toContain('Briskly 20.7% Not enough mentions — — — —');
    expect(page).toContain('Corvana 14.2% 71% 19% 10% “easy to set up” (14) “WhatsApp built in” (9)');
    // Named in no answer this week.
    expect(page).not.toContain('Salesmint');
    expect(page).toContain(
      'Strong: Corvana wins Weak: another brand wins, Corvana is named ' +
        'Missing: another brand wins, Corvana is not named Open: nobody wins',
    );
    expect(page).toContain(
      'best crm for small business in india weak: PipeLoop Corvana 2 of 3 missing: PipeLoop Corvana 0 of 3 ' +
        'open: No AI Overview open: Nobody Corvana 1 of 3',
    );
    // A question nobody has asked yet has no winner to show.
    expect(page.match(/cheapest crm for freelancers/g)).toHaveLength(1);
  });

  it('shows the work in progress by its title and where it stands', async () => {
    expect(text(await render())).toContain(
      'Add FAQ schema to corvana.com/pricing In progress Publish a Corvana vs PipeLoop comparison page To do ' +
        'Get listed on bestcrmguide.in Won',
    );
  });

  it('shows the sections the agency chose, in their order, and no other', async () => {
    const TITLES: Readonly<Record<ViewSection, string>> = {
      tiles: 'Mention rate',
      trend: 'Share of voice, week by week',
      prompts: 'Your questions this week',
      perception: 'How AI describes each brand',
      matrix: 'Who wins each question',
      fixes: 'Work in progress',
    };
    const shownIn = (page: string) =>
      VIEW_SECTIONS.map((section) => [section, page.indexOf(TITLES[section])] as const).filter(
        ([, at]) => at !== -1,
      );
    const everything = shownIn(text(await render()));
    expect(everything.map(([section]) => section)).toEqual(VIEW_SECTIONS);
    expect(everything.map(([, at]) => at)).toEqual(everything.map(([, at]) => at).sort((a, b) => a - b));
    for (const section of VIEW_SECTIONS) {
      answers(openView({ sections: [section] }));
      expect(shownIn(text(await render())).map(([shown]) => shown)).toEqual([section]);
    }
  });

  it('says so in every section that has nothing to show', async () => {
    answers(openView({ questions: [], brands: [], fixes: [], rows: [] }));
    const page = text(await render());
    for (const words of [
      'Mention rate Not checked',
      'No week in this range has a number yet. Your questions this week',
      'No questions are tracked right now.',
      'No tracked brand is named in this week’s answers.',
      'No question has been checked this week yet.',
      'Nothing is on the list right now.',
    ])
      expect(page).toContain(words);
  });

  it('opens before the first check, and says what will be there', async () => {
    answers(openView({ week: null, checked_on: null, rows: [] }));
    const page = text(await render());
    expect(page).toContain('Corvana CRM India The first check hasn’t run yet');
    expect(page).not.toContain('Your questions this week');
    // The work needs no check.
    expect(page).toContain('Work in progress Action Status Add FAQ schema');
  });

  it('carries our name on our own plans, and no button that leads nowhere', async () => {
    answers(
      openView({
        path: 'corvana',
        agency: { name: 'Corvana', white_label: false, branding: null, contact: 'asha@corvana.example' },
      }),
    );
    const html = await render(TOKEN, 'corvana');
    expect(text(html)).toContain(`${PRODUCT.name} Corvana CRM · AI visibility`);
    expect(text(html)).toContain('Questions? Contact Corvana at asha@corvana.example .');
    expect(html).not.toContain('btn sm cta');
  });

  it('is titled without our name, never indexed, and sends no referrer', async () => {
    const plain = { referrer: 'no-referrer', robots: { index: false, follow: false, nocache: true } };
    expect(await route.generateMetadata(params())).toEqual({
      title: { absolute: 'Corvana CRM · AI visibility' },
      ...plain,
    });
    for (const closed of [null, { state: 'locked', path: PATH, agency: AGENCY } as const]) {
      answers(closed);
      expect(await route.generateMetadata(params())).toEqual({
        title: { absolute: 'AI visibility' },
        ...plain,
      });
    }
  });

  it('counts an opening without telling the reader anything (F6-11)', async () => {
    db.onRpc('count_link_view', { data: null, error: null });
    const post = (token: string) =>
      POST(new Request('https://app.example.com'), { params: Promise.resolve({ agency: PATH, token }) });
    expect((await post(TOKEN)).status).toBe(204);
    expect((await post('nonsense')).status).toBe(204);
    expect(db.rpcCalls).toEqual([{ name: 'count_link_view', args: { p_token: TOKEN } }]);
  });
});

describe('a view that does not open', () => {
  it('asks for the passcode in the agency’s name, without saying whose numbers they are', async () => {
    answers({ state: 'locked', path: PATH, agency: AGENCY });
    const html = await render();
    expect(text(html)).toContain(
      'Northlight Digital Enter the passcode Northlight Digital protected this dashboard with a passcode. ' +
        'Passcode View dashboard',
    );
    expect(html).toContain('type="password"');
    expect(html).not.toContain('Corvana');
    expect(html.toLowerCase()).not.toContain(PRODUCT.name.toLowerCase());
  });

  it('shows the pass this browser keeps to the database, which decides', async () => {
    jar.get.mockReturnValue({ value: '1797200000.pass' });
    await render();
    expect(jar.get).toHaveBeenCalledWith('view_pass');
    expect(db.rpcCalls).toEqual([
      { name: 'shared_view', args: { p_token: TOKEN, p_pass: '1797200000.pass' } },
    ]);
  });

  it('says whom to ask once the link has stopped', async () => {
    answers({ state: 'stopped', path: PATH, agency: AGENCY });
    const html = await render();
    expect(text(html)).toContain(
      'This link no longer works This dashboard is no longer shared here. ' +
        'Ask Northlight Digital at hello@northlight.example for a new link.',
    );
    expect(html).not.toContain('Corvana');
  });

  it('leads to its own address, whatever state it is in, and is “not found” for no such link', async () => {
    for (const shared of [openView(), { state: 'locked', path: PATH, agency: AGENCY } as const]) {
      answers(shared);
      await expect(render(TOKEN, 'another-agency')).rejects.toThrow(`redirect:/live/${PATH}/${TOKEN}`);
    }
    answers(null);
    await expect(render()).rejects.toThrow('not-found');
    const asked = db.rpcCalls.length;
    await expect(render('../../w')).rejects.toThrow('not-found');
    expect(db.rpcCalls).toHaveLength(asked);
  });

  it('never hides a database error as “not found”', async () => {
    db.onRpc('shared_view', { data: null, error: { message: 'connection lost' } });
    await expect(render()).rejects.toThrow('Could not read the live view');
  });
});

describe('the passcode', () => {
  const unlock = (passcode: string | null, token = TOKEN) => {
    const form = new FormData();
    if (passcode !== null) form.set('passcode', passcode);
    return unlockView(PATH, token, {}, form);
  };
  const gives = (data: ViewUnlocked) => db.onRpc('unlock_view', { data, error: null });

  it('keeps the pass for this view alone, out of the page’s reach, and opens it', async () => {
    gives({ state: 'open', pass: '1797200000.pass', until: '2026-12-31T09:00:00Z' });
    await expect(unlock(' 4821 ')).rejects.toThrow(`redirect:${liveViewPath(PATH, TOKEN)}`);
    expect(db.rpcCalls).toEqual([{ name: 'unlock_view', args: { p_token: TOKEN, p_passcode: '4821' } }]);
    expect(jar.set).toHaveBeenCalledExactlyOnceWith('view_pass', '1797200000.pass', {
      httpOnly: true,
      sameSite: 'lax',
      secure: false,
      path: `/live/${PATH}/${TOKEN}`,
      expires: new Date('2026-12-31T09:00:00Z'),
    });
  });

  it('says that it does not match, or how long to wait after too many tries', async () => {
    gives({ state: 'wrong' });
    expect(await unlock('0000')).toEqual({ error: 'That passcode doesn’t match.' });
    vi.useFakeTimers({ now: new Date('2026-12-24T09:00:30Z') });
    gives({ state: 'wait', until: '2026-12-24T09:15:00Z' });
    expect(await unlock('0000')).toEqual({ error: 'Too many tries. Try again in 15 minutes.' });
    gives({ state: 'wait', until: '2026-12-24T09:00:31Z' });
    expect(await unlock('0000')).toEqual({ error: 'Too many tries. Try again in 1 minute.' });
    expect(jar.set).not.toHaveBeenCalled();
  });

  it('spends no try on an empty field, and asks nothing about a malformed address', async () => {
    for (const empty of ['', '   ', null])
      expect(await unlock(empty)).toEqual({ error: 'Enter the passcode.' });
    await expect(unlock('4821', 'nonsense')).rejects.toThrow('redirect:/live/');
    expect(db.rpcCalls).toEqual([]);
  });

  it('leaves it to the page to say what became of a link that has stopped', async () => {
    gives({ state: 'closed' });
    await expect(unlock('4821')).rejects.toThrow(`redirect:/live/${PATH}/${TOKEN}`);
    expect(jar.set).not.toHaveBeenCalled();
  });

  it('says so when it cannot be checked, and writes neither the passcode nor the token to the log', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    db.onRpc('unlock_view', { data: null, error: { code: '57014', message: `${TOKEN} 4821` } });
    expect(await unlock('4821')).toEqual({
      error: 'We could not check that just now. Try again in a minute.',
    });
    expect(log.mock.calls.flat().join(' ')).toBe('Could not check a live view’s passcode: 57014');
  });
});

describe('the questions it lists', () => {
  it('are those the database gives, in its order', () => {
    expect(liveView(openView()).questions?.map(({ id }) => id)).toEqual(QUESTIONS.map(({ id }) => id));
  });
});
