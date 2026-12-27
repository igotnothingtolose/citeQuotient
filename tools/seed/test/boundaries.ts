import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type postgres from 'postgres';

/*
 * The RLS suite's map of the workspace boundary: for every table steps 03 to 15 create, what ties a
 * row to its workspace and how someone from another workspace would try to write to it, with
 * what the database must do. Also the SQL helpers that act as a signed-in person.
 */

export type Sql = postgres.Sql;
export type Tx = postgres.TransactionSql;
export type Row = Record<string, unknown>;

/** filtered: the policy hides the row, so nothing changes; denied: the role holds no such right. */
export type Outcome = 'filtered' | 'denied';

/** A seeded workspace, and the rows an attack on it points at. */
export interface Target {
  readonly name: string;
  readonly workspaceId: string;
  readonly ownerId: string;
  readonly projectId: string;
  /** A rival brand that has a domain. */
  readonly brandId: string;
  /** A current prompt. */
  readonly promptId: string;
  /** The key of one of the workspace's rows in each table. */
  readonly rows: Readonly<Record<TableName, Row>>;
}

export interface TableSpec {
  /** What ties a row to its workspace: its own id, workspace_id, or for consents the person. */
  readonly scope: 'id' | 'workspace_id' | 'user_id';
  readonly key: readonly string[];
  /** A new row pointed at workspace B. */
  readonly insert: (b: Target, attacker: Target) => Row;
  /** A new row in the attacker's own workspace that points at one of B's rows. */
  readonly crossInsert?: (b: Target, attacker: Target) => Row;
  readonly update: { readonly set: Row; readonly outcome: Outcome };
  readonly remove: Outcome;
  /** The columns a signed-in person may read, where the table grants only some (step 04). */
  readonly columns?: readonly string[];
}

const HASH = 'f'.repeat(64);
const TOKEN = 'f'.repeat(43);
const INTRUDER_PROMPT = { text: 'Intruder', intent: 'discovery', language: 'en', country: 'IN' } as const;

/** One paid period, as the worker writes it (step 15). */
const paymentOf = (workspaceId: string, paymentId: string): Row => ({
  workspace_id: workspaceId,
  kind: 'subscribe',
  plan_id: 'starter',
  interval: 'month',
  founding: false,
  description: 'RLS suite',
  period_start: '2000-01-01T00:00:00Z',
  period_end: '2000-02-01T00:00:00Z',
  currency: 'INR',
  tax_treatment: 'igst',
  net_minor: 100,
  cgst_minor: 0,
  sgst_minor: 0,
  igst_minor: 18,
  total_minor: 118,
  provider: 'razorpay',
  provider_payment_id: paymentId,
  method_label: 'UPI',
  paid_at: '2000-01-01T00:00:00Z',
});

/** The invoice of such a payment. Its financial year is one that nobody else counts in. */
const invoiceOf = (workspaceId: string, paymentId: string, sequence: number): Row => ({
  workspace_id: workspaceId,
  payment_id: paymentId,
  financial_year: '2099-00',
  sequence,
  number: `INV/2099-00/${String(sequence).padStart(4, '0')}`,
  issued_on: '2099-12-01',
  seller_name: 'RLS suite',
  seller_address: '1 Example Road',
  seller_state: '09',
  seller_gstin: '09AAAAA0000A1Z5',
  seller_email: 'billing@example.com',
  sac: '998314',
  buyer_name: 'RLS suite',
  buyer_address: '1 Example Lane',
  buyer_country: 'IN',
  buyer_state: '27',
  description: 'RLS suite',
  period_start: '2000-01-01T00:00:00Z',
  period_end: '2000-02-01T00:00:00Z',
  currency: 'INR',
  tax_treatment: 'igst',
  net_minor: 100,
  cgst_minor: 0,
  sgst_minor: 0,
  igst_minor: 18,
  total_minor: 118,
  method_label: 'UPI',
  paid_on: '2099-12-01',
  // Stored, so no worker is given it to print.
  printed_at: '2000-01-01T00:00:00Z',
});

/** The credit note of a part of such an invoice that went back. */
const creditNoteOf = (workspaceId: string, refundId: string, invoiceId: string, sequence: number): Row => ({
  workspace_id: workspaceId,
  refund_id: refundId,
  invoice_id: invoiceId,
  financial_year: '2099-00',
  sequence,
  number: `CN/2099-00/${String(sequence).padStart(4, '0')}`,
  issued_on: '2099-12-01',
  reason: 'RLS suite',
  refunded_on: '2099-12-01',
  net_minor: 100,
  cgst_minor: 0,
  sgst_minor: 0,
  igst_minor: 18,
  total_minor: 118,
  // Stored, as the invoice is.
  printed_at: '2000-01-01T00:00:00Z',
});

