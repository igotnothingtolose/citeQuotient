import { describe, expect, it } from 'vitest';
import { parseMarkdown, type Block, type Inline } from '../src';
import { storedAnswers } from './support';

/** A compact picture of a tree, for structure tests. */
function shape(blocks: readonly Block[]): unknown[] {
  return blocks.map((block) => {
    switch (block.type) {
      case 'paragraph':
        return ['p', ...inlineShape(block.children)];
      case 'heading':
        return [`h${block.level}`, ...inlineShape(block.children)];
      case 'list':
        return [
          block.ordered ? `ol${block.startNumber}` : 'ul',
          block.tight ? 'tight' : 'loose',
          ...block.items.map((item) => shape(item.children)),
        ];
      case 'quote':
        return ['quote', ...shape(block.children)];
      case 'code':
        return ['code', block.lines.map((line) => line.map((node) => node.value).join('')).join('\n')];
      case 'table':
        return [
          'table',
          block.align,
          block.head.map((cell) => inlineShape(cell.children)),
          ...block.rows.map((row) => row.map((cell) => inlineShape(cell.children))),
        ];
      case 'rule':
        return ['hr'];
    }
  });
}

function inlineShape(nodes: readonly Inline[]): unknown[] {
  return nodes.map((node) => {
    switch (node.type) {
      case 'text':
        return node.value;
      case 'break':
        return 'BR';
      case 'softbreak':
        return 'SB';
      case 'image':
        return ['img', node.alt, node.href];
      case 'link':
        return [node.chip ? 'chip' : 'a', node.href, ...inlineShape(node.children)];
      case 'code':
        return ['code', node.children.map((child) => child.value).join('')];
      default:
        return [node.type, ...inlineShape(node.children)];
    }
  });
}

/** Every text node's value is its source, except escapes and character references. */
function expectOffsets(markdown: string, blocks: readonly Block[]): void {
  const visit = (nodes: readonly Inline[]): void => {
    for (const node of nodes) {
      if (node.type === 'text') {
        if (!node.literal) expect(markdown.slice(node.start, node.end)).toBe(node.value);
        expect(node.start).toBeGreaterThanOrEqual(0);
        expect(node.end).toBeLessThanOrEqual(markdown.length);
      } else if (node.type === 'code') {
        visit(node.children);
      } else if ('children' in node) {
        visit(node.children);
      }
    }
  };
  const walk = (list: readonly Block[]): void => {
    for (const block of list) {
      if (block.type === 'paragraph' || block.type === 'heading') visit(block.children);
      else if (block.type === 'quote') walk(block.children);
      else if (block.type === 'list') for (const item of block.items) walk(item.children);
      else if (block.type === 'table')
        for (const row of [block.head, ...block.rows]) for (const cell of row) visit(cell.children);
      else if (block.type === 'code') for (const line of block.lines) visit(line);
    }
  };
  walk(blocks);
}

