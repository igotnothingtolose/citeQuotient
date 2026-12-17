import { htmlBlockEnds, htmlBlockStart } from './html';
import { parseInline, type InlineSource } from './inline';
import type { Align, Block, Inline, ListItem, TableCell, TextNode } from './tree';

/**
 * Block markdown (CommonMark 0.31 with GitHub's tables) parsed into the safe tree, keeping every
 * character's offset in the stored answer. The algorithm is CommonMark's: each line first continues
 * the open blocks it can, then may open new ones, and what is left is text.
 *
 * Differences from CommonMark, all for answers rather than documents:
 * - no indented code blocks: engines indent continuation lines and nested lists, never code, so an
 *   indented line is text;
 * - raw HTML is never passed on (html.ts): comments, scripts, styles and other HTML blocks of
 *   types 1 to 5 are dropped, the text of other HTML blocks is kept without its tags;
 * - a bullet whose only content is another bullet on the same line (Gemini writes `*   * **Price:**`)
 *   is read as one bullet, as the engine showed it;
 * - reference links are not resolved (no stored answer has one).
 */

/** A line, or the part of one inside its containers, and where it starts in the stored markdown. */
interface Segment {
  readonly text: string;
  readonly start: number;
}

type Kind =
  'document' | 'quote' | 'list' | 'item' | 'paragraph' | 'heading' | 'fence' | 'html' | 'table' | 'rule';

interface ListData {
  readonly ordered: boolean;
  readonly bullet: string;
  readonly delimiter: string;
  readonly startNumber: number;
  readonly markerOffset: number;
  padding: number;
}

/** A block while parsing. */
interface Open {
  readonly kind: Kind;
  parent: Open | null;
  readonly children: Open[];
  open: boolean;
  readonly start: number;
  end: number;
  readonly startLine: number;
  endLine: number;
  lines: Segment[];
  level: number;
  list: ListData | null;
  fenceChar: string;
  fenceLength: number;
  fenceOffset: number;
  htmlType: number;
  align: Align[];
}

