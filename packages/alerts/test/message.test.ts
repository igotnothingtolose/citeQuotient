import { describe, expect, it } from 'vitest';
import type { AlertTelling } from '@cq/core';
import {
  MAX_MESSAGE_ITEMS,
  alertWords,
  composeMessage,
  shortWords,
  slackContent,
  type AlertToTell,
  type Finding,
} from '../src';
import { engineChanged, newRival, sovDrop, wrongFact } from './findings';
import { PLACE, PROJECT, WORKSPACE } from './world';

/* One message per project, one digest per agency (F7-05), and what each says (F7-06). */

const CORVANA = PROJECT;
const BRINDLE = { id: '0a000000-0000-4000-8000-000000000002', name: 'Brindle Pet Foods' };
const tell = (
  finding: Finding,
  project: AlertToTell['project'] = CORVANA,
  told: AlertTelling = 'new',
): AlertToTell => ({
  project,
  finding,
  told,
});
const compose = (alerts: readonly AlertToTell[], clients = true) =>
  composeMessage({ workspace: WORKSPACE, alerts, clients });

describe('one message for a project’s check (F7-05)', () => {
  it('is the alert itself when there is one', () => {
    expect(compose([tell(sovDrop())])).toMatchObject({
      subject: 'Corvana CRM: share of voice fell on Google AI Mode',
      intro: null,
      items: [
        {
          head: 'Corvana CRM · Google AI Mode',
          text: 'Share of voice fell from 18% to 9% this week. Normal weekly swing is about 4 points.',
        },
      ],
      more: 0,
    });
  });

  it('puts several together: drops, then wrong facts with prices first, then new brands', () => {
    const founded = wrongFact(
      { field: 'founding_year', claim: '2017', sheet: [{ id: 'f3', field: 'founding_year', value: '2019' }] },
      'wrong_fact:chatgpt:founding_year:2017',
    );
    const message = compose([
      tell(newRival()),
      tell(founded),
      tell(wrongFact()),
      tell(sovDrop({ now: 0.12 }, 'gemini')),
      tell(sovDrop()),
      tell(sovDrop({ now: 0.14 }, null)),
    ]);
    expect(message.subject).toBe('Corvana CRM: 6 alerts');
    expect(message.intro).toBeNull();
    expect(message.items.map(({ head, text }) => `${head}: ${text.slice(0, 32)}`)).toEqual([
      'Corvana CRM · all 4 engines: Share of voice fell from 18% to ',
      'Corvana CRM · Google AI Mode: Share of voice fell from 18% to ',
      'Corvana CRM · Gemini: Share of voice fell from 18% to ',
      'Corvana CRM: ChatGPT says the starter plan co',
      'Corvana CRM: ChatGPT says Corvana was founded',
      'Corvana CRM: A new brand, Ledgerly, appeared ',
    ]);
  });

  it('says how a drop is judged, only when there is one', () => {
    expect(compose([tell(sovDrop())]).basis).toContain('previous 4 checks');
    expect(compose([tell(newRival())]).basis).toBeNull();
  });
});

