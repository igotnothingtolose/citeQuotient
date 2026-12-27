import { once } from 'node:events';
import { open, type FileHandle } from 'node:fs/promises';
import { crc32, createDeflateRaw } from 'node:zlib';

/*
 * A ZIP file written to disk part by part, so a copy of a large workspace's data never has to fit in
 * memory (step 15 section 4.7). Plain ZIP without the 64-bit extension: at most 65,535 files and 4 GB.
 */

const LOCAL_HEADER = 0x04034b50;
const DIRECTORY_HEADER = 0x02014b50;
const END_OF_DIRECTORY = 0x06054b50;
/** ZIP 2.0, which compression needs. */
const VERSION = 20;
/** File names are UTF-8. */
const UTF8_NAMES = 0x0800;
const STORED = 0;
const DEFLATED = 8;

const MAX_FILES = 0xffff;
const MAX_BYTES = 0xffffffff;

interface Entry {
  readonly name: Buffer;
  readonly offset: number;
  readonly method: typeof STORED | typeof DEFLATED;
  readonly crc: number;
  readonly packed: number;
  readonly size: number;
}

export class ZipFile {
  private readonly entries: Entry[] = [];
  private end = 0;

  private constructor(
    private readonly file: FileHandle,
    private readonly stamp: number,
  ) {}

  /** Starts a new file at `path`; every file in it carries the time `at`, in UTC. */
  static async create(path: string, at: Date): Promise<ZipFile> {
    return new ZipFile(await open(path, 'wx'), dosTime(at));
  }

  /** Adds a file that is compressed already, such as a PDF, as it is. */
  async store(name: string, body: Uint8Array): Promise<void> {
    const entry = this.entry(name, STORED);
    const done = { ...entry, crc: crc32(body), packed: body.byteLength, size: body.byteLength };
    await this.write(localHeader(done, this.stamp));
    await this.write(body);
    this.entries.push(done);
  }

  /** Adds text that comes in parts, and compresses it. */
  async compress(name: string, parts: Iterable<string> | AsyncIterable<string>): Promise<void> {
    const entry = this.entry(name, DEFLATED);
    // Its checksum and sizes are known at the end, and then written over the zeros.
    await this.write(localHeader({ ...entry, crc: 0, packed: 0, size: 0 }, this.stamp));
    const start = this.end;
    const deflate = createDeflateRaw();
    const written = (async () => {
      for await (const chunk of deflate) await this.write(chunk as Buffer);
    })();
    let crc = 0;
    let size = 0;
    try {
      for await (const part of parts) {
        const bytes = Buffer.from(part, 'utf8');
        crc = crc32(bytes, crc);
        size += bytes.byteLength;
        if (!deflate.write(bytes)) await once(deflate, 'drain');
      }
      deflate.end();
    } catch (error) {
      deflate.destroy();
      await written.catch(() => undefined);
      throw error;
    }
    await written;
    const done = { ...entry, crc, packed: this.end - start, size };
    if (size > MAX_BYTES) throw new RangeError(TOO_LARGE);
    const header = localHeader(done, this.stamp);
    await this.file.write(header, 0, header.byteLength, entry.offset);
    this.entries.push(done);
  }

  /** Writes the list of its files and closes it; its size in bytes. */
  async finish(): Promise<number> {
    const start = this.end;
    for (const entry of this.entries) await this.write(directoryHeader(entry, this.stamp));
    const end = Buffer.alloc(22);
    end.writeUInt32LE(END_OF_DIRECTORY, 0);
    end.writeUInt16LE(this.entries.length, 8);
    end.writeUInt16LE(this.entries.length, 10);
    end.writeUInt32LE(this.end - start, 12);
    end.writeUInt32LE(start, 16);
    await this.write(end);
    await this.file.close();
    return this.end;
  }

  /** Lets go of a file that is not finished. */
  async abandon(): Promise<void> {
    await this.file.close();
  }

  private entry<M extends Entry['method']>(name: string, method: M) {
    if (this.entries.length >= MAX_FILES) throw new RangeError(TOO_LARGE);
    return { name: Buffer.from(name, 'utf8'), offset: this.end, method };
  }

  private async write(bytes: Uint8Array): Promise<void> {
    if (this.end + bytes.byteLength > MAX_BYTES) throw new RangeError(TOO_LARGE);
    let sent = 0;
    while (sent < bytes.byteLength) {
      const { bytesWritten } = await this.file.write(bytes, sent, bytes.byteLength - sent, this.end + sent);
      sent += bytesWritten;
    }
    this.end += bytes.byteLength;
  }
}

const TOO_LARGE = 'a ZIP file holds at most 65,535 files and 4 GB';

/** What the header before a file and its line in the list have in common, from "version needed" on. */
function common({ name, method, crc, packed, size }: Entry, stamp: number): Buffer {
  const fields = Buffer.alloc(26);
  fields.writeUInt16LE(VERSION, 0);
  fields.writeUInt16LE(UTF8_NAMES, 2);
  fields.writeUInt16LE(method, 4);
  fields.writeUInt32LE(stamp, 6);
  fields.writeUInt32LE(crc, 10);
  fields.writeUInt32LE(packed, 14);
  fields.writeUInt32LE(size, 18);
  fields.writeUInt16LE(name.byteLength, 22);
  return fields;
}

function localHeader(entry: Entry, stamp: number): Buffer {
  const signature = Buffer.alloc(4);
  signature.writeUInt32LE(LOCAL_HEADER, 0);
  return Buffer.concat([signature, common(entry, stamp), entry.name]);
}

function directoryHeader(entry: Entry, stamp: number): Buffer {
  const before = Buffer.alloc(6);
  before.writeUInt32LE(DIRECTORY_HEADER, 0);
  before.writeUInt16LE(VERSION, 4);
  const after = Buffer.alloc(14);
  after.writeUInt32LE(entry.offset, 10);
  return Buffer.concat([before, common(entry, stamp), after, entry.name]);
}

/** A time as ZIP files write it: the date in the high half, two-second steps in the low one. */
function dosTime(at: Date): number {
  const date = ((at.getUTCFullYear() - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate();
  const time = (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | (at.getUTCSeconds() >> 1);
  return ((date << 16) | time) >>> 0;
}
