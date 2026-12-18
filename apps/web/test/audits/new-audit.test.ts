import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clock, followAudit, FOLLOW_MS, type Followed } from '../../lib/audits/follow';
import {
  brandGuess,
  checkSite,
  formErrors,
  isAccepted,
  marketFor,
  rivalFields,
  siteKey,
  sitesToCheck,
  type SiteCheck,
  type SiteCheckDeps,
} from '../../lib/audits/new-audit';
import { progressView, type ProgressView } from '../../lib/audits/progress';
import type { SetupAnswer, SiteCheckView } from '../../lib/workspaces/setup';
import { GIVE_UP_MS, POLL_MS, UNREACHABLE } from '../../lib/workspaces/wizard';
import { progressRow } from './rows';

/* The new-audit form's and the running page's logic (step 10 section 4.1), apart from React. */

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-18T12:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

const ID = '8b3c4d5e-0000-4000-8000-000000000005';
const site = (verdict: SiteCheckView['verdict']): SiteCheckView => ({
  host: 'lakeviewyoga.in',
  site: 'lakeviewyoga.in',
  finalHost: 'lakeviewyoga.in',
  path: null,
  title: 'Lakeview Yoga',
  name: 'Lakeview Yoga',
  verdict,
  summary: verdict === 'blocked' ? 'Parked page' : 'Resolves, HTTPS',
  lines: [{ tone: verdict === 'blocked' ? 'bad' : 'ok', text: 'lakeviewyoga.in resolves' }],
});
const done = (verdict: SiteCheckView['verdict'] = 'ok'): SetupAnswer => ({
  id: ID,
  state: 'done',
  kind: 'domain',
  site: site(verdict),
});

/** A page whose waits are the fake clock's, with the answers the worker gives in turn. */
function page(answers: (SetupAnswer | Error)[], more: Partial<SiteCheckDeps> = {}) {
  const read = vi.fn((_ids: readonly string[]) => {
    const next = answers.length > 1 ? answers.shift()! : answers[0]!;
    return next instanceof Error ? Promise.reject(next) : Promise.resolve({ answers: [next] });
  });
  const deps: SiteCheckDeps = {
    file: () => Promise.resolve({ id: ID }),
    read,
    wait: (ms) => vi.advanceTimersByTimeAsync(ms).then(() => undefined),
    live: () => true,
    ...more,
  };
  return { deps, read };
}

describe('a domain’s check in the new-audit form (F1-01)', () => {
  it('goes from filed to the worker’s answer, two seconds at a time', async () => {
    const shown: SiteCheck[] = [];
    const { deps, read } = page([{ id: ID, state: 'waiting' }, { id: ID, state: 'waiting' }, done()]);
    const started = Date.now();
    const check = await checkSite('lakeviewyoga.in', deps, (seen) => shown.push(seen));
    expect(check && isAccepted(check)).toBe(true);
    expect(check?.filed.id).toBe(ID);
    expect(read).toHaveBeenCalledTimes(3);
    expect(Date.now() - started).toBe(3 * POLL_MS);
    expect([...new Set(shown.map((seen) => seen.status))]).toEqual(['filing', 'waiting', 'done']);
  });

  it('takes a site with a warning, and no parked or dead one', async () => {
    const warned = await checkSite('lakeviewyoga.in', page([done('warn')]).deps, () => undefined);
    expect(warned && isAccepted(warned)).toBe(true);
    const parked = await checkSite('lakeviewyoga.in', page([done('blocked')]).deps, () => undefined);
    expect(parked?.status).toBe('done');
    expect(parked && isAccepted(parked)).toBe(false);
  });

  it('is “not checked” when the worker gives up, or says nothing for two minutes (SP-35)', async () => {
    const gaveUp = await checkSite('a.example', page([{ id: ID, state: 'failed' }]).deps, () => undefined);
    expect(gaveUp?.status).toBe('failed');
    const { deps } = page([{ id: ID, state: 'waiting' }]);
    const started = Date.now();
    const silent = await checkSite('a.example', deps, () => undefined);
    expect(silent?.status).toBe('failed');
    expect(silent && isAccepted(silent)).toBe(false);
    expect(Date.now() - started).toBeGreaterThan(GIVE_UP_MS);
  });

  it('asks again after a dropped connection, and says why a check was refused', async () => {
    const back = await checkSite('a.example', page([new Error('offline'), done()]).deps, () => undefined);
    expect(back?.status).toBe('done');
    const refused = await checkSite(
      'not a site',
      page([done()], { file: () => Promise.resolve({ error: 'Enter a domain like example.com' }) }).deps,
      () => undefined,
    );
    expect(refused).toMatchObject({ status: 'refused', filed: { error: 'Enter a domain like example.com' } });
    const offline = await checkSite(
      'a.example',
      page([done()], { file: () => Promise.reject(new Error('offline')) }).deps,
      () => undefined,
    );
    expect(offline?.filed.error).toBe(UNREACHABLE);
  });

  it('stops when the person leaves the page', async () => {
    let live = true;
    const shown: SiteCheck[] = [];
    const { deps, read } = page([{ id: ID, state: 'waiting' }], {
      live: () => live,
      wait: () => {
        live = false;
        return Promise.resolve();
      },
    });
    expect(await checkSite('a.example', deps, (seen) => shown.push(seen))).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
    expect(shown.at(-1)?.status).toBe('waiting');
  });
});

