import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ZipFile } from '../src/export/zip';
import { unzip } from './unzip';

const AT = new Date('2026-12-27T14:20:36Z');

let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'cq-zip-'));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

describe('ZipFile', () => {
  it('holds text in parts and files as they are, which any program can take out again', async () => {
    const file = path.join(folder, 'both.zip');
    const pdf = new Uint8Array(200_000).map((_, index) => (index * 7919) % 251);
    const line = 'corvana.com,सीआरएम,₹999\r\n';
    const zip = await ZipFile.create(file, AT);
    await zip.compress('README.txt', ['one ', 'two']);
    await zip.store('reports/Corvana CRM - November 2026 report.pdf', pdf);
    await zip.compress(
      'metrics/सीआरएम.csv',
      (async function* () {
        for (let part = 0; part < 300; part += 1) yield await Promise.resolve(line.repeat(1000));
      })(),
    );
    const bytes = await zip.finish();

    expect((await unzip('-tq', file)).toString()).toContain('No errors detected');
    expect((await unzip('-p', file, 'README.txt')).toString()).toBe('one two');
    expect(new Uint8Array(await unzip('-p', file, 'reports/*'))).toEqual(pdf);
    expect((await unzip('-p', file, 'metrics/*')).toString('utf8')).toBe(line.repeat(300_000));
    // 10 MB of text are a few kilobytes, and the PDF is as large as it was.
    expect(bytes).toBeGreaterThan(200_000);
    expect(bytes).toBeLessThan(300_000);
  });

  it('dates its files, and can be empty', async () => {
    const file = path.join(folder, 'dated.zip');
    const zip = await ZipFile.create(file, AT);
    await zip.compress('nothing.csv', []);
    await zip.finish();
    expect((await unzip('-l', file)).toString()).toMatch(/0\s+(12-27-2026|2026-12-27) 14:20\s+nothing\.csv/);
  });

  it('never writes over a file that is there, and says when its text cannot be read', async () => {
    const file = path.join(folder, 'broken.zip');
    const zip = await ZipFile.create(file, AT);
    await expect(ZipFile.create(file, AT)).rejects.toMatchObject({ code: 'EEXIST' });
    await expect(
      zip.compress(
        'metrics.csv',
        (async function* () {
          yield 'a line';
          await Promise.resolve();
          throw new Error('the database went away');
        })(),
      ),
    ).rejects.toThrow('the database went away');
    await zip.abandon();
  });

  it.each([1_000, 60_000, 2_000_000])(
    'says when the disk fails halfway, with %i characters on their way',
    async (length) => {
      const zip = await ZipFile.create(path.join(folder, `full-${length}.zip`), AT);
      const noise = () => randomBytes(length).toString('base64').slice(0, length);
      await expect(
        zip.compress(
          'metrics.csv',
          (async function* () {
            yield noise();
            // Every write from here on is refused, as on a disk that is full.
            await zip.abandon();
            for (let sent = 0; sent < 6_000_000; sent += length) yield noise();
          })(),
        ),
      ).rejects.toMatchObject({ code: 'EBADF' });
    },
  );
});
