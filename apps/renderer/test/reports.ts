import { reportBranding, type AuditReport } from '@cq/audit';
import { corvanaReport } from '@cq/audit/sample';

/*
 * Reports to print: the requirements' example, and one with as much in every block as an audit can
 * give, in Hindi, with an answer far longer than its page.
 */

const product = { name: 'CiteQuotient', url: 'https://app.citequotient.com/sign-up' };

/** A red square, 2 by 2: the smallest thing that is a picture. */
export const LOGO =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==';

export const AGENCY = reportBranding({
  whiteLabel: true,
  workspaceName: 'Northlight',
  branding: {
    display_name: 'Northlight Digital',
    accent: '#3a49b8',
    logo: LOGO,
    footer: 'Northlight Digital · Bengaluru',
    cta_label: 'Book a call',
    cta_url: 'https://northlight.example/call',
  },
  product,
});
export const OURS = reportBranding({ whiteLabel: false, workspaceName: 'Solo', branding: null, product });

const QUESTIONS = [
  'छोटे व्यवसाय के लिए भारत में सबसे अच्छा CRM सॉफ़्टवेयर कौन सा है और उसकी कीमत क्या है',
  'भारत में दस लोगों की सेल्स टीम के लिए सबसे सस्ता CRM कौन सा है',
  'व्हाट्सऐप इंटीग्रेशन वाला CRM',
  'Salesmint का सबसे अच्छा विकल्प कौन सा है',
  'लीड फ़ॉलो-अप अपने आप करने वाला सॉफ़्टवेयर',
  'रियल एस्टेट एजेंट के लिए कौन सा CRM सही रहेगा और क्यों',
] as const;
export const question = (index: number): string => QUESTIONS[index % QUESTIONS.length]!;

const ANSWER = Array.from(
  { length: 30 },
  (_, index) =>
    `## ${index + 1}. PipeLoop\n\nछोटी टीमों के लिए **PipeLoop** सबसे आसान विकल्प है: इसकी कीमत ₹999 प्रति यूज़र प्रति माह से शुरू होती है और यह व्हाट्सऐप से जुड़ता है।\n\n- 14 दिन का मुफ़्त ट्रायल\n- हिंदी में सहायता`,
).join('\n\n');

export const times = <T>(length: number, make: (index: number) => T): T[] =>
  Array.from({ length }, (_, index) => make(index));

function fullest(report: AuditReport): AuditReport {
  const { shareOfVoice, lost, sources, rivalPages, wrongFacts, perception, near, branded, fixes } = report;
  const [prospect, rival, other] = shareOfVoice.rows;
  const answer = lost.rows.find((row) => row.answer)!.answer!;
  const wrong = wrongFacts.rows[0]!;
  return {
    ...report,
    language: 'hi',
    shareOfVoice: {
      ...shareOfVoice,
      note: `${shareOfVoice.note} No rivals were given, so the brands named most in the answers stand in: “found in answers”.`,
      rows: [
        prospect!,
        ...['PipeLoop', 'Salesmint', 'Briskly', 'Ledgerly Books', 'Dealnest'].map((name, index) => ({
          ...(index % 2 ? other! : rival!),
          name,
          found: true,
        })),
        shareOfVoice.rows.at(-1)!,
      ],
    },
    lost: {
      ...lost,
      rows: times(19, (index) => ({
        ...lost.rows[index % lost.rows.length]!,
        question: question(index),
        answer: {
          ...answer,
          question: question(index),
          markdown: ANSWER,
          highlights: [],
          sources: times(23, (at) => `site-number-${at}.example.in`),
        },
      })),
    },
    sources: {
      ...sources,
      types: [
        'Review sites and listicles',
        'Rival websites',
        'Community sites',
        'Directories and profiles',
        'News sites',
        'Marketplaces',
        'Other sites',
        'Corvana’s own site',
      ].map((name, index) => ({ name, count: 40 - index, share: (40 - index) / 372, own: index === 7 })),
    },
    rivalPages: {
      ...rivalPages,
      rows: times(4, (index) => ({
        ...rivalPages.rows[index % rivalPages.rows.length]!,
        url: `https://example.com/${index}`,
        title: 'Top 10 CRM tools for Indian SMEs, compared and ranked for 2026 by our team',
        named: ['PipeLoop', 'Briskly', 'Salesmint', 'Ledgerly'],
      })),
      more: 3,
    },
    wrongFacts: {
      none: null,
      rows: [
        wrong,
        { ...wrong, label: 'Wrong founding year', says: 'Founded in 2012', website: 'Founded in 2019' },
        { ...wrong, label: 'Wrong location', says: 'Based in Mumbai', website: 'Pune and Bengaluru' },
      ],
    },
    perception: {
      ...perception,
      rows: [
        ...perception.rows.slice(0, 3),
        { ...perception.rows[0]!, name: 'Ledgerly Books' },
        { ...perception.rows[1]!, name: 'Dealnest' },
        perception.rows.at(-1)!,
      ],
    },
    near: {
      rows: times(8, (index) => ({ ...near.rows[index % near.rows.length]!, question: question(index) })),
      note: '4 more like these.',
    },
    branded: {
      none: null,
      rows: ['क्या Corvana अच्छा है', 'Corvana vs PipeLoop', 'Corvana की कीमत'].map((text) => ({
        ...branded.rows[0]!,
        question: text,
      })),
    },
    fixes: {
      ...fixes,
      rows: fixes.rows.map((fix) => ({
        ...fix,
        detail: `${fix.detail} It is the page that AI cites most when buyers ask about CRM software for small teams in India.`,
        questions: [...QUESTIONS],
        everyQuestion: false,
      })),
    },
  };
}

/** The fullest report with questions and fixes about as long as they may be: more than six pages hold. */
function wordiest(report: AuditReport): AuditReport {
  const long = `${'Which CRM software should a small distribution business in India choose '.repeat(4)}now?`;
  const shorter = long.slice(0, 140);
  return {
    ...report,
    lost: { ...report.lost, rows: report.lost.rows.map((row) => ({ ...row, question: long })) },
    near: { ...report.near, rows: report.near.rows.map((row) => ({ ...row, question: long })) },
    branded: { ...report.branded, rows: report.branded.rows.map((row) => ({ ...row, question: long })) },
    fixes: {
      ...report.fixes,
      rows: report.fixes.rows.map((fix) => ({
        ...fix,
        detail: long.slice(0, 280),
        questions: [shorter, shorter],
      })),
    },
  };
}

export const CORVANA = corvanaReport;
export const FULLEST = fullest(corvanaReport);
export const WORDIEST = wordiest(FULLEST);