describe('blocks', () => {
  it('reads headings, paragraphs, rules and quotes', () => {
    const markdown =
      '### **Top picks** ###\n\nFirst line\nsecond line\n\n---\n\n> **Note:** quoted\n> on two lines\n\nSetext\n===';
    expect(shape(parseMarkdown(markdown))).toEqual([
      ['h3', ['strong', 'Top picks']],
      ['p', 'First line', 'SB', 'second line'],
      ['hr'],
      ['quote', ['p', ['strong', 'Note:'], ' quoted', 'SB', 'on two lines']],
      ['h1', 'Setext'],
    ]);
  });

  it('keeps hard line breaks (two spaces or a backslash) and drops the spaces', () => {
    const markdown = 'Adsdad Digital 4.9 (136)  \nMarketing agency\\\nOpen';
    expect(shape(parseMarkdown(markdown))).toEqual([
      ['p', 'Adsdad Digital 4.9 (136)', 'BR', 'Marketing agency', 'BR', 'Open'],
    ]);
  });

  it('nests lists by indentation, with tabs as AI Mode writes them', () => {
    const markdown =
      '1. **Adyogi** \n\t- **Best for:** e-commerce.\n\t- **Core Focus:** ads.\n2. **Ministry of Marketing** \n\t- **Best for:** growth.';
    expect(shape(parseMarkdown(markdown))).toEqual([
      [
        'ol1',
        'tight',
        [
          ['p', ['strong', 'Adyogi']],
          [
            'ul',
            'tight',
            [['p', ['strong', 'Best for:'], ' e-commerce.']],
            [['p', ['strong', 'Core Focus:'], ' ads.']],
          ],
        ],
        [
          ['p', ['strong', 'Ministry of Marketing']],
          ['ul', 'tight', [['p', ['strong', 'Best for:'], ' growth.']]],
        ],
      ],
    ]);
  });

  it("reads Gemini's double bullet as one bullet", () => {
    const markdown =
      '* **echologyx**\n  *   * **Specialties:** SEO.\n  * **Overview:** ROI.\n* **Techmagnate**';
    expect(shape(parseMarkdown(markdown))).toEqual([
      [
        'ul',
        'tight',
        [
          ['p', ['strong', 'echologyx']],
          [
            'ul',
            'tight',
            [['p', ['strong', 'Specialties:'], ' SEO.']],
            [['p', ['strong', 'Overview:'], ' ROI.']],
          ],
        ],
        [['p', ['strong', 'Techmagnate']]],
      ],
    ]);
  });

  it('tells loose lists from tight ones and keeps the starting number', () => {
    expect(shape(parseMarkdown('3. one\n\n4. two'))).toEqual([
      ['ol3', 'loose', [['p', 'one']], [['p', 'two']]],
    ]);
    expect(shape(parseMarkdown('- a\n- b\n\nAfter'))).toEqual([
      ['ul', 'tight', [['p', 'a']], [['p', 'b']]],
      ['p', 'After'],
    ]);
  });

  it('continues list items across blank lines when indented', () => {
    const markdown =
      '- **Zoho**\n\n  Indian pricing.\n  [Official website](https://www.zoho.com/)\n- **Bigin**';
    expect(shape(parseMarkdown(markdown))).toEqual([
      [
        'ul',
        'loose',
        [
          ['p', ['strong', 'Zoho']],
          ['p', 'Indian pricing.', 'SB', ['a', 'https://www.zoho.com/', 'Official website']],
        ],
        [['p', ['strong', 'Bigin']]],
      ],
    ]);
  });

  it('does not make code blocks of indented lines', () => {
    expect(shape(parseMarkdown('Text\n\n    indented words'))).toEqual([
      ['p', 'Text'],
      ['p', 'indented words'],
    ]);
  });

  it('keeps fenced code as text', () => {
    expect(shape(parseMarkdown('```js\nconst a = "<b>";\n```'))).toEqual([['code', 'const a = "<b>";']]);
  });

  it('reads tables with alignment, escaped pipes and short rows', () => {
    const markdown =
      '### Quick Comparison\n| CRM | Price | Notes |\n| :--- | ---: | :-: |\n| **Zoho** | ₹800 | a \\| b |\n| Bigin | ₹400 |';
    expect(shape(parseMarkdown(markdown))).toEqual([
      ['h3', 'Quick Comparison'],
      [
        'table',
        ['left', 'right', 'center'],
        [['CRM'], ['Price'], ['Notes']],
        [[['strong', 'Zoho']], ['₹800'], ['a ', '|', ' b']],
        [['Bigin'], ['₹400'], []],
      ],
    ]);
  });

  it('starts a table right after a line of text, which stays a paragraph', () => {
    const markdown = 'Compare them:\nHere it is\n| A | B |\n|---|---|\n| 1 | 2 |\nnext row';
    expect(shape(parseMarkdown(markdown))).toEqual([
      ['p', 'Compare them:', 'SB', 'Here it is'],
      ['table', [null, null], [['A'], ['B']], [['1'], ['2']], [['next row'], []]],
    ]);
  });

  it('needs as many header cells as delimiter cells', () => {
    expect(shape(parseMarkdown('| A | B |\n|---|\n| 1 | 2 |'))).toEqual([
      ['p', '| A | B |', 'SB', '|---|', 'SB', '| 1 | 2 |'],
    ]);
  });
});

