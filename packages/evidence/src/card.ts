import {
  ENGINE_LABELS,
  LANGUAGE_LABELS,
  MARKET_LABELS,
  RUNS_PER_CHECK,
  SENTIMENT_GATE,
  brandKey,
  metricAnswerOf,
  runAgreement,
  type AnswerStatus,
  type Engine,
  type ExtractionStatus,
  type GateResult,
  type Language,
  type Market,
  type Sentiment,
  type SourceSubtype,
  type StoredBrand,
  type StoredCitation,
  type StoredNewBrand,
} from '@cq/core';
import { answerHighlights, type Highlight, type HighlightOptions } from './highlights';
import { hostOf, safeHref } from './urls';

/*
 * The evidence card (step 09 section 4.1; F3-01 to F3-13): what the card shows, worked out from the
 * stored answer and the project's extraction of it, the same for the app and the read-only client
 * view. Everything comes from our stored copy (F3-15); every number it shows comes from the metric
 * layer (`runAgreement`, SP-34); what was not checked says so (SP-35).
 */

/** One answer as `evidence_answer` returns it (packages/db, migration `evidence`). */
export interface EvidenceRecord {
  readonly link: {
    readonly id: string;
    readonly workspace_id: string;
    readonly project_id: string;
    readonly prompt_version_id: string;
    readonly check_id: string | null;
    readonly audit_id: string | null;
    readonly engine: Engine;
    readonly run_index: number;
    readonly answer_id: string | null;
    readonly answered_at: string | null;
  };
  readonly prompt: {
    readonly id: string;
    readonly text: string;
    readonly intent: string;
    readonly language: Language;
    readonly country: Market;
    readonly schedule: 'weekly' | 'daily';
    readonly is_branded: boolean;
  };
  readonly check: {
    readonly id: string;
    readonly scheduled_for: string;
    readonly status: 'open' | 'complete' | 'partial';
    readonly is_branded: boolean;
  } | null;
  readonly project: { readonly id: string; readonly name: string; readonly market: Market };
  readonly client: { readonly id: string; readonly name: string } | null;
  /** Null until an answer comes back for the run. */
  readonly answer: {
    readonly status: AnswerStatus;
    readonly model_label: string | null;
    readonly captured_at: string | null;
    readonly markdown: string;
    readonly fanout_queries: readonly string[];
  } | null;
  /** Null until the extract job has read the answer for this project. */
  readonly extraction: {
    readonly status: ExtractionStatus;
    readonly brands: readonly StoredBrand[];
    readonly new_brands: readonly StoredNewBrand[];
    readonly citations: readonly StoredCitation[];
    readonly no_sources: boolean;
    readonly cited_not_named: boolean;
    readonly named_not_cited: boolean;
    readonly extracted_at: string;
  } | null;
}

/** The card's header line (section 4.1): prompt · engine · run k of 3 · capture time · model · country · language. */
export interface CardHeader {
  readonly prompt: string;
  readonly engine: string;
  /** "run 2 of 3", or "daily check" for a prompt checked once a day (each day counts as a run). */
  readonly run: string;
  /** When the engine answered, in UTC; the page shows it in the viewer's zone. */
  readonly capturedAt: string | null;
  readonly model: string;
  readonly country: string;
  readonly language: string;
  /** The prompt named the client when its check opened (F2-03, S08-03). */
  readonly branded: boolean;
}

export type CardState = 'answer' | 'not_returned' | 'no_answer' | 'no_ai_overview' | 'error';

export type FlagKind = 'cited_not_named' | 'named_not_cited' | 'no_sources' | 'named_and_cited';

export interface CardFlag {
  readonly kind: FlagKind;
  /** warn: something to fix; n: a fact about the answer; ok: nothing to fix. */
  readonly tone: 'warn' | 'n' | 'ok';
  readonly text: string;
}

export interface CardBrand {
  readonly position: number;
  readonly name: string;
  readonly kind: 'client' | 'rival' | 'unknown';
  readonly role: string;
  /** Where an unknown brand is reviewed, when the page has a queue to send it to (F4-07). */
  readonly reviewHref: string | null;
  /** Null when not checked, or held back on an engine below step 05's sentiment bar. */
  readonly sentiment: Sentiment | null;
  readonly sentimentText: string;
  readonly phrases: readonly string[];
}

export interface CardSource {
  readonly position: number;
  /** The address without its scheme, or "Google Business Profile: name". */
  readonly label: string;
  /** Only an http(s) address, opened in a new tab; null shows the label as text. */
  readonly href: string | null;
  readonly title: string | null;
  readonly type: string;
  readonly own: boolean;
  /** The domain a person can relabel (section 4.6); null for a business profile. */
  readonly site: string | null;
}

