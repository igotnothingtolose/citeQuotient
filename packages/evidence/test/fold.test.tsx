import { describe, expect, it } from 'vitest';
import {
  AnswerView,
  FOLD_SECTION_AT,
  foldSections,
  KEEP_OPEN,
  parseMarkdown,
  splitOpening,
  textLength,
} from '../src';
import { expectSafe, html, storedAnswers, visibleText } from './support';

/** Long sections fold (F3-02; decision S09-04). */
const sentence = (n: number): string =>
  `Sentence ${String(n).padStart(2, '0')} says something useful about CRM software for teams.`;

function paragraphs(count: number): string {
  return Array.from({ length: count }, (_, index) => sentence(index)).join('\n\n');
}

describe('folding long sections', () => {
  it('leaves sections up to the set length open', () => {
    const markdown = `## One\n\n${paragraphs(10)}\n\n## Two\n\n${paragraphs(10)}`;
    const sections = foldSections(parseMarkdown(markdown));
    expect(sections).toHaveLength(2);
    for (const section of sections) {
      expect(section.folded).toEqual([]);
      expect(section.open.reduce((sum, block) => sum + textLength(block), 0)).toBeLessThanOrEqual(
        FOLD_SECTION_AT,
      );
    }
    expect(html(<AnswerView markdown={markdown} />)).not.toContain('<details');
  });

  it('keeps about the first 800 characters of a long section open and folds the rest', () => {
    const [section] = foldSections(parseMarkdown(paragraphs(40)));
    const open = section?.open.reduce((sum, block) => sum + textLength(block), 0) ?? 0;
    expect(open).toBeLessThanOrEqual(KEEP_OPEN);
    expect(open).toBeGreaterThan(KEEP_OPEN - 100);
    expect(section?.folded.length).toBeGreaterThan(20);
    const markup = html(<AnswerView markdown={paragraphs(40)} />);
    expect(markup).toContain('<details class="ans-fold"><summary>Show the rest of this section</summary>');
    // Folded text is still in the page, so find-in-page and screen readers reach it.
    expect(markup).toContain(sentence(39));
  });

  it('splits a long list between items and carries the numbering on', () => {
    const list = Array.from({ length: 30 }, (_, index) => `${index + 1}. ${sentence(index)}`).join('\n');
    const [section] = foldSections(parseMarkdown(list));
    const [head] = section?.open ?? [];
    const [tail] = section?.folded ?? [];
    if (head?.type !== 'list' || tail?.type !== 'list') throw new Error('expected the list to split');
    // 63 characters an item: twelve fit in 800.
    expect(head.items).toHaveLength(12);
    expect(textLength(head)).toBeLessThanOrEqual(KEEP_OPEN);
    expect(tail.items).toHaveLength(18);
    expect(tail.startNumber).toBe(13);
    expect(html(<AnswerView markdown={list} />)).toContain(
      '<details class="ans-fold"><summary>Show the rest of this section</summary><ol start="13">',
    );
  });

  it('says when the folded part names the client', () => {
    const markdown = `${paragraphs(30)}\n\nCorvana is a good pick.`;
    const start = markdown.indexOf('Corvana');
    const markup = html(
      <AnswerView
        markdown={markdown}
        highlights={[{ start, end: start + 7, kind: 'client', brand: 'Corvana' }]}
      />,
    );
    expect(markup).toContain('<summary>Show the rest of this section · Corvana is named in it</summary>');
  });

  it('does not fold away a small remainder', () => {
    // One long paragraph always stays open; folding the short one after it is not worth a click.
    const markdown = `${'Corvana suits small teams. '.repeat(55)}\n\n${sentence(1)} ${sentence(2)}`;
    const total = parseMarkdown(markdown).reduce((sum, block) => sum + textLength(block), 0);
    expect(total).toBeGreaterThan(FOLD_SECTION_AT);
    expect(foldSections(parseMarkdown(markdown))[0]?.folded).toEqual([]);
  });

  it('shows everything when folding is off', () => {
    expect(html(<AnswerView markdown={paragraphs(40)} fold={false} />)).not.toContain('<details');
  });
});

