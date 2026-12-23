import { describe, expect, it } from 'vitest';
import { PAGE_DOUBTS } from '../src/page-check';
import { readFixBrief, readFixEvidence, readNamed } from '../src/stored';
import {
  gapFix,
  gapKind,
  ownTitle,
  reasonWords,
  sellsSoftware,
  sentenceName,
  suggestedAction,
  titleOnlyWords,
  type GapPage,
} from '../src/words';

const page = (extra: Partial<GapPage> = {}): GapPage => ({
  url: 'https://bestcrmguide.in/top-crm-india',
  title: 'Top 10 CRM tools for Indian SMEs',
  site: 'bestcrmguide.in',
  class: 'third_party',
  subtype: null,
  page_kind: 'page',
  ...extra,
});
const HUB = page({ title: 'PipeLoop alternatives', site: 'saasreviewhub.com', subtype: 'review_site' });
const REDDIT = page({
  url: 'https://www.reddit.com/r/smallbusiness/comments/abc',
  title: 'Which CRM do you use for a small sales team?',
  site: 'reddit.com',
  class: 'community',
});
const VIDEO = page({ title: 'Top 5 CRMs', site: 'youtube.com', class: 'community', page_kind: 'video' });

describe('what a gap is and what to do about it (F5-05, F5-14)', () => {
  it('has the acceptance fixtures’ suggested actions', () => {
    expect([gapKind(page()), suggestedAction(page(), true)]).toEqual(['listicle', 'Pitch for inclusion']);
    expect([gapKind(HUB), suggestedAction(HUB, true)]).toEqual([
      'review_site',
      'Request a listing and offer a demo account',
    ]);
    expect([gapKind(REDDIT), suggestedAction(REDDIT, true)]).toEqual([
      'community',
      'Not editable; a disclosed founder reply where the community allows it',
    ]);
    expect([gapKind(VIDEO), suggestedAction(VIDEO, true)]).toEqual([
      'video',
      'Offer the creator a demo account for the next round-up',
    ]);
  });

  it('offers a demo only for software', () => {
    expect(suggestedAction(HUB, false)).toBe('Request a listing and offer a sample or a trial');
    expect(suggestedAction(page({ title: 'About us', subtype: 'news' }), false)).toContain(
      'a sample or a trial',
    );
  });

  it('reads from the project’s questions whether the client sells software', () => {
    expect(
      sellsSoftware(['best CRM for small business in India', 'WhatsApp CRM price', 'PipeLoop alternatives']),
    ).toBe(true);
    expect(sellsSoftware(['best sunscreen for oily skin', 'app to track skin care', 'vitamin C serum'])).toBe(
      false,
    );
    expect(sellsSoftware([])).toBe(false);
  });

  it('uses the short name people say, when it is an alias', () => {
    expect(sentenceName('Corvana CRM', ['Corvana CRM', 'Corvana', 'CorvanaCRM', 'कोरवाना'])).toBe('Corvana');
    expect(sentenceName('Dr. Sheth’s Skin Clinic', ['Dr. Sheth’s', 'Dr'])).toBe('Dr. Sheth’s');
    expect(sentenceName('Corvana CRM', ['Leadbox'])).toBe('Corvana CRM');
  });

  it('makes the fix a gap needs: a listing, or an honest reply (F5-09)', () => {
    expect(gapFix(page(), 'Corvana')).toEqual({
      type: 'get_listed',
      title: 'Get listed on “Top 10 CRM tools for Indian SMEs”',
    });
    expect(gapFix(REDDIT, 'Corvana')).toEqual({
      type: 'community',
      title: 'Reply in “Which CRM do you use for a small sales team?”, disclosed as Corvana',
    });
    expect(gapFix(VIDEO, 'Corvana')).toEqual({ type: 'get_listed', title: 'Get featured in “Top 5 CRMs”' });
    expect(gapFix(page({ title: null }), 'Corvana').title).toBe('Get listed on “bestcrmguide.in”');
    expect(gapFix(page({ title: 'word '.repeat(200) }), 'Corvana').title.length).toBeLessThanOrEqual(200);
  });

  it('leaves the site’s own name out of a page’s title', () => {
    expect(ownTitle('Top 10 CRM tools | Best CRM Guide', 'bestcrmguide.in')).toBe('Top 10 CRM tools');
    expect(ownTitle('Which CRM do you use? - Reddit', 'reddit.com')).toBe('Which CRM do you use?');
    expect(ownTitle('CRM for estate agents – Corvana', 'corvana.com')).toBe('CRM for estate agents');
    // Anything else at the end belongs to the title.
    expect(ownTitle('Corvana vs PipeLoop - pricing', 'corvana.com')).toBe('Corvana vs PipeLoop - pricing');
    expect(ownTitle('Corvana', 'corvana.com')).toBe('Corvana');
    expect(gapFix(page({ title: 'Top 10 CRM tools | Best CRM Guide' }), 'Corvana').title).toBe(
      'Get listed on “Top 10 CRM tools”',
    );
  });
});

describe('why a page was not checked, in words (SP-35)', () => {
  it('has a sentence for each reason the fetcher and the check give', () => {
    const fallback = reasonWords('something_new', 'Corvana');
    for (const reason of [
      'robots',
      'robots_unreachable',
      'blocked',
      'login',
      'paywall',
      'rate_limited',
      'server_error',
      'timeout',
      'unreachable',
      'not_found',
      'script_only',
      'fallback_failed',
      'unsupported_type',
      'empty',
      'title_only',
      ...PAGE_DOUBTS,
    ])
      expect(reasonWords(reason, 'Corvana'), reason).not.toBe(fallback);
    expect(fallback).toBe('The page could not be read.');
    expect(reasonWords(null, 'Corvana')).toBe(fallback);
    expect(reasonWords('login', 'Corvana')).toContain('never logs in');
    expect(titleOnlyWords('video')).toBe('Video: title and description read; the video itself is not.');
    expect(titleOnlyWords('page')).toBeNull();
  });
});

describe('what the database gives back', () => {
  it('is read field by field', () => {
    expect(
      readNamed([{ id: 'b1', name: 'PipeLoop' }, { id: null, name: 'Ledgerly' }, { id: 'x' }, null]),
    ).toEqual([
      { id: 'b1', name: 'PipeLoop' },
      { id: null, name: 'Ledgerly' },
    ]);
    expect(readNamed(null)).toEqual([]);
    expect(readFixBrief({ version: 1, what: 'Do it', why: 'It helps' })).toEqual({
      version: 1,
      source: 'template',
      model: null,
      what: 'Do it',
      why: 'It helps',
      outline: [],
      outreach: null,
      payment: null,
    });
    expect(readFixBrief({ version: 2, what: 'Do it', why: 'It helps' })).toBeNull();
    expect(readFixBrief(null)).toBeNull();
    const evidence = {
      before: { mentions: 17, runs: 288, weeks: 4 },
      after: { mentions: 49, runs: 288, weeks: 4 },
      delta: 0.111,
      z: 4.19,
      z_eff: 2.82,
      deff: 2.2,
      verdict: 'real_change',
      left_out: 0,
    };
    expect(readFixEvidence(evidence)).toEqual(evidence);
    expect(readFixEvidence({ ...evidence, verdict: 'won' })).toBeNull();
    expect(readFixEvidence({ ...evidence, after: null })).toBeNull();
    expect(readFixEvidence(undefined)).toBeNull();
  });
});
