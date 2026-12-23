import { createHash } from 'node:crypto';
import type { Engine, ExtractionStatus, FactField, Sentiment } from '@cq/core';
import {
  SourceClassifier,
  type CitationInput,
  type CitationResult,
  type DomainLabel,
  type LearnedSource,
  type RivalDomain,
} from './classify';
import { callOf, type JsonRequest, type LanguageModel, type LlmCall, type LlmOutcome } from './llm/types';
import {
  AliasMatcher,
  brandAliases,
  type MatchResult,
  type MentionSpan,
  type ReviewItem,
  type TrackedBrand,
} from './matcher';
import {
  appearsIn,
  extractionRequest,
  MAX_PHRASES,
  projectPrompt,
  readingText,
  readModelOutput,
  verbatimForm,
  type Fact,
  type ProjectPrompt,
} from './prompt';
import { foldText } from './text';

/**
 * Extraction for one project (step 05 sections 4.1-4.4): the alias stage, the skip rule, one LLM
 * call with one retry, and the merge into what `extractions` stores. Pure apart from the model
 * call; the worker loads the project and the answer and writes the result.
 *
 * The merge:
 * - tracked brands come from the alias matcher, with offsets and counts from the answer text;
 * - a doubtful alias match (a common-word name without context, a name two brands share) counts
 *   only when the LLM names that brand by that name;
 * - a tracked brand only the LLM found counts when its name is in the answer word for word;
 *   brands the project does not track are kept, ordered with the rest, as "unknown" (F3 sample
 *   card), and feed the new-brand queue with ChatGPT's own brand list (F4-11);
 * - an answer the skip rule keeps from the LLM names no tracked brand; whom it names instead is
 *   what ChatGPT's own list says, word for word in the answer (S11-29);
 * - a name somebody said is not a brand (a publisher, a generic word) is left out of both (F4-08);
 * - position is the rank of each brand's first mention by character offset (F3-11);
 * - sentiment and phrases come from the LLM; a phrase that is not word for word in the answer is
 *   dropped (SP-20), and a brand the LLM did not describe has no sentiment ("not checked");
 * - claims are kept only with a facts sheet and a word-for-word quote.
 */

export const EXTRACTOR_VERSION = '11.2';

/** A name a person has decided about, for one project or for all of them (F4-07, F4-08). */
export interface IgnoredName {
  readonly name: string;
  /**
   * Not a brand that competes (a publisher, a marketplace, a generic word): it leaves the answer's
   * brands, so positions and share of voice are counted without it. False for a real brand the
   * project does not want to track: it still counts, and only leaves the queue.
   */
  readonly notABrand: boolean;
}

/** Everything a project knows that extraction uses. */
export interface ExtractionProject {
  /** The client (and its sub-brands) and rivals, with aliases. */
  readonly brands: readonly TrackedBrand[];
  readonly facts: readonly Fact[];
  readonly ownDomains: readonly string[];
  readonly rivalDomains: readonly RivalDomain[];
  readonly labels: readonly DomainLabel[];
  /** The global ignore list and the project's own. A tracked brand's own names are never ignored. */
  readonly ignored?: readonly IgnoredName[];
}

/** One stored answer, as the adapters parsed it. */
export interface AnswerInput {
  readonly engine: Engine;
  readonly markdown: string | null;
  readonly citations: readonly CitationInput[];
  /** ChatGPT's own brand list (empty for the other engines). */
  readonly providerBrandEntities: readonly { readonly title: string }[];
  /** The day the answer was captured (`YYYY-MM-DD`, UTC), for alias date ranges. */
  readonly capturedOn?: string | null;
}