export const TABLES = {
  workspaces: {
    scope: 'id',
    key: ['id'],
    insert: (b) => ({ id: b.workspaceId, type: 'agency', name: 'Intruder', billing_country: 'IN' }),
    update: { set: { name: 'Taken' }, outcome: 'denied' },
    remove: 'denied',
  },
  members: {
    scope: 'workspace_id',
    key: ['workspace_id', 'user_id'],
    insert: (b, attacker) => ({ workspace_id: b.workspaceId, user_id: attacker.ownerId, role: 'owner' }),
    update: { set: { role: 'admin' }, outcome: 'filtered' },
    remove: 'filtered',
  },
  invites: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({
      workspace_id: b.workspaceId,
      email: 'intruder@example.com',
      role: 'admin',
      token_hash: HASH,
    }),
    update: { set: { token_hash: HASH }, outcome: 'filtered' },
    remove: 'filtered',
  },
  projects: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({ workspace_id: b.workspaceId, brand_name: 'Intruder', market: 'IN', language: 'en' }),
    update: { set: { brand_name: 'Taken' }, outcome: 'filtered' },
    remove: 'denied',
  },
  project_domains: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({ workspace_id: b.workspaceId, project_id: b.projectId, domain: 'intruder.example' }),
    crossInsert: (b, a) => ({
      workspace_id: a.workspaceId,
      project_id: b.projectId,
      domain: 'intruder.example',
    }),
    update: { set: { domain: 'taken.example' }, outcome: 'filtered' },
    remove: 'filtered',
  },
  brands: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({
      workspace_id: b.workspaceId,
      project_id: b.projectId,
      name: 'Intruder',
      role: 'rival',
    }),
    crossInsert: (b, a) => ({
      workspace_id: a.workspaceId,
      project_id: b.projectId,
      name: 'Intruder',
      role: 'rival',
    }),
    update: { set: { name: 'Taken' }, outcome: 'filtered' },
    remove: 'filtered',
  },
  brand_aliases: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({ workspace_id: b.workspaceId, brand_id: b.brandId, alias: 'Intruder', script: 'latin' }),
    crossInsert: (b, a) => ({
      workspace_id: a.workspaceId,
      brand_id: b.brandId,
      alias: 'Intruder',
      script: 'latin',
    }),
    update: { set: { alias: 'Taken' }, outcome: 'filtered' },
    remove: 'filtered',
  },
  rival_domains: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({ workspace_id: b.workspaceId, brand_id: b.brandId, domain: 'intruder.example' }),
    crossInsert: (b, a) => ({ workspace_id: a.workspaceId, brand_id: b.brandId, domain: 'intruder.example' }),
    update: { set: { domain: 'taken.example' }, outcome: 'filtered' },
    remove: 'filtered',
  },
  facts: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({
      workspace_id: b.workspaceId,
      project_id: b.projectId,
      field: 'other',
      value: 'Intruder',
    }),
    crossInsert: (b, a) => ({
      workspace_id: a.workspaceId,
      project_id: b.projectId,
      field: 'other',
      value: 'Intruder',
    }),
    update: { set: { value: 'Taken' }, outcome: 'filtered' },
    remove: 'filtered',
  },
  prompts: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({ workspace_id: b.workspaceId, project_id: b.projectId, ...INTRUDER_PROMPT }),
    crossInsert: (b, a) => ({ workspace_id: a.workspaceId, project_id: b.projectId, ...INTRUDER_PROMPT }),
    update: { set: { status: 'paused' }, outcome: 'filtered' },
    remove: 'denied',
  },
  audit_log: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({ workspace_id: b.workspaceId, action: 'workspace.created', entity: 'workspace' }),
    update: { set: { action: 'taken' }, outcome: 'denied' },
    remove: 'denied',
  },
  consents: {
    scope: 'user_id',
    key: ['id'],
    insert: (b) => ({ user_id: b.ownerId, document: 'terms', version: 'intruder' }),
    update: { set: { version: 'taken' }, outcome: 'denied' },
    remove: 'denied',
  },
  // Step 04: a workspace's checks, links to shared answers and usage. Only the workers write them.
  checks: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({
      workspace_id: b.workspaceId,
      project_id: b.projectId,
      prompt_version_id: b.promptId,
      scheduled_for: '2030-01-01T00:00:00Z',
      runs_expected: 12,
    }),
    update: { set: { runs_returned: 0 }, outcome: 'denied' },
    remove: 'denied',
  },
  answer_links: {
    scope: 'workspace_id',
    key: ['id'],
    columns: [
      'id',
      'workspace_id',
      'project_id',
      'prompt_version_id',
      'check_id',
      'audit_id',
      'engine',
      'run_index',
      'answer_id',
      'answered_at',
      'created_at',
    ],
    insert: (b) => ({
      workspace_id: b.workspaceId,
      project_id: b.projectId,
      prompt_version_id: b.promptId,
      audit_id: b.workspaceId,
      engine: 'chatgpt',
      run_index: 1,
      cache_key: HASH,
      task_id: b.workspaceId,
    }),
    update: { set: { answer_id: null }, outcome: 'denied' },
    remove: 'denied',
  },
  usage_events: {
    scope: 'workspace_id',
    key: ['id'],
    columns: ['id', 'workspace_id', 'project_id', 'kind', 'quantity', 'occurred_at'],
    insert: (b) => ({ workspace_id: b.workspaceId, kind: 'answer', source: 'intruder' }),
    update: { set: { quantity: 9 }, outcome: 'denied' },
    remove: 'denied',
  },
  // Step 05: a workspace's extractions and recompute requests, which only the workers write, and
  // its projects' domain labels, which members edit.
  extractions: {
    scope: 'workspace_id',
    key: ['id'],
    columns: [
      'id',
      'workspace_id',
      'project_id',
      'answer_id',
      'extractor_version',
      'status',
      'llm_model',
      'llm_timing',
      'brands',
      'review',
      'new_brands',
      'claims',
      'citations',
      'domains',
      'no_sources',
      'cited_not_named',
      'named_not_cited',
      'llm_queued',
      'extracted_at',
      'created_at',
    ],
    insert: (b) => ({
      workspace_id: b.workspaceId,
      project_id: b.projectId,
      answer_id: b.workspaceId,
      extractor_version: 'intruder',
      status: 'complete',
      no_sources: true,
      cited_not_named: false,
      named_not_cited: false,
      llm: {},
      facts_hash: 'intruder',
    }),
    update: { set: { status: 'llm_failed' }, outcome: 'denied' },
    remove: 'denied',
  },
  project_domain_labels: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({
      workspace_id: b.workspaceId,
      project_id: b.projectId,
      domain: 'intruder.example',
      class: 'community',
    }),
    crossInsert: (b, a) => ({
      workspace_id: a.workspaceId,
      project_id: b.projectId,
      domain: 'intruder.example',
      class: 'community',
    }),
    update: { set: { domain: 'taken.example' }, outcome: 'filtered' },
    remove: 'filtered',
  },
  extraction_recomputes: {
    scope: 'workspace_id',
    key: ['id'],
    columns: [
      'id',
      'workspace_id',
      'project_id',
      'needs_llm',
      'reasons',
      'requested_at',
      'started_at',
      'finished_at',
      'extractions_updated',
    ],
    insert: (b) => ({ workspace_id: b.workspaceId, project_id: b.projectId }),
    update: { set: { needs_llm: true }, outcome: 'denied' },
    remove: 'denied',
  },
  metric_values: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({
      workspace_id: b.workspaceId,
      project_id: b.projectId,
      week: '2026-12-14',
      grain: 'week',
      metric: 'mention_rate',
      value: 0.9,
      runs: 3,
      n_valid: 1,
      n_requested: 1,
    }),
    update: { set: { value: 0.99 }, outcome: 'denied' },
    remove: 'denied',
  },
  metric_requests: {
    scope: 'workspace_id',
    key: ['id'],
    columns: [
      'id',
      'workspace_id',
      'project_id',
      'week',
      'reasons',
      'requested_at',
      'started_at',
      'finished_at',
    ],
    insert: (b) => ({ workspace_id: b.workspaceId, project_id: b.projectId, week: '2026-12-14' }),
    update: { set: { started_at: '2026-12-14T00:00:00Z' }, outcome: 'denied' },
    remove: 'denied',
  },
  setup_requests: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({ workspace_id: b.workspaceId, kind: 'domain', input: 'intruder.example' }),
    update: { set: { input: 'taken.example' }, outcome: 'denied' },
    remove: 'denied',
  },
  // Steps 09 and 13: members read their client links, never a hash or the passcode's bookkeeping; the
  // functions and the worker make and revoke them.
  client_links: {
    scope: 'workspace_id',
    key: ['id'],
    columns: [
      'id',
      'workspace_id',
      'project_id',
      'kind',
      'report_id',
      'token',
      'agency_path',
      'created_by',
      'created_at',
      'revoked_at',
      'sections',
      'has_passcode',
      'views',
      'last_viewed_at',
    ],
    insert: (b) => ({
      workspace_id: b.workspaceId,
      project_id: b.projectId,
      kind: 'view',
      sections: ['tiles'],
      agency_path: 'intruder',
      token: TOKEN,
      token_hash: HASH,
    }),
    update: { set: { revoked_at: '2026-12-17T00:00:00Z' }, outcome: 'denied' },
    remove: 'denied',
  },
  // Step 09: members ask for screenshots of their own answers and read them, never their cost; the
  // worker takes them.
  screenshots: {
    scope: 'workspace_id',
    key: ['id'],
    columns: [
      'id',
      'workspace_id',
      'project_id',
      'link_id',
      'state',
      'requested_by',
      'requested_at',
      'started_at',
      'finished_at',
      'image_key',
      'image_type',
      'image_bytes',
      'failure',
    ],
    // One of B's answers. The return type is written out: inferred, it would depend on TABLES itself.
    insert: (b): Row => ({
      workspace_id: b.workspaceId,
      project_id: b.projectId,
      link_id: b.rows.answer_links.id,
    }),
    update: { set: { state: 'failed', failure: 'Taken' }, outcome: 'denied' },
    remove: 'denied',
  },
  // Step 10: members read their audits, never what they cost or the worker's bookkeeping; create_audit
  // and its sisters, and the worker, write them.
  audits: {
    scope: 'workspace_id',
    key: ['id'],
    columns: [
      'id',
      'workspace_id',
      'project_id',
      'created_by',
      'created_at',
      'domain',
      'brand_name',
      'category',
      'market',
      'language',
      'rivals',
      'question_count',
      'run_at_once',
      'questions',
      'state',
      'started_at',
      'closed_at',
      'published_at',
      'failed_at',
      'failure',
      'timing',
      'answers_requested',
      'answers_returned',
      'report',
      'branding',
      'link_token',
      'link_expires_at',
      'link_views',
      'last_viewed_at',
      'pdf_state',
      'pdf_bytes',
      'tracked_project_id',
    ],
    insert: (b) => ({
      workspace_id: b.workspaceId,
      project_id: b.projectId,
      domain: 'intruder.example',
      brand_name: 'Intruder',
      category: 'CRM software',
      market: 'IN',
      language: 'en',
      question_count: 20,
      settings_key: HASH,
    }),
    update: { set: { link_views: 0 }, outcome: 'denied' },
    remove: 'denied',
  },
  // Step 10: an agency's branding, which its Owners and Admins set.
  workspace_branding: {
    scope: 'workspace_id',
    key: ['workspace_id'],
    insert: (b) => ({ workspace_id: b.workspaceId, display_name: 'Intruder' }),
    update: { set: { display_name: 'Taken' }, outcome: 'filtered' },
    remove: 'denied',
  },
  ignored_names: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({
      workspace_id: b.workspaceId,
      project_id: b.projectId,
      name: 'Intruder',
      reason: 'not_a_brand',
    }),
    crossInsert: (b, a) => ({
      workspace_id: a.workspaceId,
      project_id: b.projectId,
      name: 'Intruder',
      reason: 'not_a_brand',
    }),
    update: { set: { reason: 'not_a_brand' }, outcome: 'denied' },
    remove: 'filtered',
  },
  rival_changes: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({
      workspace_id: b.workspaceId,
      project_id: b.projectId,
      name: 'Intruder',
      change: 'added',
    }),
    update: { set: { name: 'Taken' }, outcome: 'denied' },
    remove: 'denied',
  },
  // Step 12: the worker counts sources, reads pages and checks sites; members read them all, and change
  // fixes through the database's functions, except the owner they pick in the list.
  source_snapshots: {
    scope: 'workspace_id',
    key: ['project_id'],
    insert: (b) => ({
      project_id: b.projectId,
      workspace_id: b.workspaceId,
      window_from: '2026-11-06',
      window_to: '2026-12-06',
      answers: 1,
      previous_answers: 1,
      basis: {},
    }),
    update: { set: { answers: 0 }, outcome: 'denied' },
    remove: 'denied',
  },
  cited_sites: {
    scope: 'workspace_id',
    key: ['project_id', 'site'],
    insert: (b) => ({
      project_id: b.projectId,
      workspace_id: b.workspaceId,
      site: 'intruder.example',
      kind: 'website',
      class: 'third_party',
      answers: 1,
      naming: 0,
    }),
    update: { set: { naming: 1 }, outcome: 'denied' },
    remove: 'denied',
  },
  source_pages: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({
      workspace_id: b.workspaceId,
      project_id: b.projectId,
      page_key: 'https://intruder.example/',
      url: 'https://intruder.example/',
      site: 'intruder.example',
      class: 'third_party',
    }),
    update: { set: { snippet: 'Taken' }, outcome: 'denied' },
    remove: 'denied',
  },
  site_checks: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({ workspace_id: b.workspaceId, project_id: b.projectId, pages: 1, findings: {} }),
    update: { set: { pages: 0 }, outcome: 'denied' },
    remove: 'denied',
  },
  fixes: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({
      workspace_id: b.workspaceId,
      project_id: b.projectId,
      type: 'community',
      title: 'Intruder',
    }),
    update: { set: { owner_role: 'Taken' }, outcome: 'filtered' },
    remove: 'denied',
  },
  fix_targets: {
    scope: 'workspace_id',
    key: ['fix_id', 'prompt_id'],
    insert: (b) => ({
      fix_id: randomUUID(),
      prompt_id: b.promptId,
      project_id: b.projectId,
      workspace_id: b.workspaceId,
    }),
    update: { set: { engines: ['chatgpt'] }, outcome: 'denied' },
    remove: 'denied',
  },
  source_requests: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({ workspace_id: b.workspaceId, project_id: b.projectId, kind: 'site_check' }),
    update: { set: { fresh: true }, outcome: 'denied' },
    remove: 'denied',
  },
  // Step 13: members change schedules, recipients and reports through the functions; the worker writes the
  // reports and what became of their emails. Nobody reads a reader's unsubscribe token or the
  // worker's bookkeeping.
  report_schedules: {
    scope: 'workspace_id',
    key: ['project_id', 'kind'],
    insert: (b) => ({
      workspace_id: b.workspaceId,
      project_id: b.projectId,
      kind: 'weekly',
      enabled: true,
      send_on: 'monday',
    }),
    update: { set: { enabled: false }, outcome: 'denied' },
    remove: 'denied',
  },
  report_recipients: {
    scope: 'workspace_id',
    key: ['id'],
    columns: [
      'id',
      'workspace_id',
      'project_id',
      'email',
      'name',
      'note',
      'time_zone',
      'paused',
      'paused_at',
      'paused_note',
      'removed_at',
      'created_by',
      'created_at',
    ],
    insert: (b) => ({
      workspace_id: b.workspaceId,
      project_id: b.projectId,
      email: 'intruder@example.com',
      time_zone: 'UTC',
      unsubscribe_token: TOKEN,
    }),
    update: { set: { email: 'taken@example.com' }, outcome: 'denied' },
    remove: 'denied',
  },
  client_reports: {
    scope: 'workspace_id',
    key: ['id'],
    columns: [
      'id',
      'workspace_id',
      'project_id',
      'kind',
      'period_from',
      'period_to',
      'trigger',
      'requested_by',
      'created_at',
      'send_on',
      'hold',
      'state',
      'made_at',
      'failure',
      'released_at',
      'released_by',
      'report',
      'branding',
      'baseline',
      'comments',
      'pdf_state',
      'pdf_bytes',
    ],
    insert: (b) => ({
      workspace_id: b.workspaceId,
      project_id: b.projectId,
      kind: 'weekly',
      period_from: '2026-11-30',
      period_to: '2026-12-07',
      trigger: 'person',
      hold: false,
    }),
    update: { set: { report: {} }, outcome: 'denied' },
    remove: 'denied',
  },
  report_deliveries: {
    scope: 'workspace_id',
    key: ['id'],
    columns: [
      'id',
      'workspace_id',
      'project_id',
      'report_id',
      'recipient_id',
      'email',
      'name',
      'round',
      'due_at',
      'state',
      'sent_at',
      'with_pdf',
      'failure',
      'delivered_at',
      'bounced_at',
      'complained_at',
      'opens',
      'last_opened_at',
      'created_at',
    ],
    insert: (b): Row => ({
      workspace_id: b.workspaceId,
      project_id: b.projectId,
      report_id: b.rows.client_reports.id,
      email: 'intruder@example.com',
      due_at: '2026-12-17T00:00:00Z',
    }),
    update: { set: { email: 'taken@example.com' }, outcome: 'denied' },
    remove: 'denied',
  },
  // Step 14: how a project is watched changes through the functions; the worker writes the alerts, the
  // checks they are from and what became of each message. Nobody reads the Slack token, encrypted as it
  // is, or the worker's bookkeeping.
  alert_settings: {
    scope: 'workspace_id',
    key: ['project_id'],
    insert: (b) => ({ workspace_id: b.workspaceId, project_id: b.projectId }),
    update: { set: { sov_drop: false }, outcome: 'denied' },
    remove: 'denied',
  },
  alert_recipients: {
    scope: 'workspace_id',
    key: ['project_id', 'user_id'],
    insert: (b, attacker) => ({
      workspace_id: b.workspaceId,
      project_id: b.projectId,
      user_id: attacker.ownerId,
    }),
    update: { set: { created_at: '2026-01-01T00:00:00Z' }, outcome: 'denied' },
    remove: 'denied',
  },
  alerts: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({
      workspace_id: b.workspaceId,
      project_id: b.projectId,
      rule: 'new_rival',
      key: 'new_rival:name:intruder',
      facts: {},
      seen_on: '2026-12-02',
    }),
    update: { set: { facts: {} }, outcome: 'denied' },
    remove: 'denied',
  },
  alert_checks: {
    scope: 'workspace_id',
    key: ['project_id', 'cadence'],
    insert: (b) => ({
      workspace_id: b.workspaceId,
      project_id: b.projectId,
      cadence: 'weekly',
      checked_on: '2026-12-07',
      outcome: {},
    }),
    update: { set: { outcome: {} }, outcome: 'denied' },
    remove: 'denied',
  },
  alert_notices: {
    scope: 'workspace_id',
    key: ['id'],
    columns: [
      'id',
      'workspace_id',
      'alert_id',
      'told_on',
      'told',
      'channel',
      'user_id',
      'slack_channel_id',
      'slack_channel_name',
      'slack_failure',
      'due_at',
      'state',
      'sent_at',
      'failure',
      'created_at',
    ],
    insert: (b, attacker): Row => ({
      workspace_id: b.workspaceId,
      alert_id: b.rows.alerts.id,
      told_on: '2026-12-02',
      told: 'new',
      channel: 'email',
      user_id: attacker.ownerId,
      due_at: '2026-12-02T09:00:00Z',
    }),
    update: { set: { due_at: '2026-12-02T09:00:00Z' }, outcome: 'denied' },
    remove: 'denied',
  },
  slack_connections: {
    scope: 'workspace_id',
    key: ['workspace_id'],
    columns: [
      'workspace_id',
      'team_id',
      'team_name',
      'connected_by',
      'connected_at',
      'lost_at',
      'lost_reason',
    ],
    insert: (b) => ({
      workspace_id: b.workspaceId,
      team_id: 'T0INTRUDER',
      team_name: 'Intruder',
      bot_user_id: 'U0BOT',
      token_box: HASH,
    }),
    update: { set: { team_name: 'Taken' }, outcome: 'denied' },
    remove: 'denied',
  },
  subscriptions: {
    scope: 'workspace_id',
    key: ['workspace_id'],
    // Without the payment provider's ids (step 15).
    columns: [
      'workspace_id',
      'plan_id',
      'status',
      'currency',
      'interval',
      'price_minor',
      'founding',
      'founding_until',
      'started_at',
      'period_start',
      'period_end',
      'paid_until',
      'collection',
      'method_label',
      'cancel_at_period_end',
      'cancel_reason',
      'next_plan_id',
      'next_interval',
      'next_founding',
      'next_price_minor',
      'past_due_since',
      'paused_at',
      'closes_at',
      'updated_at',
    ],
    insert: (b) => ({
      workspace_id: b.workspaceId,
      plan_id: 'growth',
      status: 'active',
      currency: 'INR',
      started_at: '2026-12-01T00:00:00Z',
    }),
    update: { set: { plan_id: 'growth' }, outcome: 'denied' },
    remove: 'denied',
  },
  billing_details: {
    scope: 'workspace_id',
    key: ['workspace_id'],
    columns: ['workspace_id', 'legal_name', 'address', 'state', 'gstin', 'gstin_status', 'updated_at'],
    insert: (b) => ({ workspace_id: b.workspaceId, legal_name: 'Intruder', address: 'x' }),
    update: { set: { legal_name: 'Taken' }, outcome: 'denied' },
    remove: 'denied',
  },
  checkouts: {
    scope: 'workspace_id',
    key: ['id'],
    // Without the payment provider's ids and what the worker notes for itself.
    columns: [
      'id',
      'workspace_id',
      'kind',
      'plan_id',
      'interval',
      'founding',
      'currency',
      'requested_at',
      'state',
      'problem',
      'price_minor',
      'collection',
      'net_minor',
      'tax_minor',
      'total_minor',
      'renews_minor',
      'period_start',
      'period_end',
      'description',
      'url',
      'expires_at',
      'opened_at',
      'settled_at',
    ],
    insert: (b) => ({
      workspace_id: b.workspaceId,
      kind: 'subscribe',
      plan_id: 'starter',
      interval: 'month',
      founding: false,
      currency: 'INR',
    }),
    update: { set: { url: 'https://example.com/' }, outcome: 'denied' },
    remove: 'denied',
  },
  payments: {
    scope: 'workspace_id',
    key: ['id'],
    // Without the provider's id of it and what the provider kept.
    columns: [
      'id',
      'workspace_id',
      'applied',
      'kind',
      'plan_id',
      'interval',
      'founding',
      'description',
      'period_start',
      'period_end',
      'currency',
      'tax_treatment',
      'net_minor',
      'cgst_minor',
      'sgst_minor',
      'igst_minor',
      'total_minor',
      'method_label',
      'refunded_minor',
      'paid_at',
    ],
    insert: (b) => paymentOf(b.workspaceId, 'pay_intruder'),
    update: { set: { refunded_minor: 1 }, outcome: 'denied' },
    remove: 'denied',
  },
  invoices: {
    scope: 'workspace_id',
    key: ['id'],
    // Without the token its page is printed under.
    columns: [
      'id',
      'workspace_id',
      'payment_id',
      'number',
      'issued_on',
      'seller_name',
      'seller_address',
      'seller_state',
      'seller_gstin',
      'seller_email',
      'sac',
      'buyer_name',
      'buyer_address',
      'buyer_country',
      'buyer_state',
      'buyer_gstin',
      'lut_arn',
      'description',
      'period_start',
      'period_end',
      'currency',
      'tax_treatment',
      'net_minor',
      'cgst_minor',
      'sgst_minor',
      'igst_minor',
      'total_minor',
      'method_label',
      'paid_on',
      'printed_at',
    ],
    insert: (b) => invoiceOf(b.workspaceId, randomUUID(), 9999),
    update: { set: { total_minor: 1 }, outcome: 'denied' },
    remove: 'denied',
  },
  credit_notes: {
    scope: 'workspace_id',
    key: ['id'],
    // Without the refund it is for and the token its page is printed under.
    columns: [
      'id',
      'workspace_id',
      'invoice_id',
      'number',
      'issued_on',
      'reason',
      'refunded_on',
      'net_minor',
      'cgst_minor',
      'sgst_minor',
      'igst_minor',
      'total_minor',
      'printed_at',
    ],
    insert: (b) => creditNoteOf(b.workspaceId, randomUUID(), randomUUID(), 9999),
    update: { set: { total_minor: 1 }, outcome: 'denied' },
    remove: 'denied',
  },
  data_exports: {
    scope: 'workspace_id',
    key: ['workspace_id'],
    // Without who asked for it and how the worker gets on.
    columns: ['workspace_id', 'id', 'requested_at', 'state', 'finished_at', 'bytes'],
    insert: (b) => ({ workspace_id: b.workspaceId }),
    update: { set: { state: 'failed' }, outcome: 'denied' },
    remove: 'denied',
  },
} satisfies Record<string, TableSpec>;

