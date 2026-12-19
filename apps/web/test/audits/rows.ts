import type { AuditListItem } from '../../lib/audits/list';
import type { AuditProgressRow, AuditRow } from '../../lib/supabase/database';

/** Audits as the database returns them, for the unit tests; the integration tests read real rows. */

export const WORKSPACE = '6f1c2a3b-0000-4000-8000-000000000001';
export const AUDIT = '7a2b3c4d-0000-4000-8000-000000000002';
export const AUDIT_PROJECT = '7a2b3c4d-0000-4000-8000-000000000003';
export const ME = '5d6e7f80-0000-4000-8000-000000000004';
/** A link token's shape, not a real one. */
export const TOKEN = 'test-audit-report-token'.padEnd(43, '0');

const question = (text: string, intent: AuditRow['questions'][number]['intent'], branded = false) => ({
  text,
  intent,
  branded,
});

/** Fifteen questions, one of them naming the prospect. */
export const QUESTIONS: AuditRow['questions'] = [
  question('best yoga studio in india', 'discovery'),
  question('top rated yoga studios for beginners', 'discovery'),
  question('yoga classes near a lake', 'discovery'),
  question('which yoga studio is good for back pain', 'discovery'),
  question('most recommended yoga studios', 'discovery'),
  question('yoga studio or gym for flexibility', 'comparison'),
  question('sunrise flow studio alternatives', 'comparison'),
  question('prana house or om shanti yoga', 'comparison'),
  question('how to choose a yoga studio', 'problem'),
  question('what yoga helps with stress', 'problem'),
  question('how often should a beginner do yoga', 'problem'),
  question('yoga class price per month', 'price'),
  question('affordable yoga studio', 'price'),
  question('free yoga trial class', 'price'),
  question('is lakeview yoga good', 'brand', true),
];

export function auditRow(overrides: Partial<AuditRow> = {}): AuditRow {
  return {
    id: AUDIT,
    workspace_id: WORKSPACE,
    project_id: AUDIT_PROJECT,
    created_by: ME,
    created_at: '2026-12-18T09:59:00Z',
    domain: 'lakeviewyoga.in',
    brand_name: 'Lakeview Yoga',
    category: 'Yoga studio',
    market: 'IN',
    language: 'en',
    rivals: ['Sunrise Flow Studio'],
    question_count: 20,
    run_at_once: true,
    questions: QUESTIONS,
    state: 'published',
    started_at: '2026-12-18T10:00:00Z',
    closed_at: '2026-12-18T10:06:40Z',
    published_at: '2026-12-18T10:07:42Z',
    failed_at: null,
    failure: null,
    timing: { drafted: 24, site: 31, submitted: 33, closed: 400, scored: 455, published: 462 },
    answers_requested: 240,
    answers_returned: 236,
    report: null,
    branding: null,
    link_token: TOKEN,
    link_expires_at: '2027-03-18T10:07:42Z',
    link_views: 3,
    last_viewed_at: '2026-12-18T11:00:00Z',
    pdf_state: 'ready',
    pdf_bytes: 750_000,
    tracked_project_id: null,
    ...overrides,
  };
}

/** The same audit as the list reads it. */
export const listItem = (overrides: Partial<AuditListItem> = {}): AuditListItem => auditRow(overrides);

const engine = (
  name: AuditProgressRow['engines'][number]['engine'],
  answered: number,
  more: Partial<AuditProgressRow['engines'][number]> = {},
) => ({
  engine: name,
  requested: 60,
  answered,
  failed: 0,
  no_overview: 0,
  live: 0,
  extracted: answered,
  ...more,
});

/** An audit four minutes in. */
export function progressRow(overrides: Partial<AuditProgressRow> = {}): AuditProgressRow {
  return {
    state: 'collecting',
    questions: 20,
    drafted: true,
    started_at: '2026-12-18T10:00:00Z',
    published_at: null,
    failure: null,
    timing: { drafted: 24, site: 31, submitted: 33 },
    pdf_state: 'none',
    now: '2026-12-18T10:04:00Z',
    engines: [
      // By name, as the database orders them; the page keeps its own order.
      engine('ai_mode', 40),
      engine('ai_overview', 60, { no_overview: 7, extracted: 53 }),
      engine('chatgpt', 50),
      engine('gemini', 58),
    ],
    ...overrides,
  };
}