describe('inline', () => {
  it('reads emphasis, strong emphasis and strikethrough', () => {
    expect(
      shape(parseMarkdown('**bold** *em* _em_ __strong__ ~~gone~~ ***both*** snake_case_word 2*3*4')),
    ).toEqual([
      [
        'p',
        ['strong', 'bold'],
        ' ',
        ['em', 'em'],
        ' ',
        ['em', 'em'],
        ' ',
        ['strong', 'strong'],
        ' ',
        ['del', 'gone'],
        ' ',
        ['em', ['strong', 'both']],
        ' snake_case_word 2',
        ['em', '3'],
        '4',
      ],
    ]);
  });

  it('reads links, chips and images', () => {
    const markdown =
      'See [Zoho CRM](https://www.zoho.com/crm/ "Zoho"),[[1]](https://a.example/1)[www.mnbresearch.com](https://www.mnbresearch.com/x#:~:text=a%20b) ![Logo](https://cdn.example/l.png)';
    expect(shape(parseMarkdown(markdown))).toEqual([
      [
        'p',
        'See ',
        ['a', 'https://www.zoho.com/crm/', 'Zoho CRM'],
        ',',
        ['chip', 'https://a.example/1', '[1]'],
        ['chip', 'https://www.mnbresearch.com/x#:~:text=a%20b', 'www.mnbresearch.com'],
        ' ',
        ['img', 'Logo', 'https://cdn.example/l.png'],
      ],
    ]);
  });

  it('links bare addresses the way GitHub does', () => {
    expect(
      shape(parseMarkdown('Visit https://zoho.com/crm. Or www.bigin.com, or (https://a.example/x_(y)).')),
    ).toEqual([
      [
        'p',
        'Visit ',
        ['a', 'https://zoho.com/crm', 'https://zoho.com/crm'],
        '. Or ',
        ['a', 'https://www.bigin.com/', 'www.bigin.com'],
        ', or (',
        ['a', 'https://a.example/x_(y)', 'https://a.example/x_(y)'],
        ').',
      ],
    ]);
  });

  it('decodes escapes and character references as literal text', () => {
    const blocks = parseMarkdown('1\\. Zoho &amp; Bigin &#8377;800 &#x20B9;900 &bogus;');
    expect(shape(blocks)).toEqual([
      ['p', '1', '.', ' Zoho ', '&', ' Bigin ', '₹', '800 ', '₹', '900 &bogus;'],
    ]);
  });

  it("shows Google's highlighted sentence as words, with or without DataForSEO's code span", () => {
    expect(shape(parseMarkdown('` [Highlight start] Top **agencies** in Noida [Highlight end] `:'))).toEqual([
      ['p', ['engine_highlight', ' Top ', ['strong', 'agencies'], ' in Noida '], ':'],
    ]);
    expect(
      shape(parseMarkdown('[Highlight start] **Zoho CRM** and **Bigin** [Highlight end] are top picks.')),
    ).toEqual([
      [
        'p',
        ['engine_highlight', ' ', ['strong', 'Zoho CRM'], ' and ', ['strong', 'Bigin'], ' '],
        ' are top picks.',
      ],
    ]);
    expect(shape(parseMarkdown('Unpaired [Highlight end] mark.'))).toEqual([['p', 'Unpaired ', ' mark.']]);
  });

  it('keeps code spans literal', () => {
    expect(shape(parseMarkdown('Use `` a `b` c `` and `**not bold**`.'))).toEqual([
      ['p', 'Use ', ['code', 'a `b` c'], ' and ', ['code', '**not bold**'], '.'],
    ]);
  });
});

describe('offsets', () => {
  it('maps every text node back to the characters of the stored markdown', () => {
    const markdown =
      '> - **Zoho** &amp; *Bigin*\n>   continued\t\n\n| ज़ोहो | x |\n|---|---|\n| हबस्पॉट \\| CRM | ₹ |';
    expectOffsets(markdown, parseMarkdown(markdown));
  });

  it('holds for all 360 stored answers', () => {
    const answers = storedAnswers();
    expect(answers).toHaveLength(360);
    for (const answer of answers) expectOffsets(answer.markdown, parseMarkdown(answer.markdown));
  });
});