const ATX_HEADING = /^#{1,6}(?:[ \t]+|$)/;
const FENCE_OPEN = /^`{3,}(?!.*`)|^~{3,}/;
const FENCE_CLOSE = /^(?:`{3,}|~{3,})(?=[ \t]*$)/;
const THEMATIC_BREAK = /^(?:(?:\*[ \t]*){3,}|(?:_[ \t]*){3,}|(?:-[ \t]*){3,})$/;
const SETEXT_UNDERLINE = /^(?:=+|-+)[ \t]*$/;
const BULLET = /^[*+-]/;
const ORDERED = /^(\d{1,9})([.)])/;
const DELIMITER_CELL = /^:?-+:?$/;

function newBlock(kind: Kind, start: number, line: number): Open {
  return {
    kind,
    parent: null,
    children: [],
    open: true,
    start,
    end: start,
    startLine: line,
    endLine: line,
    lines: [],
    level: 0,
    list: null,
    fenceChar: '',
    fenceLength: 0,
    fenceOffset: 0,
    htmlType: 0,
    align: [],
  };
}

function canContain(parent: Kind, child: Kind): boolean {
  if (parent === 'list') return child === 'item';
  if (parent === 'document' || parent === 'quote' || parent === 'item') return child !== 'item';
  return false;
}

function acceptsLines(kind: Kind): boolean {
  return kind === 'paragraph' || kind === 'fence' || kind === 'html' || kind === 'table';
}

function isSpaceOrTab(ch: string): boolean {
  return ch === ' ' || ch === '\t';
}

class BlockParser {
  private readonly doc: Open = newBlock('document', 0, 0);
  private tip: Open = this.doc;
  private oldTip: Open = this.doc;
  private lastMatched: Open = this.doc;
  private allClosed = true;
  private line = '';
  private lineStart = 0;
  private lineNumber = 0;
  private offset = 0;
  private column = 0;
  private nextNonspace = 0;
  private nextNonspaceColumn = 0;
  private indent = 0;
  private indented = false;
  private blank = false;
  private partiallyConsumedTab = false;

  constructor(private readonly markdown: string) {}

  parse(): Open {
    const lineBreak = /\r\n|\n|\r/g;
    let start = 0;
    for (let match = lineBreak.exec(this.markdown); match; match = lineBreak.exec(this.markdown)) {
      this.incorporate(this.markdown.slice(start, match.index), start);
      start = match.index + match[0].length;
    }
    if (start < this.markdown.length) this.incorporate(this.markdown.slice(start), start);
    while (this.tip !== this.doc) this.finalize(this.tip, this.lineNumber);
    this.finalize(this.doc, this.lineNumber);
    return this.doc;
  }

  private incorporate(text: string, start: number): void {
    this.line = text;
    this.lineStart = start;
    this.lineNumber += 1;
    this.offset = 0;
    this.column = 0;
    this.blank = false;
    this.partiallyConsumedTab = false;
    this.oldTip = this.tip;

    // 1. Which open blocks does the line continue?
    let container = this.doc;
    let lastChild = container.children[container.children.length - 1];
    while (lastChild?.open) {
      container = lastChild;
      this.findNextNonspace();
      const result = this.continues(container);
      if (result === 2) return;
      if (result === 1) {
        container = container.parent ?? this.doc;
        break;
      }
      lastChild = container.children[container.children.length - 1];
    }
    this.allClosed = container === this.oldTip;
    this.lastMatched = container;

    // 2. Does it open new blocks?
    let matchedLeaf =
      container.kind !== 'paragraph' && container.kind !== 'table' && acceptsLines(container.kind);
    while (!matchedLeaf) {
      this.findNextNonspace();
      const result = this.startsBlock(container);
      if (result === 0) {
        this.advanceNextNonspace();
        break;
      }
      container = this.tip;
      if (result === 2) matchedLeaf = true;
    }

    // 3. What is left is text.
    if (!this.allClosed && !this.blank && this.tip.kind === 'paragraph') {
      this.addLine(); // a lazy continuation line
      return;
    }
    this.closeUnmatchedBlocks();
    if (acceptsLines(container.kind)) {
      // The delimiter row that opened a table is not a row: the table's start used the whole line.
      if (container.kind !== 'table' || this.offset < this.line.length) this.addLine();
      if (
        container.kind === 'html' &&
        container.htmlType <= 5 &&
        htmlBlockEnds(container.htmlType, this.line.slice(this.offset))
      ) {
        this.finalize(container, this.lineNumber);
      }
    } else if (this.offset < this.line.length && !this.blank) {
      this.addChild('paragraph', this.offset);
      this.advanceNextNonspace();
      this.addLine();
    }
  }

  /** 0: the line continues the block; 1: it does not; 2: it closed the block (a code fence). */
  private continues(block: Open): 0 | 1 | 2 {
    switch (block.kind) {
      case 'document':
      case 'list':
        return 0;
      case 'quote':
        if (!this.indented && this.line.charAt(this.nextNonspace) === '>') {
          this.advanceNextNonspace();
          this.advanceOffset(1, false);
          if (isSpaceOrTab(this.line.charAt(this.offset))) this.advanceOffset(1, true);
          return 0;
        }
        return 1;
      case 'item': {
        const list = block.list;
        if (!list) return 1;
        if (this.blank) {
          if (block.children.length === 0) return 1;
          this.advanceNextNonspace();
          return 0;
        }
        if (this.indent >= list.markerOffset + list.padding) {
          this.advanceOffset(list.markerOffset + list.padding, true);
          return 0;
        }
        return 1;
      }
      case 'fence': {
        const rest = this.line.slice(this.nextNonspace);
        const close = this.indent <= 3 && rest.charAt(0) === block.fenceChar ? FENCE_CLOSE.exec(rest) : null;
        if (close && close[0].length >= block.fenceLength) {
          block.end = this.lineStart + this.line.length;
          block.endLine = this.lineNumber;
          this.finalize(block, this.lineNumber);
          return 2;
        }
        let skip = block.fenceOffset;
        while (skip > 0 && isSpaceOrTab(this.line.charAt(this.offset))) {
          this.advanceOffset(1, true);
          skip -= 1;
        }
        return 0;
      }
      case 'html':
        return this.blank && block.htmlType >= 6 ? 1 : 0;
      case 'paragraph':
      case 'table':
        return this.blank ? 1 : 0;
      case 'heading':
      case 'rule':
        return 1;
    }
  }

  /** 0: no new block; 1: a new container; 2: a new leaf block that takes the rest of the line. */
  private startsBlock(container: Open): 0 | 1 | 2 {
    const rest = this.line.slice(this.nextNonspace);
    const first = rest.charAt(0);

    if (!this.indented && first === '>') {
      this.advanceNextNonspace();
      this.advanceOffset(1, false);
      if (isSpaceOrTab(this.line.charAt(this.offset))) this.advanceOffset(1, true);
      this.closeUnmatchedBlocks();
      this.addChild('quote', this.nextNonspace);
      return 1;
    }

    const atx = this.indented ? null : ATX_HEADING.exec(rest);
    if (atx) {
      this.advanceNextNonspace();
      this.advanceOffset(atx[0].length, false);
      this.closeUnmatchedBlocks();
      const heading = this.addChild('heading', this.nextNonspace);
      heading.level = atx[0].trim().length;
      heading.lines = [this.headingContent()];
      heading.end = this.lineStart + this.line.length;
      this.advanceOffset(this.line.length - this.offset, false);
      return 2;
    }

    const fence = this.indented ? null : FENCE_OPEN.exec(rest);
    if (fence) {
      this.closeUnmatchedBlocks();
      const block = this.addChild('fence', this.nextNonspace);
      block.fenceChar = fence[0].charAt(0);
      block.fenceLength = fence[0].length;
      block.fenceOffset = this.indent;
      this.advanceNextNonspace();
      this.advanceOffset(fence[0].length, false);
      return 2;
    }

    if (!this.indented && first === '<') {
      const lazy = !this.allClosed && !this.blank && this.tip.kind === 'paragraph';
      const type = htmlBlockStart(rest, container.kind === 'paragraph' || lazy);
      if (type > 0) {
        this.closeUnmatchedBlocks();
        const block = this.addChild('html', this.offset);
        block.htmlType = type;
        return 2;
      }
    }

    if (!this.indented && container.kind === 'paragraph' && SETEXT_UNDERLINE.test(rest)) {
      this.closeUnmatchedBlocks();
      const heading = newBlock('heading', container.start, container.startLine);
      heading.level = first === '=' ? 1 : 2;
      heading.lines = container.lines;
      heading.end = this.lineStart + this.line.length;
      heading.endLine = this.lineNumber;
      this.replace(container, heading);
      this.advanceOffset(this.line.length - this.offset, false);
      return 2;
    }

    if (!this.indented && container.kind === 'paragraph' && this.startsTable(container, rest)) {
      return 2;
    }

    if (!this.indented && THEMATIC_BREAK.test(rest)) {
      this.closeUnmatchedBlocks();
      const rule = this.addChild('rule', this.nextNonspace);
      rule.end = this.lineStart + this.line.length;
      this.advanceOffset(this.line.length - this.offset, false);
      return 2;
    }

    if (!this.indented || container.kind === 'list') {
      const data = this.listMarker(container);
      if (data) {
        this.closeUnmatchedBlocks();
        const current = this.tip.list;
        if (
          this.tip.kind !== 'list' ||
          !current ||
          current.ordered !== data.ordered ||
          current.bullet !== data.bullet ||
          current.delimiter !== data.delimiter
        ) {
          const list = this.addChild('list', this.nextNonspace);
          list.list = data;
        }
        const item = this.addChild('item', this.nextNonspace);
        item.list = data;
        return 1;
      }
    }
    return 0;
  }

  /** An ATX heading's text: the closing `#`s and the spaces around the text removed. */
  private headingContent(): Segment {
    let text = this.line.slice(this.offset);
    let start = this.lineStart + this.offset;
    const lead = /^[ \t]*/.exec(text)?.[0].length ?? 0;
    text = text.slice(lead);
    start += lead;
    text = text
      .replace(/^#+[ \t]*$/, '')
      .replace(/[ \t]+#+[ \t]*$/, '')
      .replace(/[ \t]+$/, '');
    return { text, start };
  }

  /**
   * GitHub's tables: the paragraph's last line is the header row when this line is a delimiter row
   * with as many cells. Lines before it stay a paragraph.
   */
  private startsTable(paragraph: Open, rest: string): boolean {
    if (!rest.includes('|')) return false;
    const delimiter = splitRow({ text: rest, start: 0 });
    if (delimiter.length === 0 || !delimiter.every((cell) => DELIMITER_CELL.test(cell.text))) return false;
    const header = paragraph.lines[paragraph.lines.length - 1];
    if (!header) return false;
    if (splitRow(header).length !== delimiter.length) return false;
    this.closeUnmatchedBlocks();
    const parent = paragraph.parent ?? this.doc;
    paragraph.lines.pop();
    const previous = paragraph.lines[paragraph.lines.length - 1];
    if (previous) paragraph.end = previous.start + previous.text.length;
    const table = newBlock('table', header.start, this.lineNumber - 1);
    table.lines = [header];
    table.align = delimiter.map((cell) => alignOf(cell.text));
    table.end = this.lineStart + this.line.length;
    if (paragraph.lines.length === 0) {
      this.replace(paragraph, table);
    } else {
      this.finalize(paragraph, this.lineNumber - 2);
      table.parent = parent;
      parent.children.push(table);
      this.tip = table;
    }
    this.advanceOffset(this.line.length - this.offset, false);
    return true;
  }

  private listMarker(container: Open): ListData | null {
    if (this.indent >= 4) return null;
    const rest = this.line.slice(this.nextNonspace);
    let marker: string;
    let ordered = false;
    let bullet = '';
    let delimiter = '';
    let startNumber = 1;
    const bulletMatch = BULLET.exec(rest);
    const orderedMatch = bulletMatch ? null : ORDERED.exec(rest);
    if (bulletMatch) {
      marker = bulletMatch[0];
      bullet = marker;
    } else if (orderedMatch && (container.kind !== 'paragraph' || orderedMatch[1] === '1')) {
      marker = orderedMatch[0];
      ordered = true;
      startNumber = Number.parseInt(orderedMatch[1] ?? '1', 10);
      delimiter = orderedMatch[2] ?? '.';
    } else {
      return null;
    }
    const next = this.line.charAt(this.nextNonspace + marker.length);
    if (!(next === '' || next === ' ' || next === '\t')) return null;
    // A list item interrupting a paragraph cannot be empty.
    if (
      container.kind === 'paragraph' &&
      !/[^ \t]/.test(this.line.slice(this.nextNonspace + marker.length))
    ) {
      return null;
    }
    const markerOffset = this.indent;
    this.advanceNextNonspace();
    this.advanceOffset(marker.length, true);
    const spacesStartColumn = this.column;
    const spacesStartOffset = this.offset;
    do {
      this.advanceOffset(1, true);
    } while (this.column - spacesStartColumn < 5 && isSpaceOrTab(this.line.charAt(this.offset)));
    const blankItem = this.offset >= this.line.length;
    const spacesAfterMarker = this.column - spacesStartColumn;
    let padding: number;
    if (spacesAfterMarker >= 5 || spacesAfterMarker < 1 || blankItem) {
      padding = marker.length + 1;
      this.column = spacesStartColumn;
      this.offset = spacesStartOffset;
      this.partiallyConsumedTab = false;
      if (isSpaceOrTab(this.line.charAt(this.offset))) this.advanceOffset(1, true);
    } else {
      padding = marker.length + spacesAfterMarker;
    }
    return { ordered, bullet, delimiter, startNumber, markerOffset, padding };
  }

  private findNextNonspace(): void {
    let index = this.offset;
    let column = this.column;
    let ch = this.line.charAt(index);
    while (ch === ' ' || ch === '\t') {
      column += ch === ' ' ? 1 : 4 - (column % 4);
      index += 1;
      ch = this.line.charAt(index);
    }
    this.blank = ch === '';
    this.nextNonspace = index;
    this.nextNonspaceColumn = column;
    this.indent = column - this.column;
    this.indented = this.indent >= 4;
  }

  private advanceNextNonspace(): void {
    this.offset = this.nextNonspace;
    this.column = this.nextNonspaceColumn;
    this.partiallyConsumedTab = false;
  }

  /** Moves `count` characters, or `count` columns when `columns` (a tab may be partly used). */
  private advanceOffset(count: number, columns: boolean): void {
    let left = count;
    while (left > 0 && this.offset < this.line.length) {
      if (this.line.charAt(this.offset) === '\t') {
        const toTab = 4 - (this.column % 4);
        if (columns) {
          this.partiallyConsumedTab = toTab > left;
          const step = Math.min(toTab, left);
          this.column += step;
          if (!this.partiallyConsumedTab) this.offset += 1;
          left -= step;
        } else {
          this.partiallyConsumedTab = false;
          this.column += toTab;
          this.offset += 1;
          left -= 1;
        }
      } else {
        this.partiallyConsumedTab = false;
        this.offset += 1;
        this.column += 1;
        left -= 1;
      }
    }
  }

  private addLine(): void {
    if (this.partiallyConsumedTab) {
      this.offset += 1;
      this.partiallyConsumedTab = false;
    }
    const text = this.line.slice(this.offset);
    const start = this.lineStart + this.offset;
    this.tip.lines.push({ text, start });
    this.tip.end = start + text.length;
    this.tip.endLine = this.lineNumber;
  }

  private addChild(kind: Kind, offset: number): Open {
    while (!canContain(this.tip.kind, kind)) this.finalize(this.tip, this.lineNumber - 1);
    const block = newBlock(kind, this.lineStart + offset, this.lineNumber);
    block.parent = this.tip;
    this.tip.children.push(block);
    this.tip = block;
    return block;
  }

  /** Puts `next` where `previous` was, as the open tip. */
  private replace(previous: Open, next: Open): void {
    const parent = previous.parent ?? this.doc;
    const index = parent.children.indexOf(previous);
    next.parent = parent;
    parent.children[index] = next;
    previous.open = false;
    this.tip = next;
    if (this.oldTip === previous) this.oldTip = next;
    if (this.lastMatched === previous) this.lastMatched = next;
  }

  private closeUnmatchedBlocks(): void {
    if (this.allClosed) return;
    while (this.oldTip !== this.lastMatched) {
      const parent = this.oldTip.parent ?? this.doc;
      this.finalize(this.oldTip, this.lineNumber - 1);
      this.oldTip = parent;
    }
    this.allClosed = true;
  }

  private finalize(block: Open, endLine: number): void {
    if (!block.open) return;
    block.open = false;
    if (
      block.kind === 'item' ||
      block.kind === 'list' ||
      block.kind === 'quote' ||
      block.kind === 'document'
    ) {
      const last = block.children[block.children.length - 1];
      block.endLine = last ? last.endLine : block.startLine;
      block.end = last ? last.end : block.end;
    } else if (block.kind !== 'heading' && block.kind !== 'rule') {
      block.endLine = Math.max(block.startLine, Math.min(endLine, block.endLine));
    }
    if (block.kind === 'fence') block.lines.shift(); // the opening line holds the info string
    this.tip = block.parent ?? this.doc;
  }
}

/** A table row's cells: outer pipes dropped, split on pipes that are not escaped, spaces trimmed. */
function splitRow(row: Segment): Segment[] {
  let text = row.text;
  let start = row.start;
  const lead = /^[ \t]*/.exec(text)?.[0].length ?? 0;
  text = text.slice(lead).replace(/[ \t]+$/, '');
  start += lead;
  if (text.startsWith('|')) {
    text = text.slice(1);
    start += 1;
  }
  if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1);
  const cells: Segment[] = [];
  let cellStart = 0;
  for (let index = 0; index <= text.length; index += 1) {
    const ch = text.charAt(index);
    if (ch === '\\' && index + 1 < text.length) {
      index += 1;
      continue;
    }
    if (ch === '|' || index === text.length) {
      const raw = text.slice(cellStart, index);
      const leading = /^[ \t]*/.exec(raw)?.[0].length ?? 0;
      cells.push({ text: raw.slice(leading).replace(/[ \t]+$/, ''), start: start + cellStart + leading });
      cellStart = index + 1;
    }
  }
  return cells;
}

function alignOf(cell: string): Align {
  const left = cell.startsWith(':');
  const right = cell.endsWith(':');
  if (left && right) return 'center';
  if (right) return 'right';
  if (left) return 'left';
  return null;
}

/** The inline source for lines of one block: joined with "\n", each character's offset kept. */
function inlineSource(lines: readonly Segment[]): InlineSource {
  const text = lines.map((line) => line.text).join('\n');
  const map = new Int32Array(text.length);
  let at = 0;
  lines.forEach((line, index) => {
    for (let k = 0; k < line.text.length; k += 1) map[at + k] = line.start + k;
    at += line.text.length;
    if (index < lines.length - 1) {
      map[at] = line.start + line.text.length;
      at += 1;
    }
  });
  return { text, map };
}

/** A paragraph's lines without the spaces at its end. */
function trimLast(lines: readonly Segment[]): Segment[] {
  const out = [...lines];
  const last = out[out.length - 1];
  if (last) out[out.length - 1] = { text: last.text.replace(/[ \t]+$/, ''), start: last.start };
  return out;
}

class TreeBuilder {
  constructor(private readonly markdown: string) {}

  blocks(children: readonly Open[]): Block[] {
    const out: Block[] = [];
    for (const block of children) {
      const built = this.block(block);
      if (built) out.push(built);
    }
    return out;
  }

  private inline(lines: readonly Segment[], raw = false): Inline[] {
    return parseInline(inlineSource(trimLast(lines)), { markdown: this.markdown, raw });
  }

  private block(block: Open): Block | null {
    const range = { start: block.start, end: Math.max(block.start, block.end) };
    switch (block.kind) {
      case 'paragraph': {
        const children = this.inline(block.lines);
        return children.length > 0 ? { type: 'paragraph', ...range, children } : null;
      }
      case 'heading': {
        const level = Math.min(6, Math.max(1, block.level)) as 1 | 2 | 3 | 4 | 5 | 6;
        const children = this.inline(block.lines);
        return children.length > 0 ? { type: 'heading', ...range, level, children } : null;
      }
      case 'quote': {
        const children = this.blocks(block.children);
        return children.length > 0 ? { type: 'quote', ...range, children } : null;
      }
      case 'list':
        return this.list(block, range);
      case 'fence': {
        const lines: TextNode[][] = block.lines.map((line) =>
          line.text === ''
            ? []
            : [
                {
                  type: 'text',
                  value: line.text,
                  start: line.start,
                  end: line.start + line.text.length,
                  literal: false,
                },
              ],
        );
        while (lines.length > 0 && (lines[lines.length - 1]?.length ?? 0) === 0) lines.pop();
        return { type: 'code', ...range, lines };
      }
      case 'html': {
        // Comments, scripts, styles and declarations show nothing; other HTML keeps its text only.
        if (block.htmlType <= 5) return null;
        const children = this.inline(block.lines, true);
        return children.some((node) => node.type !== 'break' && node.type !== 'softbreak')
          ? { type: 'paragraph', ...range, children }
          : null;
      }
      case 'table':
        return this.table(block, range);
      case 'rule':
        return { type: 'rule', ...range };
      case 'document':
      case 'item':
        return null;
    }
  }

  private list(block: Open, range: { start: number; end: number }): Block | null {
    const data = block.list;
    if (!data) return null;
    const items: ListItem[] = [];
    let tight = true;
    block.children.forEach((item, index) => {
      const next = block.children[index + 1];
      if (next && endsWithBlankLine(item, next)) tight = false;
      item.children.forEach((child, childIndex) => {
        const following = item.children[childIndex + 1];
        if (following && endsWithBlankLine(child, following)) tight = false;
        if (!following && next && endsWithBlankLine(child, next)) tight = false;
      });
      const only = item.children.length === 1 ? item.children[0] : undefined;
      if (
        !data.ordered &&
        only?.kind === 'list' &&
        only.list &&
        !only.list.ordered &&
        only.startLine === item.startLine
      ) {
        // Gemini's `*   * **Price:** …`: the inner bullet is this bullet.
        const inner = this.list(only, { start: only.start, end: only.end });
        if (inner?.type === 'list') {
          items.push(...inner.items);
          return;
        }
      }
      items.push({
        start: item.start,
        end: Math.max(item.start, item.end),
        children: this.blocks(item.children),
      });
    });
    if (items.length === 0) return null;
    return { type: 'list', ...range, ordered: data.ordered, startNumber: data.startNumber, tight, items };
  }

  private table(block: Open, range: { start: number; end: number }): Block | null {
    const [header, ...rows] = block.lines;
    if (!header) return null;
    const width = block.align.length;
    const cells = (row: Segment): TableCell[] => {
      const split = splitRow(row).slice(0, width);
      while (split.length < width) split.push({ text: '', start: row.start + row.text.length });
      return split.map((cell) => ({ children: cell.text === '' ? [] : this.inline([cell]) }));
    };
    return { type: 'table', ...range, align: block.align, head: cells(header), rows: rows.map(cells) };
  }
}

/** Whether a blank line separates a block from the one after it (CommonMark's loose lists). */
function endsWithBlankLine(block: Open, next: Open): boolean {
  return block.endLine < next.startLine - 1;
}

/** Parses a stored answer's markdown into the safe tree (tree.ts). */
export function parseMarkdown(markdown: string): Block[] {
  const doc = new BlockParser(markdown).parse();
  return new TreeBuilder(markdown).blocks(doc.children);
}
