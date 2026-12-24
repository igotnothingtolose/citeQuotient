import { describe, expect, it } from 'vitest';
import { pausedEmail, type PausedEmailInput } from '../src/index';

const base: PausedEmailInput = {
  product: 'CiteQuotient',
  workspaceName: 'Northlight Digital',
  address: 'priya@corvana.example',
  reason: 'bounced',
  projects: ['Corvana CRM'],
  detail: '550 5.1.1 The email account that you tried to reach does not exist',
  url: 'https://app.example.com/w/1/projects/2/reports',
};

describe('pausedEmail (F6-14, step 13 section 4.9)', () => {
  it('tells the agency which address, whose reports, why, and what to do', () => {
    const email = pausedEmail(base);
    expect(email.subject).toBe('Reports to priya@corvana.example came back: we paused them');
    expect(email.text).toContain(
      'An email with a report for Corvana CRM could not be delivered to priya@corvana.example, so we paused that address in every project of Northlight Digital.',
    );
    expect(email.text).toContain(
      'The mail server said: 550 5.1.1 The email account that you tried to reach does not exist',
    );
    expect(email.text).toContain('resume it on the Reports page');
    expect(email.text).toContain('Open the Reports page: https://app.example.com/w/1/projects/2/reports');
    expect(email.html).toContain('href="https://app.example.com/w/1/projects/2/reports"');
  });

  it('promises no way back from a complaint, because there is none', () => {
    const email = pausedEmail({ ...base, reason: 'complained', detail: null });
    expect(email.subject).toBe('priya@corvana.example marked a report as spam: we paused its reports');
    expect(email.text).toContain('We will not email it again.');
    expect(email.text).not.toMatch(/resume|start .* again|mail server said/i);
  });

  it('names every project the address was getting reports for', () => {
    const email = pausedEmail({ ...base, projects: ['Corvana CRM', 'Alder Academy', 'Brightpath'] });
    expect(email.text).toContain('a report for Corvana CRM, Alder Academy and Brightpath could not');
  });

  it('escapes and shortens what the server said', () => {
    const email = pausedEmail({ ...base, detail: `<img src=x onerror=alert(1)>\r\n${'long '.repeat(200)}` });
    expect(email.html).not.toContain('<img');
    expect(email.html).toContain('&lt;img src=x');
    expect(email.text.length).toBeLessThan(1_000);
  });
});
