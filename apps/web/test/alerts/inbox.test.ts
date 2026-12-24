import { describe, expect, it } from 'vitest';
import { alertCard, attentionLine, type InboxContext, type InboxProject } from '../../lib/alerts/inbox';
import type { InboxAlert, Notice } from '../../lib/alerts/reads';
import {
  ARJUN,
  CORVANA,
  DROP,
  GEMINI_CHANGED,
  LEDGERLY,
  OLD_PRICE,
  PRIYA,
  SANA,
  SENT,
  TO_SLACK,
  W,
} from './rows';

/* An alert as the inbox tells it (step 14; F7-06, F7-11), in the prototype's words. */

const NOW = new Date('2026-12-05T10:00:00Z');
const PROJECT = `/w/${W}/projects/${CORVANA}`;

const corvana: InboxProject = { id: CORVANA, name: 'Corvana CRM', mutedUntil: null, unheard: false };
const card = (alert: InboxAlert, notices: readonly Notice[] = [], over: Partial<InboxContext> = {}) =>
  alertCard(alert, {
    workspace: W,
    projects: new Map([[CORVANA, corvana]]),
    people: new Map([
      [PRIYA, 'Priya Nair'],
      [SANA, 'Sana Qureshi'],
    ]),
    notices: new Map([[alert.id, notices]]),
    now: NOW,
    ...over,
  });
const told = (alert: InboxAlert, notices: readonly Notice[], over: Partial<InboxProject> = {}) =>
  card(alert, notices, { projects: new Map([[CORVANA, { ...corvana, ...over }]]) }).told;

describe('what an alert says (F7-06)', () => {
  it('is the message’s own sentence, with whose it is and what it asks', () => {
    expect(card(DROP, [SENT])).toMatchObject({
      title: 'Share-of-voice drop',
      whose: 'Corvana CRM',
      open: true,
      openedAt: '2026-12-03T08:40:00Z',
      seenAgain: null,
      text: 'Corvana CRM · Google AI Mode: share of voice fell from 18% to 9% this week. Normal weekly swing is about 4 points. PipeLoop gained 6 prompts.',
      ask: null,
      closed: null,
      brand: null,
    });
    expect(card(LEDGERLY)).toMatchObject({
      title: 'New rival',
      text: 'Corvana CRM: a new brand, Ledgerly, appeared in 16 of 294 answers (5.4%) across 6 prompts, after staying under 1% for 4 weeks.',
      ask: 'Add it as a rival?',
    });
    expect(card(OLD_PRICE)).toMatchObject({
      title: 'Wrong fact',
      text: 'Corvana CRM: ChatGPT says the starter plan costs ₹499 a month (3 of 3 runs, 2 prompts). Your facts sheet says ₹799.',
    });
    const note = card(GEMINI_CHANGED);
    expect(note).toMatchObject({ title: 'Engine changed', whose: 'All projects', project: null });
    expect(note.text).toContain('Gemini');
  });

  it('reads as it was told the last time: a drop that stands says so', () => {
    const again: InboxAlert = { ...DROP, seen_on: '2026-12-10', told_on: '2026-12-10' };
    const later = { now: new Date('2026-12-12T10:00:00Z') };
    const still = card(again, [SENT, { ...SENT, told_on: '2026-12-10', told: 'still' }], later);
    expect(still.text).toContain('share of voice is still down: 9% this week, against a usual 18%.');
    expect(still.seenAgain).toBe('10 Dec');
    const worse = card(again, [SENT, { ...SENT, told_on: '2026-12-10', told: 'worse' }], later);
    expect(worse.text).toContain('share of voice fell further, to 9% this week, from a usual 18%.');
    // Found again without a message about it: within the 7 days, or muted.
    expect(card({ ...again, told_on: '2026-12-03' }, [SENT], later).text).toContain('is still down');
    // Once it is closed it reads as it began: it does not stand any more.
    const closed: InboxAlert = { ...again, closed_at: '2026-12-11T09:00:00Z', closing: 'recovered' };
    expect(card(closed, [SENT], later).text).toContain('share of voice fell from 18% to 9%');
  });

  it('says so when its numbers cannot be read, and shows nothing made up (SP-35)', () => {
    const broken = card({ ...DROP, facts: { on: '2026-12-03' } });
    expect(broken.text).toBe(
      'The numbers of this alert can’t be read any more, so there is nothing to show.',
    );
    expect(broken.links).toEqual([]);
    expect(broken.brand).toBeNull();
  });
});