describe('one digest for an agency (F7-05)', () => {
  it('names the clients and groups their alerts', () => {
    const message = compose([
      tell(sovDrop()),
      tell(wrongFact(), BRINDLE),
      tell(newRival()),
      tell(engineChanged(), null),
    ]);
    expect(message.subject).toBe('3 alerts for 2 clients');
    expect(message.intro).toBe('3 alerts for 2 clients: Brindle Pet Foods and Corvana CRM.');
    expect(message.items.map(({ head }) => head)).toEqual([
      'Brindle Pet Foods',
      'Corvana CRM · Google AI Mode',
      'Corvana CRM',
      'Gemini',
    ]);
  });

  it('calls them projects for a brand', () => {
    expect(compose([tell(sovDrop()), tell(sovDrop(), BRINDLE)], false).subject).toBe(
      '2 alerts for 2 projects',
    );
  });

  it('stays readable in a storm: 15 clients, one message, the rest in the inbox', () => {
    const storm = Array.from({ length: 15 }, (_, index) => ({
      id: `p${index}`,
      name: `Client ${String(index + 1).padStart(2, '0')}`,
    })).flatMap((project) => [tell(sovDrop(), project), tell(wrongFact(), project)]);
    const message = compose(storm);
    expect(message.subject).toBe('30 alerts for 15 clients');
    expect(message.intro).toBe(
      '30 alerts for 15 clients: Client 01, Client 02, Client 03, Client 04, Client 05 and 10 more.',
    );
    expect(message.items).toHaveLength(MAX_MESSAGE_ITEMS);
    expect(message.more).toBe(10);
  });

  it('is one note when engines changed and nothing else happened', () => {
    expect(compose([tell(engineChanged(), null)]).subject).toBe(
      'Gemini changed: share-of-voice alerts held for this check',
    );
    expect(
      compose([tell(engineChanged(), null), tell(engineChanged({ engine: 'chatgpt' }), null)]).subject,
    ).toBe('Gemini and ChatGPT changed: share-of-voice alerts held for this check');
  });

  it('refuses to say nothing', () => {
    expect(() => compose([])).toThrow(RangeError);
  });
});

describe('told again (F7-05)', () => {
  const words = (finding: Finding, told: AlertTelling) => alertWords(finding, PLACE, told);

  it('says what got worse, and what still stands', () => {
    expect(words(sovDrop({ now: 0.05 }), 'worse').text).toBe(
      'share of voice fell further, to 5% this week, from a usual 18%. Normal weekly swing is about 4 points.',
    );
    expect(words(sovDrop({ before: 0.135 }), 'still')).toMatchObject({
      text: 'share of voice is still down: 9% this week, against a usual 13.5%. Normal weekly swing is about 4 points.',
      subject: 'Corvana CRM: share of voice is still down on Google AI Mode',
    });
    expect(words(wrongFact({ prompts: 5 }), 'worse').text).toContain(
      '(3 of 3 runs, 5 prompts, on more prompts than before)',
    );
    expect(words(wrongFact(), 'still').text).toMatch(/^ChatGPT still says the starter plan costs/);
  });
});

describe('a new brand that may be a product (F7-09)', () => {
  it('asks whether it is part of the brand whose name it contains', () => {
    const desk = newRival({ name: 'Corvana Desk', part_of: { brand_id: 'b-corvana', name: 'Corvana' } });
    expect(alertWords(desk, PLACE).ask).toBe('Is it part of Corvana, or a rival to add?');
  });

  it('links to an answer that names it, and to the queue', () => {
    const base = `/w/${WORKSPACE}/projects/${PROJECT.id}`;
    expect(alertWords(newRival({ name: 'Zoho & Co', link_id: 'l1' }), PLACE).links).toEqual([
      { label: 'See an answer', path: `${base}/answers/l1` },
      { label: 'Decide what it is', path: `${base}/competitors?week=2026-11-30&name=Zoho+%26+Co#new-brands` },
    ]);
  });
});

describe('an engine’s note (F7-09)', () => {
  const four = ['Alder', 'Brindle', 'Corvana', 'Dunes'].map((name) => ({ id: name, name }));

  it('says what changed and for whom alerts were held', () => {
    const note = engineChanged({ moved: 'down', projects: four });
    expect(alertWords(note, { workspace: WORKSPACE, project: null })).toMatchObject({
      text: 'its model label changed from “3.5 Flash-Lite” to “4 Hydrogen”. Every tracked brand fell on it in the same check. Share-of-voice alerts were held for 4 projects in this check.',
      links: [{ label: 'See your projects', path: `/w/${WORKSPACE}/projects` }],
    });
  });

  it('says how much of the answers moved, when another model took over a part of them', () => {
    const note = engineChanged({
      model: { label: '4 Hydrogen', now: 0.4, before: 0.05, previous: '3.5 Flash-Lite' },
    });
    expect(alertWords(note, { workspace: WORKSPACE, project: null }).text).toBe(
      'its answers labelled “4 Hydrogen” went from 5% to 40% in a week. Share-of-voice alerts were held for Corvana CRM in this check.',
    );
  });
});