export interface ExtractedBrand {
  /** 1-based rank of the first mention among every brand the answer names. */
  readonly position: number;
  /** The tracked brand; null for a brand the project does not track. */
  readonly brandId: string | null;
  /** A tracked brand's name, or an unknown brand as the answer writes it. */
  readonly name: string;
  readonly role: 'client' | 'rival' | 'unknown';
  readonly firstOffset: number;
  readonly mentionCount: number;
  readonly spans: readonly MentionSpan[];
  /** Null when not checked: no LLM result, or the LLM did not describe the brand. */
  readonly sentiment: Sentiment | null;
  readonly phrases: readonly string[];
  /** Which stage found it: `chatgpt` is its own brand list, in an answer the LLM was not asked about. */
  readonly foundBy: 'alias' | 'llm' | 'both' | 'chatgpt';
}

export interface Claim {
  readonly factField: FactField;
  readonly claimedValue: string;
  readonly contradicts: boolean;
  readonly quote: string;
}

/** A name for the new-brand queue (F4-11): who saw it, and where the answer first names it. */
export interface NewBrand {
  readonly name: string;
  readonly firstOffset: number | null;
  readonly seenBy: readonly ('llm' | 'chatgpt')[];
  /**
   * The tracked brand this answer counts for, because the name contains one of its names: "PipeLoop
   * CRM" counts for PipeLoop until a person merges it or keeps it apart (F4-12).
   */
  readonly countsFor: string | null;
}

/** The LLM's output with ids mapped to brands, kept so a recompute can re-map it without a call. */
export interface StoredLlmOutput {
  readonly brands: readonly {
    readonly name: string;
    readonly brandId: string | null;
    readonly sentiment: Sentiment;
    readonly phrases: readonly string[];
  }[];
  readonly claims: readonly Claim[];
}

export interface LlmRecord {
  /** The skip rule held (SP-23): a ChatGPT answer that named no tracked brand then, by both lists. */
  readonly skipped: boolean;
  /** Every call made for this extraction, the retry included (each is a usage event). */
  readonly calls: readonly LlmCall[];
  readonly output: StoredLlmOutput | null;
  /** The facts sheet the claims were judged against; a change needs a new call. */
  readonly factsHash: string;
  /** Why there is no output: "LLM failed" reasons, or "no model configured". */
  readonly failure: string | null;
  /** Which of `calls` produced `output`; null without output. */
  readonly answeredBy: number | null;
}

/**
 * What an LLM request was built from: the short ids it named brands by and the facts sheet it
 * carried. A weekly batch keeps it, so results map back to the brands as they were at submission
 * even if the brand list changed while the batch ran.
 */
export interface RequestContext {
  readonly ids: Readonly<Record<string, string>>;
  readonly factsHash: string;
}

export interface Extraction {
  readonly version: string;
  readonly status: ExtractionStatus;
  /** Every brand named, in order of first mention. */
  readonly brands: readonly ExtractedBrand[];
  /** Doubtful alias matches no stage confirmed: a person decides; never in metrics. */
  readonly review: readonly ReviewItem[];
  readonly newBrands: readonly NewBrand[];
  readonly claims: readonly Claim[];
  readonly sources: CitationResult;
  readonly llm: LlmRecord;
  /** What this extraction's LLM calls cost, in millionths of a dollar (WK-05). */
  readonly costMicros: number;
}

/** The alias stage of one answer and, unless skipped, the request for the LLM. */
export interface PreparedAnswer {
  readonly alias: MatchResult;
  readonly skip: boolean;
  readonly request: JsonRequest | null;
}

/** Attempts per answer: the call and one retry on invalid output (SP-19). */
export const LLM_ATTEMPTS = 2;

export class ProjectExtractor {
  readonly factsHash: string;
  private readonly brands: ReadonlyMap<string, TrackedBrand>;
  private readonly matcher: AliasMatcher;
  private readonly sources: SourceClassifier;
  private readonly prompt: ProjectPrompt;
  private readonly hasFacts: boolean;
  /** Every name of a tracked brand, as `verbatimForm` writes it. */
  private readonly trackedNames: ReadonlySet<string>;
  /** Ignored names, the same way: all of them, and those that are not brands. */
  private readonly ignored: ReadonlySet<string>;
  private readonly notBrands: ReadonlySet<string>;

