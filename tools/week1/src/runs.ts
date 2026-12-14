/**
 * A run folder, laid out as `run_test.py` lays out output/: tasks.json, raw/<prompt>_<engine>_r<run>.json
 * and the report CSVs. Run folders live in tools/week1/runs/, which git ignores: raw answers go to
 * the staging R2 bucket, never into the repository.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Engine } from '@cq/core';
import type { SavedTask, TaskRecord } from './report';

export const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
export const RUNS_DIR = path.join(REPO_ROOT, 'tools/week1/runs');

/** `run_test.py`'s timestamps: "2026-12-04 17:53:52 UTC". */
export function pyTimestamp(date: Date): string {
  return `${date.toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}

export const answerFile = (promptId: string, engine: Engine, run: number) =>
  `${promptId}_${engine}_r${run}.json`;

/** Replaces every secret in the text, so a pingback token never lands in a saved file. */
export function redact(text: string, secrets: readonly string[]): string {
  return secrets
    .filter((secret) => secret.length >= 8)
    .reduce((out, secret) => out.replaceAll(secret, 'REDACTED'), text);
}

export class RunFolder {
  readonly dir: string;
  readonly rawDir: string;
  private readonly secrets: readonly string[];

  constructor(dir: string, secrets: readonly string[] = []) {
    this.dir = dir;
    this.rawDir = path.join(dir, 'raw');
    this.secrets = secrets;
  }

  get tasksPath(): string {
    return path.join(this.dir, 'tasks.json');
  }

  hasTasks(): boolean {
    return existsSync(this.tasksPath) && this.loadTasks().length > 0;
  }

  loadTasks(): TaskRecord[] {
    if (!existsSync(this.tasksPath)) return [];
    return JSON.parse(readFileSync(this.tasksPath, 'utf8')) as TaskRecord[];
  }

  saveTasks(tasks: readonly TaskRecord[]): void {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(this.tasksPath, redact(JSON.stringify(tasks, null, 2), this.secrets), 'utf8');
  }

  writeAnswer(file: string, task: unknown): void {
    mkdirSync(this.rawDir, { recursive: true });
    writeFileSync(path.join(this.rawDir, file), redact(JSON.stringify(task, null, 2), this.secrets), 'utf8');
  }

  readAnswer(file: string): SavedTask {
    return JSON.parse(readFileSync(path.join(this.rawDir, file), 'utf8')) as SavedTask;
  }

  /** A file of the run folder, or undefined when it does not exist. */
  readFile(name: string): string | undefined {
    const target = path.join(this.dir, name);
    return existsSync(target) ? readFileSync(target, 'utf8') : undefined;
  }

  writeFile(name: string, content: string): string {
    mkdirSync(this.dir, { recursive: true });
    const target = path.join(this.dir, name);
    writeFileSync(target, content, 'utf8');
    return target;
  }
}