describe('the new-audit form’s fields', () => {
  it('names the brand after its domain until somebody types it', () => {
    expect(brandGuess('https://www.tarango-travels.in/packages')).toBe('Tarango Travels');
    expect(brandGuess('lakeviewyoga.in')).toBe('Lakeviewyoga');
    expect(brandGuess('')).toBe('');
  });

  it('says what is missing before anything is checked', () => {
    expect(formErrors({ domain: 'lakeviewyoga.in', brandName: 'Lakeview', category: 'Yoga studio' })).toEqual(
      {},
    );
    expect(formErrors({ domain: 'https://www.a.co.uk/shop', brandName: 'A', category: 'Shoes' })).toEqual({});
    expect(Object.keys(formErrors({ domain: 'lakeview', brandName: ' ', category: '' }))).toEqual([
      'domain',
      'brandName',
      'category',
    ]);
  });

  it('checks each domain once, however it was typed', () => {
    expect(siteKey(' HTTPS://www.Lakeview.in/ ')).toBe('lakeview.in');
    expect(sitesToCheck('lakeview.in', ['', 'www.lakeview.in', 'lakeview.com'])).toEqual([
      'lakeview.in',
      'lakeview.com',
    ]);
  });

  it('shows three rivals’ fields, more for an audit that had more, five at most', () => {
    expect(rivalFields([])).toEqual(['', '', '']);
    expect(rivalFields(['Sunrise'])).toEqual(['Sunrise', '', '']);
    expect(rivalFields(['a', 'b', 'c', 'd', 'e', 'f'])).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('starts on the workspace’s own market where we measure it', () => {
    expect(['IN', 'GB', 'US', 'SG'].map(marketFor)).toEqual(['IN', 'UK', 'US', 'IN']);
  });
});

describe('following a running audit (F1-08, F1-19)', () => {
  const view = (state: ProgressView['state']): ProgressView =>
    progressView(progressRow({ state }), { whiteLabel: true });

  /** Follows through the given looks; `seen` is what the page was told. */
  async function follow(looks: (ProgressView | null | Error)[], live: () => boolean = () => true) {
    const seen: Followed[] = [];
    const read = vi.fn(() => {
      const next = looks.shift();
      if (next === undefined) throw new Error('looked once too often');
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    });
    const waits: number[] = [];
    await followAudit(
      {
        read,
        wait: (ms) => {
          waits.push(ms);
          return Promise.resolve();
        },
        live,
      },
      (one) => seen.push(one),
    );
    return { seen: seen.map((one) => (one.kind === 'progress' ? one.view.state : one.kind)), waits };
  }

  it('looks every three seconds until the report is out', async () => {
    const { seen, waits } = await follow([view('drafting'), view('collecting'), view('published')]);
    expect(seen).toEqual(['drafting', 'collecting', 'published']);
    expect(waits).toEqual([FOLLOW_MS, FOLLOW_MS, FOLLOW_MS]);
  });

  it('stops at an audit that failed, and when signed out', async () => {
    expect((await follow([view('failed')])).seen).toEqual(['failed']);
    expect((await follow([view('collecting'), null])).seen).toEqual(['collecting', 'gone']);
  });

  it('keeps trying when looks fail, and says so once after three in a row', async () => {
    const down = new Error('down');
    expect((await follow([down, down, view('collecting'), down, view('published')])).seen).toEqual([
      'collecting',
      'published',
    ]);
    expect((await follow([down, down, down, down, view('published')])).seen).toEqual(['lost', 'published']);
  });

  it('says nothing to a page that was left', async () => {
    let looks = 0;
    const { seen } = await follow([view('collecting'), view('collecting')], () => (looks += 1) < 3);
    expect(seen).toEqual(['collecting']);
  });

  it('writes the time as the prototype does', () => {
    expect([0, 7, 247, 462, 3_729].map(clock)).toEqual(['0:00', '0:07', '4:07', '7:42', '1:02:09']);
  });
});