export type TableName = keyof typeof TABLES;
export const TABLE_NAMES = Object.keys(TABLES) as TableName[];
export const spec = (table: TableName): TableSpec => TABLES[table];

/** What a signed-in person selects from a table: every column, or the ones it grants. */
export const readableColumns = (table: TableName): string => spec(table).columns?.join(',') ?? '*';

/**
 * Step 04's tables that belong to no workspace. Answers are shared and read only through the
 * reader's own links; the workers' tables are refused to every signed-in person; the operations
 * tables show rows only to the founders listed in `platform_admins`.
 */
export const SHARED_TABLES = ['answers'] as const;
export const WORKER_TABLES = [
  'tasks',
  'pages',
  'page_fetches',
  'robots_cache',
  'domain_classes',
  'llm_batches',
  'schedule_slots',
  'billing_notices',
  'founding_places',
  'monthly_books',
  'provider_prices',
  'refunds',
  'webhook_events',
] as const;
/** Step 15: our own company, which every invoice names: signed-in people read it and only founders write it. */
export const COMPANY_TABLES = ['seller_details', 'seller_luts'] as const;
/**
 * Step 07's plans: anyone reads the public ones (for /pricing), signed-in people every one; no one writes.
 * Step 15's annual and founding prices of the public plans with them.
 */
