import { describe, expect, it } from 'vitest';
import { slackLostEmail, type SlackLostEmailInput } from '../src/index';

const base: SlackLostEmailInput = {
  product: 'CiteQuotient',
  workspaceName: 'Northlight Digital',
  slackName: 'Northlight',
  reason: 'our access to your Slack was revoked',
  projects: ['Corvana CRM', 'Halvora Skincare'],
  url: 'https://app.example.com/w/1/alerts?tab=rules',
};

describe('slackLostEmail (F7-06, step 14 section 4.7)', () => {
  it('tells the agency what happened, where its alerts go now, and how to have them in Slack again', () => {
    const email = slackLostEmail(base);
    expect(email.subject).toBe('Slack is disconnected: your alerts now go by email');
    expect(email.text).toContain(
      'We can no longer post alerts of Northlight Digital in Slack (Northlight): our access to your Slack was revoked.',
    );
    expect(email.text).toContain('The alerts for Corvana CRM and Halvora Skincare now go by email');
    expect(email.text).toContain('Open the Alerts page: https://app.example.com/w/1/alerts?tab=rules');
    expect(email.html).toContain('href="https://app.example.com/w/1/alerts?tab=rules"');
  });

  it('names six projects at most, and promises nothing when no alerts went there', () => {
    const many = slackLostEmail({
      ...base,
      projects: Array.from({ length: 9 }, (_, index) => `Client ${index + 1}`),
    });
    expect(many.text).toContain('for Client 1, Client 2, Client 3, Client 4, Client 5 and 4 more now go');
    const none = slackLostEmail({ ...base, projects: [] });
    expect(none.subject).toBe('Slack is disconnected');
    expect(none.text).toContain('No alerts were going there, so nothing changes for now.');
  });

  it('escapes the names people gave', () => {
    const email = slackLostEmail({ ...base, slackName: '<b>North</b>\nlight' });
    expect(email.html).toContain('&lt;b&gt;North&lt;/b&gt; light');
    expect(email.html).not.toContain('<b>North');
  });
});