  constructor(
    project: ExtractionProject,
    private readonly options: {
      readonly learned?: (site: string) => LearnedSource | undefined;
      /**
       * No answer is skipped (an audit, step 10): who is named when the prospect is not is what its
       * rivals, lost questions and share of voice are made of, so the model reads those answers too.
       */
      readonly everyAnswer?: boolean;
    } = {},
  ) {
    this.brands = new Map(project.brands.map((brand) => [brand.id, brand]));
    this.matcher = new AliasMatcher(project.brands);
    this.sources = new SourceClassifier({
      ownDomains: project.ownDomains,
      rivalDomains: project.rivalDomains,
      labels: project.labels,
      brands: project.brands,
    });
    this.prompt = projectPrompt(project.brands, project.facts);
    this.hasFacts = project.facts.length > 0;
    this.factsHash = factsHash(project.facts);
    this.trackedNames = new Set(
      project.brands.flatMap((brand) => brandAliases(brand).map((spec) => verbatimForm(spec.alias))),
    );
    const ignored = project.ignored ?? [];
    this.ignored = new Set(ignored.map((entry) => verbatimForm(entry.name)));
    this.notBrands = new Set(
      ignored.filter((entry) => entry.notABrand).map((entry) => verbatimForm(entry.name)),
    );
  }

  /** The short brand ids and facts sheet this project's requests carry now. */
  get requestContext(): RequestContext {
    return { ids: Object.fromEntries(this.prompt.ids), factsHash: this.factsHash };
  }

  /**
   * Registered domains the answer cites that no list, label or cached classification knows, for the
   * per-domain classifier (F3-12). Ask before extracting, then fill the cache the extractor reads.
   */
  unseenSites(answer: AnswerInput): readonly string[] {
    return this.sources.classify(answer.citations, {
      named: new Set(),
      ...(this.options.learned ? { learned: this.options.learned } : {}),
      on: answer.capturedOn ?? null,
    }).unseenSites;
  }

  prepare(answer: AnswerInput): PreparedAnswer {
    const text = answer.markdown ?? '';
    const alias = this.matcher.match(text, { on: answer.capturedOn ?? null });
    const skip = text.trim() === '' || this.skipRule(answer, alias);
    return { alias, skip, request: skip ? null : extractionRequest(this.prompt, readingText(text)) };
  }

  /** Real time (daily prompts and audits, F2-19): the call, one retry on invalid output, the merge. */
  async extractNow(answer: AnswerInput, model: LanguageModel | null): Promise<Extraction> {
    const prepared = this.prepare(answer);
    if (prepared.skip || prepared.request === null) return this.finish(answer, prepared, []);
    if (model === null) return this.finish(answer, prepared, [], { unavailable: true });
    const outcomes: LlmOutcome[] = [];
    for (let attempt = 0; attempt < LLM_ATTEMPTS; attempt += 1) {
      const outcome = await model.extract(prepared.request);
      outcomes.push(outcome);
      if (outcome.status === 'ok' && readModelOutput(outcome.json) !== null) break;
    }
    return this.finish(answer, prepared, outcomes);
  }

