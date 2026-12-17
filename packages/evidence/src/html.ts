/**
 * Raw HTML inside stored answers. None of the 360 stored answers has any, but an answer is
 * third-party text, so the parser recognises HTML the way CommonMark does and never passes it on:
 * tags are dropped and only their text stays, except elements whose content is not text (scripts,
 * styles, forms, frames, embedded objects, SVG, maths), which are dropped with everything in them,
 * and `<br>`, which becomes a line break (F3-02).
 */

const TAG_NAME = '[A-Za-z][A-Za-z0-9-]*';
const ATTRIBUTE_NAME = '[A-Za-z_:][A-Za-z0-9_.:-]*';
const ATTRIBUTE_VALUE = `(?:[^"'=<>\`\\u0000-\\u0020]+|'[^']*'|"[^"]*")`;
const ATTRIBUTE = `(?:\\s+${ATTRIBUTE_NAME}(?:\\s*=\\s*${ATTRIBUTE_VALUE})?)`;
const OPEN_TAG = `<(${TAG_NAME})${ATTRIBUTE}*\\s*(/?)>`;
const CLOSE_TAG = `</(${TAG_NAME})\\s*>`;
const OTHER = '<!---?>|<!--[\\s\\S]*?-->|<\\?[\\s\\S]*?\\?>|<![A-Za-z][^>]*>|<!\\[CDATA\\[[\\s\\S]*?\\]\\]>';

const OPEN_AT = new RegExp(OPEN_TAG, 'y');
const CLOSE_AT = new RegExp(CLOSE_TAG, 'y');
const OTHER_AT = new RegExp(OTHER, 'y');

/** Elements dropped with everything inside them: their content is code, controls or media, not text. */
export const DROPPED_WITH_CONTENT: ReadonlySet<string> = new Set([
  'applet',
  'audio',
  'button',
  'canvas',
  'dialog',
  'embed',
  'form',
  'frame',
  'frameset',
  'head',
  'iframe',
  'map',
  'math',
  'noembed',
  'noframes',
  'noscript',
  'object',
  'picture',
  'plaintext',
  'script',
  'select',
  'style',
  'svg',
  'template',
  'textarea',
  'title',
  'video',
  'xmp',
]);

export type HtmlTag =
  | { readonly kind: 'open'; readonly name: string; readonly selfClosing: boolean; readonly length: number }
  | { readonly kind: 'close'; readonly name: string; readonly length: number }
  | { readonly kind: 'other'; readonly length: number };

/** The HTML tag, comment or declaration starting at `text[index]` (a `<`), if there is one. */
export function htmlTagAt(text: string, index: number): HtmlTag | null {
  OPEN_AT.lastIndex = index;
  const open = OPEN_AT.exec(text);
  if (open) {
    return {
      kind: 'open',
      name: (open[1] ?? '').toLowerCase(),
      selfClosing: open[2] === '/',
      length: open[0].length,
    };
  }
  CLOSE_AT.lastIndex = index;
  const close = CLOSE_AT.exec(text);
  if (close) return { kind: 'close', name: (close[1] ?? '').toLowerCase(), length: close[0].length };
  OTHER_AT.lastIndex = index;
  const other = OTHER_AT.exec(text);
  return other ? { kind: 'other', length: other[0].length } : null;
}

/**
 * Where the content of a dropped element ends: just after its closing tag, or the end of the text
 * when it is never closed (a browser would also read everything after it as part of it).
 */
export function endOfDropped(text: string, from: number, name: string): number {
  const closing = new RegExp(`</${name}\\s*>`, 'gi');
  closing.lastIndex = from;
  const match = closing.exec(text);
  return match ? match.index + match[0].length : text.length;
}

const BLOCK_TAGS =
  'address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul';

const BLOCK_STARTS: readonly RegExp[] = [
  /^<(?:script|pre|style|textarea)(?:\s|>|$)/i,
  /^<!--/,
  /^<\?/,
  /^<![A-Za-z]/,
  /^<!\[CDATA\[/,
  new RegExp(`^</?(?:${BLOCK_TAGS})(?:\\s|/?>|$)`, 'i'),
  new RegExp(`^(?:${OPEN_TAG}|${CLOSE_TAG})\\s*$`),
];

const BLOCK_ENDS: readonly (RegExp | null)[] = [
  /<\/(?:script|pre|style|textarea)>/i,
  /-->/,
  /\?>/,
  />/,
  /\]\]>/,
  null,
  null,
];

/**
 * The CommonMark HTML block a line starts (1 to 7), given the line from its first non-space
 * character; 0 when it starts none. Type 7 (any lone tag) cannot interrupt a paragraph.
 */
export function htmlBlockStart(rest: string, interruptsParagraph: boolean): number {
  for (let type = 1; type <= 7; type += 1) {
    if (type === 7 && interruptsParagraph) return 0;
    const start = BLOCK_STARTS[type - 1];
    if (type === 7 && /^<\/?(?:script|style|pre|textarea)\b/i.test(rest)) continue;
    if (start?.test(rest)) return type;
  }
  return 0;
}

/** Whether `line` ends an HTML block of `type` 1 to 5 (types 6 and 7 end at a blank line). */
export function htmlBlockEnds(type: number, line: string): boolean {
  return BLOCK_ENDS[type - 1]?.test(line) ?? false;
}