describe('in Slack (F7-06, SP-30)', () => {
  const to = { appUrl: 'https://app.example.com', workspace: WORKSPACE };

  it('carries the same words, with links and no buttons', () => {
    const { text, blocks } = slackContent(compose([tell(sovDrop()), tell(newRival())]), to);
    expect(text).toBe(
      'Corvana CRM · Google AI Mode: Share of voice fell from 18% to 9% this week. Normal weekly swing is about 4 points.\n' +
        'Corvana CRM: A new brand, Ledgerly, appeared in 16 of 294 answers (5.4%) across 6 prompts, after staying under 1% for 4 weeks.',
    );
    const sections = blocks.filter((block) => block.type === 'section') as { text: { text: string } }[];
    expect(sections).toHaveLength(2);
    expect(sections[0]?.text.text).toContain(
      `<https://app.example.com/w/${WORKSPACE}/projects/${PROJECT.id}/answers?week=2026-11-30&amp;engine=ai_mode|See the answers>`,
    );
    expect(sections[1]?.text.text).toContain('*Add it as a rival?*');
    expect(JSON.stringify(blocks)).not.toContain('"button"');
  });

  it('lets no name become a link, a mention or a format', () => {
    const odd = { id: 'x', name: 'A <!channel> & *B* <https://evil.example|here>' };
    const { text, blocks } = slackContent(compose([tell(sovDrop(), odd)]), to);
    expect(text).toContain('A &lt;!channel&gt; &amp; *B* &lt;https://evil.example|here&gt;');
    const json = JSON.stringify(blocks);
    expect(json).not.toContain('<!channel>');
    expect(json).not.toContain('<https://evil.example');
    expect(json).not.toContain('*B*');
  });

  it('keeps a storm within Slack’s limits and points to the rest', () => {
    const sheet = Array.from({ length: 50 }, (_, index) => ({
      id: `f${index}`,
      field: 'other' as const,
      value: `${index} ${'z&'.repeat(240)}`,
    }));
    const storm = Array.from({ length: 60 }, (_, index) =>
      tell(wrongFact({ field: 'other', quote: 'x&'.repeat(2500), sheet }), {
        id: `p${index}`,
        name: `Client ${index} ${'y'.repeat(500)}`,
      }),
    );
    const { text, blocks } = slackContent(compose(storm), to);
    expect(blocks.length).toBeLessThanOrEqual(50);
    expect(text.length).toBeLessThanOrEqual(3000);
    for (const block of blocks as { text?: { text: string } }[]) {
      expect(block.text?.text.length ?? 0).toBeLessThanOrEqual(3000);
      // Whatever is cut, no link is.
      if (block.text?.text.includes('<https://')) expect(block.text.text.endsWith('>')).toBe(true);
    }
    expect(JSON.stringify(blocks)).toContain('40 more alerts in your inbox');
  });
});

describe('an alert in a few words, for a list of them (F7-07)', () => {
  it.each([
    [sovDrop(), 'Google AI Mode 18% → 9%'],
    [sovDrop({}, null), 'All engines 18% → 9%'],
    [newRival(), 'Ledgerly'],
    [wrongFact(), 'ChatGPT: “₹499 a month”'],
    [engineChanged(), 'Gemini'],
  ])('%#: %s', (finding, words) => {
    expect(shortWords(finding)).toBe(words);
  });

  it('cuts a long claim', () => {
    const words = shortWords(wrongFact({ claim: 'a very long claim '.repeat(8).trim() }));
    expect(words.length).toBeLessThan(75);
    expect(words).toMatch(/…”$/);
  });
});