  /**
   * The extraction from LLM outcomes gathered elsewhere: a batch result, then the real-time retry
   * if it was invalid. Fewer than two invalid outcomes and no valid one means the caller has a
   * retry left, so pass every outcome there is. `context` is what a batch request was built from;
   * without it, the project as it is now.
   */
  finish(
    answer: AnswerInput,
    prepared: PreparedAnswer,
    outcomes: readonly LlmOutcome[],
    options: {
      readonly unavailable?: boolean;
      readonly context?: RequestContext;
      /** Why the calls ended without output, when the provider itself failed (an outage). */
      readonly failure?: string;
    } = {},
  ): Extraction {
    const calls = outcomes.map(callOf);
    const ids = options.context ? new Map(Object.entries(options.context.ids)) : this.prompt.ids;
    let output: StoredLlmOutput | null = null;
    let answeredBy: number | null = null;
    for (const [index, outcome] of outcomes.entries()) {
      const parsed = outcome.status === 'ok' ? readModelOutput(outcome.json) : null;
      if (parsed) {
        answeredBy = index;
        output = {
          brands: parsed.brands.map((item) => ({
            name: item.name,
            brandId: item.matched_brand_id === null ? null : (ids.get(item.matched_brand_id) ?? null),
            sentiment: item.sentiment,
            phrases: item.phrases,
          })),
          claims: parsed.claims.map((claim) => ({
            factField: claim.fact_field,
            claimedValue: claim.claimed_value,
            contradicts: claim.contradicts,
            quote: claim.quote,
          })),
        };
        break;
      }
    }
    let status: ExtractionStatus = 'complete';
    let failure: string | null = null;
    if (!prepared.skip && output === null) {
      if (options.unavailable) {
        status = 'llm_unavailable';
        failure = 'no model configured';
      } else {
        status = 'llm_failed';
        failure =
          [
            ...outcomes.map((outcome) =>
              outcome.status === 'invalid' ? outcome.reason : 'output does not match the schema',
            ),
            ...(options.failure ? [options.failure] : []),
          ].join('; ') || 'no output';
      }
    }
    const llm: LlmRecord = {
      skipped: prepared.skip,
      calls,
      output,
      factsHash: options.context?.factsHash ?? this.factsHash,
      failure,
      answeredBy,
    };
    return this.assemble(answer, prepared.alias, llm, status);
  }

  /** A weekly answer waiting for its batch: the alias stage alone, which no metric reads. */
  pending(answer: AnswerInput): Extraction {
    const prepared = this.prepare(answer);
    const llm: LlmRecord = {
      skipped: false,
      calls: [],
      output: null,
      factsHash: this.factsHash,
      failure: null,
      answeredBy: null,
    };
    return this.assemble(answer, prepared.alias, llm, 'pending_llm');
  }

  /**
   * A recompute after aliases, rivals or domain lists change (F3-14, F4-07): the alias stage and
   * classification run again and the stored LLM output is re-mapped to the new brand list, with no
   * new call. Use `needsNewCall` first.
   */
  remap(answer: AnswerInput, stored: LlmRecord, status: ExtractionStatus): Extraction {
    const alias = this.prepare(answer).alias;
    return this.assemble(answer, alias, stored, status);
  }

  /**
   * Whether a recompute needs the LLM: the facts sheet changed (claims are judged against it), or
   * an answer skipped by the skip rule now names a tracked brand (it needs sentiment).
   */
  needsNewCall(answer: AnswerInput, stored: LlmRecord): boolean {
    if (stored.skipped) return !this.prepare(answer).skip;
    return stored.output !== null && stored.factsHash !== this.factsHash;
  }

  private skipRule(answer: AnswerInput, alias: MatchResult): boolean {
    if (this.options.everyAnswer || answer.engine !== 'chatgpt') return false;
    if (alias.mentions.length > 0 || alias.review.length > 0) return false;
    const on = answer.capturedOn ?? null;
    const listed = answer.providerBrandEntities.map((entity) => entity.title);
    // ChatGPT's own brand list must agree that no tracked brand is named.
    const agrees = listed.every((title) => {
      const found = this.matcher.match(title, { on });
      return found.mentions.length === 0 && found.review.length === 0;
    });
    // A list of descriptions alone does not say whom the answer names, so the model has to (S11-29).
    const speaks = (title: string): boolean =>
      !isDescription(title) && locate(answer.markdown ?? '', title, on).length > 0;
    return agrees && (listed.length === 0 || listed.some(speaks));
  }

