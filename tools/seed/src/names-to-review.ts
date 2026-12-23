import { projectExtractions, projectForExtraction, type Db } from '@cq/db/pipeline';
import { ProjectExtractor, extractionRecord, readLlmRecord, type LlmRecord } from '@cq/extraction';
import type { SummaryCell } from './metrics';

/*
 * `pnpm import:fixtures --names-to-review` (step 11 section 5): the names run_test.py found in the
 * CRM answers beside brands.csv's, as summary.csv lists them, for the demo project's new-brand
 * queue. A model would report the brands an answer names; the import calls none, so without this the
 * queue has nothing to decide. They are brands (AiSensy, Kommo) and noise (list fragments such as
 * "Large sales team"), and like a model's they count as named until a person ignores them, which
 * is why the import adds them only when asked.
 */

/** An answer's model record with these names as its output: names alone, nothing said about them. */
export const withNames = (record: LlmRecord, names: readonly string[]): LlmRecord => ({
  ...record,
  output: {
    brands: names.map((name) => ({ name, brandId: null, sentiment: 'neutral', phrases: [] })),
    claims: [],
  },
});

const PAGE = 200;

/**
 * Keeps each answer's names in its model record, where a recompute finds them again (F4-07), and
 * the brands and candidates extraction makes of them; a name the answer does not hold word for word
 * is dropped. The answers stay labelled "LLM unavailable". Returns how many answers changed: those
 * the skip rule left, or a model has read, do not.
 */
export async function keepNamesToReview(
  db: Db,
  projectId: string,
  summary: readonly SummaryCell[],
): Promise<number> {
  const project = await projectForExtraction(db, projectId);
  if (!project) throw new Error(`No project ${projectId}`);
  const extractor = new ProjectExtractor(project);
  const names = new Map(summary.map((cell) => [`${cell.prompt}\0${cell.engine}`, cell.toReview]));
  const asked = await db<{ answer_id: string; text: string }[]>`
    select l.answer_id, p.text
    from public.answer_links l join public.prompts p on p.id = l.prompt_version_id
    where l.project_id = ${projectId} and l.answer_id is not null`;
  const prompts = new Map(asked.map((row) => [row.answer_id, row.text.trim()]));
  const json = (value: unknown) => db.json(value as Parameters<Db['json']>[0]);

  let changed = 0;
  let after: string | null = null;
  for (;;) {
    const page = await projectExtractions(db, projectId, { after, limit: PAGE });
    if (page.length === 0) return changed;
    for (const { extraction, answer } of page) {
      after = extraction.id;
      const record = readLlmRecord(extraction.llm);
      const found = names.get(`${prompts.get(answer.id) ?? ''}\0${answer.engine}`) ?? [];
      if (extraction.status !== 'llm_unavailable' || record.output !== null || found.length === 0) continue;
      const { brands, new_brands, llm } = extractionRecord(
        extractor.remap(answer, withNames(record, found), 'llm_unavailable'),
      );
      await db`
        update public.extractions
        set brands = ${json(brands)}, new_brands = ${json(new_brands)}, llm = ${json(llm)}
        where id = ${extraction.id}`;
      changed += 1;
    }
  }
}