export const PUBLIC_TABLES = ['plans', 'plan_prices'] as const;
export const FOUNDER_TABLES = [
  'platform_admins',
  'ops_flags',
  'ops_alerts',
  'ops_snapshots',
  'dead_letters',
  'noise_params',
  'global_ignored_names',
] as const;

/** The value of the table's scope column that marks a row as the target's. */
export const scopeValue = (table: TableName, target: Target): string =>
  spec(table).scope === 'user_id' ? target.ownerId : target.workspaceId;

// Acting as a signed-in person in SQL -------------------------------------------------------------

class Rollback extends Error {}

/**
 * Runs `work` the way the Data API runs a request: as the `authenticated` role with the token's
 * claims in request.jwt.claims. Always in a transaction that is rolled back.
 */
export async function asClaims<T>(sql: Sql, claims: Row, work: (tx: Tx) => Promise<T>): Promise<T> {
  let result: T | undefined;
  await sql
    .begin(async (tx) => {
      await tx`select set_config('request.jwt.claims', ${JSON.stringify(claims)}, true)`;
      await tx`set local role authenticated`;
      result = await work(tx);
      throw new Rollback();
    })
    .catch((failure: unknown) => {
      if (!(failure instanceof Rollback)) throw failure;
    });
  return result as T;
}

