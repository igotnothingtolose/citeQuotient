import { Fragment, type ReactNode } from 'react';
import { foldSections, rangeOfBlocks, splitOpening } from './fold';
import type { Highlight } from './highlights';
import { parseMarkdown } from './markdown';
import type { Block, Inline, TableCell, TextNode } from './tree';
import { hostOf } from './urls';

/**
 * A stored answer as the evidence card shows it (F3-01, F3-02): the safe tree (tree.ts) turned into
 * fixed React elements, so the only elements that can appear are the ones written here and React
 * escapes every piece of text. Links open in a new tab with `rel="nofollow noopener noreferrer"`;
 * images are never loaded, only linked; long sections fold. A server component: no state, no
 * effects, no network.
 */

/** Every link in a rendered answer carries these (F3-02). */
export const LINK_REL = 'nofollow noopener noreferrer';

export interface AnswerViewProps {
  /** The stored markdown, exactly as the engine's answer was saved. */
  readonly markdown: string;
  /** Brand and phrase marks at offsets into `markdown` (highlights.ts). */
  readonly highlights?: readonly Highlight[];
  /** The answer's language, for fonts and screen readers: `en`, `hi`, `hi-Latn`. */
  readonly lang?: string;
  /** Fold long sections (default). Off where an answer must show whole. */
  readonly fold?: boolean;
  /** Show the answer's opening, with the rest behind one control, where room is short. */
  readonly opening?: {
    /** About how many characters show; the cut falls between blocks, items or sentences. */
    readonly characters: number;
    /** Printed under a cut answer instead of the control, which paper cannot open. */
    readonly onPaper: string;
  };
}

interface Context {
  readonly highlights: readonly Highlight[];
  readonly insideLink: boolean;
}

const ROLE_WORDS: Readonly<Record<Exclude<Highlight['kind'], 'phrase'>, string>> = {
  client: 'client',
  rival: 'rival',
  unknown: 'unknown brand',
};

const BRAND_CLASS: Readonly<Record<Exclude<Highlight['kind'], 'phrase'>, string>> = {
  client: 'bm c',
  rival: 'bm r',
  unknown: 'bm u',
};

export function AnswerView({
  markdown,
  highlights = [],
  lang,
  fold = true,
  opening,
}: AnswerViewProps): ReactNode {
  const blocks = parseMarkdown(markdown);
  if (blocks.length === 0) {
    return (
      <div className="ans ans-empty" lang={lang}>
        This answer has no text.
      </div>
    );
  }
  const context: Context = { highlights, insideLink: false };
  const client = highlights.find((mark) => mark.kind === 'client')?.brand;
  // A control says when the part it hides names the client.
  const named = (folded: readonly Block[]): string =>
    client && namesClient(folded, highlights) ? ` · ${client} is named in it` : '';
  const sections = (shown: readonly Block[], key: string): ReactNode[] =>
    foldSections(shown, fold).map((section, index) => (
      <Fragment key={`${key}${index}`}>
        {renderBlocks(section.open, context, `${key}${index}`, false)}
        {section.folded.length > 0 ? (
          <details className="ans-fold">
            <summary>
              Show the rest of this section
              {named(section.folded)}
            </summary>
            {renderBlocks(section.folded, context, `${key}${index}f`, false)}
          </details>
        ) : null}
      </Fragment>
    ));
  const { open, folded: rest } = opening
    ? splitOpening(blocks, opening.characters)
    : { open: blocks, folded: [] };
  return (
    <div className="ans" lang={lang}>
      {sections(open, 's')}
      {opening && rest.length > 0 ? (
        <>
          <details className="ans-fold ans-rest">
            <summary>
              Show the rest of the answer
              {named(rest)}
            </summary>
            {sections(rest, 'r')}
          </details>
          <p className="ans-paper" lang="en">
            {opening.onPaper}
          </p>
        </>
      ) : null}
    </div>
  );
}

function namesClient(blocks: readonly Block[], highlights: readonly Highlight[]): boolean {
  const range = rangeOfBlocks(blocks);
  return (
    range !== null &&
    highlights.some((mark) => mark.kind === 'client' && mark.start < range.end && mark.end > range.start)
  );
}

