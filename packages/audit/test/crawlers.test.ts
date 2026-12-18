import { describe, expect, it } from 'vitest';
import {
  AI_CRAWLERS,
  countsTowardReach,
  crawlerAccess,
  crawlerNote,
  enginesShutOut,
  robotsFileState,
  type CrawlerAccess,
} from '../src/crawlers';

const PATHS = ['/', '/about', '/pricing'];
const blocking =
  (...tokens: string[]) =>
  (token: string) =>
    !tokens.includes(token);

const statuses = (access: readonly CrawlerAccess[]) =>
  Object.fromEntries(access.map((entry) => [entry.token, entry.status]));

describe('the nine crawlers (F1-05)', () => {
  it('are listed in order, and only the first four add reach', () => {
    expect(AI_CRAWLERS.map((crawler) => crawler.token)).toEqual([
      'OAI-SearchBot',
      'GPTBot',
      'Googlebot',
      'Google-Extended',
      'ChatGPT-User',
      'PerplexityBot',
      'Perplexity-User',
      'Claude-SearchBot',
      'Claude-User',
    ]);
    expect(AI_CRAWLERS.map((crawler) => countsTowardReach(crawler))).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  it('read blocked, partly blocked or allowed from the file', () => {
    const access = crawlerAccess(
      'read',
      PATHS,
      (token, path) => token !== 'OAI-SearchBot' && !(token === 'Claude-User' && path === '/pricing'),
    );
    expect(access).toHaveLength(9);
    expect(statuses(access)).toMatchObject({
      'OAI-SearchBot': 'blocked',
      GPTBot: 'allowed',
      'Claude-User': 'partly',
    });
    expect(access.find((entry) => entry.token === 'Claude-User')?.blockedPaths).toEqual(['/pricing']);
  });

  it('read a missing file as every crawler allowed (F1-17)', () => {
    expect(robotsFileState(404)).toBe('missing');
    expect(robotsFileState(410)).toBe('missing');
    const access = crawlerAccess('missing', PATHS, () => false);
    expect(new Set(access.map((entry) => entry.status))).toEqual(new Set(['allowed']));
  });

  it('say "could not check" when the file does not answer, and "not checked" when the site refuses us', () => {
    for (const status of [null, 429, 500, 503]) expect(robotsFileState(status)).toBe('could_not_check');
    for (const status of [401, 403]) expect(robotsFileState(status)).toBe('not_checked');
    expect(robotsFileState(200)).toBe('read');
    for (const state of ['could_not_check', 'not_checked'] as const) {
      const access = crawlerAccess(state, PATHS, () => true);
      expect(new Set(access.map((entry) => entry.status))).toEqual(new Set([state]));
    }
    expect(
      crawlerNote(
        crawlerAccess('could_not_check', PATHS, () => true),
        'not_checked',
      ),
    ).toContain('could not be checked');
  });

  it('check the home page when no page could be read', () => {
    const access = crawlerAccess('read', [], (_, path) => path !== '/');
    expect(new Set(access.map((entry) => entry.status))).toEqual(new Set(['blocked']));
  });

  it('name the engines shut out, the five informational crawlers aside', () => {
    expect(enginesShutOut(crawlerAccess('read', PATHS, blocking('OAI-SearchBot', 'GPTBot')))).toEqual([
      'chatgpt',
    ]);
    expect(enginesShutOut(crawlerAccess('read', PATHS, blocking('Googlebot')))).toEqual([
      'ai_overview',
      'ai_mode',
    ]);
    expect(enginesShutOut(crawlerAccess('read', PATHS, blocking('Google-Extended')))).toEqual(['gemini']);
    expect(
      enginesShutOut(
        crawlerAccess(
          'read',
          PATHS,
          blocking('ChatGPT-User', 'PerplexityBot', 'Perplexity-User', 'Claude-SearchBot', 'Claude-User'),
        ),
      ),
    ).toEqual([]);
  });

  it('explain the table, with llms.txt as information only', () => {
    const access = crawlerAccess('read', PATHS, blocking('OAI-SearchBot', 'GPTBot'));
    const note = crawlerNote(access, 'present');
    expect(note).toContain('Blocking GPTBot affects OpenAI’s training only.');
    expect(note).toContain('AI Overviews and AI Mode follow Googlebot, not Google-Extended.');
    expect(note).toContain(
      'ChatGPT-User, PerplexityBot, Perplexity-User, Claude-SearchBot and Claude-User are listed for information',
    );
    expect(note).toContain('llms.txt file, noted for information only');
    expect(crawlerNote(access, 'absent')).toContain('has no llms.txt file');
    expect(crawlerNote(access, 'not_checked')).toContain('llms.txt file was not checked');
  });
});
