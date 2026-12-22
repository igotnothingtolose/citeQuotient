import {
  FACT_FIELDS,
  LLM_PROVIDERS,
  LLM_TIMINGS,
  SENTIMENTS,
  type ExtractionStatus,
  type LlmTiming,
  type StoredBrand,
  type StoredCitation,
  type StoredClaim,
  type StoredDomain,
  type StoredNewBrand,
  type StoredReviewItem,
} from '@cq/core';
import { z } from 'zod';
import type { Claim, Extraction, LlmRecord } from './extract';

/*
 * The extraction as the `extractions` row stores it (step 05 section 4.4): the member-visible
 * columns in snake_case JSON (types in @cq/core, which step 06 reads), and the LLM record the
 * workers keep so a recompute can re-map the model's output without a new call.
 */

/** What the LLM record stores about one call: tokens, cost and the model label (WK-05). */
interface StoredCall {
  readonly provider: (typeof LLM_PROVIDERS)[number];
  readonly model: string;
  readonly timing: LlmTiming;
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly cache_read_tokens: number;
  readonly cache_write_tokens: number;
  readonly thinking_tokens: number;
  readonly cost_micros: number;
  readonly latency_ms: number | null;
}

/** The `llm` column: workers only. */
export interface StoredLlmRecord {
  readonly skipped: boolean;
  readonly calls: readonly StoredCall[];
  readonly output: {
    readonly brands: readonly {
      readonly name: string;
      readonly brand_id: string | null;
      readonly sentiment: (typeof SENTIMENTS)[number];
      readonly phrases: readonly string[];
    }[];
    readonly claims: readonly StoredClaim[];
  } | null;
  readonly facts_hash: string;
  readonly failure: string | null;
  readonly answered_by: number | null;
}

/** Every content column of an `extractions` row, as the extract worker writes it. */
export interface ExtractionRecord {
  readonly extractor_version: string;
  readonly status: ExtractionStatus;
  /** The model whose output the extraction uses; null without one (skipped, failed, unavailable, pending). */
  readonly llm_model: string | null;
  readonly llm_timing: LlmTiming | null;
  readonly brands: readonly StoredBrand[];
  readonly review: readonly StoredReviewItem[];
  readonly new_brands: readonly StoredNewBrand[];
  readonly claims: readonly StoredClaim[];
  readonly citations: readonly StoredCitation[];
  readonly domains: readonly StoredDomain[];
  readonly no_sources: boolean;
  readonly cited_not_named: boolean;
  readonly named_not_cited: boolean;
  readonly llm: StoredLlmRecord;
  readonly facts_hash: string;
  readonly cost_micros: number;
}

const storedClaim = (claim: Claim): StoredClaim => ({
  fact_field: claim.factField,
  claimed_value: claim.claimedValue,
  contradicts: claim.contradicts,
  quote: claim.quote,
});

export function storedLlmRecord(llm: LlmRecord): StoredLlmRecord {
  return {
    skipped: llm.skipped,
    calls: llm.calls.map((call) => ({
      provider: call.provider,
      model: call.model,
      timing: call.timing,
      input_tokens: call.usage.inputTokens,
      output_tokens: call.usage.outputTokens,
      cache_read_tokens: call.usage.cacheReadTokens,
      cache_write_tokens: call.usage.cacheWriteTokens,
      thinking_tokens: call.usage.thinkingTokens,
      cost_micros: call.costMicros,
      latency_ms: call.latencyMs,
    })),
    output: llm.output && {
      brands: llm.output.brands.map((brand) => ({
        name: brand.name,
        brand_id: brand.brandId,
        sentiment: brand.sentiment,
        phrases: [...brand.phrases],
      })),
      claims: llm.output.claims.map(storedClaim),
    },
    facts_hash: llm.factsHash,
    failure: llm.failure,
    answered_by: llm.answeredBy,
  };
}

