import { randomUUID } from 'node:crypto';
import type { LlmProvider } from '@cq/core';
import {
  learnedSites,
  meterCalls,
  projectForExtraction,
  saveLearnedSites,
  type AnswerForExtraction,
  type Db,
  type ExtractionScope,
  type LearnedSite,
  type MeteredCall,
  type ProjectForExtraction,
} from '@cq/db/pipeline';
import {
  ProjectExtractor,
  classifyDomains,
  type AnswerInput,
  type LanguageModel,
  type LearnedSource,
  type LlmCall,
} from '@cq/extraction';

/** The models the extract worker may call (SP-24). */
export interface ExtractionModels {
  /** The extraction model EXTRACTION_MODEL names (D7); null without its provider's key. */
  readonly current: LanguageModel | null;
  /** Every provider with a key, so a batch sent before a model change is still read. */
  readonly byProvider: Partial<Record<LlmProvider, LanguageModel>>;
}

export const NO_MODELS: ExtractionModels = { current: null, byProvider: {} };

/** What the extract jobs use; tests pass fake models. */
export interface ExtractDeps {
  /** The service connection (workers only, SP-05). */
  readonly db: Db;
  readonly models: ExtractionModels;
  readonly now: () => Date;
  readonly log: Pick<Console, 'info' | 'warn' | 'error'>;
}

/** The answer record in the shape the extractor reads. */
export function answerInput(answer: AnswerForExtraction): AnswerInput {
  return {
    engine: answer.engine,
    markdown: answer.markdown,
    citations: answer.citations,
    providerBrandEntities: answer.providerBrandEntities,
    capturedOn: answer.capturedOn,
  };
}

/** The per-domain classifier's answers, read from `domain_classes` as an extraction needs them. */
export class LearnedCache {
  private readonly known = new Map<string, LearnedSource>();
  private readonly asked = new Set<string>();

  readonly lookup = (site: string): LearnedSource | undefined => this.known.get(site);

  /** Reads the cached classes of sites not read yet. */
  async load(db: Db, sites: readonly string[]): Promise<void> {
    const missing = sites.filter((site) => !this.asked.has(site));
    if (missing.length === 0) return;
    for (const site of missing) this.asked.add(site);
    for (const row of await learnedSites(db, missing)) this.add(row.site, row);
  }

  add(site: string, source: Pick<LearnedSite, 'class' | 'subtype'>): void {
    this.known.set(
      site,
      source.class === 'community'
        ? { class: 'community' }
        : { class: 'third_party', subtype: source.subtype },
    );
  }
}

/** A project's extractor, with the domain cache it reads. */
export interface LoadedProject {
  readonly project: ProjectForExtraction;
  readonly extractor: ProjectExtractor;
  readonly cache: LearnedCache;
}

export async function loadProject(db: Db, projectId: string): Promise<LoadedProject | null> {
  const project = await projectForExtraction(db, projectId);
  if (!project) return null;
  const cache = new LearnedCache();
  // An audit finds its rivals in the answers, so an answer that names no tracked brand is read too.
  const extractor = new ProjectExtractor(project, { learned: cache.lookup, everyAnswer: project.audit });
  return { project, extractor, cache };
}

/** Usage events for LLM calls, each with its own source (F8-21). */
export function metered(calls: readonly LlmCall[], key: string): MeteredCall[] {
  return calls.map((call, index) => ({ costMicros: call.costMicros, source: `llm_call:${key}:${index}` }));
}

/** A key that makes a real-time run's usage events unique: each run is a new set of calls. */
export const runKey = (scope: ExtractionScope): string =>
  `${scope.answerId}:${scope.projectId}:${randomUUID()}`;

/**
 * Fills the domain cache for an answer's sites, and asks the classifier about sites nobody has
 * classified yet (F3-12): once per site, kept for every project. Without a model, or when
 * `classify` is false (recomputes make no new calls), unknown sites stay third party.
 */
export async function learnSites(
  deps: ExtractDeps,
  loaded: LoadedProject,
  answer: AnswerInput,
  scope: ExtractionScope,
  classify: boolean,
): Promise<number> {
  const { db } = deps;
  await loaded.cache.load(db, loaded.extractor.unseenSites(answer));
  const model = deps.models.current;
  const unseen = loaded.extractor.unseenSites(answer);
  if (!classify || model === null || unseen.length === 0) return 0;
  const result = await classifyDomains(model, unseen);
  const now = deps.now();
  const sites = [...result.learned].map(([site, source]) => ({
    site,
    class: source.class,
    subtype: source.class === 'third_party' ? source.subtype : null,
  }));
  await saveLearnedSites(db, sites, model.model, now);
  for (const site of sites) loaded.cache.add(site.site, site);
  await meterCalls(db, scope, metered(result.calls, `domains:${runKey(scope)}`), now);
  return result.calls.length;
}
