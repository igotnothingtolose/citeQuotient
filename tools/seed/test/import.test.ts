import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RUN_FILE, parseLogTime, readRunFolder } from '../src/import';
import { REAL_DATA_DIR } from '../src/real-data';

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A tasks.json entry, as `run_test.py` and step 02's tools write it: no file when no answer came. */
interface LogEntry {
  task_id: string | null;
  prompt_id: string;
  surface: string;
  run: number;
  status: string;
  file?: string;
  cost?: number;
  posted_at?: string;
  fetched_at?: string;
}

type StoredEntry = LogEntry & { file: string };

const storedLog = () =>
  JSON.parse(readFileSync(path.join(REAL_DATA_DIR, 'tasks.json'), 'utf8')) as StoredEntry[];

/** A run folder holding the given stored answers, with the task log the test gives. */
function runFolder(files: readonly string[], log: readonly LogEntry[]): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cq-import-'));
  folders.push(dir);
  mkdirSync(path.join(dir, 'raw'));
  for (const file of files) copyFileSync(path.join(REAL_DATA_DIR, 'raw', file), path.join(dir, 'raw', file));
  writeFileSync(path.join(dir, 'tasks.json'), JSON.stringify(log));
  return dir;
}

describe('readRunFolder', () => {
  it('reads the 360 stored answers with the request each task was asked with', () => {
    const folder = readRunFolder(REAL_DATA_DIR);
    expect(folder.answers).toHaveLength(360);
    expect(folder.unanswered).toEqual([]);
    const a01 = folder.answers.find((answer) => answer.file === 'A01_ai_overview_r1.json');
    expect(a01).toMatchObject({
      promptId: 'A01',
      engine: 'ai_overview',
      run: 1,
      costMicros: 1200,
      // Some stored Google answers used the Noida city code (fixtures/README.md): kept as asked.
      request: {
        engine: 'ai_overview',
        prompt_text: 'best marketing agency in noida',
        location_code: 1007826,
        language_code: 'en',
        device: 'desktop',
      },
    });
    expect(a01?.postedAt.toISOString().slice(0, 13)).toBe('2026-12-04T17');
    expect(a01!.fetchedAt.getTime()).toBeGreaterThanOrEqual(a01!.postedAt.getTime());
    expect(new Set(folder.answers.map((answer) => answer.providerTaskId)).size).toBe(360);
  });

  it('refuses a raw file the task log does not list, so every raw file is referenced', () => {
    const [entry] = storedLog();
    const dir = runFolder([entry!.file, 'A01_gemini_r2.json'], [entry!]);
    expect(() => readRunFolder(dir)).toThrow('raw/A01_gemini_r2.json is not in tasks.json');
  });

  it('refuses a raw file that holds another task than the log says', () => {
    const [entry] = storedLog();
    const dir = runFolder([entry!.file], [{ ...entry!, task_id: 'another-task' }]);
    expect(() => readRunFolder(dir)).toThrow(
      `holds task ${entry!.task_id}, but tasks.json says another-task`,
    );
  });

  it('refuses a raw file without a posting time in the log', () => {
    const [entry] = storedLog();
    const dir = runFolder([entry!.file], [{ ...entry!, posted_at: '' }]);
    expect(() => readRunFolder(dir)).toThrow(`tasks.json gives no posting time for ${entry!.file}`);
  });

  it('names the runs that returned no raw file, as step 02’s tools log a refused or lost task', () => {
    const [first, second, third] = storedLog();
    const { file: _file, ...refused } = { ...second!, task_id: null, status: 'post_error' };
    // Logged as collected, but its raw file is not in the folder.
    const lost = { ...third!, status: 'done' };
    const dir = runFolder([first!.file], [first!, refused, lost]);
    const folder = readRunFolder(dir);
    expect(folder.answers.map((answer) => answer.file)).toEqual([first!.file]);
    const label = (entry: LogEntry) => `${entry.prompt_id} ${entry.surface} r${entry.run} (${entry.status})`;
    expect(folder.unanswered).toEqual([label(refused), label(lost)].sort());
  });

  it('takes the post’s cost from the log (S04-02), and the list price when the log gives none', () => {
    const [first, second] = storedLog();
    const { cost: _cost, ...withoutCost } = second!;
    const dir = runFolder([first!.file, second!.file], [{ ...first!, cost: 0.0024 }, withoutCost]);
    const [costed, uncosted] = readRunFolder(dir).answers;
    expect(costed?.costMicros).toBe(2400);
    expect(uncosted?.costMicros).toBe(1200);
  });
});

describe('run folder names and times', () => {
  it('reads the stored prompts and the repeat’s US and UK prompts', () => {
    expect(RUN_FILE.exec('A01_chatgpt_r1.json')?.slice(1)).toEqual(['A01', 'chatgpt', '1']);
    expect(RUN_FILE.exec('G10_ai_mode_r3.json')?.slice(1)).toEqual(['G10', 'ai_mode', '3']);
    expect(RUN_FILE.test('A01_perplexity_r1.json')).toBe(false);
    expect(RUN_FILE.test('A01_chatgpt.json')).toBe(false);
  });

  it('reads run_test.py’s timestamps and ISO times', () => {
    expect(parseLogTime('2026-12-04 17:53:52 UTC')?.toISOString()).toBe('2026-12-04T17:53:52.000Z');
    expect(parseLogTime('2026-12-04T17:53:52Z')?.toISOString()).toBe('2026-12-04T17:53:52.000Z');
    expect(parseLogTime('')).toBeNull();
    expect(parseLogTime('yesterday')).toBeNull();
    expect(parseLogTime(undefined)).toBeNull();
  });
});
