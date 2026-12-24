import type { AlertRule } from '@cq/core';
import type { Finding } from './finding';
import { factRank } from './wrong-facts';

const ORDER: readonly AlertRule[] = ['sov_drop', 'wrong_fact', 'new_rival', 'engine_changed'];

/**
 * The order a project's alerts are told and listed in: drops, all engines first and then the engine that
 * lost most; wrong facts, prices and plan names first (F7-04); new brands, the most named first.
 */
export function byImportance(a: Finding, b: Finding): number {
  if (a.rule === 'sov_drop' && b.rule === 'sov_drop')
    return (
      Number(b.facts.engine === null) - Number(a.facts.engine === null) ||
      b.facts.before - b.facts.now - (a.facts.before - a.facts.now)
    );
  if (a.rule === 'wrong_fact' && b.rule === 'wrong_fact')
    return factRank(a.facts.field) - factRank(b.facts.field) || b.facts.prompts - a.facts.prompts;
  if (a.rule === 'new_rival' && b.rule === 'new_rival') return b.facts.answers - a.facts.answers;
  return ORDER.indexOf(a.rule) - ORDER.indexOf(b.rule);
}