/** An answer's opening where room is short, such as the audit report's page (F1-14, DR-01). */
describe('an answer’s opening', () => {
  const opening = { characters: 300, onPaper: 'The answer goes on; the web report shows all of it.' };
  const lengthOf = (blocks: Parameters<typeof splitOpening>[0]): number =>
    blocks.reduce((sum, block) => sum + textLength(block), 0);

  it('shows an answer that fits whole, with no control', () => {
    const markup = html(<AnswerView markdown={paragraphs(3)} opening={opening} />);
    expect(markup).not.toContain('<details');
    expect(markup).not.toContain(opening.onPaper);
  });

  it('cuts between blocks and leaves no heading with nothing under it', () => {
    const { open, folded } = splitOpening(
      parseMarkdown(`${paragraphs(3)}\n\n## Prices\n\n${'x'.repeat(200)}\n\n${sentence(9)}`),
      250,
    );
    expect(open.map((block) => block.type)).toEqual(['paragraph', 'paragraph', 'paragraph']);
    expect(folded.map((block) => block.type)).toEqual(['heading', 'paragraph', 'paragraph']);
  });

  it('cuts a list between items and carries the numbering on', () => {
    const list = Array.from({ length: 12 }, (_, index) => `${index + 1}. ${sentence(index)}`).join('\n');
    const markup = html(<AnswerView markdown={list} opening={opening} />);
    expect(markup).toContain('Show the rest of the answer</summary><ol start="5">');
    expect(markup).toContain(`<p class="ans-paper" lang="en">${opening.onPaper}</p>`);
  });

  it('cuts a paragraph after a sentence, in Hindi too, and keeps every mark in its place', () => {
    const english = Array.from({ length: 10 }, (_, index) => sentence(index)).join(' ');
    const [head] = splitOpening(parseMarkdown(english), 300).open;
    expect(head && textLength(head)).toBe(4 * 63 + 4);

    const hindi = 'यह CRM छोटी टीम के लिए अच्छा है। ';
    const markdown = `${hindi.repeat(12)}Corvana भी ठीक है। ${hindi.repeat(3)}`;
    const start = markdown.indexOf('Corvana');
    const markup = html(
      <AnswerView
        markdown={markdown}
        lang="hi"
        opening={opening}
        highlights={[{ start, end: start + 7, kind: 'client', brand: 'Corvana' }]}
      />,
    );
    const [shown, rest] = markup.split('<details class="ans-fold ans-rest">');
    expect(
      visibleText(shown ?? '')
        .trimEnd()
        .endsWith('है।'),
    ).toBe(true);
    expect(rest).toContain('<summary>Show the rest of the answer · Corvana is named in it</summary>');
    expect(rest).toContain('<span class="bm c" title="Corvana · client">Corvana</span> भी ठीक है।');
  });

  it('shows something when the first sentence alone is too long', () => {
    const markdown = `${'word '.repeat(200)}\n\n${sentence(1)}`;
    const { open, folded } = splitOpening(parseMarkdown(markdown), 300);
    expect(open).toHaveLength(1);
    expect(folded).toHaveLength(1);
  });

  it('loses nothing of the 360 stored answers, whatever the room', () => {
    for (const [index, { id, markdown }] of storedAnswers().entries()) {
      const blocks = parseMarkdown(markdown);
      const limit = 200 + (index % 12) * 150;
      const { open, folded } = splitOpening(blocks, limit);
      expect(lengthOf(open) + lengthOf(folded), id).toBe(lengthOf(blocks));
      if (blocks.length > 0) expect(open.length, id).toBeGreaterThan(0);
      if (index % 12 === 0) {
        const whole = html(<AnswerView markdown={markdown} fold={false} />);
        const cut = html(
          <AnswerView markdown={markdown} fold={false} opening={{ characters: limit, onPaper: '¶' }} />,
        );
        expectSafe(cut);
        const words = (markup: string): string => visibleText(markup).replace(/\s+/g, '');
        expect(words(cut).replace('Showtherestoftheanswer', '').replace('¶', ''), id).toBe(words(whole));
      }
    }
  });
});