  private assemble(
    answer: AnswerInput,
    alias: MatchResult,
    llm: LlmRecord,
    status: ExtractionStatus,
  ): Extraction {
    const text = answer.markdown ?? '';
    const on = answer.capturedOn ?? null;
    const named = new Map<string, Mutable>();
    for (const mention of alias.mentions) {
      named.set(mention.brandId, {
        brandId: mention.brandId,
        name: this.nameOf(mention.brandId),
        spans: [...mention.spans],
        foundBy: 'alias',
      });
    }
    let review = [...alias.review];
    const unknown = new Map<string, Mutable>();
    const output = llm.output;
    /** Where the answer holds a name, outside what a brand found before it holds already. */
    const locateFree = (name: string): MentionSpan[] => {
      const taken = [...named.values(), ...unknown.values()].flatMap((entry) => entry.spans);
      return locate(text, name, on).filter((span) => !taken.some((other) => overlaps(span, other)));
    };

    // Each LLM brand, resolved against the current brand list (a rival added since is found again).
    // A name that is one of a tracked brand's names but cannot be settled to one brand is neither
    // counted nor "unknown": its doubtful match stays in review.
    const items = (output?.brands ?? []).flatMap((item) => {
      const resolved = this.resolve(item.name, item.brandId, on);
      return resolved.brandId === null && resolved.tracked ? [] : [{ ...item, brandId: resolved.brandId }];
    });

    if (output) {
      // Doubtful alias matches count when the LLM names that brand by that name.
      const confirmed = new Set<ReviewItem>();
      for (const item of review) {
        const said = items.some(
          (llmItem) =>
            llmItem.brandId === item.brandId &&
            verbatimForm(llmItem.name) === verbatimForm(text.slice(item.start, item.end)),
        );
        if (said) confirmed.add(item);
      }
      for (const item of confirmed) {
        const entry = named.get(item.brandId) ?? {
          brandId: item.brandId,
          name: this.nameOf(item.brandId),
          spans: [],
          foundBy: 'llm',
        };
        entry.spans.push({ alias: item.alias, start: item.start, end: item.end });
        // Found by the alias matcher, confirmed by the LLM.
        entry.foundBy = 'both';
        named.set(item.brandId, entry);
      }
      // A shared name the LLM attributed is settled for the other brand too.
      const settled = new Set([...confirmed].map((item) => `${item.start}:${item.end}`));
      review = review.filter(
        (item) =>
          !confirmed.has(item) &&
          !(item.reason === 'shared_alias' && settled.has(`${item.start}:${item.end}`)),
      );

      for (const item of items) {
        if (item.brandId !== null && named.has(item.brandId)) {
          const entry = named.get(item.brandId);
          if (entry && entry.foundBy === 'alias') entry.foundBy = 'both';
          continue;
        }
        if (item.brandId === null && this.notBrands.has(verbatimForm(item.name))) continue;
        const spans = locateFree(item.name);
        if (spans.length === 0) continue; // Not in the answer word for word: not counted.
        if (item.brandId !== null) {
          named.set(item.brandId, {
            brandId: item.brandId,
            name: this.nameOf(item.brandId),
            spans,
            foundBy: 'llm',
          });
        } else {
          const key = verbatimForm(item.name);
          if (!unknown.has(key))
            unknown.set(key, { brandId: null, name: item.name.trim(), spans, foundBy: 'llm' });
        }
      }
    } else if (llm.skipped) {
      // Whom ChatGPT names when it names no tracked brand counts like any other (S06-04): without
      // it, a question somebody else wins would read as won by nobody (F4-02).
      for (const { title } of answer.providerBrandEntities) {
        const name = title.trim();
        const key = verbatimForm(name);
        if (unknown.has(key) || this.notBrands.has(key) || isDescription(name)) continue;
        // A brand goes by it since the answer was skipped: it counts for that brand, or is in doubt.
        if (this.resolve(name, null, on).tracked) continue;
        const spans = locateFree(name);
        if (spans.length > 0) unknown.set(key, { brandId: null, name, spans, foundBy: 'chatgpt' });
      }
    }

    const normalised = verbatimForm(readingText(text));
    const describe = (
      brandId: string | null,
      name: string,
    ): { sentiment: Sentiment | null; phrases: string[] } => {
      const item =
        brandId === null
          ? items.find(
              (candidate) =>
                candidate.brandId === null && verbatimForm(candidate.name) === verbatimForm(name),
            )
          : items.find((candidate) => candidate.brandId === brandId);
      if (!item) return { sentiment: null, phrases: [] };
      const phrases: string[] = [];
      for (const phrase of item.phrases) {
        const clean = phrase.trim();
        if (phrases.length < MAX_PHRASES && appearsIn(normalised, clean) && !phrases.includes(clean))
          phrases.push(clean);
      }
      return { sentiment: item.sentiment, phrases };
    };

    const brands: ExtractedBrand[] = [...named.values(), ...unknown.values()]
      .map((entry) => {
        const spans = [...entry.spans].sort((a, b) => a.start - b.start);
        const first = spans[0]?.start ?? 0;
        const tracked = entry.brandId === null ? undefined : this.brands.get(entry.brandId);
        return {
          entry,
          spans,
          first,
          role: tracked ? tracked.role : ('unknown' as const),
        };
      })
      .sort((a, b) => a.first - b.first || a.entry.name.localeCompare(b.entry.name))
      .map(({ entry, spans, first, role }, index) => ({
        position: index + 1,
        brandId: entry.brandId,
        name: entry.name,
        role,
        firstOffset: first,
        mentionCount: spans.length,
        spans,
        ...describe(entry.brandId, entry.name),
        foundBy: entry.foundBy,
      }));

    const claims =
      this.hasFacts && output
        ? output.claims.filter(
            (claim) => appearsIn(normalised, claim.quote) && claim.claimedValue.trim() !== '',
          )
        : [];

    const sources = this.sources.classify(answer.citations, {
      named: new Set(brands.flatMap((brand) => (brand.brandId === null ? [] : [brand.brandId]))),
      ...(this.options.learned ? { learned: this.options.learned } : {}),
      on,
    });

    return {
      version: EXTRACTOR_VERSION,
      status,
      brands,
      review,
      newBrands: this.newBrands(answer, brands, items),
      claims,
      sources,
      llm,
      costMicros: llm.calls.reduce((sum, call) => sum + call.costMicros, 0),
    };
  }