/** The row's content columns for an extraction. */
export function extractionRecord(extraction: Extraction): ExtractionRecord {
  const { llm, sources } = extraction;
  const answered = llm.answeredBy === null ? undefined : llm.calls[llm.answeredBy];
  return {
    extractor_version: extraction.version,
    status: extraction.status,
    llm_model: answered?.model ?? null,
    llm_timing: answered?.timing ?? null,
    brands: extraction.brands.map((brand) => ({
      position: brand.position,
      brand_id: brand.brandId,
      name: brand.name,
      role: brand.role,
      first_offset: brand.firstOffset,
      mention_count: brand.mentionCount,
      spans: brand.spans.map((span) => ({ alias: span.alias, start: span.start, end: span.end })),
      sentiment: brand.sentiment,
      phrases: [...brand.phrases],
      found_by: brand.foundBy,
    })),
    review: extraction.review.map((item) => ({
      brand_id: item.brandId,
      alias: item.alias,
      start: item.start,
      end: item.end,
      reason: item.reason,
    })),
    new_brands: extraction.newBrands.map((brand) => ({
      name: brand.name,
      first_offset: brand.firstOffset,
      seen_by: [...brand.seenBy],
      counts_for: brand.countsFor,
    })),
    claims: extraction.claims.map(storedClaim),
    citations: sources.citations.map((citation) => ({
      position: citation.position,
      kind: citation.kind,
      title: citation.title,
      url: citation.url,
      source_url: citation.sourceUrl,
      host: citation.host,
      site: citation.site,
      class: citation.class,
      brand_id: citation.brandId,
      subtype: citation.subtype,
      by: citation.by,
      review_brand_ids: citation.reviewBrandIds && [...citation.reviewBrandIds],
    })),
    domains: sources.domains.map((domain) => ({
      host: domain.host,
      site: domain.site,
      class: domain.class,
      brand_id: domain.brandId,
      subtype: domain.subtype,
      urls: domain.urls,
    })),
    no_sources: sources.flags.noSources,
    cited_not_named: sources.flags.citedNotNamed,
    named_not_cited: sources.flags.namedNotCited,
    llm: storedLlmRecord(llm),
    facts_hash: llm.factsHash,
    cost_micros: extraction.costMicros,
  };
}

const count = z.number().int().nonnegative();

const STORED_LLM = z.object({
  skipped: z.boolean(),
  calls: z.array(
    z.object({
      provider: z.enum(LLM_PROVIDERS),
      model: z.string(),
      timing: z.enum(LLM_TIMINGS),
      input_tokens: count,
      output_tokens: count,
      cache_read_tokens: count,
      cache_write_tokens: count,
      thinking_tokens: count,
      cost_micros: count,
      latency_ms: count.nullable(),
    }),
  ),
  output: z
    .object({
      brands: z.array(
        z.object({
          name: z.string(),
          brand_id: z.string().nullable(),
          sentiment: z.enum(SENTIMENTS),
          phrases: z.array(z.string()),
        }),
      ),
      claims: z.array(
        z.object({
          fact_field: z.enum(FACT_FIELDS),
          claimed_value: z.string(),
          contradicts: z.boolean(),
          quote: z.string(),
        }),
      ),
    })
    .nullable(),
  facts_hash: z.string(),
  failure: z.string().nullable(),
  answered_by: count.nullable(),
});

/**
 * The LLM record of a stored row, for a recompute. Throws on a row that is not one: a recompute
 * must never guess at what the model said.
 */
export function readLlmRecord(json: unknown): LlmRecord {
  const stored = STORED_LLM.parse(json);
  return {
    skipped: stored.skipped,
    calls: stored.calls.map((call) => ({
      provider: call.provider,
      model: call.model,
      timing: call.timing,
      usage: {
        inputTokens: call.input_tokens,
        outputTokens: call.output_tokens,
        cacheReadTokens: call.cache_read_tokens,
        cacheWriteTokens: call.cache_write_tokens,
        thinkingTokens: call.thinking_tokens,
      },
      costMicros: call.cost_micros,
      latencyMs: call.latency_ms,
    })),
    output: stored.output && {
      brands: stored.output.brands.map((brand) => ({
        name: brand.name,
        brandId: brand.brand_id,
        sentiment: brand.sentiment,
        phrases: brand.phrases,
      })),
      claims: stored.output.claims.map((claim) => ({
        factField: claim.fact_field,
        claimedValue: claim.claimed_value,
        contradicts: claim.contradicts,
        quote: claim.quote,
      })),
    },
    factsHash: stored.facts_hash,
    failure: stored.failure,
    answeredBy: stored.answered_by,
  };
}
