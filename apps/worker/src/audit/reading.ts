import { foundRivals, headlineRuns, rivalSites, type AuditRun, type FixQuestion } from '@cq/audit';
import { metricAnswerOf } from '@cq/core';
import type { AuditRunRow, Db } from '@cq/db/pipeline';
import {
  ProjectExtractor,
  extractionRecord,
  readLlmRecord,
  type AnswerInput,
  type Extraction,
  type ExtractionProject,
  type LlmCall,
} from '@cq/extraction';
import { LearnedCache, answerInput } from '../extract/project';
import { breathe } from './limits';
import type { BrandNames, NamedBrand } from './names';

/**
 * An audit's answers as its report reads them (step 10 section 4.1, stages 6 and 9). Each answer was
 * read by the model once, as it came in; here that reading is laid over the brands and sites known
 * now that every answer is in: the rivals the answers themselves named when none were given (F1-17),
 * and the sites that are a rival's own. No answer is sent to a model again.
 */

/** A rival of the report, and whether the answers named it or the person who ran the audit. */
export interface ReadRival {
  readonly id: string;
  readonly found: boolean;
}

export interface AuditReading {
  /** The project with the rivals and their sites added. */
  readonly project: ExtractionProject;
  readonly rivals: readonly ReadRival[];
  readonly runs: readonly AuditRun[];
  readonly calls: readonly LlmCall[];
}

/** Answers mapped between two breaths: other jobs wait for the worker's one thread. */
const ANSWERS_PER_BREATH = 20;

/** Every requested run as the metric layer takes it, read against the project's brands as given. */
export async function readRuns(
  db: Db,
  project: ExtractionProject,
  rows: readonly AuditRunRow[],
  learned: LearnedCache = new LearnedCache(),
): Promise<AuditRun[]> {
  const extractor = new ProjectExtractor(project, { learned: learned.lookup, everyAnswer: true });
  const answers = rows.flatMap((row) => (row.answer?.status === 'ok' ? [answerInput(row.answer)] : []));
  await learned.load(db, [...new Set(answers.flatMap((answer) => extractor.unseenSites(answer)))]);

  const runs: AuditRun[] = [];
  for (const [index, row] of rows.entries()) {
    if (index % ANSWERS_PER_BREATH === 0) await breathe();
    runs.push(runOf(extractor, row));
  }
  return runs;
}

function runOf(extractor: ProjectExtractor, row: AuditRunRow): AuditRun {
  const { answer } = row;
  const base = {
    prompt_id: row.promptId,
    engine: row.engine,
    run: row.run,
    status: answer?.status ?? null,
    model_label: answer?.modelLabel ?? null,
    markdown: answer?.markdown ?? null,
    captured_at: answer?.capturedAt ?? null,
  };
  if (answer?.status !== 'ok') return { ...base, extraction: null, claims: [] };
  const record = extractionRecord(extractionOf(extractor, answerInput(answer), row.extraction));
  return {
    ...base,
    extraction: { status: record.status, brands: record.brands, citations: record.citations },
    claims: record.claims,
  };
}

/**
 * An answer's extraction over the brands as they are now. One the model did not get to in time is
 * read for known names alone, and counts as such (`llm_failed`), which the method says.
 */
function extractionOf(
  extractor: ProjectExtractor,
  answer: AnswerInput,
  stored: AuditRunRow['extraction'],
): Extraction {
  if (stored !== null && stored.status !== 'pending_llm')
    return extractor.remap(answer, readLlmRecord(stored.llm), stored.status);
  return extractor.finish(answer, extractor.prepare(answer), [], { failure: 'not read in time' });
}

/** Reads the answers for the report, with the rivals the audit has or finds. */
export async function readAuditAnswers(
  db: Db,
  project: ExtractionProject,
  rows: readonly AuditRunRow[],
  audit: {
    readonly category: string;
    readonly questions: readonly FixQuestion[];
    /** The names a rival found in the answers goes by. */
    readonly namesOf: (rivals: readonly NamedBrand[]) => Promise<BrandNames>;
  },
): Promise<AuditReading> {
  const learned = new LearnedCache();
  const runs = await readRuns(db, project, rows, learned);
  const typed = project.brands.filter((brand) => brand.role === 'rival');
  const prospect = project.brands.find((brand) => brand.role === 'client');
  const headline = headlineRuns(audit.questions, runs);

  const found =
    typed.length > 0 || !prospect
      ? []
      : foundRivals(headline.map(metricAnswerOf), prospect.id, audit.category);
  const named =
    found.length === 0
      ? { names: [], calls: [] }
      : await audit.namesOf(found.map(({ name, names }) => ({ name, answerNames: names.slice(1) })));
  // They live in this report alone: the audit's project keeps the rivals it was given.
  const brands = [
    ...project.brands,
    ...found.map((rival, index) => ({
      id: `found-${index + 1}`,
      name: rival.name,
      role: 'rival' as const,
      aliases: named.names[index] ?? [],
    })),
  ];
  const rivals = brands.filter((brand) => brand.role === 'rival');
  const sites = runs.flatMap((run) =>
    (run.extraction?.citations ?? []).flatMap((citation) =>
      citation.class === 'third_party' && citation.site !== null ? [citation.site] : [],
    ),
  );
  const own = rivalSites(rivals, [...new Set(sites)], audit.category);
  const read: ExtractionProject = {
    ...project,
    brands,
    rivalDomains: [
      ...project.rivalDomains,
      ...own.map(({ site, rivalId }) => ({ brandId: rivalId, domain: site, productPath: null })),
    ],
  };
  return {
    project: read,
    rivals: rivals.map(({ id }) => ({ id, found: !typed.some((brand) => brand.id === id) })),
    runs: found.length === 0 && own.length === 0 ? runs : await readRuns(db, read, rows, learned),
    calls: named.calls,
  };
}