export type Attempt = { readonly rows: number } | { readonly code: string };

/** One statement inside a savepoint: how many rows it touched, or the error code it raised. */
export async function attempt(
  tx: Tx,
  statement: (sp: Tx) => Promise<postgres.RowList<Row[]>>,
): Promise<Attempt> {
  try {
    const result = await tx.savepoint((sp) => statement(sp));
    return { rows: result.count };
  } catch (failure) {
    return { code: String((failure as { code?: unknown }).code) };
  }
}

export const expectedAttempt = (outcome: Outcome): Attempt =>
  outcome === 'filtered' ? { rows: 0 } : { code: '42501' };

const table$ = (tx: Tx, table: TableName) => tx(`public.${table}`);

const whereKey = (tx: Tx, table: TableName, row: Row) => {
  const [first, second] = spec(table).key as [string, string?];
  return second === undefined
    ? tx`${tx(first)} = ${row[first] as string}`
    : tx`${tx(first)} = ${row[first] as string} and ${tx(second)} = ${row[second] as string}`;
};

/** Everything a person from `attacker` tries on one table of `b`, directly in SQL. */
export async function attackInSql(tx: Tx, table: TableName, b: Target, attacker: Target) {
  const { insert, crossInsert, update, scope } = spec(table);
  const visible =
    await tx`select ${tx.unsafe(readableColumns(table))} from ${table$(tx, table)} where ${tx(scope)} = ${scopeValue(table, b)}`;
  return {
    rows: visible.length,
    insert: await attempt(tx, (sp) => sp`insert into ${table$(sp, table)} ${sp(insert(b, attacker))}`),
    cross: crossInsert
      ? await attempt(tx, (sp) => sp`insert into ${table$(sp, table)} ${sp(crossInsert(b, attacker))}`)
      : undefined,
    update: await attempt(
      tx,
      (sp) =>
        sp`update ${table$(sp, table)} set ${sp(update.set)} where ${whereKey(sp, table, b.rows[table])}`,
    ),
    remove: await attempt(
      tx,
      (sp) => sp`delete from ${table$(sp, table)} where ${whereKey(sp, table, b.rows[table])}`,
    ),
  };
}

/** What `attackInSql` must find: nothing visible, every write refused. */
export function refusedInSql(table: TableName) {
  return {
    rows: 0,
    insert: { code: '42501' },
    cross: spec(table).crossInsert ? { code: '23503' } : undefined,
    update: expectedAttempt(spec(table).update.outcome),
    remove: expectedAttempt(spec(table).remove),
  };
}

// The seeded workspaces ---------------------------------------------------------------------------

export async function loadTarget(sql: Sql, name: string, ownerEmail: string): Promise<Target> {
  const [workspace] = await sql<{ id: string; owner_id: string }[]>`
    select w.id, m.user_id as owner_id
    from public.workspaces w
    join public.members m on m.workspace_id = w.id and m.role = 'owner'
    join auth.users u on u.id = m.user_id
    where w.name = ${name} and lower(u.email) = ${ownerEmail}`;
  if (!workspace) throw new Error(`No "${name}" workspace owned by ${ownerEmail}: run \`pnpm seed\` first.`);
  const target = { name, workspaceId: workspace.id, ownerId: workspace.owner_id };
  const [project] = await sql<{ id: string }[]>`
    select id from public.projects
    where workspace_id = ${target.workspaceId} and kind = 'tracking' order by created_at, id limit 1`;
  const [rival] = await sql<{ brand_id: string }[]>`
    select brand_id from public.rival_domains where workspace_id = ${target.workspaceId} limit 1`;
  const [prompt] = await sql<{ id: string }[]>`
    select id from public.prompts
    where workspace_id = ${target.workspaceId} and superseded_at is null order by created_at, id limit 1`;
  if (!project || !rival || !prompt) throw new Error(`"${name}" is missing seeded data: run \`pnpm seed\`.`);
  const rows = {} as Record<TableName, Row>;
  for (const table of TABLE_NAMES) {
    const value = spec(table).scope === 'user_id' ? target.ownerId : target.workspaceId;
    const [row] = await sql<Row[]>`
      select ${sql(spec(table).key as string[])} from ${sql(`public.${table}`)}
      where ${sql(spec(table).scope)} = ${value} limit 1`;
    if (!row)
      throw new Error(`"${name}" has no ${table} row, so the suite would prove nothing: run \`pnpm seed\`.`);
    rows[table] = row;
  }
  return { ...target, projectId: project.id, brandId: rival.brand_id, promptId: prompt.id, rows };
}

/** A digest of every row the target workspace (or its Owner, for consents) has in each table. */
export async function fingerprints(sql: Sql, target: Target): Promise<Record<TableName, string>> {
  const result = {} as Record<TableName, string>;
  for (const table of TABLE_NAMES) {
    const [row] = await sql<{ rows: number; digest: string }[]>`
      select count(*)::int as rows, md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as digest
      from ${sql(`public.${table}`)} t
      where t.${sql(spec(table).scope)} = ${scopeValue(table, target)}`;
    result[table] = `${row!.rows} rows, ${row!.digest}`;
  }
  return result;
}

// Step 04's rows for the suite ------------------------------------------------------------------

/** What the suite reaches of a released report, and what it may not. */
export interface SuiteReport {
  readonly id: string;
  readonly token: string;
  readonly recipientId: string;
  readonly unsubscribeToken: string;
  /** The project's live view, which asks for `RLS_PASSCODE`. */
  readonly viewId: string;
  readonly viewToken: string;
}

export const RLS_PASSCODE = 'rls suite';

export interface PipelineRows {
  /** The last recompute request before the suite's rows, so the ones they file can be removed. */
  readonly recomputeFloor: number;
  /** The same for metric requests, which the suite's extractions file for their closed checks. */
  readonly metricRequestFloor: number;
  readonly projectIds: string[];
  readonly taskIds: string[];
  readonly checkIds: string[];
  readonly answerIds: string[];
  readonly paymentIds: string[];
  readonly userIds: string[];
  readonly other: Array<{ readonly table: string; readonly id: string }>;
  /** Each workspace's released report (step 13), by workspace id: it cites the suite's own answer. */
  readonly reports: Record<string, SuiteReport>;
  /** Each workspace's published audit (step 10), by workspace id, with its link's token. */
  readonly audits: Record<string, { readonly id: string; readonly token: string }>;
}

/**
 * Commits one collected run for each workspace (a task, its answer, a closed check, the link and a
 * usage event, then the answer's extraction, which files a metric request, a domain label, which
 * files a recompute request, a stored metric value, a guided-setup check, a client report that went out,
 * a published audit, a branding, an ignored name, a rival change, an alert that went to nobody, a payment
 * with the page and the billing details behind it, and a copy of its data that could not be made) and one row
 * in every workers' and founders' table, so each table the suite covers holds something to protect;
 * `removePipelineRows` deletes them again. The task is marked failed so no worker ever posts it. The
 * founder is a throwaway account that is neither Priya nor Tom.
 */
