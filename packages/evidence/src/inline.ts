import { decodeReference, decodeReferences } from './entities';
import { DROPPED_WITH_CONTENT, endOfDropped, htmlTagAt } from './html';
import type { Inline, TextNode } from './tree';
import { safeHref } from './urls';

/**
 * Inline markdown (CommonMark 0.31 and GitHub's strikethrough and bare-address links) for one
 * paragraph, heading or table cell, parsed into the safe tree with the source offset of every
 * character kept. The algorithm is CommonMark's: a delimiter stack for emphasis and a bracket stack
 * for links. Not handled: reference links (no stored answer defines one; they show as written).
 */

/** The text of one paragraph, heading or table cell: its lines joined with "\n". */
export interface InlineSource {
  readonly text: string;
  /** For each UTF-16 unit of `text`, its offset in the stored markdown. */
  readonly map: Int32Array;
}

export interface InlineOptions {
  /** The whole stored markdown, to check what comes before a bare address. */
  readonly markdown: string;
  /** Raw HTML block content: only tags, references and line breaks mean anything. */
  readonly raw?: boolean;
}

type NodeType =
  | 'root'
  | 'text'
  | 'em'
  | 'strong'
  | 'del'
  | 'engine_highlight'
  | 'code'
  | 'link'
  | 'image'
  | 'break'
  | 'softbreak';

/** A node while parsing: a doubly linked list, as CommonMark's emphasis algorithm moves runs of nodes. */
class Node {
  value = '';
  start = 0;
  end = 0;
  literal = false;
  href: string | null = null;
  /** A link written as a bare address or `<address>`: its words are the address, never a chip. */
  autolink = false;
  parent: Node | null = null;
  first: Node | null = null;
  last: Node | null = null;
  prev: Node | null = null;
  next: Node | null = null;

  constructor(readonly type: NodeType) {}

  append(child: Node): void {
    child.unlink();
    child.parent = this;
    if (this.last) {
      this.last.next = child;
      child.prev = this.last;
      this.last = child;
    } else {
      this.first = child;
      this.last = child;
    }
  }

  insertAfter(sibling: Node): void {
    sibling.unlink();
    sibling.next = this.next;
    if (sibling.next) sibling.next.prev = sibling;
    sibling.prev = this;
    this.next = sibling;
    sibling.parent = this.parent;
    if (sibling.parent && !sibling.next) sibling.parent.last = sibling;
  }

  unlink(): void {
    if (this.prev) this.prev.next = this.next;
    else if (this.parent) this.parent.first = this.next;
    if (this.next) this.next.prev = this.prev;
    else if (this.parent) this.parent.last = this.prev;
    this.parent = null;
    this.next = null;
    this.prev = null;
  }
}

interface Delimiter {
  readonly char: string;
  count: number;
  readonly origCount: number;
  readonly node: Node;
  readonly canOpen: boolean;
  readonly canClose: boolean;
  prev: Delimiter | null;
  next: Delimiter | null;
}

interface Bracket {
  readonly node: Node;
  readonly image: boolean;
  active: boolean;
  readonly previousDelimiter: Delimiter | null;
  readonly prev: Bracket | null;
  /** Where `[` or `![` starts in the inline text. */
  readonly index: number;
}