function renderBlocks(blocks: readonly Block[], context: Context, key: string, tight: boolean): ReactNode[] {
  return blocks.map((block, index) => renderBlock(block, context, `${key}.${index}`, tight));
}

function renderBlock(block: Block, context: Context, key: string, tight: boolean): ReactNode {
  switch (block.type) {
    case 'paragraph':
      // A tight list shows its items' text without paragraph spacing.
      return tight ? (
        <Fragment key={key}>{renderInlines(block.children, context, key)}</Fragment>
      ) : (
        <p key={key}>{renderInlines(block.children, context, key)}</p>
      );
    case 'heading': {
      // The card has its own headings: the answer's sit below them.
      const children = renderInlines(block.children, context, key);
      if (block.level <= 2) return <h4 key={key}>{children}</h4>;
      if (block.level === 3) return <h5 key={key}>{children}</h5>;
      return <h6 key={key}>{children}</h6>;
    }
    case 'list': {
      const items = block.items.map((item, index) => (
        <li key={`${key}.${index}`}>
          {renderBlocks(item.children, context, `${key}.${index}`, block.tight)}
        </li>
      ));
      return block.ordered ? (
        <ol key={key} start={block.startNumber === 1 ? undefined : block.startNumber}>
          {items}
        </ol>
      ) : (
        <ul key={key}>{items}</ul>
      );
    }
    case 'quote':
      return <blockquote key={key}>{renderBlocks(block.children, context, key, false)}</blockquote>;
    case 'code':
      return (
        <pre key={key}>
          <code>
            {block.lines.map((line, index) => (
              <Fragment key={index}>
                {index > 0 ? '\n' : null}
                {line.map((node, part) => renderText(node, context, `${key}.${index}.${part}`))}
              </Fragment>
            ))}
          </code>
        </pre>
      );
    case 'table':
      return (
        <div key={key} className="ans-table">
          <table>
            <thead>
              <tr>
                {block.head.map((cell, index) =>
                  renderCell('th', cell, block.align[index], context, `${key}.h${index}`),
                )}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, index) =>
                    renderCell('td', cell, block.align[index], context, `${key}.${rowIndex}.${index}`),
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'rule':
      return <hr key={key} />;
  }
}

function renderCell(
  tag: 'th' | 'td',
  cell: TableCell,
  align: 'left' | 'center' | 'right' | null | undefined,
  context: Context,
  key: string,
): ReactNode {
  const className = align === 'center' ? 'al-c' : align === 'right' ? 'al-r' : undefined;
  const children = renderInlines(cell.children, context, key);
  return tag === 'th' ? (
    <th key={key} className={className}>
      {children}
    </th>
  ) : (
    <td key={key} className={className}>
      {children}
    </td>
  );
}

function renderInlines(nodes: readonly Inline[], context: Context, key: string): ReactNode[] {
  return nodes.map((node, index) => renderInline(node, context, `${key}.${index}`));
}

function renderInline(node: Inline, context: Context, key: string): ReactNode {
  switch (node.type) {
    case 'text':
      return renderText(node, context, key);
    case 'strong':
      return <strong key={key}>{renderInlines(node.children, context, key)}</strong>;
    case 'em':
      return <em key={key}>{renderInlines(node.children, context, key)}</em>;
    case 'del':
      return <del key={key}>{renderInlines(node.children, context, key)}</del>;
    case 'engine_highlight':
      return (
        <span key={key} className="ehl" title="Highlighted in the engine’s own answer">
          {renderInlines(node.children, context, key)}
        </span>
      );
    case 'code':
      return (
        <code key={key}>
          {node.children.map((child, index) => renderText(child, context, `${key}.${index}`))}
        </code>
      );
    case 'link':
      return (
        <a
          key={key}
          href={node.href}
          target="_blank"
          rel={LINK_REL}
          className={node.chip ? 'chip' : undefined}
        >
          {renderInlines(node.children, { ...context, insideLink: true }, key)}
        </a>
      );
    case 'image': {
      // Never an <img>: loading it would tell the image's host who is reading (F3-02). The
      // description keeps its marks: a brand named there may be one step 05 counted.
      const description = node.children.map((child, index) =>
        renderText(child, { ...context, insideLink: true }, `${key}.${index}`),
      );
      const label = node.alt === '' ? 'Image' : <>Image: {description}</>;
      return node.href ? (
        <a
          key={key}
          className="ans-img"
          href={node.href}
          target="_blank"
          rel={LINK_REL}
          title={hostOf(node.href)}
        >
          {label}
        </a>
      ) : (
        <span key={key} className="ans-img">
          {label}
        </span>
      );
    }
    case 'break':
      return <br key={key} />;
    case 'softbreak':
      return '\n';
  }
}

