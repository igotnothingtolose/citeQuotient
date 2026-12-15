import type { Engine } from '@cq/core';
import { promptForKey } from '../keys';
import type {
  AnswerRequest,
  AnswerStatus,
  Citation,
  LocalBusiness,
  ParsedAnswer,
  ProviderBrandEntity,
  ProviderQueue,
} from '../types';
import { isoFromDfsTime, type DfsTask } from './client';
import { ENDPOINTS, PRIORITY } from './engines';
import { STATUS } from './status';

/**
 * One adapter per engine (SP-13): it builds the engine's task and turns DataForSEO's raw task into
 * the common answer record. The reading follows `run_test.py` (WK-07): `answer_text`, `citations`
 * (Google Business Profiles shown by name) and `searched_domains`.
 */
export interface EngineAdapter {
  readonly provider: 'dataforseo';
  readonly engine: Engine;
  /** The body of one task_post or Live task. */
  taskBody(request: AnswerRequest, options: TaskOptions): Record<string, unknown>;
  /** The common record from one raw task, whatever its status. */
  parse(task: DfsTask): ParsedAnswer;
}

export interface TaskOptions {
  readonly queue: ProviderQueue;
  /** Our tag: task id, engine and run (see `tagFor`). */
  readonly tag?: string;
  /** The pingback URL with DataForSEO's `$id` and `$tag` placeholders; not used by Live calls. */
  readonly pingbackUrl?: string;
}

type Json = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const records = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isRecord) : []);
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const trimmed = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const finite = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/** First `n` characters, counted as Python counts them (code points), like `title[:60]`. */
function head(value: string, n: number): string {
  return Array.from(value).slice(0, n).join('');
}

/** `run_test.py`'s norm_domain: lower case, trimmed, without a leading `www.`. */
export function normDomain(domain: unknown): string {
  const d = trimmed(domain).toLowerCase();
  return d.startsWith('www.') ? d.slice(4) : d;
}

/**
 * Citations from references in the order the answer lists them. As in `run_test.py`, a reference
 * on google.com (or with no domain) that carries a name is a Google Business Profile; a reference
 * with neither a domain nor a name is skipped. The same URL twice counts once.
 */
