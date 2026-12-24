import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildManifest,
  formatManifest,
  MANIFEST_PATH,
  parseManifest,
  REPO_ROOT,
  verifyManifest,
} from '../src';

describe('the committed fixtures', () => {
  it('match fixtures/MANIFEST.sha256 byte for byte, with nothing unlisted', () => {
    expect(verifyManifest(REPO_ROOT)).toEqual([]);
  });

  it('guard the 732 files: 360 real answers, 360 sandbox answers, 8 data files, 2 files of the documents’ examples, the script and its README', () => {
    const files = buildManifest(REPO_ROOT).map((entry) => entry.file);
    expect(files).toHaveLength(732);
    expect(files).toEqual(
      expect.arrayContaining([
        'fixtures/spec-examples/f7-alerts.json',
        'fixtures/spec-examples/worked-examples.json',
      ]),
    );
    expect(files.filter((file) => file.startsWith('fixtures/dataforseo-2026-12-04/raw/'))).toHaveLength(360);
    expect(files.filter((file) => file.startsWith('fixtures/dataforseo-sandbox/raw/'))).toHaveLength(360);
    expect(files).toEqual(expect.arrayContaining(['tools/run_test/run_test.py', 'tools/run_test/README.md']));
    expect(files).not.toContain('fixtures/README.md');
  });
});

describe('verifyManifest', () => {
  let root = '';

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function makeRepo(files: Record<string, string>): string {
    root = mkdtempSync(path.join(tmpdir(), 'cq-fixtures-'));
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), content);
    }
    writeFileSync(path.join(root, MANIFEST_PATH), formatManifest(buildManifest(root)));
    return root;
  }

  it('reports a changed, a missing and an unlisted file', () => {
    makeRepo({
      'fixtures/set/raw/a.json': '{"a":1}',
      'fixtures/set/raw/b.json': '{"b":2}',
      'tools/run_test/run_test.py': 'print(1)\n',
    });
    writeFileSync(path.join(root, 'fixtures/set/raw/a.json'), '{"a":2}');
    rmSync(path.join(root, 'tools/run_test/run_test.py'));
    writeFileSync(path.join(root, 'fixtures/set/raw/c.json'), '{}');
    expect(verifyManifest(root)).toEqual([
      { file: 'fixtures/set/raw/a.json', problem: 'changed' },
      { file: 'tools/run_test/run_test.py', problem: 'missing' },
      { file: 'fixtures/set/raw/c.json', problem: 'not in the manifest' },
    ]);
  });

  it('treats a CRLF to LF conversion as a change', () => {
    makeRepo({ 'fixtures/set/summary.csv': 'a,b\r\n1,2\r\n' });
    writeFileSync(path.join(root, 'fixtures/set/summary.csv'), 'a,b\n1,2\n');
    expect(verifyManifest(root)).toEqual([{ file: 'fixtures/set/summary.csv', problem: 'changed' }]);
  });

  it('ignores the fixtures README and Finder files', () => {
    makeRepo({ 'fixtures/README.md': 'v1', 'fixtures/set/a.json': '{}' });
    writeFileSync(path.join(root, 'fixtures/README.md'), 'v2');
    writeFileSync(path.join(root, 'fixtures/set/.DS_Store'), 'x');
    expect(verifyManifest(root)).toEqual([]);
  });
});

describe('manifest format', () => {
  it('writes sorted "<sha256>  <path>" lines that parse back', () => {
    const entries = [{ hash: 'a'.repeat(64), file: 'fixtures/x.json' }];
    expect(formatManifest(entries)).toBe(`${'a'.repeat(64)}  fixtures/x.json\n`);
    expect(parseManifest(formatManifest(entries))).toEqual(entries);
  });

  it('rejects a malformed line', () => {
    expect(() => parseManifest('not-a-hash fixtures/x.json\n')).toThrow(/line 1/);
  });
});