describe('who was told (F7-05, F7-06)', () => {
  const two = [SENT, { ...SENT, user_id: SANA }];

  it('names the channel and counts the people', () => {
    expect(told(DROP, two)).toEqual([{ text: 'Email to 2 people', at: null }]);
    expect(told(DROP, [SENT])).toEqual([{ text: 'Email to 1 person', at: null }]);
    expect(told(DROP, [...two, TO_SLACK])).toEqual([
      { text: 'Slack #client-corvana and email to 2 people', at: null },
    ]);
  });

  it('says what waits for the morning, and what is on its way (quiet hours, section 4.7)', () => {
    const waits = { ...SENT, state: 'due', due_at: '2026-12-05T21:30:00Z' } as const;
    expect(told(DROP, [TO_SLACK, waits])).toEqual([
      { text: 'Slack #client-corvana', at: null },
      { text: 'Email to 1 person, waiting until', at: '2026-12-05T21:30:00Z' },
    ]);
    expect(told(DROP, [{ ...waits, due_at: '2026-12-05T09:59:00Z' }])).toEqual([
      { text: 'Email to 1 person, on its way', at: null },
    ]);
  });

  it('says what was not sent and why, and why an email came instead of a Slack message (F7-06)', () => {
    const refused = {
      ...SENT,
      user_id: SANA,
      state: 'failed',
      failure: 'the mail service refused the address',
    } as const;
    expect(told(DROP, [SENT, refused])).toEqual([
      { text: 'Email to 1 person', at: null },
      { text: 'Not sent (Email to 1 person): the mail service refused the address', at: null },
    ]);
    expect(told(DROP, [{ ...SENT, slack_failure: 'is_archived' }])).toEqual([
      { text: 'Email to 1 person', at: null },
      { text: 'By email because the channel is archived', at: null },
    ]);
  });

  it('goes by the last time it was told', () => {
    const again = { ...TO_SLACK, told_on: '2026-12-10', told: 'still' } as const;
    expect(told({ ...DROP, seen_on: '2026-12-10', told_on: '2026-12-10' }, [...two, again])).toEqual([
      { text: 'Slack #client-corvana', at: null },
    ]);
  });

  it('says why nobody was', () => {
    const only = (text: string) => [{ text: `In the inbox only${text}`, at: null }];
    expect(told(DROP, [])).toEqual(only(''));
    expect(told(DROP, [], { unheard: true })).toEqual(only(': nobody is on the project’s list'));
    expect(told(DROP, [], { mutedUntil: '2026-12-10T09:00:00Z', unheard: true })).toEqual(
      only(': the project is muted'),
    );
    expect(card(GEMINI_CHANGED).told).toEqual(only(''));
  });
});