interface Segment {
  readonly text: string;
  readonly brand: Highlight | null;
  readonly phrase: Highlight | null;
}

const BRAND_ORDER: Readonly<Record<Highlight['kind'], number>> = {
  client: 0,
  rival: 1,
  unknown: 2,
  phrase: 3,
};

/** The brand mark to show where marks overlap: the client first, then rivals, then the longest. */
function pickBrand(marks: readonly Highlight[]): Highlight | null {
  let best: Highlight | null = null;
  for (const mark of marks) {
    if (mark.kind === 'phrase') continue;
    if (
      !best ||
      BRAND_ORDER[mark.kind] < BRAND_ORDER[best.kind] ||
      (BRAND_ORDER[mark.kind] === BRAND_ORDER[best.kind] && mark.end - mark.start > best.end - best.start)
    ) {
      best = mark;
    }
  }
  return best;
}

/** A text node split where marks begin and end, each piece wrapped in its marks. */
function renderText(node: TextNode, context: Context, key: string): ReactNode {
  const marks = context.highlights.filter((mark) => mark.start < node.end && mark.end > node.start);
  if (marks.length === 0) return node.value;
  if (node.literal) {
    // An escape or a character reference is one character: marked whole when any mark touches it.
    return wrap(
      [
        {
          text: node.value,
          brand: pickBrand(marks),
          phrase: marks.find((mark) => mark.kind === 'phrase') ?? null,
        },
      ],
      context,
      key,
    );
  }
  const cuts = new Set<number>([node.start, node.end]);
  for (const mark of marks) {
    if (mark.start > node.start) cuts.add(mark.start);
    if (mark.end < node.end) cuts.add(mark.end);
  }
  const points = [...cuts].sort((a, b) => a - b);
  const segments: Segment[] = [];
  for (let index = 0; index < points.length - 1; index += 1) {
    const from = points[index] ?? node.start;
    const to = points[index + 1] ?? node.end;
    const covering = marks.filter((mark) => mark.start <= from && mark.end >= to);
    segments.push({
      text: node.value.slice(from - node.start, to - node.start),
      brand: pickBrand(covering),
      phrase: covering.find((mark) => mark.kind === 'phrase') ?? null,
    });
  }
  return wrap(segments, context, key);
}

/** Pieces of one text node: runs inside a kept phrase share one underline, brands sit inside it. */
function wrap(segments: readonly Segment[], context: Context, key: string): ReactNode {
  const out: ReactNode[] = [];
  let index = 0;
  while (index < segments.length) {
    const segment = segments[index] as Segment;
    if (segment.phrase) {
      const phrase = segment.phrase;
      const run: Segment[] = [];
      while (index < segments.length && segments[index]?.phrase) {
        run.push(segments[index] as Segment);
        index += 1;
      }
      out.push(
        <span key={`${key}p${index}`} className="phr" title={`How ${phrase.brand} is described`}>
          {run.map((piece, part) => brandMark(piece, context, `${key}p${index}.${part}`))}
        </span>,
      );
    } else {
      out.push(brandMark(segment, context, `${key}b${index}`));
      index += 1;
    }
  }
  return out;
}

function brandMark(segment: Segment, context: Context, key: string): ReactNode {
  const brand = segment.brand;
  if (!brand || brand.kind === 'phrase') return <Fragment key={key}>{segment.text}</Fragment>;
  const title = `${brand.brand} · ${ROLE_WORDS[brand.kind]}`;
  if (brand.href && !context.insideLink) {
    return (
      <a
        key={key}
        className={BRAND_CLASS[brand.kind]}
        href={brand.href}
        target="_blank"
        rel={LINK_REL}
        title={title}
      >
        {segment.text}
      </a>
    );
  }
  return (
    <span key={key} className={BRAND_CLASS[brand.kind]} title={title}>
      {segment.text}
    </span>
  );
}
