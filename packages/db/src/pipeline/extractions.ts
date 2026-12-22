import type {
  AnswerStatus,
  CitationClass,
  Engine,
  FactField,
  LlmProvider,
  LlmTiming,
  SourceSubtype,
} from '@cq/core';
import { atomic, iso, type Db } from './db';

/*
 * The extract worker's database work (step 05 sections 4.4 and 4.5): what a project tracks, the
 * answers to extract, the extraction rows, the domain cache, weekly batches and recompute
 * requests. Service connection only (workers and local tools).
 */

// What a project tracks ---------------------------------------------------------------------------

export interface ExtractionBrand {
  readonly id: string;
  readonly name: string;
  readonly role: 'client' | 'rival';
  readonly aliases: readonly {
    readonly alias: string;
    readonly matchCase: boolean;
    readonly contextWords: readonly string[];
    readonly validFrom: string | null;
    readonly validTo: string | null;
  }[];
}

/** Everything extraction reads about a project, in the shape `ProjectExtractor` takes. */
export interface ProjectForExtraction {
  readonly projectId: string;
  readonly workspaceId: string;
  /** An instant audit's hidden project (step 10): the skip rule and the confirmed facts sheet are a client's. */
  readonly audit: boolean;
  readonly brands: readonly ExtractionBrand[];
  /**
   * The facts sheet: what the client entered, and website facts once confirmed (F5). An audit
   * compares answers with the prospect's website as it stands: nobody has confirmed those facts.
   */
  readonly facts: readonly { readonly field: FactField; readonly value: string }[];
  /** The client's domains, and the final domain step 07's check found for each. */
  readonly ownDomains: readonly string[];
  readonly rivalDomains: readonly {
    readonly brandId: string;
    readonly domain: string;
    readonly productPath: string | null;
  }[];
  readonly labels: readonly {
    readonly domain: string;
    readonly class: CitationClass;
    readonly brandId: string | null;
    readonly subtype: SourceSubtype | null;
  }[];
  /** The names the project ignores, and the global list, whose names are never brands (F4-08). */
  readonly ignored: readonly { readonly name: string; readonly notABrand: boolean }[];
}

export async function projectForExtraction(db: Db, projectId: string): Promise<ProjectForExtraction | null> {
  const [project] = await db<{ id: string; workspace_id: string; audit: boolean }[]>`
    select id, workspace_id, kind = 'audit' as audit from public.projects where id = ${projectId}`;
  if (!project) return null;
  const brands = await db<{ id: string; name: string; role: 'client' | 'rival' }[]>`
    select id, name, role from public.brands where project_id = ${projectId} order by name, id`;
  const aliases = await db<
    {
      brand_id: string;
      alias: string;
      match_case: boolean;
      context_words: string[];
      valid_from: string | null;
      valid_to: string | null;
    }[]
  >`
    select a.brand_id, a.alias, a.match_case, a.context_words, a.valid_from::text, a.valid_to::text
    from public.brand_aliases a join public.brands b on b.id = a.brand_id
    where b.project_id = ${projectId} order by a.alias, a.id`;
  const facts = await db<{ field: FactField; value: string }[]>`
    select field, value from public.facts
    where project_id = ${projectId} and (source = 'user' or confirmed_at is not null or ${project.audit})
    order by field, value`;
  const domains = await db<{ domain: string; final_domain: string | null }[]>`
    select domain, final_domain from public.project_domains where project_id = ${projectId} order by domain`;
  const rivals = await db<{ brand_id: string; domain: string; product_path: string | null }[]>`
    select r.brand_id, r.domain, r.product_path
    from public.rival_domains r join public.brands b on b.id = r.brand_id
    where b.project_id = ${projectId} order by r.domain, r.id`;
  const labels = await db<
    { domain: string; class: CitationClass; brand_id: string | null; subtype: SourceSubtype | null }[]
  >`
    select domain, class, brand_id, subtype from public.project_domain_labels
    where project_id = ${projectId} order by domain`;
  const ignored = await db<{ name: string; not_a_brand: boolean }[]>`
    select name, reason = 'not_a_brand' as not_a_brand from public.ignored_names where project_id = ${projectId}
    union all
    select name, true from public.global_ignored_names
    order by name`;
  return {
    projectId: project.id,
    workspaceId: project.workspace_id,
    audit: project.audit,
    brands: brands.map((brand) => ({
      id: brand.id,
      name: brand.name,
      role: brand.role,
      aliases: aliases
        .filter((alias) => alias.brand_id === brand.id)
        .map((alias) => ({
          alias: alias.alias,
          matchCase: alias.match_case,
          contextWords: alias.context_words,
          validFrom: alias.valid_from,
          validTo: alias.valid_to,
        })),
    })),
    facts: [...facts],
    ownDomains: [
      ...new Set(
        domains.flatMap((row) => (row.final_domain ? [row.domain, row.final_domain] : [row.domain])),
      ),
    ],
    rivalDomains: rivals.map((row) => ({
      brandId: row.brand_id,
      domain: row.domain,
      productPath: row.product_path,
    })),
    labels: labels.map((row) => ({
      domain: row.domain,
      class: row.class,
      brandId: row.brand_id,
      subtype: row.subtype,
    })),
    ignored: ignored.map((row) => ({ name: row.name, notABrand: row.not_a_brand })),
  };
}