  /**
   * Names for the new-brand queue: unknown brands the LLM found, and longer names around a tracked
   * brand's, cross-checked with ChatGPT's own brand list (F4-07, F4-11, F4-12). Ignored names never
   * come back, nor does one too long to become a brand or an alias.
   */
  private newBrands(
    answer: AnswerInput,
    brands: readonly ExtractedBrand[],
    items: readonly { readonly name: string; readonly brandId: string | null }[],
  ): NewBrand[] {
    const on = answer.capturedOn ?? null;
    const text = answer.markdown ?? '';
    const out = new Map<
      string,
      {
        name: string;
        firstOffset: number | null;
        seenBy: Set<'llm' | 'chatgpt'>;
        countsFor: string | null;
      }
    >();
    for (const brand of brands) {
      const key = verbatimForm(brand.name);
      if (brand.brandId !== null || this.ignored.has(key)) continue;
      out.set(key, {
        name: brand.name,
        firstOffset: brand.firstOffset,
        seenBy: new Set([brand.foundBy === 'chatgpt' ? 'chatgpt' : 'llm']),
        countsFor: null,
      });
    }
    for (const item of items) {
      const key = verbatimForm(item.name);
      if (item.brandId === null || out.has(key) || this.ignored.has(key)) continue;
      if (this.trackedNames.has(key) || isProductTitle(item.name)) continue;
      const first = locate(text, item.name, on)[0];
      if (!first) continue; // Not in the answer word for word.
      out.set(key, {
        name: item.name.trim(),
        firstOffset: first.start,
        seenBy: new Set(['llm']),
        countsFor: item.brandId,
      });
    }
    for (const entity of answer.providerBrandEntities) {
      const title = entity.title.trim();
      const key = verbatimForm(title);
      if (key === '' || this.ignored.has(key)) continue;
      const seen = out.get(key);
      if (seen) {
        seen.seenBy.add('chatgpt');
        continue;
      }
      // Its list also holds a tracked brand's products, one by one, and plain descriptions.
      const tracked = this.matcher.match(title, { on });
      if (tracked.mentions.length > 0 || tracked.review.length > 0 || isDescription(title)) continue;
      out.set(key, {
        name: title,
        firstOffset: locate(text, title, on)[0]?.start ?? null,
        seenBy: new Set(['chatgpt']),
        countsFor: null,
      });
    }
    return [...out.values()]
      .filter((entry) => entry.name.length <= MAX_NAME_LENGTH)
      .map((entry) => ({
        name: entry.name,
        firstOffset: entry.firstOffset,
        seenBy: [...entry.seenBy].sort(),
        countsFor: entry.countsFor,
      }))
      .sort(
        (a, b) => (a.firstOffset ?? Number.MAX_SAFE_INTEGER) - (b.firstOffset ?? Number.MAX_SAFE_INTEGER),
      );
  }

