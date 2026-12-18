import { AUDIT_MAX_RIVALS, brandMentions, type MetricAnswer } from '@cq/core';
import { fold } from '@cq/extraction';
import { categoryWords, shortName } from '@cq/onboarding/aliases';

/**
 * Rivals (F1-01, F1-17): named by the person, up to five, or found in the answers when none are.
 * The intake asks for names only, so a rival's own sites are recognised afterwards among the sites
 * the answers cite.
 */

/** Two ways of writing one name are one rival ("PipeLoop", "pipeloop "). */
export function rivalNames(
  typed: readonly string[],
  isProspect: (name: string) => boolean = () => false,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of typed) {
    const name = raw.replace(/\s+/g, ' ').trim();
    const key = fold(name).trim();
    if (key === '' || seen.has(key) || isProspect(name)) continue;
    seen.add(key);
    out.push(name);
  }
  return out.slice(0, AUDIT_MAX_RIVALS);
}

const bare = (value: string): string => fold(value).replace(/[^\p{L}\p{N}]/gu, '');

/** A rival taken from the answers. */
export interface FoundRival {
  /** The spelling most answers use. */
  readonly name: string;
  /** Every spelling the answers use, that one first. */
  readonly names: readonly string[];
  /** Answers that name it. */
  readonly answers: number;
}

/**
 * The five brands named in most answers, when no rivals were given (F1-17). The caller passes the
 * non-branded answers: the one question about the prospect should not pick its rivals. Names that
 * differ only by a word of the category are one brand ("Zoho" and "Zoho CRM" in CRM software).
 * Brands named in a single answer are left out while enough others are named more often.
 */
export function foundRivals(
  answers: readonly MetricAnswer[],
  prospectKey: string,
  category: string | null = null,
): FoundRival[] {
  const spellings = new Map<string, Map<string, number>>();
  const merged = answers.map((answer) => ({
    ...answer,
    brands: answer.brands.map((brand) => {
      if (brand.role !== 'unknown') return brand;
      const key = `found:${bare(shortName(brand.name, category)) || brand.key}`;
      const uses = spellings.get(key) ?? new Map<string, number>();
      uses.set(brand.name, (uses.get(brand.name) ?? 0) + 1);
      spellings.set(key, uses);
      return { ...brand, key };
    }),
  }));
  const named = brandMentions(merged).filter((brand) => brand.key !== prospectKey && brand.role !== 'client');
  return named
    .filter((brand) => brand.answers > 1 || named.length <= AUDIT_MAX_RIVALS)
    .slice(0, AUDIT_MAX_RIVALS)
    .map((brand) => ({
      name: brand.name,
      names: [
        brand.name,
        ...[...(spellings.get(brand.key) ?? [])]
          .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
          .map(([name]) => name)
          .filter((name) => name !== brand.name),
      ],
      answers: brand.answers,
    }));
}

/**
 * Cited sites that are a rival's own: the site's name is the rival's name, alone or with a word of
 * the category ("pipeloop.com" and "pipeloopcrm.com" for PipeLoop in CRM software). Nothing looser:
 * "pipeloop-reviews.com" is somebody else's.
 */
export function rivalSites(
  rivals: readonly { readonly id: string; readonly name: string }[],
  sites: readonly string[],
  category: string | null,
): { readonly site: string; readonly rivalId: string }[] {
  const words = ['', ...categoryWords(category), 'app', 'hq'];
  const labels = new Map<string, string>();
  for (const rival of rivals) {
    for (const name of [rival.name, shortName(rival.name, category)]) {
      const own = bare(name);
      // Two letters match too much.
      if (own.length < 3) continue;
      for (const word of words) if (!labels.has(own + word)) labels.set(own + word, rival.id);
    }
  }
  return sites.flatMap((site) => {
    const rivalId = labels.get(bare(site.split('.')[0] ?? ''));
    return rivalId === undefined ? [] : [{ site, rivalId }];
  });
}
