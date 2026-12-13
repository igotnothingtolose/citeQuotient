import { readdirSync } from 'node:fs';

/** The four engines of Phase 1, as named in the fixture file names and `surface_overview.csv`. */
export const ENGINES = ['chatgpt', 'gemini', 'ai_overview', 'ai_mode'] as const;
export type Engine = (typeof ENGINES)[number];

/** `<prompt>_<engine>_r<run>.json`, for example `A01_ai_mode_r3.json`. */
export const ANSWER_FILE = /^([ABC]\d{2})_(chatgpt|gemini|ai_overview|ai_mode)_r([123])\.json$/;

/** Answer files in `rawDir` per engine; files with any other name are not counted. */
export function answersPerEngine(rawDir: string): Record<Engine, number> {
  const counts: Record<Engine, number> = { chatgpt: 0, gemini: 0, ai_overview: 0, ai_mode: 0 };
  for (const name of readdirSync(rawDir)) {
    const engine = ANSWER_FILE.exec(name)?.[2] as Engine | undefined;
    if (engine) counts[engine] += 1;
  }
  return counts;
}