export interface EvidenceCard {
  readonly header: CardHeader;
  readonly state: CardState;
  /** What the run returned instead of an answer; null when it is an answer. */
  readonly stateText: string | null;
  readonly markdown: string;
  readonly highlights: readonly Highlight[];
  /** The answer's language for the `lang` attribute: Hinglish is Hindi in Latin letters. */
  readonly lang: string;
  /** What the extraction did not check (SP-35). */
  readonly notes: readonly string[];
  readonly flags: readonly CardFlag[];
  /** Null until the answer is extracted. */
  readonly brands: readonly CardBrand[] | null;
  readonly sources: readonly CardSource[] | null;
  /** ChatGPT's searches behind the answer (F3-08); null on the other engines. */
  readonly fanout: readonly string[] | null;
}

export const LANG_ATTRIBUTES: Readonly<Record<Language, string>> = {
  en: 'en',
  hi: 'hi',
  hinglish: 'hi-Latn',
};

export const NO_MODEL_LABEL = 'No model label disclosed';

const STATE_TEXT: Readonly<Record<Exclude<CardState, 'answer'>, string>> = {
  not_returned: 'No answer came back for this run. It is left out of every percentage.',
  no_answer: 'The engine returned no answer for this run. It is left out of every percentage.',
  no_ai_overview:
    'Google showed no AI Overview for this search. Recorded as “No AI Overview”, left out of AI Overview percentages, and still billed.',
  error: 'The engine returned an error for this run. It is left out of every percentage.',
};

const EXTRACTION_NOTES: Readonly<Record<ExtractionStatus, string | null>> = {
  complete: null,
  pending_llm:
    'Sentiment and phrases are not checked yet: this answer waits for its weekly batch. Brands are from the alias match.',
  llm_failed:
    'The extraction model failed on this answer: brands are from the alias match only; sentiment and phrases are not checked.',
  llm_unavailable:
    'No extraction model was available: brands are from the alias match only; sentiment and phrases are not checked.',
};

/** An answer the skip rule keeps from the model (SP-23), whose brands ChatGPT itself lists (S11-29). */
const CHATGPT_LIST_NOTE =
  'The extraction model has not read this answer, which named no brand you tracked when it came in. Its unknown brands are from ChatGPT’s own list; sentiment and phrases are not checked.';

export const ROLE_WORDS: Readonly<Record<CardBrand['kind'], string>> = {
  client: 'Client',
  rival: 'Rival',
  unknown: 'Unknown, sent to review',
};

export const SENTIMENT_WORDS: Readonly<Record<Sentiment, string>> = {
  positive: 'Positive',
  neutral: 'Neutral',
  negative: 'Negative',
};

const SUBTYPE_WORDS: Readonly<Record<SourceSubtype, string>> = {
  review_site: 'review site',
  news: 'news',
  directory: 'directory',
  marketplace: 'marketplace',
};

export interface CardOptions extends HighlightOptions {
  /** Each engine against step 05's sentiment bar; `SENTIMENT_GATE` when not given. */
  readonly sentimentGate?: Readonly<Record<Engine, GateResult>>;
}

export function evidenceCard(record: EvidenceRecord, options: CardOptions = {}): EvidenceCard {
  const { answer, extraction, client } = record;
  const engine = record.link.engine;
  const state: CardState =
    answer === null ? 'not_returned' : answer.status === 'ok' ? 'answer' : answer.status;
  const markdown = state === 'answer' ? (answer?.markdown ?? '') : '';
  const extracted = state === 'answer' ? extraction : null;
  const held = (options.sentimentGate ?? SENTIMENT_GATE)[engine] === 'failed';
  const notes: string[] = [];
  if (state === 'answer' && extraction === null) notes.push('Brands and sources are not extracted yet.');
  const note = extracted ? EXTRACTION_NOTES[extracted.status] : null;
  if (note) notes.push(note);
  if (extracted?.brands.some((brand) => brand.found_by === 'chatgpt')) notes.push(CHATGPT_LIST_NOTE);
  if (held && extracted)
    notes.push(
      `Sentiment labels on ${ENGINE_LABELS[engine]} are held back: they missed step 05’s accuracy bar.`,
    );
  return {
    header: cardHeader(record),
    state,
    stateText: state === 'answer' ? null : STATE_TEXT[state],
    markdown,
    highlights: extracted ? answerHighlights(markdown, extracted.brands, options) : [],
    lang: LANG_ATTRIBUTES[record.prompt.language],
    notes,
    flags: extracted ? cardFlags(extracted, client?.name ?? 'The client') : [],
    brands: extracted ? cardBrands(extracted.brands, held, options.reviewHref) : null,
    sources: extracted ? extracted.citations.map(cardSource) : null,
    fanout: engine === 'chatgpt' && state === 'answer' ? [...(answer?.fanout_queries ?? [])] : null,
  };
}

