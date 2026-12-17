import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { adapterFor, type DfsTask, type ParsedAnswer } from '@cq/adapters';
import type { Engine, StoredBrand } from '@cq/core';
import { AliasMatcher, type TrackedBrand } from '@cq/extraction/matcher';
import { ANSWER_FILE, parseCsvRecords, REPO_ROOT } from '@cq/fixture-tools';
import type { ReactElement } from 'react';
import { expect } from 'vitest';
import { LINK_REL } from '../src';
import { renderToStaticMarkup } from 'react-dom/server';

export const REAL_DIR = path.join(REPO_ROOT, 'fixtures', 'dataforseo-2026-12-04');

export interface StoredAnswer {
  /** `A01_chatgpt_r1` */
  readonly id: string;
  readonly promptId: string;
  readonly engine: Engine;
  readonly category: string;
  /** `en`, `hi` or `hinglish`, from prompts.csv. */
  readonly language: string;
  readonly markdown: string;
  /** The adapter's whole record: citations, fan-out queries, ChatGPT's brand list. */
  readonly parsed: ParsedAnswer;
}

let cache: StoredAnswer[] | null = null;

/** The 360 stored answers' markdown, through the step 04 adapters. */
export function storedAnswers(): StoredAnswer[] {
  if (cache) return cache;
  const prompts = new Map(
    parseCsvRecords(readFileSync(path.join(REAL_DIR, 'prompts.csv'), 'utf8')).map((row) => [
      row.id ?? '',
      row,
    ]),
  );
  cache = readdirSync(path.join(REAL_DIR, 'raw'))
    .sort()
    .flatMap((file) => {
      const match = ANSWER_FILE.exec(file);
      if (!match) return [];
      const engine = match[2] as Engine;
      const task = JSON.parse(readFileSync(path.join(REAL_DIR, 'raw', file), 'utf8')) as DfsTask;
      const prompt = prompts.get(match[1] ?? '');
      const parsed = adapterFor('dataforseo', engine).parse(task);
      return [
        {
          id: file.replace(/\.json$/, ''),
          promptId: match[1] ?? '',
          engine,
          category: prompt?.category ?? '',
          language: prompt?.language ?? '',
          markdown: parsed.markdown,
          parsed,
        },
      ];
    });
  return cache;
}

export function storedAnswer(id: string): StoredAnswer {
  const answer = storedAnswers().find((candidate) => candidate.id === id);
  if (!answer) throw new Error(`no stored answer ${id}`);
  return answer;
}

/** brands.csv as tracked rivals per category, each brand's id its name, plus any extra aliases. */
export function categoryBrands(
  extra: Readonly<Record<string, readonly string[]>> = {},
): Map<string, TrackedBrand[]> {
  const out = new Map<string, TrackedBrand[]>();
  for (const row of parseCsvRecords(readFileSync(path.join(REAL_DIR, 'brands.csv'), 'utf8'))) {
    const name = (row.brand ?? '').trim();
    const matchCase = (row.match_case ?? '').trim().toLowerCase() === 'yes';
    const aliases = [name, ...(row.aliases ?? '').split('|'), ...(extra[name] ?? [])]
      .map((alias) => alias.trim())
      .filter((alias) => alias !== '')
      .map((alias) => ({ alias, matchCase }));
    const list = out.get(row.category ?? '') ?? [];
    list.push({ id: name, name, role: 'rival', aliases });
    out.set(row.category ?? '', list);
  }
  return out;
}

/**
 * Step 05's brand list for an answer from the alias matcher alone, the way extraction stores it:
 * mentions in order, with their spans. `client` names the brand that plays the client.
 */
export function matchedBrands(
  answer: StoredAnswer,
  brands: readonly TrackedBrand[],
  client?: string,
): StoredBrand[] {
  const tracked = brands.map((brand) =>
    brand.name === client ? { ...brand, role: 'client' as const } : brand,
  );
  const result = new AliasMatcher(tracked).match(answer.markdown);
  return result.mentions.map((mention, index) => {
    const brand = tracked.find((candidate) => candidate.id === mention.brandId);
    return {
      position: index + 1,
      brand_id: mention.brandId,
      name: brand?.name ?? mention.brandId,
      role: brand?.role ?? 'rival',
      first_offset: mention.firstOffset,
      mention_count: mention.mentionCount,
      spans: mention.spans.map((span) => ({ alias: span.alias, start: span.start, end: span.end })),
      sentiment: null,
      phrases: [],
      found_by: 'alias',
    };
  });
}

export function html(element: ReactElement): string {
  return renderToStaticMarkup(element);
}

/** Every element name in rendered markup. */
export function tagNames(markup: string): string[] {
  return [...markup.matchAll(/<([a-zA-Z][a-zA-Z0-9-]*)/g)].map((match) => (match[1] ?? '').toLowerCase());
}

/** Every attribute name in rendered markup (React writes `name="value"` inside start tags). */
export function attributeNames(markup: string): string[] {
  const names: string[] = [];
  for (const tag of markup.matchAll(/<[a-zA-Z][a-zA-Z0-9-]*((?:\s+[^\s=>]+(?:="[^"]*")?)*)\s*\/?>/g)) {
    for (const attribute of (tag[1] ?? '').matchAll(/\s+([^\s=>]+)(?:="[^"]*")?/g)) {
      names.push((attribute[1] ?? '').toLowerCase());
    }
  }
  return names;
}

/** Every `<a …>` start tag in rendered markup. */
export function anchors(markup: string): string[] {
  return [...markup.matchAll(/<a\s[^>]*>/g)].map((match) => match[0]);
}

/** Decodes the five entities React writes. */
export function unescapeHtml(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&');
}

/** The text a reader sees: tags removed, entities decoded. */
export function visibleText(markup: string): string {
  return unescapeHtml(markup.replace(/<[^>]*>/g, ''));
}

/**
 * The elements and attributes a rendered answer may contain (F3-02): the sanitiser's allow-list.
 */
export const ALLOWED_TAGS = new Set([
  'div',
  'p',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'blockquote',
  'pre',
  'code',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'strong',
  'em',
  'del',
  'a',
  'span',
  'br',
  'hr',
  'details',
  'summary',
]);
export const ALLOWED_ATTRIBUTES = new Set(['class', 'href', 'target', 'rel', 'title', 'start', 'lang']);

/** What must hold for any input at all. */
export function expectSafe(markup: string): void {
  for (const tag of tagNames(markup)) expect(ALLOWED_TAGS, `element <${tag}>`).toContain(tag);
  for (const attribute of attributeNames(markup)) {
    expect(ALLOWED_ATTRIBUTES, `attribute ${attribute}`).toContain(attribute);
  }
  for (const anchor of anchors(markup)) {
    expect(anchor).toContain('target="_blank"');
    expect(anchor).toContain(`rel="${LINK_REL}"`);
    const href = /href="([^"]*)"/.exec(anchor)?.[1] ?? '';
    expect(href).toMatch(/^https?:\/\//);
  }
  // React escapes "<" in text, so any "<" left in the markup starts a real element.
  expect(markup).not.toMatch(
    /<(?:script|style|iframe|frame|object|embed|form|input|button|textarea|select|img|svg|math|link|meta|base|video|audio|source|picture)\b/i,
  );
  // Handlers and loading attributes (on…, src, srcset, style, action) are outside the allow-list
  // above; attributeNames reads start tags only, so words in the text cannot trip this.
  expect(
    attributeNames(markup).filter((name) => name.startsWith('on') || name === 'src' || name === 'style'),
  ).toEqual([]);
}
