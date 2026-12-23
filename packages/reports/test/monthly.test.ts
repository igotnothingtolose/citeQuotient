import { describe, expect, it } from 'vitest';
import { buildMonthlyReport, type MonthlyInput, type MonthlyReport } from '../src';
import {
  BRISKLY,
  fix,
  monthOf,
  oldPrice,
  PIPELOOP,
  questions,
  thursdays,
  world,
  type Asked,
  type RunAt,
  type Said,
} from './world';

// Step 13 sections 4.2, 4.4 and 4.9: the full report of a month, from its answers.

const made = (input: MonthlyInput): MonthlyReport => {
  const built = buildMonthlyReport(input);
  if ('failure' in built) throw new Error(built.failure);
  return built.report;
};
const metric = (report: MonthlyReport, name: string) => report.metrics.find((line) => line.metric === name)!;

const BRANDED: Asked[] = [
  { id: 'b1', text: 'Corvana vs PipeLoop', branded: true },
  { id: 'b2', text: 'How much does Corvana CRM cost?', branded: true },
];
/** 25 questions that do not name the client, and 2 that do. */
const ASKED = [...questions(25), ...BRANDED];
const ALL_AUTUMN = thursdays('2026-09-17', '2026-11-26');

/**
 * Of the 25 questions the client is named on the first 5 up to October, and on the first 10 from
 * November, in every run on every engine: 20% then 40% of answers. PipeLoop is named in all of them.
 */
const say = ({ question, index, day }: RunAt): Said => {
  if (question.branded)
    return {
      place: 1,
      sentiment: 'positive',
      phrases: ['good value'],
      cites: ['https://corvana.com/pricing'],
    };
  const named = index < (day < '2026-11-01' ? 5 : 10);
  return {
    ...(named ? { place: 2, sentiment: 'positive' as const, phrases: ['affordable'] } : {}),
    rivals: [PIPELOOP],
    cites: named ? ['https://corvana.com/pricing', 'https://g2.com/crm'] : ['https://g2.com/crm'],
  };
};
const AUTUMN = world(ASKED, ALL_AUTUMN, say);
const NOVEMBER_REPORT = made(monthOf(AUTUMN));

