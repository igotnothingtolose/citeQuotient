/**
 * The safe tree a stored answer is parsed into (F3-02). It is the allow-list: only these node types
 * exist, so nothing else an answer contains (raw HTML, scripts, forms, frames, styles, event
 * handlers) can reach a browser. The renderer turns each node into one fixed React element and
 * React escapes all text.
 *
 * Text nodes carry the UTF-16 offsets of their characters in the stored markdown, the same offsets
 * step 05 stored for brand mentions, so highlights land on the words the engine wrote (F3-01).
 */

/** Characters of the stored markdown: `start` included, `end` excluded. */
export interface SourceRange {
  readonly start: number;
  readonly end: number;
}

export interface TextNode extends SourceRange {
  readonly type: 'text';
  readonly value: string;
  /**
   * True when `value` is not the markdown between `start` and `end`: a backslash escape (`\*`) or a
   * character reference (`&amp;`). Highlights treat such a node as one character.
   */
  readonly literal: boolean;
}

/** Emphasis, strong emphasis, strikethrough, and the sentence Google highlighted in its own answer. */
export interface StyledNode {
  readonly type: 'em' | 'strong' | 'del' | 'engine_highlight';
  readonly children: readonly Inline[];
}

export interface CodeNode {
  readonly type: 'code';
  readonly children: readonly TextNode[];
}

/** A link with a safe http(s) address (urls.ts); links with any other address are left as text. */
export interface LinkNode {
  readonly type: 'link';
  readonly href: string;
  /** A citation chip, such as `[2]` or `[zoho.com]`, rather than words. */
  readonly chip: boolean;
  readonly children: readonly Inline[];
}

/** An image, never loaded: the renderer shows it as a link to the image (F3-02). */
export interface ImageNode extends SourceRange {
  readonly type: 'image';
  /** Null when the address is not a safe http(s) one. */
  readonly href: string | null;
  /** The image's description as plain text. */
  readonly alt: string;
  /** The description's text, with offsets, so a brand named in it can be marked. */
  readonly children: readonly TextNode[];
}

export interface BreakNode {
  readonly type: 'break' | 'softbreak';
}

export type Inline = TextNode | StyledNode | CodeNode | LinkNode | ImageNode | BreakNode;

export type Align = 'left' | 'center' | 'right' | null;

export interface TableCell {
  readonly children: readonly Inline[];
}

export interface ListItem extends SourceRange {
  readonly children: readonly Block[];
}

export type Block =
  | (SourceRange & { readonly type: 'paragraph'; readonly children: readonly Inline[] })
  | (SourceRange & {
      readonly type: 'heading';
      readonly level: 1 | 2 | 3 | 4 | 5 | 6;
      readonly children: readonly Inline[];
    })
  | (SourceRange & {
      readonly type: 'list';
      readonly ordered: boolean;
      /** The first item's number, for ordered lists. */
      readonly startNumber: number;
      /** Tight lists show their items' text without paragraph spacing. */
      readonly tight: boolean;
      readonly items: readonly ListItem[];
    })
  | (SourceRange & { readonly type: 'quote'; readonly children: readonly Block[] })
  | (SourceRange & { readonly type: 'code'; readonly lines: readonly (readonly TextNode[])[] })
  | (SourceRange & {
      readonly type: 'table';
      readonly align: readonly Align[];
      readonly head: readonly TableCell[];
      readonly rows: readonly (readonly TableCell[])[];
    })
  | (SourceRange & { readonly type: 'rule' });
