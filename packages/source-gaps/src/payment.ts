import { snippetAround } from '@cq/audit';

/**
 * Whether a page sells places on it (step 12 sections 4.6 and 4.9; F5-14): its own words about paid
 * or sponsored listings. The brief then says "likely paid placement" with those words, and the agency
 * decides. An affiliate notice is not enough: it says how the site earns, not that a place is sold.
 */

const PLACE = String.raw`(?:placements?|listings?|inclusions?|positions?|spots?|slots?|reviews?|entr(?:y|ies))`;

const SELLS_PLACES: readonly RegExp[] = [
  new RegExp(String.raw`\b(?:paid|sponsored|promoted)[\s-]+${PLACE}\b`, 'giu'),
  /\b(?:listing|inclusion|placement|submission)\s+fees?\b/giu,
  /\bpay(?:ing|s)?\s+(?:us\s+)?(?:to (?:be|get)\s+(?:listed|included|featured|reviewed)|for (?:a (?:place|spot|listing|review)|inclusion|placement|being (?:listed|included|featured)))\b/giu,
  /\bpaid (?:to be|for being) (?:listed|included|featured|reviewed)\b/giu,
  /\b(?:get|be) (?:listed|featured|included)\b[^.\n]{0,60}(?:₹|\brs\.? ?\d|\binr ?\d|[$£€] ?\d)/giu,
  /\badvertorials?\b/giu,
  /\bthis (?:article|post|page|list|guide) (?:is|was|has been) (?:sponsored|paid for)\b/giu,
  /\bcontains (?:paid|sponsored) (?:content|listings?|placements?|links?)\b/giu,
];

/** A mark beside one entry of the list: "1. PipeLoop (Sponsored)". In a sidebar it marks an advert. */
const MARKED_ENTRY = /[([](?:sponsored|promoted|paid|ad)[)\]]/giu;

/** "We never accept paid placements" says the opposite. */
const DENIED =
  /\b(?:no|not|never|nor|without|free (?:of|from)|do(?:es)?n[’']t|do not|does not|aren[’']t|isn[’']t|can(?:no|['’])t|won[’']t|refuse|reject)\b[^.!?\n]{0,60}$/iu;

const NOTE_CHARS = 160;

function firstSale(text: string, patterns: readonly RegExp[]): string | null {
  for (const pattern of patterns)
    for (const match of text.matchAll(pattern))
      if (!DENIED.test(text.slice(Math.max(0, match.index - 80), match.index)))
        return snippetAround(text, match.index, match.index + match[0].length, NOTE_CHARS);
  return null;
}

/**
 * The words by which a page seems to sell a place on it, from its main text or from what stands
 * around it ("Get listed from $99" is often in the footer); null when it says nothing of the kind.
 */
export const paymentNote = (main: string, around = ''): string | null =>
  firstSale(main, [...SELLS_PLACES, MARKED_ENTRY]) ?? firstSale(around, SELLS_PLACES);