// Answers -----------------------------------------------------------------------------------------

/** An answer as extraction reads it: the adapters' common record (section 4.4 of step 04). */
export interface AnswerForExtraction {
  readonly id: string;
  readonly engine: Engine;
  readonly status: AnswerStatus;
  readonly markdown: string;
  readonly citations: readonly {
    readonly url: string | null;
    readonly title: string | null;
    readonly kind: 'website' | 'business_profile';
    readonly position: number;
  }[];
  readonly providerBrandEntities: readonly { readonly title: string }[];
  /** The day it was captured (`YYYY-MM-DD`, UTC). */
  readonly capturedOn: string | null;
}

interface AnswerRow {
  id: string;
  engine: Engine;
  status: AnswerStatus;
  markdown: string;
  citations: AnswerForExtraction['citations'];
  provider_brand_entities: { title?: unknown }[];
  captured_on: string | null;
}

const answerOf = (row: AnswerRow): AnswerForExtraction => ({
  id: row.id,
  engine: row.engine,
  status: row.status,
  markdown: row.markdown,
  citations: row.citations,
  providerBrandEntities: row.provider_brand_entities.flatMap((entity) =>
    typeof entity.title === 'string' ? [{ title: entity.title }] : [],
  ),
  capturedOn: row.captured_on,
});

export async function answerForExtraction(db: Db, answerId: string): Promise<AnswerForExtraction | null> {
  const [row] = await db<AnswerRow[]>`
    select id, engine, status, markdown, citations, provider_brand_entities,
           to_char(captured_at at time zone 'UTC', 'YYYY-MM-DD') as captured_on
    from public.answers where id = ${answerId}`;
  return row ? answerOf(row) : null;
}

/** Several answers at once, by id. */
export async function answersForExtraction(
  db: Db,
  ids: readonly string[],
): Promise<Map<string, AnswerForExtraction>> {
  if (ids.length === 0) return new Map();
  const rows = await db<AnswerRow[]>`
    select id, engine, status, markdown, citations, provider_brand_entities,
           to_char(captured_at at time zone 'UTC', 'YYYY-MM-DD') as captured_on
    from public.answers where id = any(${db.array([...new Set(ids)])}::uuid[])`;
  return new Map(rows.map((row) => [row.id, answerOf(row)]));
}

/**
 * How a project's answer is parsed (F2-19): in real time when it serves an audit or a daily prompt,
 * through the weekly batch otherwise. A project can link one answer from several runs; real time
 * wins.
 */
