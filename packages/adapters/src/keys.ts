import { createHash } from 'node:crypto';
import { ENGINES, type Engine } from '@cq/core';
import type { AnswerRequest } from './types';

/**
 * Keys that make answers shareable and posts unrepeatable (step 04 sections 4.3 and 4.6).
 *
 * - The **cache key** names one question asked one way in one UTC hour: engine, exact prompt text
 *   (leading and trailing spaces trimmed), location, language, device and hour. Any two projects,
 *   in any workspaces, asking the same thing in the same hour share the answer (SP-16).
 * - The **shared unit** is cache key + run index, so each project still gets its 3 runs.
 * - The **unique key** is the shared unit plus the attempt: a re-sent job finds the task already
 *   there and posts nothing (SP-08); only a deliberate retry (40101) makes attempt 2.
 */

/** The UTC hour a run belongs to, such as "2026-12-04T17". */
export function hourBucket(at: Date): string {
  if (Number.isNaN(at.getTime())) throw new RangeError('hourBucket needs a valid time');
  return at.toISOString().slice(0, 13);
}

/** The prompt exactly as it is sent and keyed: only leading and trailing spaces are removed. */
export function promptForKey(text: string): string {
  return text.trim();
}

/** SHA-256 over the parts, as 64 hex characters; the parts are JSON-encoded so none can run together. */
export function cacheKey(request: AnswerRequest, at: Date): string {
  const parts = [
    request.engine,
    promptForKey(request.prompt_text),
    request.location_code,
    request.language_code,
    request.device,
    hourBucket(at),
  ];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

/**
 * The question a check asks, whatever the engine and the hour: the prompt as keyed, location,
 * language and device. The scheduler places every project asking the same question in the same
 * hour (step 08, F2-07), so their cache keys match and the answers are fetched once (SP-16).
 */
export function slotKey(
  request: Pick<AnswerRequest, 'prompt_text' | 'location_code' | 'language_code' | 'device'>,
): string {
  const parts = [
    'slot',
    promptForKey(request.prompt_text),
    request.location_code,
    request.language_code,
    request.device,
  ];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export function uniqueKey(cache: string, runIndex: number, attempt = 1): string {
  if (!/^[0-9a-f]{64}$/.test(cache)) throw new RangeError('uniqueKey needs a cache key');
  if (!Number.isInteger(runIndex) || runIndex < 1) throw new RangeError('runIndex starts at 1');
  if (!Number.isInteger(attempt) || attempt < 1) throw new RangeError('attempt starts at 1');
  return `${cache}.r${runIndex}.a${attempt}`;
}

/**
 * The tag sent with each task (up to 255 characters): our task id, the engine and the run. One
 * task can serve several projects, so projects are found through `answer_links`, not the tag
 * (section 4.3).
 */
export function tagFor(taskId: string, engine: Engine, runIndex: number): string {
  if (!UUID.test(taskId)) throw new RangeError('tagFor needs our task id (a UUID)');
  return `${taskId}|${engine}|${runIndex}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface ParsedTag {
  readonly taskId: string;
  readonly engine: Engine;
  readonly runIndex: number;
}

/**
 * Reads a tag this pipeline wrote; null for anything else, such as step 02's "A01|chatgpt|1"
 * tags or the test pingbacks it left in staging, which the collector skips.
 */
export function parseTag(tag: string | null | undefined): ParsedTag | null {
  const [taskId, engine, run, ...rest] = (tag ?? '').split('|');
  if (rest.length > 0 || !taskId || !engine || !run) return null;
  if (!UUID.test(taskId) || !(ENGINES as readonly string[]).includes(engine)) return null;
  if (!/^[1-9]\d?$/.test(run)) return null;
  return { taskId, engine: engine as Engine, runIndex: Number(run) };
}
