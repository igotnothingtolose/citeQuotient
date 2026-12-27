import { dataExportObjectKey } from '@cq/adapters/storage';
import { dayOf, exportRemovedAt } from '@cq/billing';
import { attachment } from '../pdf';
import { fileSize } from '../reports/archive';
import type { StreamedFiles } from '../storage';
import type { DataExportRow } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import { json, workspaceFor, type Caller } from '../workspaces/api';
import { canManageBilling } from '../workspaces/roles';

/*
 * The copy of its data that a workspace's Owner can ask for (step 15 section 4.7; F8-13, SP-33): how far the
 * worker is with it, and the download.
 */

const COPY = 'workspace_id, id, requested_at, state, finished_at, bytes';

/** What the billing page says of the copy. */
export type DataCopy =
  | { readonly state: 'none' | 'making' | 'failed' }
  | {
      readonly state: 'ready';
      readonly href: string;
      /** "1.4 MB" */
      readonly size: string;
      readonly madeAt: string;
      /** When its file is removed. */
      readonly keptUntil: string;
    };

const downloadOf = (workspaceId: string) => `/api/workspaces/${workspaceId}/export`;

/** Null when nobody asked for one, or its week is over. */
async function readCopy(supabase: AppSupabase, workspaceId: string, now: Date) {
  const { data, error } = await supabase
    .from('data_exports')
    .select(COPY)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (error) return { row: null, error: error.message };
  const over = data?.finished_at && exportRemovedAt(new Date(data.finished_at)) <= now;
  return { row: over ? null : data, error: null };
}

export async function fetchDataCopy(
  supabase: AppSupabase,
  workspaceId: string,
  now: Date,
): Promise<DataCopy> {
  const { row, error } = await readCopy(supabase, workspaceId, now);
  if (error) throw new Error(`Could not read the copy of the workspace's data: ${error}`);
  return standingOf(row);
}

function standingOf(row: DataExportRow | null): DataCopy {
  if (row?.state === 'ready' && row.finished_at)
    return {
      state: 'ready',
      href: downloadOf(row.workspace_id),
      size: fileSize(row.bytes ?? 0),
      madeAt: row.finished_at,
      keptUntil: exportRemovedAt(new Date(row.finished_at)).toISOString(),
    };
  return { state: row === null ? 'none' : row.state === 'requested' ? 'making' : 'failed' };
}

/**
 * The copy itself for the Owner: GET /api/workspaces/:id/export. It passes through as our storage sends it,
 * because with an agency's reports it may be larger than this server should hold.
 */
export async function ownerDataExport(
  caller: Caller,
  workspaceId: string,
  store: StreamedFiles | null,
  now = new Date(),
): Promise<Response> {
  const workspace = await workspaceFor(caller, workspaceId, canManageBilling);
  if (workspace instanceof Response) return workspace;
  const { row, error } = await readCopy(caller.supabase, workspace.id, now);
  if (error) {
    console.error('Reading a copy of a workspace’s data failed:', error);
    return json(500, { error: 'unavailable' });
  }
  if (row?.state !== 'ready' || !row.finished_at) return json(404, { error: 'not_found' });
  let file;
  try {
    file = (await store?.openFile(dataExportObjectKey(workspace.id, row.id))) ?? null;
  } catch (cause) {
    console.error('Could not open a stored copy:', cause instanceof Error ? cause.message : 'error');
    file = null;
  }
  if (!file)
    return new Response('The copy can’t be opened right now. Please try again in a few minutes.', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'private, no-store' },
    });
  const plain = `Data export ${dayOf(new Date(row.finished_at))}.zip`;
  return new Response(file.body, {
    headers: {
      'content-type': 'application/zip',
      ...(row.bytes === null ? {} : { 'content-length': String(row.bytes) }),
      'content-disposition': attachment(`${workspace.name} - ${plain}`, plain),
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      'x-robots-tag': 'noindex, nofollow',
    },
  });
}