export async function extractionTiming(db: Db, answerId: string, projectId: string): Promise<LlmTiming> {
  const [row] = await db<{ realtime: boolean }[]>`
    select coalesce(bool_or(l.audit_id is not null or p.schedule = 'daily'), false) as realtime
    from public.answer_links l
    join public.prompts p on p.id = l.prompt_version_id
    where l.answer_id = ${answerId} and l.project_id = ${projectId}`;
  return row?.realtime ? 'realtime' : 'batch';
}

// Extraction rows ---------------------------------------------------------------------------------

/** The content columns, as `extractionRecord` in @cq/extraction builds them. */
export interface ExtractionContent {
  readonly extractor_version: string;
  readonly status: string;
  readonly llm_model: string | null;
  readonly llm_timing: LlmTiming | null;
  readonly brands: unknown;
  readonly review: unknown;
  readonly new_brands: unknown;
  readonly claims: unknown;
  readonly citations: unknown;
  readonly domains: unknown;
  readonly no_sources: boolean;
  readonly cited_not_named: boolean;
  readonly named_not_cited: boolean;
  readonly llm: unknown;
  readonly facts_hash: string;
  readonly cost_micros: number;
}

/** One LLM call to meter (F8-21): a `llm_call` usage event with its cost. */
export interface MeteredCall {
  readonly costMicros: number;
  /** Unique per call, so writing the same result twice meters it once. */
  readonly source: string;
}

export interface ExtractionScope {
  readonly workspaceId: string;
  readonly projectId: string;
  readonly answerId: string;
}

const json = (db: Db, value: unknown) => db.json(value as Parameters<Db['json']>[0]);

/** The column values of a content update, shared by the writes below. */
function contentColumns(db: Db, content: ExtractionContent, now: Date) {
  return {
    extractor_version: content.extractor_version,
    status: content.status,
    llm_model: content.llm_model,
    llm_timing: content.llm_timing,
    brands: json(db, content.brands),
    review: json(db, content.review),
    new_brands: json(db, content.new_brands),
    claims: json(db, content.claims),
    citations: json(db, content.citations),
    domains: json(db, content.domains),
    no_sources: content.no_sources,
    cited_not_named: content.cited_not_named,
    named_not_cited: content.named_not_cited,
    llm: json(db, content.llm),
    facts_hash: content.facts_hash,
    extracted_at: iso(now),
  };
}

async function meter(
  db: Db,
  scope: ExtractionScope,
  calls: readonly MeteredCall[],
  now: Date,
): Promise<void> {
  for (const call of calls) {
    await db`
      insert into public.usage_events (workspace_id, project_id, kind, quantity, cost_micros, currency, answer_id,
                                       source, occurred_at)
      values (${scope.workspaceId}, ${scope.projectId}, 'llm_call', 1, ${call.costMicros}, 'USD', ${scope.answerId},
              ${call.source}, ${iso(now)})
      on conflict (source) do nothing`;
  }
}

/**
 * Writes the extraction of an answer for a project, with a usage event per LLM call, in one
 * transaction. A row already waiting in a batch is left alone (a repeated job changes nothing).
 * Returns the row's id, or null when it was left alone.
 */