export function cardHeader(record: EvidenceRecord): CardHeader {
  const daily = record.prompt.schedule === 'daily';
  const model = record.answer?.model_label?.trim();
  return {
    prompt: record.prompt.text,
    engine: ENGINE_LABELS[record.link.engine],
    run: daily ? 'daily check' : `run ${record.link.run_index} of ${RUNS_PER_CHECK}`,
    capturedAt: record.answer?.captured_at ?? record.link.answered_at,
    model: model ? model : NO_MODEL_LABEL,
    country: MARKET_LABELS[record.prompt.country] ?? record.prompt.country,
    language: LANGUAGE_LABELS[record.prompt.language] ?? record.prompt.language,
    branded: record.check?.is_branded ?? record.prompt.is_branded,
  };
}

/** The flags that matter (F3-07), as the prototype words them. */
export function cardFlags(extraction: NonNullable<EvidenceRecord['extraction']>, client: string): CardFlag[] {
  const flags: CardFlag[] = [];
  const named = extraction.brands.some((brand) => brand.role === 'client');
  const ownCitations = extraction.citations.filter((citation) => citation.class === 'own');
  const own = ownCitations.find((citation) => citation.kind === 'website') ?? ownCitations[0];
  if (extraction.no_sources)
    flags.push({
      kind: 'no_sources',
      tone: 'n',
      text: 'No sources shown. This answer is left out of citation rate.',
    });
  if (extraction.cited_not_named)
    flags.push({
      kind: 'cited_not_named',
      tone: 'warn',
      text: `${citedWords(own)} was cited, but this answer never names ${client}.`,
    });
  if (extraction.named_not_cited)
    flags.push({
      kind: 'named_not_cited',
      tone: 'n',
      text: `${client} is named, but none of ${client}’s pages are cited.`,
    });
  if (named && own && !extraction.cited_not_named && !extraction.named_not_cited)
    flags.push({
      kind: 'named_and_cited',
      tone: 'ok',
      text: `${client} is named and its own page is cited.`,
    });
  return flags;
}

function citedWords(own: StoredCitation | undefined): string {
  if (!own) return 'Your own site';
  if (own.kind === 'business_profile') return `Your business profile ${own.title ?? ''}`.trimEnd();
  return `Your page ${sourceLabel(own)}`;
}

function cardBrands(
  brands: readonly StoredBrand[],
  held: boolean,
  reviewHref: HighlightOptions['reviewHref'],
): CardBrand[] {
  return [...brands]
    .sort((a, b) => a.position - b.position)
    .map((brand) => {
      const sentiment = held ? null : brand.sentiment;
      return {
        position: brand.position,
        name: brand.name,
        kind: brand.role,
        role: ROLE_WORDS[brand.role],
        reviewHref: (brand.role === 'unknown' ? reviewHref?.(brand) : undefined) ?? null,
        sentiment,
        sentimentText: held ? 'Held back' : sentiment ? SENTIMENT_WORDS[sentiment] : 'Not checked',
        phrases: brand.phrases,
      };
    });
}

/** "corvana.com/features/whatsapp": the cleaned address without its scheme, "www." or a bare "/". */
export function sourceLabel(
  citation: Pick<StoredCitation, 'kind' | 'url' | 'host'> & { readonly title?: string | null },
): string {
  if (citation.kind === 'business_profile') return `Google Business Profile: ${citation.title ?? 'unnamed'}`;
  const href = citation.url ? safeHref(citation.url) : null;
  if (!href) return citation.host ?? citation.url ?? 'Address not given';
  const url = new URL(href);
  const path = url.pathname === '/' ? '' : url.pathname;
  return `${hostOf(href)}${path}${url.search}`;
}

/** "Third party · review site", "Rival profile": a source's type as the card and the CSV word it. */
export function sourceType(citation: Pick<StoredCitation, 'kind' | 'class' | 'subtype'>): string {
  if (citation.kind === 'business_profile') {
    if (citation.class === 'own') return 'Client profile';
    if (citation.class === 'rival') return 'Rival profile';
    return 'Business profile';
  }
  switch (citation.class) {
    case 'own':
      return 'Own';
    case 'rival':
      return 'Rival';
    case 'community':
      return 'Community';
    case 'third_party':
      return citation.subtype ? `Third party · ${SUBTYPE_WORDS[citation.subtype]}` : 'Third party';
  }
}

