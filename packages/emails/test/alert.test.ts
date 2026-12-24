import { describe, expect, it } from 'vitest';
import { alertEmail, type AlertEmailInput } from '../src/index';

const base: AlertEmailInput = {
  productName: 'CiteQuotient',
  subject: 'Corvana CRM: share of voice fell on Google AI Mode',
  intro: null,
  items: [
    {
      head: 'Corvana CRM · Google AI Mode',
      text: 'Share of voice fell from 18% to 9% this week. Normal weekly swing is about 4 points. PipeLoop gained 6 prompts.',
      ask: null,
      links: [
        {
          label: 'See the answers',
          url: 'https://app.example.com/w/1/projects/2/answers?week=2026-11-30&engine=ai_mode',
        },
        { label: 'Competitors', url: 'https://app.example.com/w/1/projects/2/competitors' },
      ],
    },
  ],
  more: 0,
  basis: 'A share-of-voice drop is judged against the previous 4 checks.',
  insteadOfSlack: null,
  listed: true,
  inboxUrl: 'https://app.example.com/w/1/alerts',
  settingsUrl: 'https://app.example.com/w/1/alerts?tab=rules',
};

describe('alertEmail (F7-06, step 14 section 4.4)', () => {
  it('carries the numbers, the normal swing and a link to the evidence', () => {
    const email = alertEmail(base);
    expect(email.subject).toBe('Corvana CRM: share of voice fell on Google AI Mode');
    for (const part of [email.text, email.html]) {
      expect(part).toContain('Share of voice fell from 18% to 9% this week.');
      expect(part).toContain('Normal weekly swing is about 4 points.');
      expect(part).toContain('See the answers');
    }
    expect(email.text).toContain(
      'See the answers: https://app.example.com/w/1/projects/2/answers?week=2026-11-30&engine=ai_mode',
    );
    expect(email.html).toContain('answers?week=2026-11-30&amp;engine=ai_mode"');
    expect(email.text).toContain('Manage alerts: https://app.example.com/w/1/alerts?tab=rules');
    expect(email.text.endsWith('— CiteQuotient')).toBe(true);
  });

  it('asks what the alert asks', () => {
    const [item] = base.items;
    const email = alertEmail({ ...base, items: [{ ...item!, ask: 'Add it as a rival?' }] });
    expect(email.html).toContain('<b>Add it as a rival?</b>');
    expect(email.text).toContain('PipeLoop gained 6 prompts. Add it as a rival?');
  });

  it('is one email for a digest, and points to the inbox for the rest', () => {
    const [item] = base.items;
    const email = alertEmail({
      ...base,
      subject: '12 alerts for 2 clients',
      intro: '12 alerts for 2 clients: Brindle Pet Foods and Corvana CRM.',
      items: [{ ...item!, head: 'Brindle Pet Foods' }, item!],
      more: 10,
    });
    expect(email.text.indexOf('12 alerts for 2 clients:')).toBe(0);
    expect(email.text.indexOf('Brindle Pet Foods\n')).toBeLessThan(
      email.text.indexOf('Corvana CRM · Google'),
    );
    expect(email.text).toContain('10 more in your inbox: https://app.example.com/w/1/alerts');
    expect(email.text).toContain('you are on the list for these alerts');
  });

  it('says why it is no Slack message, and why its reader gets it', () => {
    const email = alertEmail({ ...base, insteadOfSlack: 'the channel is archived', listed: false });
    for (const part of [email.text, email.html]) {
      expect(part).toContain('Sent by email because the channel is archived.');
      expect(part).toContain('you run this workspace and nobody is on the list for these alerts');
    }
    expect(alertEmail(base).text).not.toContain('Sent by email because');
  });

  it('escapes names and quotes people and engines wrote', () => {
    const [item] = base.items;
    const email = alertEmail({
      ...base,
      subject: 'A\r\nBcc: x@example.com',
      items: [{ ...item!, head: '<b>Corvana</b>', text: 'ChatGPT says “<script>alert(1)</script>”' }],
    });
    expect(email.subject).toBe('A Bcc: x@example.com');
    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('&lt;b&gt;Corvana&lt;/b&gt;');
  });
});