export async function saveExtraction(
  db: Db,
  scope: ExtractionScope,
  content: ExtractionContent,
  calls: readonly MeteredCall[],
  now: Date,
): Promise<string | null> {
  return atomic(db, async (tx) => {
    const columns = contentColumns(tx, content, now);
    const [row] = await tx<{ id: string }[]>`
      insert into public.extractions ${tx({
        workspace_id: scope.workspaceId,
        project_id: scope.projectId,
        answer_id: scope.answerId,
        ...columns,
        cost_micros: content.cost_micros,
      })}
      on conflict (answer_id, project_id) do update set
        extractor_version = excluded.extractor_version, status = excluded.status, llm_model = excluded.llm_model,
        llm_timing = excluded.llm_timing, brands = excluded.brands, review = excluded.review,
        new_brands = excluded.new_brands, claims = excluded.claims, citations = excluded.citations,
        domains = excluded.domains, no_sources = excluded.no_sources, cited_not_named = excluded.cited_not_named,
        named_not_cited = excluded.named_not_cited, llm = excluded.llm, facts_hash = excluded.facts_hash,
        llm_queued = false, cost_micros = public.extractions.cost_micros + excluded.cost_micros,
        extracted_at = excluded.extracted_at
      where public.extractions.batch_id is null
      returning id`;
    if (!row) return null;
    await meter(tx, scope, calls, now);
    return row.id;
  });
}

export interface StoredExtraction extends ExtractionScope {
  readonly id: string;
  readonly status: string;
  readonly llmQueued: boolean;
  readonly batchId: string | null;
  readonly llm: unknown;
}

interface StoredRow {
  id: string;
  workspace_id: string;
  project_id: string;
  answer_id: string;
  status: string;
  llm_queued: boolean;
  batch_id: string | null;
  llm: unknown;
}

const storedOf = (row: StoredRow): StoredExtraction => ({
  id: row.id,
  workspaceId: row.workspace_id,
  projectId: row.project_id,
  answerId: row.answer_id,
  status: row.status,
  llmQueued: row.llm_queued,
  batchId: row.batch_id,
  llm: row.llm,
});

/** The extraction of an answer for a project, if there is one. */
export async function extractionFor(
  db: Db,
  answerId: string,
  projectId: string,
): Promise<StoredExtraction | null> {
  const [row] = await db<StoredRow[]>`
    select id, workspace_id, project_id, answer_id, status, llm_queued, batch_id, llm
    from public.extractions where answer_id = ${answerId} and project_id = ${projectId}`;
  return row ? storedOf(row) : null;
}

export async function extractionsByIds(db: Db, ids: readonly string[]): Promise<StoredExtraction[]> {
  if (ids.length === 0) return [];
  const rows = await db<StoredRow[]>`
    select id, workspace_id, project_id, answer_id, status, llm_queued, batch_id, llm
    from public.extractions where id = any(${db.array([...ids])}::uuid[])`;
  return rows.map(storedOf);
}

/**
 * Replaces an extraction's content: a batch result (with its calls metered and added to the
 * cost, and the row released from its batch), or a recompute's re-map (no calls; `queue` marks a
 * row that now needs a new LLM call). `onlyInBatch` guards a batch result against a row that left
 * the batch meanwhile.
 */
export async function updateExtraction(
  db: Db,
  row: ExtractionScope & { readonly id: string },
  content: ExtractionContent,
  options: {
    readonly calls?: readonly MeteredCall[];
    readonly queue?: boolean;
    readonly onlyInBatch?: string;
    /** A recompute's guard: a row a batch took meanwhile is left to the batch. */
    readonly onlyOutsideBatch?: boolean;
    readonly now: Date;
  },
): Promise<boolean> {
  const calls = options.calls ?? [];
  return atomic(db, async (tx) => {
    const added = calls.reduce((sum, call) => sum + call.costMicros, 0);
    const columns = contentColumns(tx, content, options.now);
    const set = {
      ...columns,
      ...(options.onlyInBatch === undefined ? {} : { batch_id: null }),
      llm_queued: options.queue ?? false,
    };
    const updated = await tx`
      update public.extractions
      set ${tx(set)}, cost_micros = cost_micros + ${added}
      where id = ${row.id}
        ${options.onlyInBatch === undefined ? tx`` : tx`and batch_id = ${options.onlyInBatch}`}
        ${options.onlyOutsideBatch ? tx`and batch_id is null and status <> 'pending_llm'` : tx``}`;
    if (updated.count === 0) return false;
    await meter(tx, row, calls, options.now);
    return true;
  });
}