  /**
   * The tracked brand an LLM item is, by the current alias list: the brand the model named if the
   * name is one of that brand's names (which also settles a name two brands share), else the one
   * brand the name matches, else none. A name that matches no alias is an unknown brand, whatever
   * id the model gave it: misspellings and look-alikes go to the new-brand queue (F4-11).
   */
  private resolve(
    name: string,
    brandId: string | null,
    on: string | null,
  ): { brandId: string | null; tracked: boolean } {
    const found = this.matcher.match(name, { on });
    const candidates = new Set([...found.mentions, ...found.review].map((item) => item.brandId));
    if (brandId !== null && candidates.has(brandId)) return { brandId, tracked: true };
    const named = new Set(found.mentions.map((mention) => mention.brandId));
    return { brandId: named.size === 1 ? ([...named][0] ?? null) : null, tracked: candidates.size > 0 };
  }

  private nameOf(brandId: string): string {
    return this.brands.get(brandId)?.name ?? brandId;
  }
}

interface Mutable {
  readonly brandId: string | null;
  readonly name: string;
  spans: MentionSpan[];
  foundBy: ExtractedBrand['foundBy'];
}

/** A brand's name, an alias and an ignored name hold at most this many characters. */
const MAX_NAME_LENGTH = 120;

/** Words in a name of a brand or a product line; a longer one is a product's title. */
const MAX_NAME_WORDS = 5;

/**
 * "Minimalist 10% Niacinamide Serum": one product's title, not a name its brand goes by. A brand can
 * have dozens, and each already counts for it, so they are not worth a person's decision.
 */
const isProductTitle = (name: string): boolean =>
  /\d/.test(name) || name.trim().split(/\s+/).length > MAX_NAME_WORDS;

/**
 * Whether an entry of ChatGPT's brand list describes instead of naming: "Customer relationship
 * management software", "SEO and digital marketing agency". Past its first word it has only
 * lower-case words, acronyms and numbers, with a lower-case word among them ("Zoho CRM" has none).
 */
export function isDescription(title: string): boolean {
  const words = title
    .trim()
    .split(/\s+/)
    .slice(1)
    .map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter((word) => word !== '');
  const plain = words.filter((word) => /^\p{Ll}[\p{Ll}'’-]*$/u.test(word));
  return plain.length > 0 && words.every((word) => plain.includes(word) || /^[\p{Lu}\p{N}]+s?$/u.test(word));
}

/** Where a name appears in the answer, by the alias matcher's own rules (whole words, links ignored). */
function locate(text: string, name: string, on: string | null): MentionSpan[] {
  if (name.trim() === '' || text === '') return [];
  const matcher = new AliasMatcher([{ id: 'name', name: name.trim(), role: 'rival', aliases: [] }]);
  return matcher.matchFolded(foldText(text), { on }).mentions.flatMap((mention) => mention.spans);
}

function overlaps(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start < b.end && b.start < a.end;
}

/** A short, order-independent fingerprint of a facts sheet. */
export function factsHash(facts: readonly Fact[]): string {
  const lines = facts.map((fact) => `${fact.field}\t${fact.value.trim()}`).sort();
  return createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 16);
}
