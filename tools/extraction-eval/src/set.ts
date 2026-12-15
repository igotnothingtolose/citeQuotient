import type { ExtractionStatus } from '@cq/core';
import {
  ProjectExtractor,
  readLlmRecord,
  type Extraction,
  type ExtractionProject,
  type StoredLlmRecord,
} from '@cq/extraction';
import { answerInput, categoryProjects, storedAnswers, type StoredAnswer } from './stored';

/** One answer's model result as a run file keeps it: the LLM record, from which the rest is rebuilt. */
export interface RunLine {
  readonly answer_id: string;
  readonly status: ExtractionStatus;
  readonly llm: StoredLlmRecord;
  /** When the model was asked (UTC). */
  readonly ran_at: string;
}

/**
 * The 360 answers with one extractor per category. Brands, positions, phrases and sources are always
 * rebuilt from a run's stored LLM output with `remap`, as the recompute job does (F3-14): a fix to
 * brands.csv is scored without asking the model again.
 */
export class EvalSet {
  private readonly extractors = new Map<string, ProjectExtractor>();

  constructor(
    readonly answers: readonly StoredAnswer[] = storedAnswers(),
    readonly projects: ReadonlyMap<string, ExtractionProject> = categoryProjects(),
  ) {
    for (const [category, project] of projects) this.extractors.set(category, new ProjectExtractor(project));
  }

  extractor(answer: StoredAnswer): ProjectExtractor {
    const extractor = this.extractors.get(answer.category);
    if (!extractor) throw new Error(`${answer.id}: no project for category "${answer.category}"`);
    return extractor;
  }

  answer(id: string): StoredAnswer {
    const answer = this.answers.find((candidate) => candidate.id === id);
    if (!answer) throw new Error(`no stored answer "${id}"`);
    return answer;
  }

  /** The alias stage alone, with no model: the baseline, and what the labelling sheets are pre-filled from. */
  async aliasStage(): Promise<Map<string, Extraction>> {
    const out = new Map<string, Extraction>();
    for (const answer of this.answers) {
      out.set(answer.id, await this.extractor(answer).extractNow(answerInput(answer), null));
    }
    return out;
  }

  /** A run's extractions, re-mapped to today's brand lists; answers the run has not reached are left out. */
  fromRun(lines: Iterable<RunLine>): Map<string, Extraction> {
    const out = new Map<string, Extraction>();
    for (const line of lines) {
      const answer = this.answer(line.answer_id);
      out.set(
        answer.id,
        this.extractor(answer).remap(answerInput(answer), readLlmRecord(line.llm), line.status),
      );
    }
    return out;
  }
}