describe('why an alert is closed, and by whom (F7-11)', () => {
  const closed = (over: Partial<InboxAlert>, alert = DROP) =>
    card({ ...alert, closed_at: '2026-12-04T09:00:00Z', ...over }).closed;

  it.each([
    [{ closing: 'not_seen' }, 'Closed 4 Dec: not seen in 3 checks'],
    [{ closing: 'recovered' }, 'Closed 4 Dec: back within its normal swing'],
    [{ closing: 'new_level' }, 'Closed 4 Dec: this is its usual level now'],
    [
      { closing: 'not_comparable' },
      'Closed 4 Dec: its prompts changed, so there is nothing to compare it with',
    ],
    [{ closing: 'rival_added', closed_by: SANA }, 'Closed 4 Dec by Sana Qureshi: added as a rival'],
    [
      { closing: 'alias_added', closed_by: PRIYA },
      'Closed 4 Dec by Priya Nair: merged into a brand you track',
    ],
    [{ closing: 'name_ignored', closed_by: PRIYA }, 'Closed 4 Dec by Priya Nair: the name is ignored'],
    [
      { closing: 'facts_updated', closed_by: PRIYA },
      'Closed 4 Dec by Priya Nair: the facts sheet was changed',
    ],
    // Somebody who has left since has no name here.
    [{ closing: 'rule_off', closed_by: ARJUN }, 'Closed 4 Dec: the rule was turned off'],
  ] as const)('%o', (over, words) => {
    expect(closed(over)).toBe(words);
  });

  it('says nothing about an engine’s note, which never was open', () => {
    expect(card(GEMINI_CHANGED)).toMatchObject({ open: false, closed: null });
  });

  it('gives the year of one closed in another', () => {
    expect(closed({ closing: 'not_seen', closed_at: '2025-11-19T09:00:00Z' })).toBe(
      'Closed 19 Nov 2025: not seen in 3 checks',
    );
  });
});

describe('what can be done about an alert (F7-11, section 4.7)', () => {
  const links = (alert: InboxAlert) => card(alert).links.map(({ label, quiet }) => [label, quiet]);
  const shut = { closed_at: '2026-12-04T09:00:00Z', closing: 'not_seen' } as const;

  it('leads from a drop to its answers and the rivals, also once it is closed', () => {
    const both = [
      ['See the answers', false],
      ['Competitors', true],
    ];
    expect(links(DROP)).toEqual(both);
    expect(links({ ...DROP, ...shut })).toEqual(both);
  });

  it('offers to settle a new brand, with the brand it seems to be a part of', () => {
    expect(card(LEDGERLY).brand).toEqual({ name: 'Ledgerly', partOf: null });
    expect(links(LEDGERLY)).toEqual([
      ['See an answer', true],
      ['Other choices', true],
    ]);
    const desk = {
      ...LEDGERLY,
      facts: { ...LEDGERLY.facts, name: 'Corvana Desk', part_of: { brand_id: 'b1', name: 'Corvana' } },
    };
    expect(card(desk).brand).toEqual({ name: 'Corvana Desk', partOf: { id: 'b1', name: 'Corvana' } });
    // An answer was not found: the queue is still there.
    const unseen = { ...LEDGERLY, facts: { ...LEDGERLY.facts, link_id: null } };
    expect(links(unseen)).toEqual([['Other choices', true]]);
    expect(card({ ...LEDGERLY, ...shut })).toMatchObject({ brand: null, links: [], ask: null });
  });

  it('puts the facts sheet first for a wrong fact, and nothing once it is closed', () => {
    expect(links(OLD_PRICE)).toEqual([
      ['Update facts sheet', false],
      ['See the answers', true],
    ]);
    expect(card(OLD_PRICE).links[0]!.path).toBe(`${PROJECT}/setup#facts`);
    expect(links({ ...OLD_PRICE, ...shut })).toEqual([]);
  });

  it('leads from an engine’s note to the projects', () => {
    expect(links(GEMINI_CHANGED)).toEqual([['See your projects', true]]);
  });
});

describe('an open alert on the all-clients screen (S08-09)', () => {
  it('names the rule and the client, and says what happened', () => {
    const names = new Map([[CORVANA, 'Corvana CRM']]);
    expect(attentionLine(LEDGERLY, W, names)).toEqual({
      id: LEDGERLY.id,
      title: 'New rival · Corvana CRM',
      text: 'Corvana CRM: a new brand, Ledgerly, appeared in 16 of 294 answers (5.4%) across 6 prompts, after staying under 1% for 4 weeks. Add it as a rival?',
    });
    expect(attentionLine({ ...DROP, seen_on: '2026-12-10' }, W, names).text).toContain('is still down');
  });
});