describe('a month’s report', () => {
  const report = NOVEMBER_REPORT;

  it('says what it is, in the words of its month', () => {
    expect(report).toMatchObject({
      kind: 'monthly',
      from: '2026-11-01',
      to: '2026-12-01',
      soFar: false,
      baseline: false,
      title: 'November 2026 report',
      eyebrow: 'Monthly report · November 2026',
      headline: 'Share of voice rose from 17% to 29% in November',
      subline: 'Corvana CRM · 27 tracked questions · 4 engines · India, English',
      asked: '25 questions that don’t name Corvana, on 4 engines, 3 runs each',
      periods: { now: 'November', before: 'October' },
    });
  });

  it('counts the questions that do not name the client, and those alone (F6-05)', () => {
    // November: 4 Thursdays × 25 questions × 4 engines × 3 runs = 1,200 answers, 40% of them naming
    // the client, always with PipeLoop: 480 of 1,680 brand mentions. October: 5 Thursdays, 20%.
    expect(metric(report, 'mention_rate')).toMatchObject({
      now: { text: '40.0%', range: '40.0% to 40.0%' },
      before: { text: '20.0%' },
      change: '+20.0 points',
      verdict: 'real_change',
      pill: { text: 'Real change', tone: 'better' },
      basis: '1,200 valid answers of 1,200',
    });
    expect(metric(report, 'share_of_voice').now.text).toBe('28.6%');
    expect(metric(report, 'share_of_voice').before?.text).toBe('16.7%');
    expect(metric(report, 'average_position')).toMatchObject({
      now: { text: '2.0' },
      change: 'no change',
      verdict: 'within_normal_swing',
    });
    expect(metric(report, 'citation_rate').now.text).toBe('40.0%');
    expect(report.basis).toBe(
      'Based on 1,200 of 1,200 answers in November and 1,500 of 1,500 answers in October, from 3 runs per question on each engine every week.',
    );
  });

  it('tells each engine’s share of voice, and which moved', () => {
    expect(report.engines.map((line) => [line.engine, line.before?.text, line.now.text])).toEqual([
      ['chatgpt', '16.7%', '28.6%'],
      ['gemini', '16.7%', '28.6%'],
      ['ai_overview', '16.7%', '28.6%'],
      ['ai_mode', '16.7%', '28.6%'],
    ]);
    expect(report.engineNote).toMatch(
      /^A real change on ChatGPT, Gemini, Google AI Overviews and Google AI Mode\.$/,
    );
  });

  it('lists what was won, each with an answer that shows it (F6-13)', () => {
    // Questions 6 to 10 went from no run to all three, on four engines each.
    expect(report.moves).toMatchObject({ compared: 100, won: 20, lost: 0, unsettled: 0, losses: [] });
    expect(report.moves?.wins).toHaveLength(5);
    expect(report.moves?.wins[0]).toEqual({
      text: 'Question 6',
      language: 'en',
      engines: ['chatgpt', 'gemini', 'ai_overview', 'ai_mode'].map((engine) => ({
        engine,
        answer: `q6/2026-11-26/${engine}/1`,
      })),
    });
    expect(report.evidence).toHaveLength(20);
    expect(new Set(report.evidence).size).toBe(20);
  });

  it('describes every brand, the most named first', () => {
    expect(report.brands).toEqual([
      expect.objectContaining({
        name: 'PipeLoop',
        client: false,
        share: expect.objectContaining({ text: '71.4%' }) as unknown,
      }),
      expect.objectContaining({
        name: 'Corvana',
        client: true,
        positive: expect.objectContaining({ text: '100%' }) as unknown,
        phrases: [{ text: 'affordable', count: 480 }],
      }),
      expect.objectContaining({
        name: 'Briskly',
        share: expect.objectContaining({ text: '0.0%' }) as unknown,
      }),
    ]);
  });

  it('keeps the questions that name the client apart', () => {
    // 2 questions × 4 Thursdays × 12 answers, all of them naming it.
    expect(report.branded).toMatchObject({
      questions: [
        { text: 'Corvana vs PipeLoop', language: 'en' },
        { text: 'How much does Corvana CRM cost?', language: 'en' },
      ],
      named: { text: '96 of 96' },
      namedShare: '100%',
      phrases: [{ text: 'good value', count: 96 }],
      wrong: [],
    });
  });

  it('names the client’s most cited pages, over the same answers as the metrics', () => {
    // 480 of November's 1,680 citations; 300 of October's 1,800.
    expect(report.cited.share).toMatchObject({ now: { text: '28.6%' }, before: { text: '16.7%' } });
    expect(report.cited.pages).toEqual([
      {
        url: 'https://corvana.com/pricing',
        label: 'corvana.com/pricing',
        answers: 480,
        engines: 4,
        change: 180,
        verdict: 'real_change',
      },
    ]);
  });

  it('draws the weeks up to the month’s last check', () => {
    expect(report.trend.weeks.map((week) => week.on)).toEqual(ALL_AUTUMN);
    expect(report.trend).toMatchObject({ from: '2026-11-01', to: '2026-11-26', period: 'November' });
    expect(report.trend.weeks.at(-1)?.text).toBe('28.6%');
  });

  it('writes its summary from its own numbers until a model has', () => {
    expect(report.summary).toEqual({
      by: 'template',
      instead: 'no_model',
      sentences: [
        'Corvana’s share of voice rose from 16.7% in October to 28.6% in November, a real change.',
        'By engine, the real changes were ChatGPT (16.7% to 28.6%), Gemini (16.7% to 28.6%), Google AI Overviews (16.7% to 28.6%) and Google AI Mode (16.7% to 28.6%).',
        'Its mention rate rose from 20.0% in October to 40.0% in November, a real change.',
        'Corvana won 20 question-engine pairs and lost 0.',
      ],
    });
  });

  it('says how it measured', () => {
    expect(report.method).toEqual([
      '25 questions that don’t name Corvana × 4 engines × 3 runs, checked every Thursday: 5, 12, 19 and 26 November 2026. 1,200 of 1,200 answers returned: ChatGPT 300, Gemini 300, AI Overviews 300 and AI Mode 300. Asked from India, desktop, in English. 2 questions that name Corvana are tracked too and reported on page 3, outside the headline numbers. Models as the engines name them: ChatGPT gpt-6. Gemini, AI Overviews and AI Mode do not say which model answers.',
      expect.stringMatching(
        /^Ranges show the lowest and highest of the 3 runs\. The band on the chart is a 95% bootstrap interval, .* 1,000 times\. A change is called real only when a statistical test of November against October, adjusted for repeat runs \(design effect 2\.2\), clears 95% confidence; anything less is within normal swing\. Before and after shows what moved on an action’s target questions; it does not prove the action alone caused it\.$/,
      ),
    ]);
  });
});

