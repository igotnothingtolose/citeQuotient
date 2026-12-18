import { ENGINES, ENGINE_LABELS, formatCount, type Engine, type Market } from '@cq/core';

/** Small pieces of English the report's sentences share. */

/** "PipeLoop, Briskly and Salesmint". */
export const listWords = (items: readonly string[]): string =>
  items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${formatCount(count)} ${count === 1 ? one : many}`;

/** "ChatGPT and AI Mode", or "all 4 engines". */
export const engineWords = (engines: readonly Engine[]): string =>
  engines.length === ENGINES.length
    ? `all ${ENGINES.length} engines`
    : listWords(engines.map((engine) => ENGINE_LABELS[engine]));

/** An engine's name in a sentence, where "AI Overviews" alone could be anybody's. */
export const ENGINE_NAMES: Readonly<Record<Engine, string>> = {
  chatgpt: 'ChatGPT',
  gemini: 'Gemini',
  ai_overview: 'Google AI Overviews',
  ai_mode: 'Google AI Mode',
};

/** The market in a sentence: "for India", "for the United Kingdom". */
export const MARKET_IN_WORDS: Readonly<Record<Market, string>> = {
  IN: 'India',
  US: 'the United States',
  UK: 'the United Kingdom',
};

const SMALL = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];

/** A number that opens a heading: "Five fixes, in order". */
export const numberWord = (count: number): string => SMALL[count] ?? formatCount(count);

/** The brand's short name: "Corvana CRM" in CRM software reads "Corvana" in a sentence. */
export const possessive = (name: string): string => `${name}’s`;