export function citationsFrom(references: readonly Json[]): Citation[] {
  const out: Citation[] = [];
  const seen = new Set<string>();
  for (const ref of references) {
    const domain = normDomain(ref.domain);
    const title = trimmed(ref.title);
    const url = trimmed(ref.url) || null;
    const isProfile = (domain === 'google.com' || domain === '') && title !== '';
    if (!isProfile && domain === '') continue;
    const key = url ?? `${isProfile ? 'profile' : 'site'}:${domain}:${title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      url,
      domain: domain || null,
      title: title || null,
      kind: isProfile ? 'business_profile' : 'website',
      position: out.length + 1,
    });
  }
  return out;
}

/** The citation as `run_test.py` writes it in results.csv: the domain, or `gbp:<name>` for a profile. */
export function citationLabel(citation: Citation): string {
  return citation.kind === 'business_profile'
    ? `gbp:${head(citation.title ?? '', 60)}`
    : (citation.domain ?? '');
}

function unique<T>(items: Iterable<T>): T[] {
  return [...new Set(items)];
}

function firstResult(task: DfsTask): Json | null {
  const result = task.result;
  return Array.isArray(result) && isRecord(result[0]) ? result[0] : null;
}

function baseFields(engine: Engine, task: DfsTask, result: Json | null) {
  const data: Json = isRecord(task.data) ? task.data : {};
  return {
    provider: 'dataforseo' as const,
    engine,
    location_code: finite(result?.location_code) ?? finite(data.location_code),
    language_code: text(result?.language_code) ?? text(data.language_code),
    device: text(data.device),
    captured_at: isoFromDfsTime(result?.datetime),
    prompt_text: text(result?.keyword) ?? text(data.keyword),
    status_code: finite(task.status_code),
    status_message: text(task.status_message),
    check_url: text(result?.check_url),
  };
}

const EMPTY = {
  markdown: '',
  citations: [] as Citation[],
  fanout_queries: [] as string[],
  provider_brand_entities: [] as ProviderBrandEntity[],
  local_businesses: [] as LocalBusiness[],
  searched_domains: [] as string[],
};

/** The status of a task that did not come back with 20000. */
function failedStatus(code: number | null): AnswerStatus {
  return code === STATUS.NO_RESULTS ? 'no_answer' : 'error';
}

function localBusinesses(items: readonly Json[]): LocalBusiness[] {
  const out: LocalBusiness[] = [];
  for (const item of items) {
    if (item.type !== 'chat_gpt_local_businesses') continue;
    for (const business of records(item.items)) {
      const title = trimmed(business.title);
      if (!title) continue;
      const rating = isRecord(business.rating) ? finite(business.rating.value) : finite(business.rating);
      out.push({
        title,
        domain: normDomain(business.domain) || null,
        url: trimmed(business.url) || null,
        address: trimmed(business.address) || null,
        phone: trimmed(business.phone) || null,
        rating,
        reviews_count: finite(business.reviews_count),
      });
    }
  }
  return out;
}

function llmAdapter(engine: 'chatgpt' | 'gemini'): EngineAdapter {
  return {
    provider: 'dataforseo',
    engine,
    taskBody: (request, options) => taskBody(engine, request, options),
    parse(task) {
      const result = firstResult(task);
      const base = baseFields(engine, task, result);
      const model_label = trimmed(result?.model) || null;
      if (base.status_code !== STATUS.OK) {
        return { ...base, ...EMPTY, model_label, status: failedStatus(base.status_code) };
      }
      const markdown = text(result?.markdown) ?? '';
      const items = records(result?.items);
      const fanOut = result?.fan_out_queries;
      const chatgpt = engine === 'chatgpt';
      return {
        ...base,
        model_label,
        status: markdown.trim() ? 'ok' : 'no_answer',
        markdown,
        citations: citationsFrom(records(result?.sources)),
        fanout_queries:
          chatgpt && Array.isArray(fanOut)
            ? fanOut.flatMap((q: unknown) => (typeof q === 'string' && q.trim() ? [q] : []))
            : [],
        provider_brand_entities: chatgpt
          ? records(result?.brand_entities).flatMap((entity) => {
              const title = trimmed(entity.title);
              return title ? [{ title, category: text(entity.category) }] : [];
            })
          : [],
        local_businesses: chatgpt ? localBusinesses(items) : [],
        searched_domains: chatgpt
          ? unique(
              records(result?.search_results).flatMap((r) =>
                normDomain(r.domain) ? [normDomain(r.domain)] : [],
              ),
            )
          : [],
      };
    },
  };
}

/** The AI Overview item of a Google result: AI Overviews shows it among the results, AI Mode alone. */
function googleAdapter(engine: 'ai_overview' | 'ai_mode'): EngineAdapter {
  return {
    provider: 'dataforseo',
    engine,
    taskBody: (request, options) => taskBody(engine, request, options),
    parse(task) {
      const result = firstResult(task);
      // DataForSEO reports no model for either Google engine (docs/data/week1-report.md): the label
      // stays empty rather than guessed (SP-35, SP-36, decision S04-01).
      const base = { ...baseFields(engine, task, result), model_label: null };
      if (base.status_code !== STATUS.OK) {
        return { ...base, ...EMPTY, status: failedStatus(base.status_code) };
      }
      const overviews = records(result?.items).filter((item) => item.type === 'ai_overview');
      const references = overviews.flatMap((item) => [
        ...records(item.references),
        ...records(item.items).flatMap((sub) => records(sub.references)),
      ]);
      const markdown = text(overviews[0]?.markdown) ?? '';
      if (!markdown.trim() && overviews.some((item) => item.asynchronous_ai_overview === true)) {
        // Google showed an AI Overview that loads after the page, and its text did not come back
        // (a task posted without `load_async_ai_overview`). It is neither an answer nor proof that
        // there was none, so it is an error, never a zero (SP-35).
        return {
          ...base,
          ...EMPTY,
          status: 'error',
          status_message: 'The AI Overview loads after the page and its text was not returned.',
        };
      }
      const missing: AnswerStatus = engine === 'ai_overview' && result ? 'no_ai_overview' : 'no_answer';
      return {
        ...base,
        ...EMPTY,
        status: markdown.trim() ? 'ok' : missing,
        markdown,
        citations: citationsFrom(references),
      };
    },
  };
}

function taskBody(engine: Engine, request: AnswerRequest, options: TaskOptions): Record<string, unknown> {
  if (request.engine !== engine) throw new Error(`The ${engine} adapter got a ${request.engine} request`);
  const endpoint = ENDPOINTS[engine];
  const body: Record<string, unknown> = {
    keyword: promptForKey(request.prompt_text),
    location_code: request.location_code,
    language_code: request.language_code,
    ...endpoint.extra,
  };
  if (endpoint.acceptsDevice) body.device = request.device;
  if (options.tag !== undefined) {
    if (options.tag.length > 255) throw new RangeError('DataForSEO tags hold at most 255 characters');
    body.tag = options.tag;
  }
  if (options.queue !== 'live') {
    body.priority = PRIORITY[options.queue];
    if (options.pingbackUrl) body.pingback_url = options.pingbackUrl;
  }
  return body;
}

export const DATAFORSEO_ADAPTERS: Readonly<Record<Engine, EngineAdapter>> = {
  chatgpt: llmAdapter('chatgpt'),
  gemini: llmAdapter('gemini'),
  ai_overview: googleAdapter('ai_overview'),
  ai_mode: googleAdapter('ai_mode'),
};