describe('the edge cases of section 4.9', () => {
  it('makes a baseline of a first month, without a change anywhere (F6-14)', () => {
    const first = made(monthOf(world(ASKED, thursdays('2026-11-19', '2026-11-26'), say)));
    expect(first).toMatchObject({
      baseline: true,
      title: 'November 2026 baseline report',
      eyebrow: 'Baseline report · November 2026',
      headline: 'Baseline: Corvana named in 40.0% of answers',
      moves: null,
      engineNote: 'The four engines side by side, each over its own answers.',
      basis: 'Based on 600 of 600 answers in November, from 3 runs per question on each engine every week.',
    });
    for (const line of [...first.metrics, ...first.engines, first.cited.share])
      expect(line).toMatchObject({ before: null, change: null, verdict: null, pill: null });
    expect(first.cited.pages[0]).toMatchObject({ change: null, verdict: null });
    expect(first.summary.sentences).toEqual([
      'This is Corvana’s baseline report.',
      'Corvana is named in 40.0% of answers to 25 questions that don’t name it, with a share of voice of 28.6%.',
      'Changes and verdicts start once there are two checks to compare.',
    ]);
    expect(first.method[1]).toContain('Changes and verdicts start with the next report');
  });

  it('leaves a gap where a week was missed, and says so', () => {
    const missed = world(
      ASKED,
      ALL_AUTUMN.filter((day) => day !== '2026-11-12'),
      say,
    );
    const { trend, events, method } = made(monthOf(missed));
    expect(trend.weeks).toHaveLength(ALL_AUTUMN.length);
    expect(trend.weeks.find((week) => week.on === '2026-11-12')).toEqual({
      on: '2026-11-12',
      value: null,
      low: null,
      high: null,
      text: 'Not checked',
      range: null,
    });
    expect(events).toContainEqual({
      letter: 'A',
      on: '2026-11-12',
      day: '12 Nov',
      text: 'Not checked this week, so the line has a gap and nothing is compared with it.',
    });
    expect(trend.label).toContain('One week has no number.');
    expect(method[0]).toContain('checked every Thursday: 5, 19 and 26 November 2026');
  });

  it('marks a change of model on the chart and in “What changed” (SP-36)', () => {
    const changed = world(ASKED, ALL_AUTUMN, (at) => ({
      ...say(at),
      ...(at.engine === 'gemini' ? { model: at.day < '2026-11-19' ? 'gemini-3-pro' : 'gemini-3.5-pro' } : {}),
    }));
    const report = made(monthOf(changed));
    expect(report.events).toEqual([
      {
        letter: 'A',
        on: '2026-11-19',
        day: '19 Nov',
        text: 'Gemini’s model label changed from gemini-3-pro to gemini-3.5-pro.',
      },
    ]);
    expect(report.method[0]).toContain('Gemini gemini-3-pro and gemini-3.5-pro');
  });

  it('says by name whom a question names from now on, and why the numbers restart (F2-03)', () => {
    const [first, ...rest] = questions(25);
    const marked = [{ ...first!, branded: (day: string) => day >= '2026-11-12' }, ...rest];
    const report = made(monthOf(world(marked, ALL_AUTUMN, say)));
    expect(report.events).toEqual([
      expect.objectContaining({
        day: '12 Nov',
        text: '“Question 1” now names Corvana and left the headline. The headline numbers restart here.',
      }),
    ]);
    // Its answers count where it stood when they were asked for.
    expect(metric(report, 'mention_rate').basis).toBe('1,164 valid answers of 1,164');
    expect(report.branded?.named.text).toBe('36 of 36');
  });

  it('says a wrong fact is gone, and since when (F2-14)', () => {
    const withOldPrice = (until: string) =>
      world(ASKED, ALL_AUTUMN, (at) => ({
        ...say(at),
        ...(at.question.id === 'b2' && at.engine === 'chatgpt' && at.day <= until
          ? { claims: [oldPrice()] }
          : {}),
      }));
    const gone = made(monthOf(withOldPrice('2026-11-19')));
    expect(gone.branded?.wrong).toEqual([
      {
        field: 'Price',
        claim: '₹499 a month',
        engine: 'chatgpt',
        gone: true,
        note: 'not seen on ChatGPT since 19 Nov',
        answer: 'b2/2026-11-19/chatgpt/1',
      },
    ]);
    expect(gone.events).toEqual([
      {
        letter: 'A',
        on: '2026-11-19',
        day: '19 Nov',
        text: 'The last day ChatGPT gave a wrong price, “₹499 a month”.',
      },
    ]);
    expect(gone.evidence).toContain('b2/2026-11-19/chatgpt/1');

    const still = made(monthOf(withOldPrice('2026-11-26')));
    expect(still.branded?.wrong?.[0]).toMatchObject({
      gone: false,
      note: '3 of 3 runs on ChatGPT, last on 26 Nov',
    });
    expect(still.events).toEqual([]);
  });

  it('says that wrong facts were not checked when the client has confirmed none (SP-35)', () => {
    expect(made(monthOf(AUTUMN, { facts: false })).branded?.wrong).toBeNull();
  });

  it('has no panel for questions that name the client when none is tracked', () => {
    expect(made(monthOf(world(questions(25), ALL_AUTUMN, say))).branded).toBeNull();
  });

  it('compares nothing with a month that was not checked, and is no baseline then', () => {
    // Tracked in September, paused all October.
    const paused = world(
      ASKED,
      [...thursdays('2026-09-17', '2026-09-24'), ...thursdays('2026-11-05', '2026-11-26')],
      say,
    );
    const report = made(monthOf(paused));
    expect(report.baseline).toBe(false);
    expect(report.headline).toBe('Share of voice was 28.6% in November');
    expect(metric(report, 'mention_rate')).toMatchObject({
      before: { text: 'Not checked', value: null },
      change: null,
      verdict: null,
      pill: { text: 'No comparison' },
    });
    expect(report.moves).toMatchObject({ compared: 0, won: 0, lost: 0 });
    expect(report.cited.pages[0]).toMatchObject({ change: null, verdict: null });
    expect(report.summary.sentences.join(' ')).not.toMatch(/October|won|real change/);
  });

  it('is worded “so far” while its month is running (F6-06)', () => {
    const report = made(
      monthOf(AUTUMN, {
        soFar: true,
        madeAt: new Date('2026-11-20T10:00:00Z'),
        checks: AUTUMN.checks.filter(
          (check) => check.checked_on >= '2026-11-01' && check.checked_on < '2026-11-20',
        ),
      }),
    );
    expect(report).toMatchObject({
      title: 'November 2026 report so far',
      eyebrow: 'Monthly report · November 2026 so far',
      headline: 'Share of voice rose from 17% to 29% in November so far',
    });
    // The week of 23 November had not been checked when it was made: it is not a gap.
    expect(report.trend.weeks.at(-1)?.on).toBe('2026-11-19');
    expect(report.events).toEqual([]);
  });

  it('is not made without a single answer', () => {
    const silent = world(ASKED, ALL_AUTUMN, (at) => (at.day >= '2026-11-01' ? { missing: true } : say(at)));
    expect(buildMonthlyReport(monthOf(silent))).toEqual({ failure: 'no_answers' });
    expect(buildMonthlyReport(monthOf(AUTUMN, { checks: [] }))).toEqual({ failure: 'no_answers' });
  });

  it('counts a question asked every day as much as a weekly one (S06-06)', () => {
    const days = Array.from({ length: 30 }, (_, index) => `2026-11-${String(index + 1).padStart(2, '0')}`);
    // One daily question the client is always named on, in a project asked weekly on 9 others.
    const weekly = world(questions(9), thursdays('2026-11-05', '2026-11-26'), () => ({ rivals: [BRISKLY] }));
    const daily = world([{ id: 'd1', text: 'Asked daily', daily: true }], days, () => ({ place: 1 }));
    const report = made(
      monthOf(weekly, {
        checks: [...weekly.checks, ...daily.checks],
        questions: [...monthOf(weekly).questions, { id: 'd1', text: 'Asked daily', language: 'en' }],
      }),
    );
    // Its 30 days count as the last 3 of each of 6 calendar weeks at most, not as 30 checks.
    const { basis } = metric(report, 'mention_rate');
    expect(basis).toMatch(/^4\d\d valid answers of 4\d\d$/);
    expect(report.method[0]).toContain(
      '1 question is asked every day and counts with the last 3 days of each week',
    );
  });
});

describe('a report once it is made (SP-27)', () => {
  it('does not change when later checks come in', () => {
    const later = world(ASKED, thursdays('2026-09-17', '2026-12-24'), (at) =>
      at.day >= '2026-12-01' ? { rivals: [PIPELOOP] } : say(at),
    );
    expect(made(monthOf(later))).toEqual(NOVEMBER_REPORT);
  });

  it('is plain data, the same after it was stored', () => {
    expect(JSON.parse(JSON.stringify(NOVEMBER_REPORT))).toEqual(NOVEMBER_REPORT);
  });

  it('holds no address of the client’s people, no agency and no price of ours', () => {
    const text = JSON.stringify(
      made(
        monthOf(AUTUMN, {
          fixes: [fix({ owner: 'Agency developer', status: 'won', won_at: '2026-11-20T10:00:00Z' })],
        }),
      ),
    );
    expect(text).not.toMatch(/@|citequotient|micros|workspace/i);
  });
});
