import { describe, expect, it } from 'vitest';
import { reportEmailWords, reportFileName, type ClientReport } from '../src';
import { SAMPLE_MONTHLY, SAMPLE_WEEKLY } from '../src/sample';

// F6-10: what the email that brings a report says of it, from the frozen report alone (SP-34).

const monthly = (changes: Partial<ClientReport> = {}) =>
  ({ ...SAMPLE_MONTHLY, ...changes }) as unknown as ClientReport;
const weekly = (changes: Partial<ClientReport> = {}) =>
  ({ ...SAMPLE_WEEKLY, ...changes }) as unknown as ClientReport;

describe('the words of a report’s email', () => {
  it('announce the month, its headline as a real change, and what it rests on', () => {
    expect(reportEmailWords(monthly())).toEqual({
      subject: 'Your November AI visibility report for Corvana CRM',
      ready: 'your November report is ready',
      sentence: 'Share of voice rose from 11% to 14% in November, a real change.',
      basis: 'Counted over 25 questions that don’t name Corvana, on 4 engines, 3 runs each.',
    });
  });

  it('claim no change the report does not claim', () => {
    for (const headline of [
      'Share of voice was 14% in November, within normal swing',
      'Share of voice held at 14% in November',
      'Too few answers in November for a number',
    ])
      expect(reportEmailWords(monthly({ headline })).sentence).toBe(`${headline}.`);
    expect(
      reportEmailWords(monthly({ baseline: true, headline: 'Baseline: Corvana named in 13.0% of answers' })),
    ).toMatchObject({
      subject: 'Your November AI visibility baseline report for Corvana CRM',
      ready: 'your November baseline report is ready',
      sentence: 'Baseline: Corvana named in 13.0% of answers.',
    });
  });

  it('say so when the month is still running', () => {
    expect(reportEmailWords(monthly({ soFar: true }))).toMatchObject({
      subject: 'Your AI visibility report for Corvana CRM: November so far',
      ready: 'your report on November so far is ready',
    });
  });

  it('name the week of a weekly summary, whose headline speaks for itself', () => {
    const words = reportEmailWords(weekly({ headline: 'Mention rate rose to 48.0%, a real change' }));
    expect(words.sentence).toBe('Mention rate rose to 48.0%, a real change.');
    expect(words.subject).toMatch(/^Your AI visibility summary for Corvana CRM: week of \d{1,2} \w{3}$/);
    expect(words.ready).toMatch(/^your summary of the week of \d{1,2} \w{3} is ready$/);
    expect(reportEmailWords(weekly({ soFar: true })).subject).toMatch(/ so far$/);
  });
});

describe('the name of the PDF', () => {
  it('is the client and the report', () => {
    expect(reportFileName(SAMPLE_MONTHLY)).toBe('Corvana CRM - November 2026 report.pdf');
  });

  it('holds nothing a file system or a header would trip over, in any script', () => {
    expect(reportFileName({ client: 'A/B: "C"\r\n<d>', title: 'November 2026 report' })).toBe(
      'A B C d - November 2026 report.pdf',
    );
    expect(reportFileName({ client: 'कोरवाना', title: 'November 2026 report' })).toBe(
      'कोरवाना - November 2026 report.pdf',
    );
    expect(reportFileName({ client: 'x'.repeat(400), title: 'y' })).toHaveLength(154);
  });
});
