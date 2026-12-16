/**
 * Branded prompts (F2-03): a prompt whose text contains one of the client's aliases is branded,
 * whatever its intent, and stays out of headline numbers (F2-04). Step 05's alias matcher handles
 * answers; this is the same rule for the short text of a prompt.
 */

export interface AliasRule {
  readonly alias: string;
  /** Match the alias only with this exact capitalisation (brands.csv `match_case`). */
  readonly matchCase?: boolean;
}

export type AliasScript = 'latin' | 'devanagari';

const DEVANAGARI = /\p{Script=Devanagari}/u;
const SPECIAL = /[.*+?^${}()|[\]\\]/g;

/** The script an alias is written in: Devanagari if it has any Devanagari letter, else Latin. */
export function aliasScript(alias: string): AliasScript {
  return DEVANAGARI.test(alias) ? 'devanagari' : 'latin';
}

/**
 * Whether `text` names any alias as a whole word: not inside a longer word, so "Plum" does not
 * match "plumber". Letters, digits and combining marks (which Devanagari words are built from)
 * count as word characters. Without `matchCase`, case is ignored.
 */
export function isBrandedPrompt(text: string, aliases: readonly AliasRule[]): boolean {
  return brandedAliasOf(text, aliases) !== null;
}

/** The first alias `text` names, by the same rule, as the prompt dialogs quote it; null if none. */
export function brandedAliasOf(text: string, aliases: readonly AliasRule[]): string | null {
  const haystack = text.normalize('NFC');
  const found = aliases.find(({ alias, matchCase = false }) => {
    const needle = alias.normalize('NFC').trim();
    if (needle === '') return false;
    const pattern = new RegExp(
      `(?<![\\p{L}\\p{N}\\p{M}])${needle.replace(SPECIAL, '\\$&')}(?![\\p{L}\\p{N}\\p{M}])`,
      matchCase ? 'u' : 'iu',
    );
    return pattern.test(haystack);
  });
  return found ? found.alias.normalize('NFC').trim() : null;
}
