import { clientReportPdfObjectKey } from '@cq/adapters/storage';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memberReportPdf } from '../../lib/reports/pdf';
import type { ReadableFiles } from '../../lib/storage';
import { fakeDb, filterValue, type FakeDb } from '../workspaces/fake-db';
import { MADE, REPORT } from './rows';

vi.mock('../../lib/supabase/server', () => ({ createClient: vi.fn() }));

/* A monthly report's PDF for the workspace's own people (step 13 section 4.5; F6-11). */

const W = '6f1c2a3b-0000-4000-8000-000000000001';
const PROJECT = '6f1c2a3b-0000-4000-8000-0000000000c1';
const ASHA = '6f1c2a3b-0000-4000-8000-00000000000a';
// A token's shape (43 base64url characters), not a real one.
const TOKEN = 'test-client-report-token'.padEnd(43, '0');

let db: FakeDb;
const getFile = vi.fn();
const store = { getFile } as unknown as ReadableFiles;
const ask = (over: { userId?: string | null; workspace?: string; project?: string; report?: string } = {}) =>
  memberReportPdf(
    { supabase: db.client, userId: over.userId === undefined ? ASHA : over.userId },
    over.workspace ?? W,
    over.project ?? PROJECT,
    over.report ?? REPORT,
    store,
  );

beforeEach(() => {
  vi.clearAllMocks();
  db = fakeDb();
  db.on('members', 'select', {
    data: [{ workspace_id: W, role: 'member', status: 'active' }],
    error: null,
  });
  db.on('workspaces', 'select', {
    data: [
      { id: W, type: 'agency', name: 'Northlight', status: 'active', created_at: '2026-11-01T00:00:00Z' },
    ],
    error: null,
  });
  db.on('client_reports', 'select', { data: { report: MADE.report, pdf_state: 'ready' }, error: null });
  db.on('client_links', 'select', { data: { token: TOKEN }, error: null });
  getFile.mockResolvedValue({ body: Buffer.from('%PDF-1.7 test') });
});

describe('a report’s PDF from the archive', () => {
  it('is a download named for the client and the month, never kept on the way', async () => {
    const response = await ask();
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="AI visibility report.pdf"; filename*=UTF-8\'\'Corvana%20CRM%20-%20November%202026%20report.pdf',
    );
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.text()).toBe('%PDF-1.7 test');
    expect(getFile).toHaveBeenCalledWith(clientReportPdfObjectKey(TOKEN));
    // This workspace's, this project's: the address must name all three.
    const [report] = db.queriesOn('client_reports', 'select');
    expect(filterValue(report!, 'eq', 'workspace_id')).toBe(W);
    expect(filterValue(report!, 'eq', 'project_id')).toBe(PROJECT);
    expect(filterValue(report!, 'eq', 'id')).toBe(REPORT);
  });

  it('is for the workspace’s own people alone', async () => {
    expect((await ask({ userId: null })).status).toBe(401);
    expect((await ask({ workspace: '6f1c2a3b-0000-4000-8000-000000000002' })).status).toBe(404);
    expect((await ask({ project: 'x' })).status).toBe(404);
    expect((await ask({ report: '../../secret' })).status).toBe(404);
    expect(getFile).not.toHaveBeenCalled();
  });

  it('is not there for a draft, a weekly summary or another project’s report', async () => {
    db.on('client_reports', 'select', { data: { report: MADE.report, pdf_state: 'none' }, error: null });
    expect((await ask()).status).toBe(404);
    db.on('client_reports', 'select', { data: { report: MADE.report, pdf_state: 'pending' }, error: null });
    expect((await ask()).status).toBe(404);
    db.on('client_reports', 'select', { data: null, error: null });
    expect((await ask()).status).toBe(404);
    expect(getFile).not.toHaveBeenCalled();
  });

  it('says that it cannot be opened just now, without a reason a stranger could use', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    getFile.mockResolvedValue(null);
    const gone = await ask();
    expect(gone.status).toBe(503);
    expect(await gone.text()).toBe('The PDF can’t be opened right now. Please try again in a few minutes.');
    db.on('client_links', 'select', { data: null, error: { message: 'down' } });
    expect((await ask()).status).toBe(500);
    // Neither the token nor the address of the file.
    expect(JSON.stringify(log.mock.calls)).not.toContain(TOKEN);
    log.mockRestore();
  });
});
