/**
 * Extraction (step 05): turns every answer into per-project facts. Stage 1 is the alias matcher
 * (SP-18); citations are classified by rules (F3-05, F3-06); stage 2 is one LLM call per answer
 * (SP-19, SP-20).
 */
export * from './text';
export * from './matcher';