// The per-domain classifier's cache (F3-12) -------------------------------------------------------

export interface LearnedSite {
  readonly site: string;
  readonly class: 'community' | 'third_party';
  readonly subtype: SourceSubtype | null;
}

export async function learnedSites(db: Db, sites: readonly string[]): Promise<LearnedSite[]> {
  if (sites.length === 0) return [];
  const rows = await db<LearnedSite[]>`
    select site, class, subtype from public.domain_classes where site = any(${db.array([...sites])}::text[])`;
  return [...rows];
}

/** Keeps what the classifier learned; the first answer for a site stays. */
export async function saveLearnedSites(
  db: Db,
  sites: readonly LearnedSite[],
  model: string,
  now: Date,
): Promise<void> {
  for (const site of sites) {
    await db`
      insert into public.domain_classes (site, class, subtype, model, classified_at)
      values (${site.site}, ${site.class}, ${site.subtype}, ${model}, ${iso(now)})
      on conflict (site) do nothing`;
  }
}

/** Meters LLM calls that belong to no extraction row (the domain classifier). */
export async function meterCalls(
  db: Db,
  scope: ExtractionScope,
  calls: readonly MeteredCall[],
  now: Date,
): Promise<void> {
  await meter(db, scope, calls, now);
}

// Weekly batches (SP-23, SP-37, F2-19) ------------------------------------------------------------

/** Extractions waiting for an LLM call and in no batch: weekly answers, and recompute requests. */
export async function waitingForBatch(
  db: Db,
  options: { readonly before: Date; readonly limit: number },
): Promise<StoredExtraction[]> {
  const rows = await db<StoredRow[]>`
    select id, workspace_id, project_id, answer_id, status, llm_queued, batch_id, llm
    from public.extractions
    where (status = 'pending_llm' or llm_queued) and batch_id is null and extracted_at <= ${iso(options.before)}
    order by extracted_at, id
    limit ${options.limit}`;
  return rows.map(storedOf);
}

/** One item of a batch: the extraction, and the short ids and facts sheet its request used. */
export interface BatchItemRecord {
  readonly extraction_id: string;
  readonly ids: Readonly<Record<string, string>>;
  readonly facts_hash: string;
}

/** Records a batch the provider accepted and ties its extractions to it. */
export async function recordBatch(
  db: Db,
  batch: {
    readonly provider: LlmProvider;
    readonly model: string;
    readonly providerBatchId: string;
    readonly items: readonly BatchItemRecord[];
  },
  now: Date,
): Promise<string> {
  return atomic(db, async (tx) => {
    const [row] = await tx<{ id: string }[]>`
      insert into public.llm_batches (provider, model, provider_batch_id, items, item_count, submitted_at)
      values (${batch.provider}, ${batch.model}, ${batch.providerBatchId}, ${json(tx, batch.items)},
              ${batch.items.length}, ${iso(now)})
      returning id`;
    await tx`
      update public.extractions set batch_id = ${row!.id}
      where id = any(${tx.array(batch.items.map((item) => item.extraction_id))}::uuid[]) and batch_id is null
        and (status = 'pending_llm' or llm_queued)`;
    return row!.id;
  });
}

export interface OpenBatch {
  readonly id: string;
  readonly provider: LlmProvider;
  readonly model: string;
  readonly providerBatchId: string;
  readonly items: readonly BatchItemRecord[];
  readonly submittedAt: string;
  readonly pollCount: number;
}

export async function openBatches(db: Db): Promise<OpenBatch[]> {
  const rows = await db<
    {
      id: string;
      provider: LlmProvider;
      model: string;
      provider_batch_id: string;
      items: BatchItemRecord[];
      submitted_at: Date;
      poll_count: number;
    }[]
  >`
    select id, provider, model, provider_batch_id, items, submitted_at, poll_count
    from public.llm_batches where state = 'submitted' order by submitted_at`;
  return rows.map((row) => ({
    id: row.id,
    provider: row.provider,
    model: row.model,
    providerBatchId: row.provider_batch_id,
    items: row.items,
    submittedAt: row.submitted_at.toISOString(),
    pollCount: row.poll_count,
  }));
}