function cardSource(citation: StoredCitation): CardSource {
  const profile = citation.kind === 'business_profile';
  return {
    position: citation.position,
    label: sourceLabel(citation),
    href: citation.url ? safeHref(citation.url) : null,
    title: profile ? null : citation.title,
    type: sourceType(citation),
    own: citation.class === 'own',
    site: profile ? null : citation.site,
  };
}

// The runs compared (F3-09, F3-11) ---------------------------------------------------------------

/** One run of the same prompt on the same engine, as `answers_behind` lists it. */
export interface RunInput {
  readonly linkId: string;
  /** "Run 1", or the day of a daily check. */
  readonly label: string;
  readonly run: number;
  readonly status: AnswerStatus | null;
  readonly modelLabel: string | null;
  readonly extractionStatus: ExtractionStatus | null;
  readonly brands: readonly StoredBrand[] | null;
  readonly citations: readonly StoredCitation[] | null;
}

export interface ComparedRun {
  readonly linkId: string;
  readonly label: string;
  /** "Named #4", "Not named", "No answer", "No AI Overview", "Not extracted yet". */
  readonly pill: string;
  readonly tone: 'p-up' | 'p-flat' | 'p-dash';
  /** The run has an extracted answer, so its brands and sources are known. */
  readonly answered: boolean;
  readonly brands: readonly { readonly name: string; readonly kind: CardBrand['kind'] }[];
  /** Each cited domain once; null when the run shows no sources. */
  readonly domains: readonly string[] | null;
  /** Why the run is not in "k of 3" although it has an answer. */
  readonly note: string | null;
}

export interface RunComparison {
  /** "Corvana named in 2 of 3 runs; sources overlap 40%." */
  readonly summary: string;
  readonly runs: readonly ComparedRun[];
}

/** Runs side by side with "k of 3" and the sources' Jaccard overlap, from the metric layer. */
export function runComparison(
  runs: readonly RunInput[],
  client: { readonly id: string; readonly name: string } | null,
  engine: Engine,
  promptId: string,
): RunComparison {
  const answers = runs.map((run) =>
    metricAnswerOf({
      prompt_id: promptId,
      engine,
      run: run.run,
      status: run.status,
      model_label: run.modelLabel,
      extraction:
        run.extractionStatus === null
          ? null
          : { status: run.extractionStatus, brands: run.brands ?? [], citations: run.citations ?? [] },
    }),
  );
  const agreement = client
    ? runAgreement(answers, brandKey(client.id, client.name))
    : { k: 0, of: 0, sourceOverlap: null };
  const name = client?.name ?? 'The client';
  const runsWord = agreement.of === 1 ? 'run' : 'runs';
  const overlap =
    agreement.sourceOverlap === null
      ? 'sources overlap not measured: fewer than two runs show sources'
      : `sources overlap ${Math.round(agreement.sourceOverlap * 100)}%`;
  const summary =
    agreement.of === 0
      ? `No run has an answer to compare yet.`
      : `${name} named in ${agreement.k} of ${agreement.of} ${runsWord}; ${overlap}.`;
  return {
    summary,
    runs: runs.map((run) => comparedRun(run, client)),
  };
}

function comparedRun(run: RunInput, client: { readonly id: string } | null): ComparedRun {
  const base = { linkId: run.linkId, label: run.label, answered: false, note: null };
  if (run.status !== 'ok') {
    const pill = run.status === null ? 'Not returned' : RUN_STATE_WORDS[run.status];
    return { ...base, pill, tone: 'p-dash', brands: [], domains: null };
  }
  if (run.extractionStatus === null)
    return { ...base, pill: 'Not extracted yet', tone: 'p-dash', brands: [], domains: null };
  const brands = [...(run.brands ?? [])].sort((a, b) => a.position - b.position);
  const own = client ? brands.find((brand) => brand.brand_id === client.id) : undefined;
  const domains = [
    ...new Set(
      (run.citations ?? []).map((citation) =>
        citation.kind === 'business_profile'
          ? `Business profile: ${citation.title ?? 'unnamed'}`
          : (citation.site ?? citation.host ?? sourceLabel(citation)),
      ),
    ),
  ];
  return {
    ...base,
    answered: true,
    pill: own ? `Named #${own.position}` : 'Not named',
    tone: own ? 'p-up' : 'p-flat',
    brands: brands.map((brand) => ({ name: brand.name, kind: brand.role })),
    domains: domains.length === 0 ? null : domains,
    note:
      run.extractionStatus === 'pending_llm'
        ? 'Waiting for its LLM batch, so not counted in “k of 3” yet.'
        : null,
  };
}

const RUN_STATE_WORDS: Readonly<Record<Exclude<AnswerStatus, 'ok'>, string>> = {
  no_answer: 'No answer',
  no_ai_overview: 'No AI Overview',
  error: 'Engine error',
};