export async function addPipelineRows(sql: Sql, workspaceIds: readonly string[]): Promise<PipelineRows> {
  const [floor] = await sql<{ id: number }[]>`
    select coalesce(max(id), 0)::int as id from public.extraction_recomputes`;
  const [metricFloor] = await sql<{ id: number }[]>`
    select coalesce(max(id), 0)::int as id from public.metric_requests`;
  const rows: PipelineRows = {
    recomputeFloor: floor!.id,
    metricRequestFloor: metricFloor!.id,
    projectIds: [],
    taskIds: [],
    checkIds: [],
    answerIds: [],
    paymentIds: [],
    userIds: [],
    other: [],
    reports: {},
    audits: {},
  };
  await sql.begin(async (tx) => {
    for (const workspaceId of workspaceIds) {
      const [prompt] = await tx<{ project_id: string; id: string; text: string }[]>`
        select project_id, id, text from public.prompts
        where workspace_id = ${workspaceId} and superseded_at is null order by created_at, id limit 1`;
      if (!prompt) throw new Error('A seeded workspace has no prompt: run `pnpm seed`.');
      const cacheKey = createHash('sha256').update(`rls-suite:${workspaceId}`).digest('hex');
      const [task] = await tx<{ id: string }[]>`
        insert into public.tasks (unique_key, engine, queue, run_index, cache_key, prompt_text, location_code,
                                  language_code, device, state, status_message)
        values (${`${cacheKey}.r1.a1.${randomUUID()}`}, 'chatgpt', 'standard', 1, ${cacheKey}, ${prompt.text}, 2356,
                'en', 'desktop', 'failed', 'RLS suite row, never posted')
        returning id`;
      const [answer] = await tx<{ id: string }[]>`
        insert into public.answers (task_id, provider, engine, location_code, language_code, device, prompt_text,
                                    cache_key, run_index, status, raw_object_key, raw_bytes)
        values (${task!.id}, 'dataforseo', 'chatgpt', 2356, 'en', 'desktop', ${prompt.text}, ${cacheKey}, 1,
                'error', 'raw/rls-suite/none.json', 1)
        returning id`;
      const [check] = await tx<{ id: string }[]>`
        insert into public.checks (workspace_id, project_id, prompt_version_id, scheduled_for, runs_expected,
                                   runs_returned, status, closed_at)
        values (${workspaceId}, ${prompt.project_id}, ${prompt.id}, '2000-01-01T00:00:00Z', 1, 1, 'complete', now())
        returning id`;
      const [link] = await tx<{ id: string }[]>`
        insert into public.answer_links (workspace_id, project_id, prompt_version_id, check_id, engine, run_index,
                                         cache_key, task_id, answer_id, answered_at)
        values (${workspaceId}, ${prompt.project_id}, ${prompt.id}, ${check!.id}, 'chatgpt', 1, ${cacheKey},
                ${task!.id}, ${answer!.id}, now())
        returning id`;
      await tx`insert into public.usage_events (workspace_id, project_id, kind, answer_id, source)
               values (${workspaceId}, ${prompt.project_id}, 'answer', ${answer!.id}, ${`answer_link:${link!.id}`})`;
      // One cited website, so the project's cited domains (step 09) have something to protect.
      const citations = [
        {
          position: 1,
          kind: 'website',
          title: null,
          url: 'https://rls-suite.example/',
          source_url: null,
          host: 'rls-suite.example',
          site: 'rls-suite.example',
          class: 'community',
          brand_id: null,
          subtype: null,
          by: 'default',
          review_brand_ids: null,
        },
      ];
      await tx`
        insert into public.extractions (workspace_id, project_id, answer_id, extractor_version, status, citations,
                                        no_sources, cited_not_named, named_not_cited, llm, facts_hash)
        values (${workspaceId}, ${prompt.project_id}, ${answer!.id}, 'rls-suite', 'complete', ${tx.json(citations)},
                false, false, false, '{}', 'rls-suite')`;
      await tx`
        insert into public.project_domain_labels (workspace_id, project_id, domain, class)
        values (${workspaceId}, ${prompt.project_id}, ${`rls-suite-${randomUUID().slice(0, 8)}.example`}, 'community')`;
      // The extraction of a closed check's answer has filed a metric request; the stored value is the job's.
      await tx`
        insert into public.metric_values (workspace_id, project_id, week, grain, check_id, checked_on,
                                          prompt_version_id, engine, metric, value, runs, n_valid, n_requested)
        values (${workspaceId}, ${prompt.project_id}, '1999-12-27', 'prompt', ${check!.id}, '2000-01-01', ${prompt.id},
                'chatgpt', 'coverage', 0, 0, 0, 1)`;
      // A guided-setup check the Owner filed, with the worker's answer (step 07).
      const [setup] = await tx<{ id: string }[]>`
        insert into public.setup_requests (workspace_id, kind, input, state, result, requested_by, finished_at)
        select ${workspaceId}::uuid, 'domain', 'rls-suite.example', 'done', '{}'::jsonb, m.user_id, now()
        from public.members m where m.workspace_id = ${workspaceId} and m.role = 'owner'
        returning id`;
      rows.other.push({ table: 'setup_requests', id: setup!.id });
      // Step 13, as members and the worker leave it: a schedule, a recipient, a report that went out to
      // them and cites the answer above, and the live view. Removing the report removes its link and email.
      const [schedule] = await tx<{ id: string }[]>`
        insert into public.report_schedules (project_id, workspace_id, kind, enabled, send_on)
        values (${prompt.project_id}, ${workspaceId}, 'monthly', false, 'first_of_month')
        on conflict (project_id, kind) do nothing
        returning project_id as id`;
      if (schedule) rows.other.push({ table: 'report_schedules:project_id', id: schedule.id });
      const unsubscribeToken = randomBytes(32).toString('base64url');
      const [recipient] = await tx<{ id: string }[]>`
        insert into public.report_recipients (workspace_id, project_id, email, time_zone, unsubscribe_token)
        values (${workspaceId}, ${prompt.project_id}, ${`rls-suite.${randomUUID().slice(0, 8)}@example.com`}, 'UTC',
                ${unsubscribeToken})
        returning id`;
      const [report] = await tx<{ id: string }[]>`
        insert into public.client_reports (workspace_id, project_id, kind, period_from, period_to, trigger, hold,
                                           state, made_at, released_at, report, branding)
        values (${workspaceId}, ${prompt.project_id}, 'weekly', '2000-01-03', '2000-01-10', 'person', true, 'released',
                now(), now(), ${tx.json({ version: 1, headline: 'RLS suite', evidence: [link!.id] })},
                ${tx.json({ owner: 'agency', name: 'RLS suite' })})
        returning id`;
      await tx`
        insert into public.report_deliveries (workspace_id, project_id, report_id, recipient_id, email, due_at, state)
        values (${workspaceId}, ${prompt.project_id}, ${report!.id}, ${recipient!.id}, 'rls-suite@example.com', now(),
                'cancelled')`;
      const [reportLink] = await tx<{ token: string }[]>`
        select token from private.add_client_link(${workspaceId}, ${prompt.project_id}, 'report', 'rls-suite',
                                                  ${report!.id})`;
      const [view] = await tx<{ id: string; token: string }[]>`
        select id, token from private.add_client_link(${workspaceId}, ${prompt.project_id}, 'view', 'rls-suite', null,
                                                      '{tiles}',
                                                      extensions.crypt(${RLS_PASSCODE}, extensions.gen_salt('bf', 4)))`;
      rows.other.push(
        { table: 'client_reports', id: report!.id },
        { table: 'report_recipients', id: recipient!.id },
        { table: 'client_links', id: view!.id },
      );
      rows.reports[workspaceId] = {
        id: report!.id,
        token: reportLink!.token,
        recipientId: recipient!.id,
        unsubscribeToken,
        viewId: view!.id,
        viewToken: view!.token,
      };
      // A screenshot of the run's results page, as the worker leaves one (step 09); removing the
      // link removes it too.
      const [screenshot] = await tx<{ id: string }[]>`
        insert into public.screenshots (workspace_id, project_id, link_id, state, image_key, image_type, image_bytes)
        values (${workspaceId}, ${prompt.project_id}, ${link!.id}, 'done',
                ${`screenshots/${workspaceId}/${randomUUID()}.png`}, 'image/png', 1)
        returning id`;
      rows.other.push({ table: 'screenshots', id: screenshot!.id });
      // A published audit with its link (step 10), in a hidden project of its own; removing the project
      // removes the audit.
      const [hidden] = await tx<{ id: string }[]>`
        insert into public.projects (workspace_id, brand_name, market, language, status, kind)
        values (${workspaceId}, 'RLS suite', 'IN', 'en', 'archived', 'audit') returning id`;
      const auditToken = randomBytes(32).toString('base64url');
      const [audit] = await tx<{ id: string }[]>`
        insert into public.audits (workspace_id, project_id, domain, brand_name, category, market, language,
                                   question_count, settings_key, state, started_at, published_at, report, branding,
                                   link_token, link_hash, link_expires_at, cost_micros)
        values (${workspaceId}, ${hidden!.id}, 'rls-suite.example', 'RLS suite', 'CRM software', 'IN', 'en', 20,
                ${createHash('sha256').update(`rls-suite:${workspaceId}`).digest('hex')}, 'published', now(), now(),
                ${tx.json({ version: 1, headline: 'RLS suite' })}, ${tx.json({ owner: 'agency', name: 'RLS suite' })},
                ${auditToken}, ${createHash('sha256').update(auditToken).digest('hex')}, now() + interval '90 days',
                760000)
        returning id`;
      rows.other.push({ table: 'projects', id: hidden!.id });
      rows.audits[workspaceId] = { id: audit!.id, token: auditToken };
      // The workspace's branding, unless the seed gave it one.
      const [branding] = await tx<{ id: string }[]>`
        insert into public.workspace_branding (workspace_id, display_name) values (${workspaceId}, 'RLS suite')
        on conflict (workspace_id) do nothing
        returning workspace_id as id`;
      if (branding) rows.other.push({ table: 'workspace_branding:workspace_id', id: branding.id });
      // A name the project ignores, and the day its rivals changed (step 11).
      await tx`
        insert into public.ignored_names (workspace_id, project_id, name, reason)
        values (${workspaceId}, ${prompt.project_id}, ${`RLS suite ${randomUUID().slice(0, 8)}`}, 'not_a_brand')`;
      const [change] = await tx<{ id: string }[]>`
        insert into public.rival_changes (workspace_id, project_id, name, change)
        values (${workspaceId}, ${prompt.project_id}, 'RLS suite', 'added') returning id::text`;
      rows.other.push({ table: 'rival_changes', id: change!.id });
      // Step 12: the project's source counts, a cited site and page, a check of the client's site and a
      // fix with its question and the request for its brief; removing the fix removes those two.
      const [counts] = await tx<{ id: string }[]>`
        insert into public.source_snapshots (project_id, workspace_id, window_from, window_to, answers,
                                             previous_answers, basis)
        values (${prompt.project_id}, ${workspaceId}, '2000-01-01', '2000-01-31', 1, 0, '{}')
        on conflict (project_id) do nothing
        returning project_id as id`;
      if (counts) rows.other.push({ table: 'source_snapshots:project_id', id: counts.id });
      const citedSite = `rls-suite-${randomUUID().slice(0, 8)}.example`;
      await tx`
        insert into public.cited_sites (project_id, workspace_id, site, kind, class, answers, naming)
        values (${prompt.project_id}, ${workspaceId}, ${citedSite}, 'website', 'third_party', 1, 0)`;
      const [citedPage] = await tx<{ id: string }[]>`
        insert into public.source_pages (workspace_id, project_id, page_key, url, site, class, answers)
        values (${workspaceId}, ${prompt.project_id}, ${`https://${citedSite}/`}, ${`https://${citedSite}/`},
                ${citedSite}, 'third_party', 1)
        returning id`;
      const [siteCheck] = await tx<{ id: string }[]>`
        insert into public.site_checks (workspace_id, project_id, pages, findings)
        values (${workspaceId}, ${prompt.project_id}, 0, '{}') returning id`;
      const [fix] = await tx<{ id: string }[]>`
        insert into public.fixes (workspace_id, project_id, type, title)
        values (${workspaceId}, ${prompt.project_id}, 'community', 'RLS suite') returning id`;
      await tx`
        insert into public.fix_targets (fix_id, prompt_id, project_id, workspace_id)
        values (${fix!.id}, ${prompt.id}, ${prompt.project_id}, ${workspaceId})`;
      await tx`
        insert into public.source_requests (workspace_id, project_id, kind, fix_id, state, finished_at)
        values (${workspaceId}, ${prompt.project_id}, 'brief', ${fix!.id}, 'done', now())`;
      rows.other.push(
        { table: 'cited_sites:site', id: citedSite },
        { table: 'source_pages', id: citedPage!.id },
        { table: 'site_checks', id: siteCheck!.id },
        { table: 'fixes', id: fix!.id },
      );
      // Step 14: an alert that was closed before its email went, the check it is from, and the workspace's
      // Slack unless it has one. Removing the alert removes its email; every project has its settings.
      const [found] = await tx<{ id: string }[]>`
        insert into public.alerts (workspace_id, project_id, rule, key, facts, seen_on, closed_at, closing)
        values (${workspaceId}, ${prompt.project_id}, 'new_rival', 'new_rival:name:rls suite',
                ${tx.json({ name: 'RLS suite' })}, '2000-01-03', now(), 'name_ignored')
        returning id`;
      await tx`
        insert into public.alert_notices (workspace_id, alert_id, told_on, told, channel, user_id, due_at, state)
        select ${workspaceId}::uuid, ${found!.id}::uuid, '2000-01-03', 'new', 'email', m.user_id, now(), 'cancelled'
        from public.members m where m.workspace_id = ${workspaceId} and m.role = 'owner'`;
      await tx`
        insert into public.alert_checks (project_id, workspace_id, cadence, checked_on, outcome)
        values (${prompt.project_id}, ${workspaceId}, 'weekly', '2000-01-03', '{}')`;
      const [slack] = await tx<{ id: string }[]>`
        insert into public.slack_connections (workspace_id, team_id, team_name, bot_user_id, token_box)
        values (${workspaceId}, 'T0RLSSUITE', 'RLS suite', 'U0BOT', 'a box that opens nowhere')
        on conflict (workspace_id) do nothing
        returning workspace_id as id`;
      rows.other.push(
        { table: 'alerts', id: found!.id },
        { table: 'alert_checks:checked_on', id: '2000-01-03' },
      );
      if (slack) rows.other.push({ table: 'slack_connections:workspace_id', id: slack.id });
      // Step 15: whom the invoices are made out to, a payment page that was never opened, a copy of its data
      // that could not be made, and a payment that went back.
      const [billed] = await tx<{ id: string }[]>`
        insert into public.billing_details (workspace_id, legal_name, address, state)
        values (${workspaceId}, 'RLS suite', '1 Example Lane', '27')
        on conflict (workspace_id) do nothing
        returning workspace_id as id`;
      if (billed) rows.other.push({ table: 'billing_details:workspace_id', id: billed.id });
      const [checkout] = await tx<{ id: string }[]>`
        insert into public.checkouts (workspace_id, kind, plan_id, interval, founding, currency, state, settled_at)
        values (${workspaceId}, 'subscribe', 'starter', 'month', false, 'INR', 'cancelled', now()) returning id`;
      rows.other.push({ table: 'checkouts', id: checkout!.id });
      const [copied] = await tx<{ id: string }[]>`
        insert into public.data_exports (workspace_id, state, finished_at) values (${workspaceId}, 'failed', now())
        on conflict (workspace_id) do nothing
        returning workspace_id as id`;
      if (copied) rows.other.push({ table: 'data_exports:workspace_id', id: copied.id });
      const [paid] = await tx<{ id: string }[]>`
        insert into public.payments ${tx(paymentOf(workspaceId, `pay_rls_${randomUUID()}`))} returning id`;
      rows.paymentIds.push(paid!.id);
      const sequence = 1 + Math.floor(Math.random() * 9000);
      const [invoice] = await tx<{ id: string }[]>`
        insert into public.invoices ${tx(invoiceOf(workspaceId, paid!.id, sequence))} returning id`;
      const [refund] = await tx<{ id: string }[]>`
        insert into public.refunds (workspace_id, payment_id, amount_minor, reason, state, provider_refund_id,
                                    sent_at, settled_at)
        values (${workspaceId}, ${paid!.id}, 118, 'RLS suite', 'done', ${`rfnd_rls_${randomUUID()}`}, now(), now())
        returning id`;
      await tx`
        insert into public.credit_notes ${tx(creditNoteOf(workspaceId, refund!.id, invoice!.id, sequence))}`;
      rows.projectIds.push(prompt.project_id);
      rows.taskIds.push(task!.id);
      rows.checkIds.push(check!.id);
      rows.answerIds.push(answer!.id);
    }
    const founder = randomUUID();
    await tx`insert into auth.users (id, email, aud, role)
             values (${founder}, ${`rls-founder.${founder.slice(0, 8)}@example.com`}, 'authenticated', 'authenticated')`;
    rows.userIds.push(founder);
    await tx`insert into public.platform_admins (user_id, note) values (${founder}, 'RLS suite')`;
    const url = `https://rls-suite.example/${randomUUID()}`;
    const [page] = await tx<{ id: string }[]>`
      insert into public.pages (normalized_url, url, method, status, expires_at)
      values (${url}, ${url}, 'own', 'ok', now() + interval '1 day') returning id`;
    const [fetchRow] = await tx<{ id: string }[]>`
      insert into public.page_fetches (page_id, url, method, status) values (${page!.id}, ${url}, 'own', 'ok')
      returning id::text`;
    await tx`insert into public.robots_cache (origin, expires_at) values (${url}, now() + interval '1 day')`;
    const [alert] = await tx<{ id: string }[]>`
      insert into public.ops_alerts (kind, subject, message) values ('queue_delay', ${url}, 'RLS suite') returning id`;
    const [snapshot] = await tx<{ id: string }[]>`
      insert into public.ops_snapshots (queues) values ('{}') returning id::text`;
    const [dead] = await tx<{ id: string }[]>`
      insert into public.dead_letters (queue, job_id, job_name, error, attempts)
      values ('collect', ${url}, 'collect', 'RLS suite', 1) returning id`;
    await tx`insert into public.ops_flags (key) values (${`rls-suite:${url}`})`;
    const site = `rls-suite-${randomUUID().slice(0, 8)}.example`;
    await tx`insert into public.domain_classes (site, class, model) values (${site}, 'community', 'rls-suite')`;
    const [batch] = await tx<{ id: string }[]>`
      insert into public.llm_batches (provider, model, provider_batch_id, state, items, item_count, ended_at)
      values ('anthropic', 'rls-suite', ${`rls-suite:${url}`}, 'failed', '[{}]', 1, now()) returning id::text`;
    const [seller] = await tx<{ id: string }[]>`
      insert into public.seller_details (legal_name, address, state, gstin, sac, email)
      values ('RLS suite', '1 Example Road', '09', '09AAAAA0000A1Z5', '998314', 'rls-suite@example.com')
      on conflict (only_one) do nothing
      returning only_one::text as id`;
    if (seller) rows.other.push({ table: 'seller_details:only_one', id: seller.id });
    await tx`insert into public.seller_luts (financial_year, arn) values ('2000-01', 'RLSSUITE0000000')
             on conflict (financial_year) do nothing`;
    rows.other.push({ table: 'seller_luts:financial_year', id: '2000-01' });
    const [noise] = await tx<{ id: string }[]>`
      insert into public.noise_params (engine, metric, rho_clusters, sigma_changes, weeks, source)
      values ('chatgpt', 'mention_rate', 0, 0, 4, 'repeat') returning id::text`;
    rows.other.push(
      { table: 'page_fetches', id: fetchRow!.id },
      { table: 'pages', id: page!.id },
      { table: 'ops_alerts', id: alert!.id },
      { table: 'ops_snapshots', id: snapshot!.id },
      { table: 'dead_letters', id: dead!.id },
      { table: 'robots_cache:origin', id: url },
      { table: 'ops_flags:key', id: `rls-suite:${url}` },
      { table: 'domain_classes:site', id: site },
      { table: 'llm_batches', id: batch!.id },
      { table: 'noise_params', id: noise!.id },
    );
  });
  return rows;
}

