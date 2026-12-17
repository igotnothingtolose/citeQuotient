import { describe, expect, it } from 'vitest';
import { AnswerView, FOLD_SECTION_AT, foldSections, KEEP_OPEN, parseMarkdown, textLength } from '../src';
import { html } from './support';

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
