import type { Block, Inline, ListItem, SourceRange } from './tree';

/**
 * Long sections fold (F3-02, step 09 section 4.2). A section runs from one heading (levels 1 to 3)
 * to the next. When its text is longer than FOLD_SECTION_AT characters, about the first
 * KEEP_OPEN characters stay open, in whole blocks or list items, and the rest folds behind a
 * control the reader opens. In the 360 stored answers, sections have a median of about 460
 * characters of text and 87 of 1,272 are over 1,500 (decision S09-04).
 */
export const FOLD_SECTION_AT = 1500;
export const KEEP_OPEN = 800;
/** A fold that would hide less than this is not worth a click: the section stays open. */
const MIN_FOLDED = 300;

export interface Section {
  readonly open: readonly Block[];
  /** Empty when the section does not fold. */
  readonly folded: readonly Block[];
}

/** Characters of text a reader sees, link addresses and markdown marks left out. */
export function textLength(block: Block): number {
  switch (block.type) {
    case 'paragraph':
    case 'heading':
      return inlineLength(block.children);
    case 'list':
      return block.items.reduce((sum, item) => sum + itemLength(item), 0);
    case 'quote':
      return block.children.reduce((sum, child) => sum + textLength(child), 0);
    case 'code':
      return block.lines.reduce(
        (sum, line) => sum + line.reduce((n, node) => n + node.value.length, 0) + 1,
        0,
      );
    case 'table':
      return [block.head, ...block.rows].reduce(
        (sum, row) => sum + row.reduce((n, cell) => n + inlineLength(cell.children) + 1, 0),
        0,
      );
    case 'rule':
      return 0;
  }
}

function itemLength(item: ListItem): number {
  return item.children.reduce((sum, child) => sum + textLength(child), 0);
}

function inlineLength(nodes: readonly Inline[]): number {
  let sum = 0;
  for (const node of nodes) {
    switch (node.type) {
      case 'text':
        sum += node.value.length;
        break;
      case 'image':
        sum += node.alt.length + 6;
        break;
      case 'break':
      case 'softbreak':
        sum += 1;
        break;
      default:
        sum += inlineLength(node.children);
    }
  }
  return sum;
}

/** The answer's sections, each with the part that stays open and the part that folds. */
export function foldSections(blocks: readonly Block[], foldLong = true): Section[] {
  const groups: Block[][] = [];
  for (const block of blocks) {
    const current = groups[groups.length - 1];
    if (!current || (block.type === 'heading' && block.level <= 3)) groups.push([block]);
    else current.push(block);
  }
  return groups.map((group) => (foldLong ? foldSection(group) : { open: group, folded: [] }));
}

function foldSection(blocks: readonly Block[]): Section {
  const total = blocks.reduce((sum, block) => sum + textLength(block), 0);
  if (total <= FOLD_SECTION_AT) return { open: blocks, folded: [] };
  const open: Block[] = [];
  let used = 0;
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index] as Block;
    const length = textLength(block);
    if (used + length <= KEEP_OPEN || open.length === 0) {
      if (used + length > KEEP_OPEN && block.type === 'list' && block.items.length > 1) {
        const split = splitList(block, KEEP_OPEN - used);
        open.push(split.head);
        return worthFolding({ open, folded: [split.tail, ...blocks.slice(index + 1)] }, blocks);
      }
      open.push(block);
      used += length;
      if (used >= KEEP_OPEN) return worthFolding({ open, folded: blocks.slice(index + 1) }, blocks);
      continue;
    }
    if (
      block.type === 'list' &&
      block.items.length > 1 &&
      itemLength(block.items[0] as ListItem) <= KEEP_OPEN - used
    ) {
      const split = splitList(block, KEEP_OPEN - used);
      open.push(split.head);
      return worthFolding({ open, folded: [split.tail, ...blocks.slice(index + 1)] }, blocks);
    }
    return worthFolding({ open, folded: blocks.slice(index) }, blocks);
  }
  return { open, folded: [] };
}

function worthFolding(section: Section, blocks: readonly Block[]): Section {
  const folded = section.folded.reduce((sum, block) => sum + textLength(block), 0);
  return folded < MIN_FOLDED ? { open: blocks, folded: [] } : section;
}

type ListBlock = Extract<Block, { type: 'list' }>;

/** Splits a list after the items that fit in `room` (at least one); numbering carries on. */
function splitList(
  list: ListBlock,
  room: number,
  sizeOf: (item: ListItem) => number = itemLength,
): { head: ListBlock; tail: ListBlock } {
  let used = 0;
  let count = 0;
  for (const item of list.items) {
    const length = sizeOf(item);
    if (count > 0 && used + length > room) break;
    used += length;
    count += 1;
  }
  count = Math.min(count, list.items.length - 1);
  const head = list.items.slice(0, count);
  const tail = list.items.slice(count);
  return {
    head: { ...list, items: head, ...rangeOf(head) },
    tail: { ...list, items: tail, startNumber: list.startNumber + count, ...rangeOf(tail) },
  };
}

/*
 * An opening is measured in lines, not characters: where room is short it is height that runs out,
 * and a heading or a short list item takes up the whole line it stands on.
 */

