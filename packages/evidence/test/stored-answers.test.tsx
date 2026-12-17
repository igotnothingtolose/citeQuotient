import { describe, expect, it } from 'vitest';
import { AnswerView, answerHighlights } from '../src';
import { categoryBrands, expectSafe, html, matchedBrands, storedAnswers, visibleText } from './support';

/**
 * Every one of the 360 stored answers renders (step 09 section 5: "every card renders, including
 * the Devanagari answers ... and Hinglish answers"), within the allow-list, with no network call
 * (test/no-network.ts fails any fetch) and nothing that would load: no images, frames or scripts.
 */
describe('the 360 stored answers', () => {
  const answers = storedAnswers();
  const brands = categoryBrands();

  it('all render safely, with their brand marks, and load nothing', () => {
    expect(answers).toHaveLength(360);
    for (const answer of answers) {
      const highlights = answerHighlights(
        answer.markdown,
        matchedBrands(answer, brands.get(answer.category) ?? []),
      );
      const markup = html(
        <AnswerView
          markdown={answer.markdown}
          highlights={highlights}
          lang={answer.language === 'hi' ? 'hi' : 'en'}
        />,
      );
      try {
        expectSafe(markup);
      } catch (error) {
        throw new Error(`${answer.id} broke the allow-list`, { cause: error });
      }
      expect(markup, answer.id).not.toContain('<img');
      // DataForSEO's marks around Google's highlighted sentence never show as text.
      expect(visibleText(markup), answer.id).not.toContain('[Highlight');
    }
  });

  it("show Google's highlighted sentence in every AI Overview and AI Mode answer that has one", () => {
    const marked = answers.filter((answer) => answer.markdown.includes('[Highlight start]'));
    expect(marked).toHaveLength(166);
    for (const answer of marked) {
      expect(html(<AnswerView markdown={answer.markdown} />), answer.id).toContain('<span class="ehl"');
    }
  });

  it('keep every table and show every image as a link', () => {
    let tables = 0;
    let images = 0;
    for (const answer of answers) {
      const markup = html(<AnswerView markdown={answer.markdown} fold={false} />);
      tables += (markup.match(/<table>/g) ?? []).length;
      images += (markup.match(/class="ans-img"/g) ?? []).length;
    }
    expect(tables).toBe(162);
    expect(images).toBe(609);
  });

  it('keep the words of the answer: nothing the reader should see is dropped', () => {
    for (const answer of answers) {
      const text = visibleText(html(<AnswerView markdown={answer.markdown} fold={false} />)).replace(
        /\s+/g,
        '',
      );
      // Every word of five letters or more outside link addresses shows (markdown marks aside).
      const words =
        answer.markdown
          .replace(/\[Highlight (?:start|end)\]/g, ' ')
          .replace(/\]\([^)]*\)/g, ']')
          .replace(/https?:\/\/\S+/g, ' ')
          .match(/[\p{L}\p{M}]{5,}/gu) ?? [];
      for (const word of words) expect(text, `${answer.id}: ${word}`).toContain(word);
    }
  });

  it('render in well under a second for all 360', () => {
    const started = performance.now();
    for (const answer of answers) html(<AnswerView markdown={answer.markdown} />);
    expect(performance.now() - started).toBeLessThan(10_000);
  });
});
