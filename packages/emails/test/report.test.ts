import { describe, expect, it } from 'vitest';
import { reportEmail, type ReportEmailInput } from '../src/index';

const base: ReportEmailInput = {
  sender: {
    name: 'Northlight Digital',
    accent: '#3a49b8',
    footer: 'Northlight Digital · Pune · northlight.example',
  },
  client: 'Corvana CRM',
  recipient: 'Meera Kulkarni',
  subject: 'Your November AI visibility report for Corvana CRM',
  ready: 'your November report is ready',
  sentence: 'Share of voice rose from 11% to 14% in November, a real change.',
  basis: 'Counted over 25 questions that don’t name Corvana, on 4 engines, 3 runs each.',
  reportUrl: 'https://app.example.com/r/northlight/abc_DEF-123',
  unsubscribeUrl: 'https://app.example.com/u/xyz_987',
  pdfAttached: true,
};

describe('reportEmail (F6-10, step 13 section 4.5)', () => {
  it('says what is ready, what it found, over what, and opens it with one button', () => {
    const email = reportEmail(base);
    expect(email.subject).toBe('Your November AI visibility report for Corvana CRM');
    expect(email.text.split('\n\n').slice(0, 4)).toEqual([
      'Hi Meera Kulkarni, your November report is ready. Share of voice rose from 11% to 14% in November, a real change.',
      'Counted over 25 questions that don’t name Corvana, on 4 engines, 3 runs each.',
      'Open the report: https://app.example.com/r/northlight/abc_DEF-123',
      'The same report is attached as a PDF.',
    ]);
    expect(email.html).toContain('href="https://app.example.com/r/northlight/abc_DEF-123"');
    expect(email.html).toContain('>Open the report</a>');
    expect(email.html).toContain('Counted over 25 questions');
  });

  it('greets a reader without a name, and speaks of a PDF only when there is one', () => {
    const email = reportEmail({ ...base, recipient: null, pdfAttached: false });
    expect(email.text).toMatch(/^Hello, your November report is ready\./);
    expect(email.text).not.toContain('PDF');
    expect(email.html).not.toContain('PDF');
  });

  it('lets the reader stop it, in the words and in the page (F6-14)', () => {
    const email = reportEmail(base);
    expect(email.text).toContain('Stop these emails: https://app.example.com/u/xyz_987');
    expect(email.html).toContain('<a href="https://app.example.com/u/xyz_987"');
    expect(email.text).toContain('forward it only to people who may see them');
  });

  it('is the agency’s alone: its name, colour and footer, no image and nothing of ours (F6-15)', () => {
    const { subject, html, text } = reportEmail(base);
    for (const part of [subject, html, text]) expect(part).not.toMatch(/cite\s*quotient/i);
    expect(html).not.toMatch(/<img|<script|<link|url\(/i);
    expect(html).toContain('border-top:4px solid #3a49b8');
    expect(html).toContain('background:#3a49b8');
    expect(html).toContain('Northlight Digital · Pune · northlight.example');
  });

  it('signs with the sender’s name when it has no footer', () => {
    const email = reportEmail({ ...base, sender: { ...base.sender, footer: null } });
    expect(email.text).toMatch(/\n\n— Northlight Digital$/);
  });

  it('takes only a colour as the colour', () => {
    const email = reportEmail({
      ...base,
      sender: { ...base.sender, accent: 'red;background:url(https://evil.example)' },
    });
    expect(email.html).not.toContain('evil.example');
    expect(email.html).toContain('background:#373c47');
  });

  it('escapes what people typed, and keeps the subject on one line', () => {
    const email = reportEmail({
      ...base,
      sender: { name: 'A & B <b>', accent: '#3a49b8', footer: '<script>alert(1)</script>' },
      client: 'Corvana\r\nBcc: someone@example.com',
      recipient: '"><img src=x>',
      subject: 'Your report for Corvana\r\nBcc: someone@example.com',
    });
    expect(email.subject).toBe('Your report for Corvana Bcc: someone@example.com');
    expect(email.html).not.toMatch(/<script|<img/);
    expect(email.html).toContain('A &amp; B &lt;b&gt;');
  });
});