export async function removePipelineRows(sql: Sql, rows: PipelineRows): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`delete from public.project_domain_labels
             where project_id = any(${tx.array(rows.projectIds)}::uuid[]) and domain like 'rls-suite-%'`;
    await tx`delete from public.ignored_names
             where project_id = any(${tx.array(rows.projectIds)}::uuid[]) and name like 'RLS suite %'`;
    await tx`delete from public.extractions where answer_id = any(${tx.array(rows.answerIds)}::uuid[])`;
    await tx`delete from public.extraction_recomputes
             where project_id = any(${tx.array(rows.projectIds)}::uuid[]) and id > ${rows.recomputeFloor}`;
    await tx`delete from public.metric_values where check_id = any(${tx.array(rows.checkIds)}::uuid[])`;
    await tx`delete from public.metric_requests
             where project_id = any(${tx.array(rows.projectIds)}::uuid[]) and id > ${rows.metricRequestFloor}`;
    await tx`delete from public.usage_events where answer_id = any(${tx.array(rows.answerIds)}::uuid[])`;
    await tx`delete from public.answer_links where task_id = any(${tx.array(rows.taskIds)}::uuid[])`;
    await tx`delete from public.checks where id = any(${tx.array(rows.checkIds)}::uuid[])`;
    await tx`delete from public.answers where id = any(${tx.array(rows.answerIds)}::uuid[])`;
    await tx`delete from public.tasks where id = any(${tx.array(rows.taskIds)}::uuid[])`;
    // The ledger refuses to lose a row (step 15): only the suite's own are ever taken out.
    const paid = tx`any(${tx.array(rows.paymentIds)}::uuid[])`;
    for (const table of ['credit_notes', 'refunds', 'invoices', 'payments'])
      await tx`alter table ${tx(`public.${table}`)} disable trigger ${tx(`${table}_kept`)}`;
    await tx`delete from public.credit_notes n using public.refunds r
             where r.id = n.refund_id and r.payment_id = ${paid}`;
    await tx`delete from public.refunds where payment_id = ${paid}`;
    await tx`delete from public.invoices where payment_id = ${paid}`;
    await tx`delete from public.payments where id = ${paid}`;
    for (const table of ['credit_notes', 'refunds', 'invoices', 'payments'])
      await tx`alter table ${tx(`public.${table}`)} enable trigger ${tx(`${table}_kept`)}`;
    for (const { table, id } of rows.other) {
      const [name, column = 'id'] = table.split(':') as [string, string?];
      await tx`delete from ${tx(`public.${name}`)} where ${tx(column)}::text = ${id}`;
    }
    await tx`delete from public.platform_admins where user_id = any(${tx.array(rows.userIds)}::uuid[])`;
    await tx`delete from auth.users where id = any(${tx.array(rows.userIds)}::uuid[])`;
  });
}