const ASCII_PUNCTUATION = /^[!-/:-@[-`{-~]$/;
// eslint-disable-next-line no-control-regex -- CommonMark: link addresses hold no spaces or control characters
const SPACE_OR_CONTROL = /[\u0000-\u0020\u007f]/;
// eslint-disable-next-line no-control-regex -- the same rule for `<scheme:address>` links
const AUTOLINK = /^<([A-Za-z][A-Za-z0-9.+-]{1,31}:[^<>\u0000-\u0020]*)>/;
const UNICODE_WHITESPACE = /^[\s\p{Zs}]$/u;
const UNICODE_PUNCTUATION = /^[\p{P}\p{S}]$/u;
const SPECIAL = /[\n\\`*_~[\]!<&]/g;
const SPECIAL_RAW = /[\n<&]/g;

/** Step 05's citation chips: link text that names a source rather than saying something (`[2]`, `[zoho.com]`). */
const CHIP_TEXT = /^\s*(?:\[?\+?\d{1,3}\]?|(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+)\s*$/i;

/** DataForSEO's marks around the sentence Google highlighted in an AI Overview or AI Mode answer. */
const ENGINE_HIGHLIGHT_START = '[Highlight start]';
const ENGINE_HIGHLIGHT_END = '[Highlight end]';
const ENGINE_HIGHLIGHT_CODE = /^\s*\[Highlight start\]([\s\S]*)\[Highlight end\]\s*$/;

/** Bare web addresses GitHub links: `https://…`, `http://…` and `www.…`. */
const BARE_ADDRESS = /(?:https?:\/\/|www\.)[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)+[^\s<]*/giu;

class InlineParser {
  private pos = 0;
  private delimiters: Delimiter | null = null;
  private brackets: Bracket | null = null;

  constructor(
    private readonly source: InlineSource,
    private readonly root: Node,
    private readonly options: InlineOptions,
  ) {}

  parse(): void {
    const { text } = this.source;
    while (this.pos < text.length) {
      const ch = text.charAt(this.pos);
      if (this.options.raw) {
        if (ch === '\n') this.newline();
        else if (ch === '<') this.angle();
        else if (ch === '&') this.reference();
        else this.plain();
        continue;
      }
      switch (ch) {
        case '\n':
          this.newline();
          break;
        case '\\':
          this.backslash();
          break;
        case '`':
          this.backticks();
          break;
        case '*':
        case '_':
        case '~':
          this.delimiterRun(ch);
          break;
        case '[':
          this.openBracket(false);
          break;
        case '!':
          if (text.charAt(this.pos + 1) === '[') this.openBracket(true);
          else this.plain();
          break;
        case ']':
          this.closeBracket();
          break;
        case '<':
          this.angle();
          break;
        case '&':
          this.reference();
          break;
        default:
          this.plain();
      }
    }
    this.processEmphasis(null);
  }

  /** A text node for `text[from, to)`, which lies on one line and so is contiguous in the source. */
  private textNode(from: number, to: number): Node {
    const node = new Node('text');
    // eslint-disable-next-line no-control-regex -- CommonMark replaces NUL with U+FFFD
    node.value = this.source.text.slice(from, to).replace(/\u0000/g, '\ufffd');
    node.start = this.source.map[from] ?? 0;
    node.end = node.start + (to - from);
    return node;
  }

  private addText(from: number, to: number): Node {
    const node = this.textNode(from, to);
    this.root.append(node);
    return node;
  }

  /** A text node whose value is not its source: an escape or a character reference. */
  private addLiteral(value: string, from: number, to: number): void {
    const node = new Node('text');
    node.value = value === '\u0000' ? '\ufffd' : value;
    node.literal = true;
    node.start = this.source.map[from] ?? 0;
    node.end = (this.source.map[to - 1] ?? node.start) + 1;
    this.root.append(node);
  }

  private plain(): void {
    const special = this.options.raw ? SPECIAL_RAW : SPECIAL;
    special.lastIndex = this.pos + 1;
    const match = special.exec(this.source.text);
    const end = match ? match.index : this.source.text.length;
    this.addText(this.pos, end);
    this.pos = end;
  }

  private newline(): void {
    this.pos += 1;
    const last = this.root.last;
    let hard = false;
    if (last && last.type === 'text' && !last.literal) {
      const trailing = /[ \t]*$/.exec(last.value)?.[0] ?? '';
      // Two or more spaces before the line break make it a hard one (CommonMark).
      hard = (/ *$/.exec(last.value)?.[0].length ?? 0) >= 2;
      if (trailing.length > 0) {
        last.value = last.value.slice(0, -trailing.length);
        last.end -= trailing.length;
        if (last.value === '') last.unlink();
      }
    }
    this.root.append(new Node(hard ? 'break' : 'softbreak'));
    this.skipSpaces();
  }

  private skipSpaces(): void {
    while (this.source.text.charAt(this.pos) === ' ' || this.source.text.charAt(this.pos) === '\t') {
      this.pos += 1;
    }
  }

  private backslash(): void {
    const next = this.source.text.charAt(this.pos + 1);
    if (next === '\n') {
      this.root.append(new Node('break'));
      this.pos += 2;
      this.skipSpaces();
    } else if (ASCII_PUNCTUATION.test(next)) {
      this.addLiteral(next, this.pos, this.pos + 2);
      this.pos += 2;
    } else {
      this.addText(this.pos, this.pos + 1);
      this.pos += 1;
    }
  }

  private backticks(): void {
    const { text } = this.source;
    let run = 0;
    while (text.charAt(this.pos + run) === '`') run += 1;
    const after = this.pos + run;
    let search = after;
    let closer = -1;
    while (search < text.length) {
      const at = text.indexOf('`', search);
      if (at === -1) break;
      let length = 0;
      while (text.charAt(at + length) === '`') length += 1;
      if (length === run) {
        closer = at;
        break;
      }
      search = at + length;
    }
    if (closer === -1) {
      this.addText(this.pos, after);
      this.pos = after;
      return;
    }
    const content = text.slice(after, closer);
    const highlighted = ENGINE_HIGHLIGHT_CODE.exec(content);
    if (highlighted) {
      // DataForSEO wraps Google's highlighted sentence in a code span: show it as words, not code.
      const innerStart = after + content.indexOf(ENGINE_HIGHLIGHT_START) + ENGINE_HIGHLIGHT_START.length;
      const innerEnd = after + content.lastIndexOf(ENGINE_HIGHLIGHT_END);
      const wrapper = new Node('engine_highlight');
      parseInto(wrapper, this.slice(innerStart, innerEnd), this.options);
      this.root.append(wrapper);
      this.pos = closer + run;
      return;
    }
    let from = after;
    let to = closer;
    // One space is stripped from each side when both are there and the content is not all spaces.
    if (
      to - from >= 2 &&
      /^[ \n]$/.test(text.charAt(from)) &&
      /^[ \n]$/.test(text.charAt(to - 1)) &&
      /[^ \n]/.test(content)
    ) {
      from += 1;
      to -= 1;
    }
    const code = new Node('code');
    let lineStart = from;
    for (let index = from; index <= to; index += 1) {
      if (index === to || text.charAt(index) === '\n') {
        if (index > lineStart) code.append(this.textNode(lineStart, index));
        if (index < to) {
          // A line break inside a code span reads as a space.
          const space = new Node('text');
          space.value = ' ';
          space.literal = true;
          space.start = this.source.map[index] ?? 0;
          space.end = space.start + 1;
          code.append(space);
        }
        lineStart = index + 1;
      }
    }
    this.root.append(code);
    this.pos = closer + run;
  }

  /** The inline source between two indices, for content parsed on its own. */
  private slice(from: number, to: number): InlineSource {
    return { text: this.source.text.slice(from, to), map: this.source.map.slice(from, to) };
  }

  private charBefore(index: number): string {
    if (index <= 0) return '\n';
    const low = this.source.text.charCodeAt(index - 1);
    if (low >= 0xdc00 && low <= 0xdfff && index >= 2) return this.source.text.slice(index - 2, index);
    return this.source.text.charAt(index - 1);
  }

  private charAfter(index: number): string {
    if (index >= this.source.text.length) return '\n';
    return String.fromCodePoint(this.source.text.codePointAt(index) ?? 10);
  }

  private delimiterRun(char: string): void {
    const { text } = this.source;
    let count = 0;
    while (text.charAt(this.pos + count) === char) count += 1;
    const before = this.charBefore(this.pos);
    const after = this.charAfter(this.pos + count);
    const afterSpace = UNICODE_WHITESPACE.test(after);
    const afterPunct = UNICODE_PUNCTUATION.test(after);
    const beforeSpace = UNICODE_WHITESPACE.test(before);
    const beforePunct = UNICODE_PUNCTUATION.test(before);
    const leftFlanking = !afterSpace && (!afterPunct || beforeSpace || beforePunct);
    const rightFlanking = !beforeSpace && (!beforePunct || afterSpace || afterPunct);
    let canOpen: boolean;
    let canClose: boolean;
    if (char === '_') {
      canOpen = leftFlanking && (!rightFlanking || beforePunct);
      canClose = rightFlanking && (!leftFlanking || afterPunct);
    } else {
      canOpen = leftFlanking;
      canClose = rightFlanking;
    }
    const node = this.addText(this.pos, this.pos + count);
    this.pos += count;
    // Strikethrough takes one or two tildes; longer runs are text.
    if (char === '~' && count > 2) return;
    if (!canOpen && !canClose) return;
    const delimiter: Delimiter = {
      char,
      count,
      origCount: count,
      node,
      canOpen,
      canClose,
      prev: this.delimiters,
      next: null,
    };
    if (this.delimiters) this.delimiters.next = delimiter;
    this.delimiters = delimiter;
  }

  private openBracket(image: boolean): void {
    const length = image ? 2 : 1;
    const node = this.addText(this.pos, this.pos + length);
    this.brackets = {
      node,
      image,
      active: true,
      previousDelimiter: this.delimiters,
      prev: this.brackets,
      index: this.pos,
    };
    this.pos += length;
  }

  private closeBracket(): void {
    const opener = this.brackets;
    const closeAt = this.pos;
    this.pos += 1;
    if (!opener) {
      this.addText(closeAt, closeAt + 1);
      return;
    }
    if (!opener.active) {
      this.addText(closeAt, closeAt + 1);
      this.brackets = opener.prev;
      return;
    }
    const tail = this.linkTail(this.pos);
    if (!tail) {
      this.brackets = opener.prev;
      this.addText(closeAt, closeAt + 1);
      return;
    }
    const node = new Node(opener.image ? 'image' : 'link');
    node.href = safeHref(tail.destination);
    node.start = this.source.map[opener.index] ?? 0;
    node.end = (this.source.map[tail.end - 1] ?? node.start) + 1;
    let child = opener.node.next;
    while (child) {
      const next = child.next;
      node.append(child);
      child = next;
    }
    this.root.append(node);
    this.processEmphasis(opener.previousDelimiter);
    this.brackets = opener.prev;
    opener.node.unlink();
    // No links inside links: earlier link openers can no longer make one.
    if (!opener.image) {
      for (let earlier = this.brackets; earlier; earlier = earlier.prev) {
        if (!earlier.image) earlier.active = false;
      }
    }
    this.pos = tail.end;
  }

  /** `(destination "title")` right after `]`: the destination and where the link ends. */
  private linkTail(index: number): { destination: string; end: number } | null {
    const { text } = this.source;
    if (text.charAt(index) !== '(') return null;
    let at = this.skipLinkSpace(index + 1);
    let destination: string;
    if (text.charAt(at) === '<') {
      const match = /^<((?:[^\n<>\\]|\\.)*)>/.exec(text.slice(at));
      if (!match) return null;
      destination = match[1] ?? '';
      at += match[0].length;
    } else {
      let depth = 0;
      let end = at;
      while (end < text.length) {
        const ch = text.charAt(end);
        if (ch === '\\' && ASCII_PUNCTUATION.test(text.charAt(end + 1))) {
          end += 2;
          continue;
        }
        if (ch === '(') {
          depth += 1;
          if (depth > 32) return null;
        } else if (ch === ')') {
          if (depth === 0) break;
          depth -= 1;
        } else if (SPACE_OR_CONTROL.test(ch)) {
          break;
        }
        end += 1;
      }
      if (depth !== 0) return null;
      destination = text.slice(at, end);
      at = end;
    }
    const beforeTitle = at;
    at = this.skipLinkSpace(at);
    const quote = text.charAt(at);
    if (at > beforeTitle && (quote === '"' || quote === "'" || quote === '(')) {
      const close = quote === '(' ? ')' : quote;
      let end = at + 1;
      while (end < text.length && text.charAt(end) !== close) {
        end += text.charAt(end) === '\\' ? 2 : 1;
      }
      at = end < text.length ? this.skipLinkSpace(end + 1) : beforeTitle;
    }
    at = this.skipLinkSpace(at);
    if (text.charAt(at) !== ')') return null;
    return { destination: decodeReferences(unescape(destination)), end: at + 1 };
  }

  /** Spaces, tabs and at most one line break. */
  private skipLinkSpace(index: number): number {
    const { text } = this.source;
    let at = index;
    let lineBreaks = 0;
    while (at < text.length) {
      const ch = text.charAt(at);
      if (ch === ' ' || ch === '\t') at += 1;
      else if (ch === '\n' && lineBreaks === 0) {
        lineBreaks += 1;
        at += 1;
      } else break;
    }
    return at;
  }

  private angle(): void {
    const { text } = this.source;
    const rest = text.slice(this.pos, this.pos + 4096);
    const autolink = AUTOLINK.exec(rest);
    if (autolink && !this.options.raw) {
      const address = autolink[1] ?? '';
      const href = safeHref(address);
      const inner = this.textNode(this.pos + 1, this.pos + 1 + address.length);
      if (href) {
        const link = new Node('link');
        link.href = href;
        link.autolink = true;
        link.append(inner);
        this.root.append(link);
      } else {
        this.root.append(inner);
      }
      this.pos += autolink[0].length;
      return;
    }
    const email =
      /^<([a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*)>/.exec(
        rest,
      );
    if (email && !this.options.raw) {
      this.addText(this.pos + 1, this.pos + 1 + (email[1] ?? '').length);
      this.pos += email[0].length;
      return;
    }
    const tag = htmlTagAt(text, this.pos);
    if (!tag) {
      this.addText(this.pos, this.pos + 1);
      this.pos += 1;
      return;
    }
    if (tag.kind === 'open' && tag.name === 'br') {
      this.root.append(new Node('break'));
      this.pos += tag.length;
      return;
    }
    if (tag.kind === 'open' && !tag.selfClosing && DROPPED_WITH_CONTENT.has(tag.name)) {
      this.pos = endOfDropped(text, this.pos + tag.length, tag.name);
      return;
    }
    // Any other tag, comment or declaration is dropped; the text around it stays.
    this.pos += tag.length;
  }

  private reference(): void {
    const decoded = decodeReference(this.source.text, this.pos);
    if (decoded) {
      this.addLiteral(decoded.value, this.pos, this.pos + decoded.length);
      this.pos += decoded.length;
    } else {
      this.addText(this.pos, this.pos + 1);
      this.pos += 1;
    }
  }

  /** CommonMark's "process emphasis" over the delimiters above `bottom`. */
  private processEmphasis(bottom: Delimiter | null): void {
    const openersBottom = new Map<string, Delimiter | null>();
    let closer = this.delimiters;
    while (closer && closer.prev !== bottom) closer = closer.prev;
    while (closer) {
      if (!closer.canClose) {
        closer = closer.next;
        continue;
      }
      const key = `${closer.char}${closer.canOpen ? 1 : 0}${closer.origCount % 3}`;
      const floor = openersBottom.has(key) ? (openersBottom.get(key) ?? null) : bottom;
      let opener = closer.prev;
      let found = false;
      while (opener && opener !== bottom && opener !== floor) {
        if (opener.char === closer.char && opener.canOpen) {
          if (closer.char === '~') {
            if (opener.count === closer.count) {
              found = true;
              break;
            }
          } else {
            const oddMatch =
              (closer.canOpen || opener.canClose) &&
              closer.origCount % 3 !== 0 &&
              (opener.origCount + closer.origCount) % 3 === 0;
            if (!oddMatch) {
              found = true;
              break;
            }
          }
        }
        opener = opener.prev;
      }
      const oldCloser = closer;
      if (found && opener) {
        const use = closer.char === '~' ? closer.count : closer.count >= 2 && opener.count >= 2 ? 2 : 1;
        const openerNode = opener.node;
        const closerNode = closer.node;
        opener.count -= use;
        closer.count -= use;
        openerNode.value = openerNode.value.slice(0, openerNode.value.length - use);
        openerNode.end -= use;
        closerNode.value = closerNode.value.slice(use);
        closerNode.start += use;
        const styled = new Node(closer.char === '~' ? 'del' : use === 1 ? 'em' : 'strong');
        let child = openerNode.next;
        while (child && child !== closerNode) {
          const next = child.next;
          styled.append(child);
          child = next;
        }
        openerNode.insertAfter(styled);
        // Delimiters between the opener and the closer can no longer match.
        opener.next = closer;
        closer.prev = opener;
        if (opener.count === 0) {
          openerNode.unlink();
          this.removeDelimiter(opener);
        }
        if (closer.count === 0) {
          closerNode.unlink();
          const next = closer.next;
          this.removeDelimiter(closer);
          closer = next;
        }
      } else {
        closer = closer.next;
        openersBottom.set(key, oldCloser.prev);
        if (!oldCloser.canOpen) this.removeDelimiter(oldCloser);
      }
    }
    while (this.delimiters && this.delimiters !== bottom) this.removeDelimiter(this.delimiters);
  }

  private removeDelimiter(delimiter: Delimiter): void {
    if (delimiter.prev) delimiter.prev.next = delimiter.next;
    if (delimiter.next) delimiter.next.prev = delimiter.prev;
    else this.delimiters = delimiter.prev;
  }
}

function unescape(text: string): string {
  return text.replace(/\\([!-/:-@[-`{-~])/g, '$1');
}

function parseInto(root: Node, source: InlineSource, options: InlineOptions): void {
  new InlineParser(source, root, options).parse();
}

/** Splits a source text node at `at`: the node keeps the start, the returned node the rest. */
function splitText(node: Node, at: number): Node {
  const rest = new Node('text');
  rest.value = node.value.slice(at);
  rest.start = node.start + at;
  rest.end = node.end;
  node.value = node.value.slice(0, at);
  node.end = node.start + at;
  node.insertAfter(rest);
  return rest;
}

function isPlainText(node: Node | null): boolean {
  return node !== null && node.type === 'text' && !node.literal;
}

/** Joins neighbouring text nodes that are neighbours in the source too. */
function mergeText(parent: Node): void {
  let node = parent.first;
  while (node) {
    if (node.first) mergeText(node);
    const next = node.next;
    if (next && isPlainText(node) && isPlainText(next) && node.end === next.start) {
      node.value += next.value;
      node.end = next.end;
      next.unlink();
      continue;
    }
    node = next;
  }
}

/**
 * Turns DataForSEO's `[Highlight start] … [Highlight end]` marks, when they sit at one level of an
 * answer, into the sentence Google highlighted; marks left over are dropped.
 */
function engineHighlights(parent: Node): void {
  for (let child = parent.first; child; child = child.next) {
    if (child.first && child.type !== 'code') engineHighlights(child);
  }
  let node = parent.first;
  while (node) {
    if (!isPlainText(node)) {
      node = node.next;
      continue;
    }
    const at = node.value.indexOf(ENGINE_HIGHLIGHT_START);
    if (at === -1) {
      node = node.next;
      continue;
    }
    const after = splitText(node, at);
    const inside = splitText(after, ENGINE_HIGHLIGHT_START.length);
    after.unlink();
    let end: Node | null = inside;
    while (end && !(isPlainText(end) && end.value.includes(ENGINE_HIGHLIGHT_END))) end = end.next;
    if (!end) {
      node = inside;
      continue;
    }
    const endAt = end.value.indexOf(ENGINE_HIGHLIGHT_END);
    const mark = splitText(end, endAt);
    const rest = splitText(mark, ENGINE_HIGHLIGHT_END.length);
    mark.unlink();
    const wrapper = new Node('engine_highlight');
    let child: Node | null = inside;
    while (child && child !== rest) {
      const next: Node | null = child.next;
      wrapper.append(child);
      child = next;
    }
    node.insertAfter(wrapper);
    node = rest;
  }
  // Marks without a partner.
  for (let child = parent.first; child; child = child.next) {
    if (!isPlainText(child)) continue;
    for (const mark of [ENGINE_HIGHLIGHT_START, ENGINE_HIGHLIGHT_END]) {
      const at = child.value.indexOf(mark);
      if (at !== -1) {
        const rest = splitText(child, at);
        const after = splitText(rest, mark.length);
        rest.unlink();
        child = after.prev ?? after;
        break;
      }
    }
  }
}

/** GitHub's bare-address links, in text outside links and code. */
function bareAddresses(parent: Node, markdown: string): void {
  for (let node = parent.first; node; node = node.next) {
    if (node.type === 'link' || node.type === 'image' || node.type === 'code') continue;
    if (node.first) {
      bareAddresses(node, markdown);
      continue;
    }
    if (!isPlainText(node)) continue;
    const found = bareAddressIn(node, markdown);
    if (!found) continue;
    const linkText = splitText(node, found.index);
    const rest = splitText(linkText, found.length);
    const link = new Node('link');
    link.href = found.href;
    link.autolink = true;
    linkText.insertAfter(link);
    link.append(linkText);
    node = link;
    if (rest.value === '') rest.unlink();
  }
}

/** The first bare address in a text node that GitHub would link: after a space, `*`, `_`, `~` or `(`. */
function bareAddressIn(node: Node, markdown: string): { index: number; length: number; href: string } | null {
  BARE_ADDRESS.lastIndex = 0;
  for (let match = BARE_ADDRESS.exec(node.value); match; match = BARE_ADDRESS.exec(node.value)) {
    const offset = node.start + match.index;
    if (offset > 0 && !/^[\s*_~(]$/.test(markdown.charAt(offset - 1))) continue;
    const address = trimAddress(match[0]);
    if (!validDomain(address)) continue;
    const href = safeHref(address.toLowerCase().startsWith('www.') ? `https://${address}` : address);
    if (href) return { index: match.index, length: address.length, href };
  }
  return null;
}

/** GitHub's rule: trailing punctuation and unbalanced closing brackets are not part of the address. */
function trimAddress(address: string): string {
  let out = address;
  for (;;) {
    const last = out.charAt(out.length - 1);
    if (/[?!.,:*_~'"]/.test(last)) {
      out = out.slice(0, -1);
    } else if (last === ')' && (out.match(/\)/g) ?? []).length > (out.match(/\(/g) ?? []).length) {
      out = out.slice(0, -1);
    } else if (last === ';' && /&[A-Za-z0-9]+;$/.test(out)) {
      out = out.replace(/&[A-Za-z0-9]+;$/, '');
    } else {
      return out;
    }
  }
}

/** At least one dot, and no underscores in the last two parts of the domain. */
function validDomain(address: string): boolean {
  const domain = address.replace(/^https?:\/\//i, '').split(/[/?#:]/)[0] ?? '';
  const parts = domain.split('.');
  return parts.length >= 2 && parts.slice(-2).every((part) => part !== '' && !part.includes('_'));
}

/** The plain text of a node's children, for an image's description and the chip test. */
function plainText(node: Node): string {
  let out = '';
  for (let child = node.first; child; child = child.next) {
    if (child.type === 'text') out += child.value;
    else if (child.type === 'softbreak' || child.type === 'break') out += ' ';
    else out += plainText(child);
  }
  return out;
}

function convert(parent: Node, insideLink: boolean): Inline[] {
  const out: Inline[] = [];
  for (let node = parent.first; node; node = node.next) {
    switch (node.type) {
      case 'text':
        if (node.value !== '') out.push(textOf(node));
        break;
      case 'em':
      case 'strong':
      case 'del':
      case 'engine_highlight': {
        const children = convert(node, insideLink);
        if (children.length > 0) out.push({ type: node.type, children });
        break;
      }
      case 'code': {
        const children: TextNode[] = [];
        for (let child = node.first; child; child = child.next) {
          if (child.type === 'text' && child.value !== '') children.push(textOf(child));
        }
        if (children.length > 0) out.push({ type: 'code', children });
        break;
      }
      case 'link': {
        const children = convert(node, true);
        if (node.href && !insideLink) {
          const chip = !node.autolink && CHIP_TEXT.test(plainText(node));
          out.push({ type: 'link', href: node.href, chip, children });
        } else {
          out.push(...children);
        }
        break;
      }
      case 'image':
        out.push({
          type: 'image',
          // An image inside a link cannot be a link of its own.
          href: insideLink ? null : node.href,
          alt: plainText(node).replace(/\s+/g, ' ').trim(),
          children: textNodes(node),
          start: node.start,
          end: node.end,
        });
        break;
      case 'break':
      case 'softbreak':
        out.push({ type: node.type });
        break;
      case 'root':
        break;
    }
  }
  return out;
}

/** An image description's text nodes, emphasis and links flattened, line breaks as spaces. */
function textNodes(node: Node): TextNode[] {
  const out: TextNode[] = [];
  for (let child = node.first; child; child = child.next) {
    if (child.type === 'text') {
      if (child.value !== '') out.push(textOf(child));
    } else if (child.type === 'softbreak' || child.type === 'break') {
      const last = out[out.length - 1];
      if (last) out.push({ type: 'text', value: ' ', start: last.end, end: last.end, literal: true });
    } else {
      out.push(...textNodes(child));
    }
  }
  return out;
}

function textOf(node: Node): TextNode {
  return { type: 'text', value: node.value, start: node.start, end: node.end, literal: node.literal };
}

/** Parses one paragraph, heading or table cell into inline nodes. */
export function parseInline(source: InlineSource, options: InlineOptions): Inline[] {
  const root = new Node('root');
  parseInto(root, source, options);
  mergeText(root);
  if (!options.raw) {
    engineHighlights(root);
    mergeText(root);
    bareAddresses(root, options.markdown);
  }
  return trimEdges(convert(root, false));
}

/** Drops line breaks at the very start or end of the content. */
function trimEdges(nodes: Inline[]): Inline[] {
  let from = 0;
  let to = nodes.length;
  while (from < to && isBreak(nodes[from])) from += 1;
  while (to > from && isBreak(nodes[to - 1])) to -= 1;
  return from === 0 && to === nodes.length ? nodes : nodes.slice(from, to);
}

function isBreak(node: Inline | undefined): boolean {
  return node?.type === 'break' || node?.type === 'softbreak';
}
