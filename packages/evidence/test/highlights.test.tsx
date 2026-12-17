import type { StoredBrand } from '@cq/core';
import { readingText, verbatimForm } from '@cq/extraction/prompt';
import { describe, expect, it } from 'vitest';
import { AnswerView, answerHighlights, LINK_REL, locatePhrase, verbatimProjection } from '../src';
import {
  categoryBrands,
  html,
  matchedBrands,
  storedAnswer,
  storedAnswers,
  unescapeHtml,
  visibleText,
  type StoredAnswer,
} from './support';

/**
 * Highlights land on the right words (F3-01; step 09 section 7: "in English, Hinglish and
 * Devanagari answers from the fixtures"). Brand spans come from step 05's alias matcher on the
 * stored answers; the rendered marks must show exactly the characters those spans cover.
 */

/** The client brand per category, so each language shows the client's accent as well as rivals. */
const CLIENTS: Readonly<Record<string, string>> = {
  agency_noida: 'ROI Hunt',
  crm_india: 'Zoho CRM',
  skincare_india: 'Minimalist',
};

/** Brand names in Devanagari, as two stored Hindi answers write them. */
const DEVANAGARI_ALIASES = { 'Zoho CRM': ['ज़ोहो'], HubSpot: ['हबस्पॉट सीआरएम'] };

interface Mark {
  readonly kind: string;
  readonly brand: string;
  readonly text: string;
}

/** The brand marks in rendered markup, in order. */
function brandMarks(markup: string): Mark[] {
  return [
    ...markup.matchAll(/<(?:span|a) class="bm ([cru])"[^>]*? title="([^"]*)">([^<]*)<\/(?:span|a)>/g),
  ].map((match) => ({
    kind: match[1] ?? '',
    brand: unescapeHtml((match[2] ?? '').replace(/ · .*$/, '')),
    text: unescapeHtml(match[3] ?? ''),
  }));
}

/** The words inside kept-phrase underlines, one string per underline. */
function phraseTexts(markup: string): string[] {
  const out: string[] = [];
  for (const match of markup.matchAll(/<span class="phr" title="[^"]*">/g)) {
    let depth = 1;
    let at = (match.index ?? 0) + match[0].length;
    const start = at;
    while (depth > 0 && at < markup.length) {
      const open = markup.indexOf('<span', at);
      const close = markup.indexOf('</span>', at);
      if (open !== -1 && open < close) {
        depth += 1;
        at = open + 5;
      } else {
        depth -= 1;
        at = close + 7;
      }
    }
    out.push(visibleText(markup.slice(start, at - 7)));
  }
  return out;
}

function expectMarksMatchSpans(answer: StoredAnswer, brands: readonly StoredBrand[]): number {
  const markup = html(
    <AnswerView markdown={answer.markdown} highlights={answerHighlights(answer.markdown, brands)} />,
  );
  const spans = brands
    .flatMap((brand) => brand.spans.map((span) => ({ ...span, brand })))
    .sort((a, b) => a.start - b.start);
  const marks = brandMarks(markup);
  // Every mark shows a brand's own words, and together they are exactly the matched spans.
  expect(
    marks
      .map((mark) => mark.text)
      .join('|')
      .replace(/\|/g, ''),
    answer.id,
  ).toBe(spans.map((span) => answer.markdown.slice(span.start, span.end)).join(''));
  for (const mark of marks) {
    const brand = brands.find((candidate) => candidate.name === mark.brand);
    expect(brand, `${answer.id}: ${mark.brand}`).toBeDefined();
    expect(mark.kind).toBe(brand?.role === 'client' ? 'c' : brand?.role === 'rival' ? 'r' : 'u');
  }
  return spans.length;
}

describe('brand marks on the stored answers', () => {
  const brands = categoryBrands();

  it.each([
    ['English', 'en'],
    ['Hinglish', 'hinglish'],
    ['Hindi (Devanagari)', 'hi'],
  ])('land on the brand names in every %s answer', (_name, language) => {
    const answers = storedAnswers().filter((answer) => answer.language === language);
    expect(answers.length).toBeGreaterThanOrEqual(36);
    let spans = 0;
    for (const answer of answers) {
      spans += expectMarksMatchSpans(
        answer,
        matchedBrands(answer, brands.get(answer.category) ?? [], CLIENTS[answer.category]),
      );
    }
    expect(spans).toBeGreaterThan(100);
  });

  it('land on brand names written in Devanagari', () => {
    const withDevanagari = categoryBrands(DEVANAGARI_ALIASES).get('crm_india') ?? [];
    const zoho = storedAnswer('B09_ai_mode_r3');
    const zohoBrands = matchedBrands(zoho, withDevanagari, 'Zoho CRM');
    expectMarksMatchSpans(zoho, zohoBrands);
    const zohoMarks = brandMarks(
      html(<AnswerView markdown={zoho.markdown} highlights={answerHighlights(zoho.markdown, zohoBrands)} />),
    );
    expect(zohoMarks).toContainEqual({ kind: 'c', brand: 'Zoho CRM', text: 'ज़ोहो' });

    const hubspot = storedAnswer('B10_ai_mode_r1');
    const hubspotBrands = matchedBrands(hubspot, withDevanagari, 'Zoho CRM');
    expectMarksMatchSpans(hubspot, hubspotBrands);
    const hubspotMarks = brandMarks(
      html(
        <AnswerView
          markdown={hubspot.markdown}
          highlights={answerHighlights(hubspot.markdown, hubspotBrands)}
        />,
      ),
    );
    expect(hubspotMarks).toContainEqual({ kind: 'r', brand: 'HubSpot', text: 'हबस्पॉट सीआरएम' });
  });
});

