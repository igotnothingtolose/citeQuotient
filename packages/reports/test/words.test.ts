import { describe, expect, it } from 'vitest';
import {
  addressWords,
  askedWords,
  datedDay,
  dayBeside,
  dayList,
  factWord,
  longDay,
  openQuestions,
  periodWords,
  quote,
  reportTitle,
  shortDay,
} from '../src';
import { daysAsked, languageWords } from '../src/method';

describe('a report’s dates', () => {
  it('are UTC days, with three letters for every month', () => {
    expect(shortDay('2026-09-17')).toBe('17 Sep');
    expect(datedDay('2026-09-17')).toBe('17 Sep 2026');
    expect(longDay('2026-12-01')).toBe('1 December 2026');
    expect(shortDay('2026-11-01')).toBe('1 Nov');
  });

  it('name the year only beside days of another one', () => {
    expect(dayBeside('2026-12-20', '2026-11-01')).toBe('20 Dec');
    expect(dayBeside('2027-01-10', '2026-11-01')).toBe('10 Jan 2027');
  });

  it('are listed with their month and year once', () => {
    expect(dayList(['2026-11-05', '2026-11-12', '2026-11-19', '2026-11-26'])).toBe(
      '5, 12, 19 and 26 November 2026',
    );
    expect(dayList(['2026-11-05', '2026-10-29'])).toBe('29 October and 5 November 2026');
    expect(dayList(['2026-12-31', '2027-01-07'])).toBe('31 December 2026 and 7 January 2027');
    expect(dayList(['2026-11-05'])).toBe('5 November 2026');
    expect(dayList([])).toBe('');
  });

  it('say on which days the questions were asked', () => {
    const on = (...days: string[]) => daysAsked(days.map((checked_on) => ({ checked_on })));
    expect(on('2026-11-05', '2026-11-05', '2026-11-12')).toBe('every Thursday: 5 and 12 November 2026');
    expect(on('2026-11-05')).toBe('on 5 November 2026');
    expect(on('2026-11-03', '2026-11-05')).toBe('on 3 and 5 November 2026');
    expect(on(...Array.from({ length: 30 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`))).toBe(
      'on 30 days from 1 November 2026 to 30 November 2026',
    );
    expect(on()).toBe('on no day');
  });
});

describe('a report’s period', () => {
  it('is a month beside the month before', () => {
    expect(periodWords({ kind: 'monthly', from: '2026-11-01', to: '2026-12-01' }, false)).toEqual({
      label: 'November 2026',
      now: 'November',
      before: 'October',
      during: 'in November',
      earlier: 'in October',
    });
    // January's month before is December, of the year before.
    expect(periodWords({ kind: 'monthly', from: '2027-01-01', to: '2027-02-01' }, true)).toMatchObject({
      before: 'December',
      during: 'in January so far',
    });
  });

  it('is a week by its days', () => {
    expect(periodWords({ kind: 'weekly', from: '2026-11-30', to: '2026-12-07' }, false)).toEqual({
      label: '30 Nov to 6 Dec 2026',
      now: 'This week',
      before: 'Last week',
      during: 'this week',
      earlier: 'last week',
    });
    expect(periodWords({ kind: 'weekly', from: '2026-12-28', to: '2027-01-04' }, false).label).toBe(
      '28 Dec 2026 to 3 Jan 2027',
    );
  });
});

describe('a report’s title', () => {
  const november = { kind: 'monthly', from: '2026-11-01' } as const;
  const week = { kind: 'weekly', from: '2026-11-30' } as const;

  it('names its month, or its week by the Monday, so it reads the same before it is made', () => {
    expect(reportTitle(november)).toBe('November 2026 report');
    expect(reportTitle(week)).toBe('Weekly summary · week of 30 Nov');
  });

  it('says that it is a client’s first, or that its period is not over', () => {
    expect(reportTitle(november, { baseline: true })).toBe('November 2026 baseline report');
    expect(reportTitle(november, { soFar: true })).toBe('November 2026 report so far');
    expect(reportTitle(week, { soFar: true })).toBe('Weekly summary · week of 30 Nov so far');
  });
});

describe('a report’s phrases', () => {
  it('count questions in the singular and the plural', () => {
    expect(openQuestions(25, 'Corvana')).toBe('25 questions that don’t name Corvana');
    expect(openQuestions(1, 'Corvana')).toBe('1 question that doesn’t name Corvana');
    expect(askedWords(25, 'Corvana')).toBe('25 questions that don’t name Corvana, on 4 engines, 3 runs each');
  });

  it('name languages in the product’s order', () => {
    expect(languageWords([{ language: 'hinglish' }, { language: 'en' }, { language: 'hi' }])).toBe(
      'English, Hindi and Hinglish',
    );
  });

  it('turn quotation marks inside a quotation into single ones', () => {
    expect(quote('Get listed on “Top 10 CRM tools”')).toBe('“Get listed on ‘Top 10 CRM tools’”');
  });

  it('write an address as people do', () => {
    expect(addressWords('https://www.corvana.com/pricing/?utm_source=x#plans')).toBe('corvana.com/pricing');
    expect(addressWords('http://corvana.com/')).toBe('corvana.com');
  });

  it('call a wrong fact by its kind', () => {
    expect(factWord('price')).toBe('price');
    expect(factWord('other')).toBe('fact');
  });
});
