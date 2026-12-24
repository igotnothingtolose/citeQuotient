import { SAMPLE_BRANDING, SAMPLE_MONTHLY, SAMPLE_WEEKLY } from '@cq/reports/sample';
import type { Delivery, MadeReport, Recipient, ReportLine } from '../../lib/reports/reads';

/** Rows of the Reports page as the database answers them: Corvana's November report and its readers. */

export const REPORT = '6f1c2a3b-0000-4000-8000-0000000000e1';
export const WEEKLY = '6f1c2a3b-0000-4000-8000-0000000000e2';

export const LINE: ReportLine = {
  id: REPORT,
  kind: 'monthly',
  period_from: '2026-11-01',
  period_to: '2026-12-01',
  requested_by: null,
  created_at: '2026-12-01T01:30:00Z',
  send_on: '2026-12-01',
  hold: true,
  state: 'released',
  made_at: '2026-12-01T01:31:00Z',
  failure: null,
  released_at: '2026-12-01T02:10:00Z',
  baseline: false,
  pdf_state: 'ready',
  pdf_bytes: 312_400,
  title: SAMPLE_MONTHLY.title,
  summary: SAMPLE_MONTHLY.summary,
};

export const MADE: MadeReport = {
  ...LINE,
  report: SAMPLE_MONTHLY,
  branding: SAMPLE_BRANDING,
  comments: {},
};

export const HELD_WEEKLY: MadeReport = {
  ...MADE,
  id: WEEKLY,
  kind: 'weekly',
  period_from: '2026-11-23',
  period_to: '2026-11-30',
  created_at: '2026-11-30T01:30:00Z',
  send_on: '2026-11-30',
  state: 'held',
  made_at: '2026-11-30T01:31:00Z',
  released_at: null,
  pdf_state: 'none',
  pdf_bytes: null,
  title: SAMPLE_WEEKLY.title,
  summary: SAMPLE_WEEKLY.summary,
  report: SAMPLE_WEEKLY,
};

export const RECIPIENT: Recipient = {
  id: '6f1c2a3b-0000-4000-8000-0000000000f1',
  email: 'meera@corvana.example',
  name: 'Meera Kulkarni',
  note: 'Head of marketing',
  time_zone: 'Asia/Kolkata',
  paused: null,
  paused_at: null,
  paused_note: null,
};

export const DELIVERY: Delivery = {
  id: '6f1c2a3b-0000-4000-8000-0000000000a1',
  report_id: REPORT,
  email: 'meera@corvana.example',
  name: 'Meera Kulkarni',
  round: 1,
  due_at: '2026-12-01T03:30:00Z',
  state: 'sent',
  sent_at: '2026-12-01T03:30:09Z',
  with_pdf: true,
  failure: null,
  delivered_at: '2026-12-01T03:30:12Z',
  bounced_at: null,
  complained_at: null,
  opens: 3,
  last_opened_at: '2026-12-02T10:00:00Z',
};