describe('kept phrases', () => {
  it("project the answer exactly as step 05's verbatim rule reads it", () => {
    for (const answer of storedAnswers()) {
      expect(verbatimProjection(answer.markdown).text, answer.id).toBe(
        verbatimForm(readingText(answer.markdown)),
      );
    }
  });

  function withPhrases(
    answer: StoredAnswer,
    client: string,
    phrases: Readonly<Record<string, readonly string[]>>,
  ): StoredBrand[] {
    return matchedBrands(answer, categoryBrands().get(answer.category) ?? [], client).map((brand) => ({
      ...brand,
      phrases: phrases[brand.name] ?? [],
    }));
  }

  it.each([
    [
      'English',
      'B01_gemini_r1',
      {
        'Zoho CRM': [
          'best overall CRM for most small businesses in India',
          'and its lightweight sibling, Bigin',
        ],
      },
      ['best overall CRM for most small businesses in India', 'and its lightweight sibling, Bigin'],
    ],
    [
      'Hinglish',
      'B07_chatgpt_r1',
      { 'Zoho CRM': ['meri first recommendation hai', 'bahut achha option hai'] },
      ['meri first recommendation hai.', 'bahut achha option hai'],
    ],
    [
      'Hindi',
      'B10_gemini_r1',
      { 'Zoho CRM': ['सबसे किफायती और ऑल-इन-वन'], HubSpot: ['शुरुआती मुफ्त प्लान के लिए'] },
      ['सबसे किफायती और ऑल-इन-वन', 'शुरुआती मुफ्त प्लान के लिए'],
    ],
  ])('are underlined word for word in a %s answer', (_name, id, phrases, expected) => {
    const answer = storedAnswer(id);
    const brands = withPhrases(answer, 'Zoho CRM', phrases);
    const highlights = answerHighlights(answer.markdown, brands);
    const markup = html(<AnswerView markdown={answer.markdown} highlights={highlights} />);
    const underlined = phraseTexts(markup);
    for (const phrase of expected) {
      // A phrase that crosses bold or a brand mark is split into pieces that read as the phrase.
      expect(underlined.join('').replace(/\s+/g, ' '), `${id}: ${phrase}`).toContain(
        phrase.replace(/[.]$/, '').replace(/\s+/g, ' '),
      );
    }
  });

  it('keeps a brand mark inside a phrase that names the brand', () => {
    const answer = storedAnswer('B01_gemini_r1');
    const brands = withPhrases(answer, 'Zoho CRM', { 'Zoho CRM': ['and its lightweight sibling, Bigin'] });
    const markup = html(
      <AnswerView markdown={answer.markdown} highlights={answerHighlights(answer.markdown, brands)} />,
    );
    expect(markup).toContain(
      '<strong><span class="phr" title="How Zoho CRM is described"><span class="bm c" title="Zoho CRM · client">Bigin</span></span></strong>',
    );
  });

  it('picks the occurrence nearest the brand it describes', () => {
    const markdown = 'Briskly is cheap. PipeLoop is a popular pick. Salesmint is a popular pick too.';
    const projection = verbatimProjection(markdown);
    const nearSalesmint = locatePhrase(projection, 'a popular pick', [
      { start: markdown.indexOf('Salesmint') },
    ]);
    expect(markdown.slice(nearSalesmint?.start, nearSalesmint?.end)).toBe('a popular pick');
    expect(nearSalesmint?.start).toBe(markdown.lastIndexOf('a popular pick'));
    expect(locatePhrase(projection, 'not in the answer')).toBeNull();
    expect(locatePhrase(projection, 'x')).toBeNull();
  });
});

describe('unknown brands', () => {
  const unknown: StoredBrand = {
    position: 5,
    brand_id: null,
    name: 'Ledgerly',
    role: 'unknown',
    first_offset: 0,
    mention_count: 2,
    spans: [
      { alias: 'Ledgerly', start: 0, end: 8 },
      { alias: 'Ledgerly', start: 24, end: 32 },
    ],
    sentiment: 'neutral',
    phrases: [],
    found_by: 'llm',
  };
  const markdown = 'Ledgerly is new. Try [**Ledgerly**](https://ledgerly.example/) too.';

  it('are underlined, and link to the review queue when there is one', () => {
    const plain = html(<AnswerView markdown={markdown} highlights={answerHighlights(markdown, [unknown])} />);
    expect(plain).toContain('<span class="bm u" title="Ledgerly · unknown brand">Ledgerly</span>');
    const linked = html(
      <AnswerView
        markdown={markdown}
        highlights={answerHighlights(markdown, [unknown], { reviewHref: () => 'https://app.example/review' })}
      />,
    );
    expect(linked).toContain(
      `<a class="bm u" href="https://app.example/review" target="_blank" rel="${LINK_REL}" title="Ledgerly · unknown brand">Ledgerly</a>`,
    );
    // Inside the answer's own link, the mark cannot be a second link.
    expect(linked).toContain(
      `<a href="https://ledgerly.example/" target="_blank" rel="${LINK_REL}"><strong><span class="bm u" title="Ledgerly · unknown brand">Ledgerly</span></strong></a>`,
    );
  });

  it('ignore spans outside the answer', () => {
    const broken: StoredBrand = {
      ...unknown,
      spans: [
        { alias: 'x', start: 60, end: 900 },
        { alias: 'y', start: 5, end: 5 },
      ],
    };
    expect(answerHighlights(markdown, [broken])).toEqual([]);
  });
});