/** Characters on one line of a report's page. Devanagari fits a few more, its vowel signs counted. */
const LINE = 95;
/** The space around a paragraph, a list, a table or a block of code, as a part of a line. */
const GAP = 0.5;

/** Where text ends that begins after `from` characters, when a line break uses up the rest of its line. */
function endOf(nodes: readonly Inline[], from = 0): number {
  return nodes.reduce((at, node) => {
    if (node.type === 'break') return Math.ceil(Math.max(at, 1) / LINE) * LINE;
    return 'children' in node ? endOf(node.children, at) : at + inlineLength([node]);
  }, from);
}

const rowsFor = (length: number, width = LINE): number => Math.max(1, Math.ceil(length / width));

const sum = <T>(items: readonly T[], sizeOf: (item: T) => number): number =>
  items.reduce((total, item) => total + sizeOf(item), 0);

/** About how many lines a block takes up, the space around it included. */
function linesOf(block: Block): number {
  switch (block.type) {
    case 'paragraph':
      return GAP + rowsFor(endOf(block.children));
    case 'heading':
      return 1 + rowsFor(endOf(block.children));
    case 'list':
      return GAP + sum(block.items, itemLines);
    case 'quote':
      return sum(block.children, linesOf);
    case 'code':
      return GAP + sum(block.lines, (line) => rowsFor(sum(line, (node) => node.value.length)));
    case 'table': {
      const width = LINE / Math.max(1, block.head.length);
      // A row is as tall as its tallest cell, with space above and below.
      return (
        GAP +
        sum(
          [block.head, ...block.rows],
          (row) => 0.7 + Math.max(1, ...row.map((cell) => rowsFor(endOf(cell.children), width))),
        )
      );
    }
    case 'rule':
      return 1;
  }
}

function itemLines(item: ListItem): number {
  return 0.2 + sum(item.children, (child) => linesOf(child) - (child.type === 'paragraph' ? GAP : 0));
}

/**
 * An answer's opening for a place with room for about this many lines, such as a report's page, and
 * the rest. The cut falls between blocks, between a list's items or after a sentence, never inside
 * one; something always shows, even when the first sentence alone is longer than the room.
 */
export function splitOpening(blocks: readonly Block[], lines: number): Section {
  const open: Block[] = [];
  let used = 0;
  for (const [index, block] of blocks.entries()) {
    const height = linesOf(block);
    if (used + height <= lines) {
      open.push(block);
      used += height;
      continue;
    }
    const split = splitBlock(block, lines - used - GAP, open.length === 0);
    const rest = blocks.slice(index + 1);
    if (split) return { open: [...open, split.head], folded: [split.tail, ...rest] };
    if (open.length === 0) return { open: [block], folded: rest };
    // A heading with nothing under it belongs to what follows.
    let keep = open.length;
    while (keep > 1 && open[keep - 1]?.type === 'heading') keep -= 1;
    return { open: open.slice(0, keep), folded: [...open.slice(keep), block, ...rest] };
  }
  return { open: blocks, folded: [] };
}

/** A list cut between items or a paragraph cut after a sentence; null when neither fits the room. */
function splitBlock(block: Block, room: number, first: boolean): { head: Block; tail: Block } | null {
  if (block.type === 'list' && block.items.length > 1)
    return first || itemLines(block.items[0] as ListItem) <= room ? splitList(block, room, itemLines) : null;
  return block.type === 'paragraph' ? splitParagraph(block, Math.floor(room) * LINE) : null;
}

/** Where a sentence ends: its mark, then a space. `।` ends one in Hindi. */
const SENTENCE_END = /[.!?।]["”’)]?\s+/gu;

function splitParagraph(
  block: Extract<Block, { type: 'paragraph' }>,
  room: number,
): { head: Block; tail: Block } | null {
  let used = 0;
  let cut: { readonly child: number; readonly at: number } | null = null;
  for (const [child, node] of block.children.entries()) {
    if (node.type === 'text' && !node.literal)
      for (const match of node.value.matchAll(SENTENCE_END)) {
        const at = match.index + match[0].length;
        if (used + at <= room + 1 && at < node.value.length) cut = { child, at };
      }
    used = endOf([node], used);
    if (used > room) break;
  }
  if (cut === null) return null;
  const node = block.children[cut.child] as Extract<Inline, { type: 'text' }>;
  const middle = node.start + cut.at;
  return {
    head: {
      ...block,
      end: middle,
      children: [
        ...block.children.slice(0, cut.child),
        { ...node, end: middle, value: node.value.slice(0, cut.at) },
      ],
    },
    tail: {
      ...block,
      start: middle,
      children: [
        { ...node, start: middle, value: node.value.slice(cut.at) },
        ...block.children.slice(cut.child + 1),
      ],
    },
  };
}

function rangeOf(items: readonly ListItem[]): SourceRange {
  return { start: items[0]?.start ?? 0, end: items[items.length - 1]?.end ?? 0 };
}

/** The source range a run of blocks covers, to tell whether a fold hides a highlighted mention. */
export function rangeOfBlocks(blocks: readonly Block[]): SourceRange | null {
  if (blocks.length === 0) return null;
  return {
    start: Math.min(...blocks.map((block) => block.start)),
    end: Math.max(...blocks.map((block) => block.end)),
  };
}