export async function batchPolled(db: Db, id: string, error: string | null, now: Date): Promise<void> {
  await db`
    update public.llm_batches set polled_at = ${iso(now)}, poll_count = poll_count + 1, error = ${error}
    where id = ${id}`;
}

/**
 * Closes a batch: `ended` once its results are applied, `failed` when the provider refused or lost
 * it. Either way, extractions still tied to it go back to wait for the next batch.
 */
export async function closeBatch(
  db: Db,
  id: string,
  state: 'ended' | 'failed',
  error: string | null,
  now: Date,
): Promise<void> {
  await atomic(db, async (tx) => {
    await tx`
      update public.llm_batches set state = ${state}, ended_at = ${iso(now)}, error = ${error}
      where id = ${id} and state = 'submitted'`;
    await tx`update public.extractions set batch_id = null where batch_id = ${id}`;
  });
}

// Recomputes (F3-14, F4-07) -------------------------------------------------------------------------

export interface ClaimedRecompute {
  readonly id: number;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly needsLlm: boolean;
}

/**
 * Takes the oldest recompute request that has been quiet since `quietBefore` (so a burst of edits
 * is done once), or one a worker started before `staleBefore` and never finished.
 */
export async function claimRecompute(
  db: Db,
  options: { readonly quietBefore: Date; readonly staleBefore: Date; readonly now: Date },
): Promise<ClaimedRecompute | null> {
  const [row] = await db<{ id: string; workspace_id: string; project_id: string; needs_llm: boolean }[]>`
    update public.extraction_recomputes set started_at = ${iso(options.now)}
    where id = (
      select id from public.extraction_recomputes
      where finished_at is null
        and ((started_at is null and requested_at <= ${iso(options.quietBefore)})
             or started_at <= ${iso(options.staleBefore)})
      order by requested_at, id
      limit 1
      for update skip locked)
    returning id::text, workspace_id, project_id, needs_llm`;
  return row
    ? {
        id: Number(row.id),
        workspaceId: row.workspace_id,
        projectId: row.project_id,
        needsLlm: row.needs_llm,
      }
    : null;
}

export async function finishRecompute(
  db: Db,
  id: number,
  result: { readonly updated: number; readonly queued: number; readonly error: string | null },
  now: Date,
): Promise<void> {
  await db`
    update public.extraction_recomputes
    set finished_at = ${iso(now)}, extractions_updated = ${result.updated}, llm_calls_queued = ${result.queued},
        error = ${result.error}
    where id = ${id}`;
}

/** A page of a project's extractions with their answers, in id order. */
export async function projectExtractions(
  db: Db,
  projectId: string,
  options: { readonly after: string | null; readonly limit: number },
): Promise<Array<{ readonly extraction: StoredExtraction; readonly answer: AnswerForExtraction }>> {
  const rows = await db<(StoredRow & { a: AnswerRow })[]>`
    select e.id, e.workspace_id, e.project_id, e.answer_id, e.status, e.llm_queued, e.batch_id, e.llm,
           json_build_object(
             'id', a.id, 'engine', a.engine, 'status', a.status, 'markdown', a.markdown, 'citations', a.citations,
             'provider_brand_entities', a.provider_brand_entities,
             'captured_on', to_char(a.captured_at at time zone 'UTC', 'YYYY-MM-DD')) as a
    from public.extractions e join public.answers a on a.id = e.answer_id
    where e.project_id = ${projectId} ${options.after === null ? db`` : db`and e.id > ${options.after}`}
    order by e.id
    limit ${options.limit}`;
  return rows.map((row) => ({ extraction: storedOf(row), answer: answerOf(row.a) }));
}
