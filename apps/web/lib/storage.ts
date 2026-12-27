import path from 'node:path';
import { FolderRawStore, R2RawStore, type FileStore } from '@cq/adapters/storage';

/*
 * The files the workers keep for the app to show: screenshots (step 09), the PDFs of audits, client reports
 * and invoices (steps 10, 13 and 15), and the copies of their data that Owners ask for (step 15).
 */

/** What the web app may do with stored files: read them. */
export type ReadableFiles = Pick<FileStore, 'getFile'>;
/** The same for a file that may be too large to hold: it is passed on as it arrives. */
export type StreamedFiles = Pick<FileStore, 'openFile'>;

const hasR2 = (env: NodeJS.ProcessEnv): boolean =>
  Boolean(env.R2_ACCOUNT_ID && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY && env.R2_BUCKET);

/** True when this server can read the workers' files (see `fileStore`). */
export function canReadFiles(env: NodeJS.ProcessEnv = process.env): boolean {
  return hasR2(env) || env.NODE_ENV === 'development';
}

/**
 * Where the web app reads them: R2 once deployed, with a key that may only read (SP-32), or in local
 * development the folder the worker writes to without R2. Null when neither is set up.
 */
export function fileStore(env: NodeJS.ProcessEnv = process.env): (ReadableFiles & StreamedFiles) | null {
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET } = env;
  if (R2_ACCOUNT_ID && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY && R2_BUCKET) {
    return new R2RawStore({
      accountId: R2_ACCOUNT_ID,
      accessKeyId: R2_ACCESS_KEY_ID,
      secretAccessKey: R2_SECRET_ACCESS_KEY,
      bucket: R2_BUCKET,
      fetch,
    });
  }
  if (env.NODE_ENV === 'development') return new FolderRawStore(path.resolve(process.cwd(), '../../.data'));
  return null;
}
