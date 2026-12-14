/**
 * The tasks each step 02 test posts, built from the prompt files with no API call, so tests can
 * check every request body before any money is spent.
 */
import { ENGINES, MARKET_LOCATION_CODES, MARKETS, RUNS_PER_CHECK, type Engine, type Market } from '@cq/core';
import { ENDPOINTS, POST_BATCH, PRICE_UNITS, type Queue } from './engines';
import type { PromptRow } from './report';

/** A prompt with the market it is asked in. */
export interface MarketPrompt {
  readonly id: string;
  readonly prompt: string;
  readonly market: Market;
  /** The prompt file's google_location_code: where the stored 4 Dec run asked the Google engines. */
  readonly googleLocationCode?: number;
}

/** The Google engines. `run_test.py` asked them at the prompt file's code, the LLM scrapers at 2356. */
export const GOOGLE_ENGINES: ReadonlySet<Engine> = new Set<Engine>(['ai_overview', 'ai_mode']);

export interface PlannedTask {
  readonly promptId: string;
  readonly engine: Engine;
  readonly run: number;
  readonly queue: Exclude<Queue, 'live'>;
  /** The task_post body for this task. */
  readonly body: Readonly<Record<string, unknown>>;
}

export interface TaskSettings {
  readonly engines?: readonly Engine[];
  readonly runs?: number;
  readonly languageCode?: string;
  readonly queue?: Exclude<Queue, 'live'>;
  /** For the engines that accept one (the Google engines); never sent to the LLM scrapers. */
  readonly device?: 'desktop' | 'mobile';
  /** The URL DataForSEO calls when a task finishes; `$id` and `$tag` are filled in by DataForSEO. */
  readonly pingbackUrl?: string;
  /**
   * 'country' (the default): every engine at the market's country code, as Phase 1 asks. 'as-stored':
   * as the stored 4 Dec run asked, so a comparison with it changes one setting only. That puts the
   * Google engines at the prompt file's code and the LLM scrapers at the country code.
   */
  readonly location?: 'country' | 'as-stored';
}

/** `<prompt>|<engine>|<run>`, the tag `run_test.py` uses; DataForSEO allows 255 characters. */
export const tagOf = (promptId: string, engine: Engine, run: number) => `${promptId}|${engine}|${run}`;

export function parseTag(tag: string): { promptId: string; engine: string; run: number } | undefined {
  const [promptId, engine, run] = tag.split('|');
  if (!promptId || !engine || !run || !/^\d+$/.test(run)) return undefined;
  return { promptId, engine, run: Number(run) };
}

/** Country level for every engine, matching Phase 1 production (step 02 section 4.1). */
export function locationCode(market: Market): number {
  return MARKET_LOCATION_CODES[market];
}

/** Builds one task per prompt, engine and run, engine by engine. */
export function planTasks(prompts: readonly MarketPrompt[], settings: TaskSettings = {}): PlannedTask[] {
  const {
    engines = ENGINES,
    runs = RUNS_PER_CHECK,
    languageCode = 'en',
    queue = 'standard',
    device,
    pingbackUrl,
    location = 'country',
  } = settings;
  const tasks: PlannedTask[] = [];
  for (const engine of engines) {
    const endpoint = ENDPOINTS[engine];
    for (const prompt of prompts) {
      for (let run = 1; run <= runs; run++) {
        const body: Record<string, unknown> = {
          keyword: prompt.prompt,
          location_code:
            location === 'as-stored' && GOOGLE_ENGINES.has(engine) && prompt.googleLocationCode !== undefined
              ? prompt.googleLocationCode
              : locationCode(prompt.market),
          language_code: languageCode,
          priority: queue === 'priority' ? 2 : 1,
          tag: tagOf(prompt.id, engine, run),
          ...endpoint.extra,
        };
        if (device && endpoint.acceptsDevice) body.device = device;
        if (pingbackUrl) body.pingback_url = pingbackUrl;
        tasks.push({ promptId: prompt.id, engine, run, queue, body });
      }
    }
  }
  return tasks;
}

/** The task_post calls: one engine per call, at most 100 tasks each. */
export function postCalls(tasks: readonly PlannedTask[]): Array<{ engine: Engine; tasks: PlannedTask[] }> {
  const calls: Array<{ engine: Engine; tasks: PlannedTask[] }> = [];
  for (const engine of ENGINES) {
    const forEngine = tasks.filter((task) => task.engine === engine);
    for (let i = 0; i < forEngine.length; i += POST_BATCH) {
      calls.push({ engine, tasks: forEngine.slice(i, i + POST_BATCH) });
    }
  }
  return calls;
}

/** The plan's cost in hundredths of a cent. */
export function costUnits(tasks: readonly PlannedTask[]): number {
  return tasks.reduce((sum, task) => sum + PRICE_UNITS[task.queue][task.engine], 0);
}

/** The market of a US or UK prompt, from its location code (2840 or 2826). */
export function marketOfLocation(code: string | undefined): Market {
  const market = MARKETS.find((m) => String(MARKET_LOCATION_CODES[m]) === (code ?? '').trim());
  if (!market) throw new Error(`location code ${code ?? '(none)'} is not a Phase 1 market's country code`);
  return market;
}

/** Prompts from a prompts.csv-format file, asked in a fixed market or in the market of their location code. */
export function marketPrompts(rows: readonly PromptRow[], market?: Market): MarketPrompt[] {
  return rows.map((row) => {
    const id = row.id ?? '';
    const prompt = row.prompt ?? '';
    if (!id || !prompt) throw new Error(`a prompt row is missing its id or prompt: ${JSON.stringify(row)}`);
    const code = (row.google_location_code ?? '').trim();
    return {
      id,
      prompt,
      market: market ?? marketOfLocation(code),
      ...(/^\d+$/.test(code) ? { googleLocationCode: Number(code) } : {}),
    };
  });
}
