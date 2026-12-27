import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  DATABASE_URL,
  asAnon,
  asUser,
  createUser,
  createWorkspace,
  fillAlerts,
  fillAudit,
  fillBilling,
  fillExtraction,
  fillMetrics,
  fillOperations,
  fillPipeline,
  fillReports,
  fillSetup,
  fillSources,
  fillWorkspace,
  inRolledBackTransaction,
  sha256Hex,
  type TestUser,
  type Tx,
} from './support';

// Step 03's access rules, checked directly in SQL with each person's JWT claims, exactly as the
// Data API applies them (SP-05, sections 4.3 to 4.6). Every test runs in a transaction that is
// rolled back. `pnpm test:rls` also runs the same boundary checks through the Data API.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const RLS = /row-level security/;
const DENIED = /permission denied/;

/** Every table, and how a person from another workspace would try to write to it. */
interface Boundary {
  /** Only the workers (service role) or the founders read it: the Data API refuses the table outright. */
  readonly serviceOnly?: true;
  /** Everyone reads it and no one writes it: step 07's plans (plans.int.test.ts checks who reads what). */
  readonly everyoneReads?: true;
  /** Rows of workspace B, as Alice would select them. */
  readonly select: (tx: Tx, b: Target) => Promise<readonly unknown[]>;
  readonly insert: (tx: Tx, b: Target) => Promise<unknown>;
  readonly update: (tx: Tx, b: Target) => Promise<{ count: number }>;
  readonly remove: (tx: Tx, b: Target) => Promise<{ count: number }>;
}

interface Target {
  readonly workspaceId: string;
  readonly promptId: string;
  readonly taskId: string;
  readonly answerId: string;
  readonly checkId: string;
  readonly linkId: string;
  readonly projectId: string;
  readonly clientBrandId: string;
  readonly rivalBrandId: string;
  readonly pageId: string;
  readonly fixId: string;
  readonly reportId: string;
  readonly recipientId: string;
  readonly viewId: string;
  readonly alertId: string;
  readonly owner: TestUser;
}

const BOUNDARIES: Record<string, Boundary> = {
  workspaces: {
    select: (tx, b) => tx`select * from public.workspaces where id = ${b.workspaceId}`,
    insert: (tx) =>
      tx`insert into public.workspaces (type, name, billing_country) values ('agency', 'x', 'IN')`,
    update: (tx, b) => tx`update public.workspaces set name = 'taken' where id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.workspaces where id = ${b.workspaceId}`,
  },
  members: {
    select: (tx, b) => tx`select * from public.members where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.members (workspace_id, user_id, role) values (${b.workspaceId}, auth.uid(), 'admin')`,
    update: (tx, b) => tx`update public.members set role = 'member' where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.members where workspace_id = ${b.workspaceId}`,
  },
  invites: {
    select: (tx, b) => tx`select * from public.invites where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.invites (workspace_id, email, role, token_hash)
         values (${b.workspaceId}, 'intruder@example.com', 'admin', ${sha256Hex('intruder')})`,
    update: (tx, b) =>
      tx`update public.invites set token_hash = ${sha256Hex('stolen')} where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.invites where workspace_id = ${b.workspaceId}`,
  },
  projects: {
    select: (tx, b) => tx`select * from public.projects where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.projects (workspace_id, brand_name, market, language)
         values (${b.workspaceId}, 'x', 'IN', 'en')`,
    update: (tx, b) =>
      tx`update public.projects set brand_name = 'taken' where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.projects where workspace_id = ${b.workspaceId}`,
  },
  project_domains: {
    select: (tx, b) => tx`select * from public.project_domains where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.project_domains (workspace_id, project_id, domain)
         values (${b.workspaceId}, ${b.projectId}, 'intruder.com')`,
    update: (tx, b) =>
      tx`update public.project_domains set domain = 'taken.com' where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.project_domains where workspace_id = ${b.workspaceId}`,
  },
  brands: {
    select: (tx, b) => tx`select * from public.brands where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.brands (workspace_id, project_id, name, role)
         values (${b.workspaceId}, ${b.projectId}, 'Intruder', 'rival')`,
    update: (tx, b) => tx`update public.brands set name = 'Taken' where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.brands where workspace_id = ${b.workspaceId}`,
  },
  brand_aliases: {
    select: (tx, b) => tx`select * from public.brand_aliases where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.brand_aliases (workspace_id, brand_id, alias, script)
         values (${b.workspaceId}, ${b.clientBrandId}, 'Intruder', 'latin')`,
    update: (tx, b) =>
      tx`update public.brand_aliases set alias = 'Taken' where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.brand_aliases where workspace_id = ${b.workspaceId}`,
  },
  rival_domains: {
    select: (tx, b) => tx`select * from public.rival_domains where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.rival_domains (workspace_id, brand_id, domain)
         values (${b.workspaceId}, ${b.rivalBrandId}, 'intruder.com')`,
    update: (tx, b) =>
      tx`update public.rival_domains set domain = 'taken.com' where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.rival_domains where workspace_id = ${b.workspaceId}`,
  },
  facts: {
    select: (tx, b) => tx`select * from public.facts where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.facts (workspace_id, project_id, field, value)
         values (${b.workspaceId}, ${b.projectId}, 'other', 'intruder')`,
    update: (tx, b) => tx`update public.facts set value = 'taken' where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.facts where workspace_id = ${b.workspaceId}`,
  },
  prompts: {
    select: (tx, b) => tx`select * from public.prompts where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.prompts (workspace_id, project_id, text, intent, language, country)
         values (${b.workspaceId}, ${b.projectId}, 'intruder', 'discovery', 'en', 'IN')`,
    update: (tx, b) => tx`update public.prompts set status = 'paused' where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.prompts where workspace_id = ${b.workspaceId}`,
  },
  audit_log: {
    select: (tx, b) => tx`select * from public.audit_log where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.audit_log (workspace_id, action, entity) values (${b.workspaceId}, 'forged', 'x')`,
    update: (tx, b) =>
      tx`update public.audit_log set action = 'forged' where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.audit_log where workspace_id = ${b.workspaceId}`,
  },
  consents: {
    select: (tx, b) => tx`select * from public.consents where user_id = ${b.owner.id}`,
    insert: (tx, b) =>
      tx`insert into public.consents (user_id, document, version) values (${b.owner.id}, 'terms', 'forged')`,
    update: (tx, b) => tx`update public.consents set version = 'forged' where user_id = ${b.owner.id}`,
    remove: (tx, b) => tx`delete from public.consents where user_id = ${b.owner.id}`,
  },

  // Step 04: the collection pipeline. Answers carry no workspace; B's answer is linked only to B.
  tasks: {
    serviceOnly: true,
    select: (tx, b) => tx`select id from public.tasks where id = ${b.taskId}`,
    insert: (tx) =>
      tx`insert into public.tasks (unique_key, engine, queue, run_index, cache_key, prompt_text, location_code,
                                   language_code, device)
         values ('forged', 'chatgpt', 'standard', 1, ${sha256Hex('forged')}, 'x', 2356, 'en', 'desktop')`,
    update: (tx, b) => tx`update public.tasks set state = 'failed' where id = ${b.taskId}`,
    remove: (tx, b) => tx`delete from public.tasks where id = ${b.taskId}`,
  },
  answers: {
    select: (tx, b) => tx`select id, markdown from public.answers where id = ${b.answerId}`,
    insert: (tx, b) =>
      tx`insert into public.answers (task_id, provider, engine, location_code, language_code, device, prompt_text,
                                     cache_key, run_index, status, raw_object_key, raw_bytes)
         values (${b.taskId}, 'dataforseo', 'chatgpt', 2356, 'en', 'desktop', 'x', ${sha256Hex('x')}, 1, 'error', 'x', 1)`,
    update: (tx, b) => tx`update public.answers set markdown = 'forged' where id = ${b.answerId}`,
    remove: (tx, b) => tx`delete from public.answers where id = ${b.answerId}`,
  },
  checks: {
    select: (tx, b) => tx`select * from public.checks where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.checks (workspace_id, project_id, prompt_version_id, scheduled_for, runs_expected)
         values (${b.workspaceId}, ${b.projectId}, ${b.promptId}, now() + interval '1 day', 12)`,
    update: (tx, b) => tx`update public.checks set runs_returned = 0 where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.checks where workspace_id = ${b.workspaceId}`,
  },
  answer_links: {
    select: (tx, b) =>
      tx`select id, answer_id from public.answer_links where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.answer_links (workspace_id, project_id, prompt_version_id, check_id, engine, run_index,
                                          cache_key, task_id)
         values (${b.workspaceId}, ${b.projectId}, ${b.promptId}, ${b.checkId}, 'gemini', 1, ${sha256Hex('x')}, ${b.taskId})`,
    update: (tx, b) =>
      tx`update public.answer_links set answer_id = null where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.answer_links where workspace_id = ${b.workspaceId}`,
  },
  usage_events: {
    select: (tx, b) =>
      tx`select id, kind, quantity from public.usage_events where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.usage_events (workspace_id, kind, source) values (${b.workspaceId}, 'answer', 'forged')`,
    update: (tx, b) => tx`update public.usage_events set quantity = 9 where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.usage_events where workspace_id = ${b.workspaceId}`,
  },
  pages: {
    serviceOnly: true,
    select: (tx) => tx`select id from public.pages`,
    insert: (tx) =>
      tx`insert into public.pages (normalized_url, url, method, status, expires_at)
         values ('https://forged.example/', 'https://forged.example/', 'own', 'ok', now())`,
    update: (tx) => tx`update public.pages set text = 'forged'`,
    remove: (tx) => tx`delete from public.pages`,
  },
  page_fetches: {
    serviceOnly: true,
    select: (tx) => tx`select id from public.page_fetches`,
    insert: (tx) =>
      tx`insert into public.page_fetches (url, method, status) values ('https://forged.example/', 'own', 'ok')`,
    update: (tx) => tx`update public.page_fetches set url = 'forged'`,
    remove: (tx) => tx`delete from public.page_fetches`,
  },
  robots_cache: {
    serviceOnly: true,
    select: (tx) => tx`select origin from public.robots_cache`,
    insert: (tx) =>
      tx`insert into public.robots_cache (origin, expires_at) values ('https://forged.example', now())`,
    update: (tx) => tx`update public.robots_cache set body = 'forged'`,
    remove: (tx) => tx`delete from public.robots_cache`,
  },
  platform_admins: {
    select: (tx) => tx`select * from public.platform_admins`,
    insert: (tx) => tx`insert into public.platform_admins (user_id) values (auth.uid())`,
    update: (tx) => tx`update public.platform_admins set note = 'forged'`,
    remove: (tx) => tx`delete from public.platform_admins`,
  },
  ops_flags: {
    select: (tx) => tx`select * from public.ops_flags`,
    insert: (tx) => tx`insert into public.ops_flags (key) values ('forged')`,
    update: (tx) => tx`update public.ops_flags set value = '{}'`,
    remove: (tx) => tx`delete from public.ops_flags`,
  },
  ops_alerts: {
    select: (tx) => tx`select * from public.ops_alerts`,
    insert: (tx) => tx`insert into public.ops_alerts (kind, message) values ('balance_low', 'forged')`,
    update: (tx) => tx`update public.ops_alerts set resolved_at = now()`,
    remove: (tx) => tx`delete from public.ops_alerts`,
  },
  ops_snapshots: {
    select: (tx) => tx`select * from public.ops_snapshots`,
    insert: (tx) => tx`insert into public.ops_snapshots (queues) values ('{}')`,
    update: (tx) => tx`update public.ops_snapshots set dead_letters = 0`,
    remove: (tx) => tx`delete from public.ops_snapshots`,
  },
  dead_letters: {
    select: (tx) => tx`select * from public.dead_letters`,
    insert: (tx) =>
      tx`insert into public.dead_letters (queue, job_id, job_name, error, attempts) values ('x', 'x', 'x', 'x', 1)`,
    update: (tx) => tx`update public.dead_letters set state = 'retry_requested'`,
    remove: (tx) => tx`delete from public.dead_letters`,
  },
  extractions: {
    select: (tx, b) => tx`select id, status from public.extractions where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.extractions (workspace_id, project_id, answer_id, extractor_version, status, no_sources,
                                         cited_not_named, named_not_cited, llm, facts_hash)
         values (${b.workspaceId}, ${b.projectId}, ${b.answerId}, 'x', 'complete', true, false, false, '{}', 'x')`,
    update: (tx, b) =>
      tx`update public.extractions set status = 'llm_failed' where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.extractions where workspace_id = ${b.workspaceId}`,
  },
  project_domain_labels: {
    select: (tx, b) =>
      tx`select id, domain from public.project_domain_labels where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.project_domain_labels (workspace_id, project_id, domain, class)
         values (${b.workspaceId}, ${b.projectId}, 'forged.example', 'community')`,
    update: (tx, b) =>
      tx`update public.project_domain_labels set class = 'community', subtype = null where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.project_domain_labels where workspace_id = ${b.workspaceId}`,
  },
  extraction_recomputes: {
    select: (tx, b) =>
      tx`select id, reasons from public.extraction_recomputes where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.extraction_recomputes (workspace_id, project_id) values (${b.workspaceId}, ${b.projectId})`,
    update: (tx, b) =>
      tx`update public.extraction_recomputes set needs_llm = true where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.extraction_recomputes where workspace_id = ${b.workspaceId}`,
  },
  metric_values: {
    select: (tx, b) => tx`select id, value from public.metric_values where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.metric_values (workspace_id, project_id, week, grain, metric, value, runs, n_valid,
                                           n_requested)
         values (${b.workspaceId}, ${b.projectId}, '2026-12-14', 'week', 'mention_rate', 0.9, 3, 1, 1)`,
    update: (tx, b) => tx`update public.metric_values set value = 0.99 where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.metric_values where workspace_id = ${b.workspaceId}`,
  },
  metric_requests: {
    select: (tx, b) =>
      tx`select id, week, reasons from public.metric_requests where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.metric_requests (workspace_id, project_id, week)
         values (${b.workspaceId}, ${b.projectId}, '2026-12-14')`,
    update: (tx, b) =>
      tx`update public.metric_requests set started_at = now() where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.metric_requests where workspace_id = ${b.workspaceId}`,
  },
  noise_params: {
    select: (tx) => tx`select id, rho, sigma from public.noise_params`,
    insert: (tx) =>
      tx`insert into public.noise_params (engine, metric, rho_clusters, sigma_changes, weeks, source)
         values ('chatgpt', 'mention_rate', 0, 0, 4, 'tracking')`,
    update: (tx) => tx`update public.noise_params set sigma = 0`,
    remove: (tx) => tx`delete from public.noise_params`,
  },
  domain_classes: {
    serviceOnly: true,
    select: (tx) => tx`select site from public.domain_classes`,
    insert: (tx) =>
      tx`insert into public.domain_classes (site, class, model) values ('forged.example', 'community', 'x')`,
    update: (tx) => tx`update public.domain_classes set class = 'community', subtype = null`,
    remove: (tx) => tx`delete from public.domain_classes`,
  },
  plans: {
    everyoneReads: true,
    select: (tx) => tx`select id from public.plans`,
    insert: (tx) =>
      tx`insert into public.plans (id, name, kind, audience, sort, tracking, white_label, blurb)
         values ('forged', 'Forged', 'paid', 'any', 1, true, true, 'x')`,
    update: (tx) => tx`update public.plans set projects_limit = 999`,
    remove: (tx) => tx`delete from public.plans`,
  },
  // Step 15: the prices, and what each workspace is on.
  plan_prices: {
    everyoneReads: true,
    select: (tx) => tx`select plan_id from public.plan_prices`,
    insert: (tx) =>
      tx`insert into public.plan_prices (plan_id, currency, interval, founding, amount_minor)
         values ('starter', 'GBP', 'year', false, 1)`,
    update: (tx) => tx`update public.plan_prices set amount_minor = 1`,
    remove: (tx) => tx`delete from public.plan_prices`,
  },
  subscriptions: {
    select: (tx, b) =>
      tx`select plan_id, status from public.subscriptions where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.subscriptions (workspace_id, plan_id, status, currency, started_at)
         values (${b.workspaceId}, 'growth', 'active', 'INR', now())`,
    update: (tx, b) =>
      tx`update public.subscriptions set plan_id = 'growth' where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.subscriptions where workspace_id = ${b.workspaceId}`,
  },
  // Step 15: billing is the Owner's, the ledger is nobody's to write, and what the worker keeps is hidden.
  billing_details: {
    select: (tx, b) =>
      tx`select legal_name, gstin from public.billing_details where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.billing_details (workspace_id, legal_name, address)
         values (${b.workspaceId}, 'Intruder', 'x')`,
    update: (tx, b) =>
      tx`update public.billing_details set legal_name = 'Taken' where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.billing_details where workspace_id = ${b.workspaceId}`,
  },
  checkouts: {
    select: (tx, b) =>
      tx`select id, url, total_minor from public.checkouts where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.checkouts (workspace_id, kind, plan_id, interval, founding, currency)
         values (${b.workspaceId}, 'subscribe', 'starter', 'month', false, 'INR')`,
    update: (tx, b) => tx`update public.checkouts set url = null where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.checkouts where workspace_id = ${b.workspaceId}`,
  },
  payments: {
    select: (tx, b) => tx`select id, total_minor from public.payments where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.payments (workspace_id, kind, plan_id, interval, founding, description, period_start,
                                      period_end, currency, tax_treatment, net_minor, cgst_minor, sgst_minor,
                                      igst_minor, total_minor, provider, provider_payment_id, method_label, paid_at)
         values (${b.workspaceId}, 'subscribe', 'starter', 'month', false, 'forged', now(), now(), 'INR', 'igst',
                 1, 0, 0, 0, 1, 'razorpay', 'pay_forged', 'UPI', now())`,
    update: (tx, b) =>
      tx`update public.payments set refunded_minor = 1 where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.payments where workspace_id = ${b.workspaceId}`,
  },
  invoices: {
    select: (tx, b) => tx`select id, number from public.invoices where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.invoices (workspace_id, payment_id, financial_year, sequence, number, issued_on,
                                      seller_name, seller_address, seller_state, seller_gstin, seller_email, sac,
                                      buyer_name, buyer_address, buyer_country, buyer_state, description,
                                      period_start, period_end, currency, tax_treatment, net_minor, cgst_minor,
                                      sgst_minor, igst_minor, total_minor, method_label, paid_on)
         select p.workspace_id, p.id, '2026-27', 1, 'INV/2026-27/0001', now(), 'x', 'x', '09', '09AAAAA0000A1Z5',
                'x@example.com', '998314', 'x', 'x', 'IN', '27', 'forged', now(), now(), 'INR', 'igst', 1, 0, 0, 0,
                1, 'UPI', now()
         from public.payments p where p.workspace_id = ${b.workspaceId}`,
    update: (tx, b) => tx`update public.invoices set total_minor = 1 where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.invoices where workspace_id = ${b.workspaceId}`,
  },
  founding_places: {
    serviceOnly: true,
    select: (tx, b) => tx`select place from public.founding_places where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.founding_places (place, workspace_id) values (26, ${b.workspaceId})`,
    update: (tx) => tx`update public.founding_places set workspace_id = null`,
    remove: (tx) => tx`delete from public.founding_places`,
  },
  seller_details: {
    everyoneReads: true,
    select: (tx) => tx`select legal_name, gstin from public.seller_details`,
    insert: (tx) =>
      tx`insert into public.seller_details (legal_name, address, state, gstin, sac, email)
         values ('Intruder', 'x', '09', '09AAAAA0000A1Z5', '998314', 'x@example.com')`,
    update: (tx) => tx`update public.seller_details set legal_name = 'Taken'`,
    remove: (tx) => tx`delete from public.seller_details`,
  },
  seller_luts: {
    everyoneReads: true,
    select: (tx) => tx`select financial_year, arn from public.seller_luts`,
    insert: (tx) =>
      tx`insert into public.seller_luts (financial_year, arn) values ('2030-31', 'AD0000000000000')`,
    update: (tx) => tx`update public.seller_luts set arn = 'AD0000000000000'`,
    remove: (tx) => tx`delete from public.seller_luts`,
  },
  billing_notices: {
    serviceOnly: true,
    select: (tx, b) => tx`select kind from public.billing_notices where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.billing_notices (workspace_id, kind, about, due_at)
         values (${b.workspaceId}, 'closing', '2027-01-28', now())`,
    update: (tx, b) =>
      tx`update public.billing_notices set due_at = now() where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.billing_notices where workspace_id = ${b.workspaceId}`,
  },
  provider_prices: {
    serviceOnly: true,
    select: (tx) => tx`select plan_id from public.provider_prices`,
    insert: (tx) =>
      tx`insert into public.provider_prices (plan_id, currency, interval, amount_minor, provider_price_id)
         values ('starter', 'INR', 'month', 100, 'plan_forged')`,
    update: (tx) => tx`update public.provider_prices set amount_minor = 100`,
    remove: (tx) => tx`delete from public.provider_prices`,
  },
  webhook_events: {
    serviceOnly: true,
    select: (tx) => tx`select id from public.webhook_events`,
    insert: (tx) =>
      tx`insert into public.webhook_events (id, type, occurred_at) values ('evt_forged', 'payment.captured', now())`,
    update: (tx) => tx`update public.webhook_events set handled_at = now()`,
    remove: (tx) => tx`delete from public.webhook_events`,
  },
  setup_requests: {
    select: (tx, b) =>
      tx`select id, input, result from public.setup_requests where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.setup_requests (workspace_id, kind, input) values (${b.workspaceId}, 'domain', 'intruder.com')`,
    update: (tx, b) =>
      tx`update public.setup_requests set input = 'taken.com' where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.setup_requests where workspace_id = ${b.workspaceId}`,
  },
  // Steps 09 and 13: members read their client links, never the hashes; the functions and the worker
  // make and revoke them.
  client_links: {
    select: (tx, b) =>
      tx`select id, token, revoked_at from public.client_links where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.client_links (workspace_id, project_id, kind, sections, agency_path, token, token_hash)
         values (${b.workspaceId}, ${b.projectId}, 'view', '{tiles}', 'forged', ${'f'.repeat(43)},
                 ${sha256Hex('forged link')})`,
    update: (tx, b) =>
      tx`update public.client_links set revoked_at = now() where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.client_links where workspace_id = ${b.workspaceId}`,
  },
  // Step 09: members ask for screenshots of their own answers; the worker takes them.
  screenshots: {
    select: (tx, b) => tx`select id, state from public.screenshots where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.screenshots (workspace_id, project_id, link_id)
         values (${b.workspaceId}, ${b.projectId}, ${b.linkId})`,
    update: (tx, b) =>
      tx`update public.screenshots set state = 'failed', failure = 'x' where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.screenshots where workspace_id = ${b.workspaceId}`,
  },
  // Step 10: members read their audits; the functions and the worker write them.
  audits: {
    select: (tx, b) => tx`select id, state, report from public.audits where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.audits (workspace_id, project_id, domain, brand_name, category, market, language,
                                    question_count, settings_key)
         values (${b.workspaceId}, ${b.projectId}, 'corvana.com', 'Corvana', 'CRM', 'IN', 'en', 20,
                 ${sha256Hex('forged audit')})`,
    update: (tx, b) => tx`update public.audits set link_views = 0 where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.audits where workspace_id = ${b.workspaceId}`,
  },
  workspace_branding: {
    select: (tx, b) =>
      tx`select workspace_id, display_name from public.workspace_branding where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.workspace_branding (workspace_id, display_name) values (${b.workspaceId}, 'Intruder')`,
    update: (tx, b) =>
      tx`update public.workspace_branding set display_name = 'Taken' where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.workspace_branding where workspace_id = ${b.workspaceId}`,
  },
  ignored_names: {
    select: (tx, b) => tx`select * from public.ignored_names where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.ignored_names (workspace_id, project_id, name, reason)
         values (${b.workspaceId}, ${b.projectId}, 'Intruder', 'not_a_brand')`,
    update: (tx, b) =>
      tx`update public.ignored_names set reason = 'not_a_brand' where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.ignored_names where workspace_id = ${b.workspaceId}`,
  },
  rival_changes: {
    select: (tx, b) => tx`select * from public.rival_changes where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.rival_changes (workspace_id, project_id, name, change)
         values (${b.workspaceId}, ${b.projectId}, 'Forged', 'added')`,
    update: (tx, b) =>
      tx`update public.rival_changes set changed_at = now() where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.rival_changes where workspace_id = ${b.workspaceId}`,
  },
  // Step 12: the worker counts sources, reads pages and checks sites; members read them.
  source_snapshots: {
    select: (tx, b) => tx`select * from public.source_snapshots where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.source_snapshots (project_id, workspace_id, window_from, window_to, answers,
                                              previous_answers, basis)
         values (${b.projectId}, ${b.workspaceId}, '2026-11-06', '2026-12-06', 1, 1, '{}')`,
    update: (tx, b) =>
      tx`update public.source_snapshots set answers = 0 where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.source_snapshots where workspace_id = ${b.workspaceId}`,
  },
  cited_sites: {
    select: (tx, b) => tx`select * from public.cited_sites where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.cited_sites (project_id, workspace_id, site, kind, class, answers, naming)
         values (${b.projectId}, ${b.workspaceId}, 'forged.example', 'website', 'third_party', 1, 0)`,
    update: (tx, b) => tx`update public.cited_sites set naming = 1 where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.cited_sites where workspace_id = ${b.workspaceId}`,
  },
  source_pages: {
    select: (tx, b) => tx`select * from public.source_pages where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.source_pages (workspace_id, project_id, page_key, url, site, class)
         values (${b.workspaceId}, ${b.projectId}, 'https://forged.example/', 'https://forged.example/',
                 'forged.example', 'third_party')`,
    update: (tx, b) =>
      tx`update public.source_pages set snippet = 'forged' where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.source_pages where workspace_id = ${b.workspaceId}`,
  },
  site_checks: {
    select: (tx, b) => tx`select * from public.site_checks where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.site_checks (workspace_id, project_id, pages, findings)
         values (${b.workspaceId}, ${b.projectId}, 1, '{}')`,
    update: (tx, b) =>
      tx`update public.site_checks set findings = '{}' where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.site_checks where workspace_id = ${b.workspaceId}`,
  },
  // Members change fixes through the functions, except the owner they pick in the list.
  fixes: {
    select: (tx, b) => tx`select * from public.fixes where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.fixes (workspace_id, project_id, type, title)
         values (${b.workspaceId}, ${b.projectId}, 'community', 'Forged')`,
    update: (tx, b) => tx`update public.fixes set owner_role = 'Taken' where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.fixes where workspace_id = ${b.workspaceId}`,
  },
  fix_targets: {
    select: (tx, b) => tx`select * from public.fix_targets where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.fix_targets (fix_id, prompt_id, project_id, workspace_id)
         values (${b.fixId}, ${b.promptId}, ${b.projectId}, ${b.workspaceId})`,
    update: (tx, b) =>
      tx`update public.fix_targets set engines = '{chatgpt}' where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.fix_targets where workspace_id = ${b.workspaceId}`,
  },
  source_requests: {
    select: (tx, b) => tx`select * from public.source_requests where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.source_requests (workspace_id, project_id, kind)
         values (${b.workspaceId}, ${b.projectId}, 'site_check')`,
    update: (tx, b) =>
      tx`update public.source_requests set fresh = true where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.source_requests where workspace_id = ${b.workspaceId}`,
  },
  // Step 13: members change schedules, recipients and reports through the functions; the worker writes
  // the reports and what became of their emails.
  report_schedules: {
    select: (tx, b) => tx`select * from public.report_schedules where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.report_schedules (workspace_id, project_id, kind, enabled, send_on)
         values (${b.workspaceId}, ${b.projectId}, 'weekly', true, 'monday')`,
    update: (tx, b) =>
      tx`update public.report_schedules set enabled = false where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.report_schedules where workspace_id = ${b.workspaceId}`,
  },
  report_recipients: {
    select: (tx, b) =>
      tx`select id, email, paused from public.report_recipients where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.report_recipients (workspace_id, project_id, email, time_zone, unsubscribe_token)
         values (${b.workspaceId}, ${b.projectId}, 'intruder@example.com', 'UTC', ${'f'.repeat(43)})`,
    update: (tx, b) =>
      tx`update public.report_recipients set email = 'intruder@example.com' where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.report_recipients where workspace_id = ${b.workspaceId}`,
  },
  client_reports: {
    select: (tx, b) =>
      tx`select id, state, report from public.client_reports where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.client_reports (workspace_id, project_id, kind, period_from, period_to, trigger, hold)
         values (${b.workspaceId}, ${b.projectId}, 'weekly', '2026-11-30', '2026-12-07', 'person', false)`,
    update: (tx, b) =>
      tx`update public.client_reports set report = '{}' where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.client_reports where workspace_id = ${b.workspaceId}`,
  },
  report_deliveries: {
    select: (tx, b) =>
      tx`select id, email, state from public.report_deliveries where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.report_deliveries (workspace_id, project_id, report_id, email, due_at)
         values (${b.workspaceId}, ${b.projectId}, ${b.reportId}, 'intruder@example.com', now())`,
    update: (tx, b) =>
      tx`update public.report_deliveries set email = 'intruder@example.com' where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.report_deliveries where workspace_id = ${b.workspaceId}`,
  },
  // Step 14: the Owner and the Admins change how a project is watched through the functions; the worker
  // writes the alerts and what became of their messages, and nobody reads the Slack token.
  alert_settings: {
    select: (tx, b) => tx`select * from public.alert_settings where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.alert_settings (project_id, workspace_id) values (${b.projectId}, ${b.workspaceId})`,
    update: (tx, b) =>
      tx`update public.alert_settings set sov_drop = false where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.alert_settings where workspace_id = ${b.workspaceId}`,
  },
  alert_recipients: {
    select: (tx, b) => tx`select * from public.alert_recipients where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.alert_recipients (project_id, user_id, workspace_id)
         values (${b.projectId}, auth.uid(), ${b.workspaceId})`,
    update: (tx, b) =>
      tx`update public.alert_recipients set user_id = auth.uid() where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.alert_recipients where workspace_id = ${b.workspaceId}`,
  },
  alerts: {
    select: (tx, b) => tx`select * from public.alerts where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.alerts (workspace_id, project_id, rule, key, facts, seen_on)
         values (${b.workspaceId}, ${b.projectId}, 'new_rival', 'new_rival:name:intruder', '{}', '2026-12-02')`,
    update: (tx, b) => tx`update public.alerts set facts = '{}' where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.alerts where workspace_id = ${b.workspaceId}`,
  },
  alert_checks: {
    select: (tx, b) => tx`select * from public.alert_checks where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.alert_checks (project_id, workspace_id, cadence, checked_on, outcome)
         values (${b.projectId}, ${b.workspaceId}, 'weekly', '2026-12-07', '{}')`,
    update: (tx, b) =>
      tx`update public.alert_checks set outcome = '{}' where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.alert_checks where workspace_id = ${b.workspaceId}`,
  },
  alert_notices: {
    select: (tx, b) =>
      tx`select id, state, user_id from public.alert_notices where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.alert_notices (workspace_id, alert_id, told_on, told, channel, user_id, due_at)
         values (${b.workspaceId}, ${b.alertId}, '2026-12-02', 'new', 'email', auth.uid(), now())`,
    update: (tx, b) =>
      tx`update public.alert_notices set user_id = auth.uid() where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.alert_notices where workspace_id = ${b.workspaceId}`,
  },
  slack_connections: {
    select: (tx, b) =>
      tx`select team_id, team_name from public.slack_connections where workspace_id = ${b.workspaceId}`,
    insert: (tx, b) =>
      tx`insert into public.slack_connections (workspace_id, team_id, team_name, bot_user_id, token_box)
         values (${b.workspaceId}, 'T0INTRUDER', 'Intruder', 'U0BOT', 'forged')`,
    update: (tx, b) =>
      tx`update public.slack_connections set team_name = 'Taken' where workspace_id = ${b.workspaceId}`,
    remove: (tx, b) => tx`delete from public.slack_connections where workspace_id = ${b.workspaceId}`,
  },
  // Only the founders see or change it: anybody else finds it empty (F4-08).
  global_ignored_names: {
    select: (tx) => tx`select id, name from public.global_ignored_names`,
    insert: (tx) => tx`insert into public.global_ignored_names (name, kind) values ('Intruder', 'generic')`,
    update: (tx) => tx`update public.global_ignored_names set kind = 'generic'`,
    remove: (tx) => tx`delete from public.global_ignored_names`,
  },
  schedule_slots: {
    serviceOnly: true,
    select: (tx) => tx`select slot_key from public.schedule_slots`,
    insert: (tx) =>
      tx`insert into public.schedule_slots (slot_key, hour_of_week) values (${sha256Hex('forged slot')}, 0)`,
    update: (tx) => tx`update public.schedule_slots set hour_of_week = 0`,
    remove: (tx) => tx`delete from public.schedule_slots`,
  },
  llm_batches: {
    serviceOnly: true,
    select: (tx) => tx`select id from public.llm_batches`,
    insert: (tx) =>
      tx`insert into public.llm_batches (provider, model, provider_batch_id, items, item_count)
         values ('anthropic', 'x', 'forged', '[{}]', 1)`,
    update: (tx) => tx`update public.llm_batches set error = 'forged'`,
    remove: (tx) => tx`delete from public.llm_batches`,
  },
};

/** A write that is refused outright, or that matches no row: either way nothing changes. */
async function expectNoWrite(tx: Tx, user: TestUser, write: (sql: Tx) => Promise<unknown>) {
  try {
    const result = (await asUser(tx, user, write)) as { count?: number };
    expect(result.count ?? 0).toBe(0);
  } catch (error) {
    expect(String(error)).toMatch(/row-level security|permission denied/);
  }
}

async function twoWorkspaces(tx: Tx) {
  const alice = await createUser(tx, 'alice');
  const bob = await createUser(tx, 'bob');
  const a = await createWorkspace(tx, alice, 'agency', 'Northlight Digital');
  const b = await createWorkspace(tx, bob, 'agency', 'Rival Agency');
  const aRows = await fillWorkspace(tx, alice, a.id);
  const bRows = await fillWorkspace(tx, bob, b.id);
  // Bob is also a founder here, so every operations table has a row Alice must not see.
  const bPipeline = await fillPipeline(tx, b.id, bRows);
  await fillExtraction(tx, b.id, bRows, bPipeline);
  await fillMetrics(tx, b.id, bRows, bPipeline);
  await fillOperations(tx, bob);
  await fillSetup(tx, bob, b.id, 'rivalagency.com');
  // A screenshot of B's answer (step 09), as the worker leaves one.
  await tx`insert into public.screenshots (workspace_id, project_id, link_id, state, image_key, image_type, image_bytes)
           values (${b.id}, ${bRows.projectId}, ${bPipeline.linkId}, 'done', ${`screenshots/${b.id}/b.png`},
                   'image/png', 1)`;
  // An audit of B's and its branding (step 10).
  await fillAudit(tx, b.id, { createdBy: bob.id });
  await asUser(
    tx,
    bob,
    (as) =>
      as`insert into public.workspace_branding (workspace_id, display_name) values (${b.id}, 'Rival Agency')`,
  );
  // A name B ignores and a rival B added after its first answer, which marks the day (step 11).
  await asUser(
    tx,
    bob,
    (as) => as`insert into public.ignored_names (workspace_id, project_id, name, reason)
               values (${b.id}, ${bRows.projectId}, 'SaaSReviewHub', 'not_a_brand')`,
  );
  await asUser(tx, bob, (as) => as`select public.add_rival(${bRows.projectId}, 'Ledgerly')`);
  // B's cited pages, site check and fix list (step 12).
  const bSources = await fillSources(tx, b.id, bRows);
  // B's schedule, recipient, a report that went out to them and the live view's link (step 13).
  const { reportId, recipientId, viewId } = await fillReports(tx, bob, {
    workspaceId: b.id,
    projectId: bRows.projectId,
  });
  const bReports = { reportId, recipientId, viewId };
  // An alert on its way to Bob, the check it is from, and B's Slack (step 14).
  const bAlerts = await fillAlerts(tx, bob, { workspaceId: b.id, projectId: bRows.projectId });
  // B paid for its plan (step 15).
  await fillBilling(tx, b.id);
  const target: Target = {
    workspaceId: b.id,
    owner: bob,
    ...bRows,
    ...bPipeline,
    ...bSources,
    ...bReports,
    ...bAlerts,
  };
  return { alice, bob, a, b, aRows, bRows, target };
}

describe('row-level security across workspaces (SP-05)', () => {
  it('covers every table in the API schema', async () => {
    const tables = await sql<{ name: string }[]>`
      select tablename::text as name from pg_tables where schemaname = 'public' order by 1`;
    expect(tables.map((t) => t.name)).toEqual(Object.keys(BOUNDARIES).sort());
  });

  it('gives a person from workspace A zero rows of workspace B, for every table', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { alice, target } = await twoWorkspaces(tx);
      for (const [table, boundary] of Object.entries(BOUNDARIES)) {
        const theirs = await boundary.select(tx, target);
        expect(theirs.length, `${table} holds rows for workspace B`).toBeGreaterThan(0);
        if (boundary.serviceOnly) {
          await expect(
            asUser(tx, alice, (as) => boundary.select(as, target)),
            table,
          ).rejects.toThrow(DENIED);
          continue;
        }
        if (boundary.everyoneReads) continue;
        const seen = await asUser(tx, alice, (as) => boundary.select(as, target));
        expect(seen, table).toHaveLength(0);
      }
    });
  });

  it('refuses every insert, update and delete that targets workspace B', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { alice, target } = await twoWorkspaces(tx);
      for (const [table, boundary] of Object.entries(BOUNDARIES)) {
        await expect(
          asUser(tx, alice, (as) => boundary.insert(as, target)),
          table,
        ).rejects.toThrow(/row-level security|permission denied/);
        await expectNoWrite(tx, alice, (as) => boundary.update(as, target));
        await expectNoWrite(tx, alice, (as) => boundary.remove(as, target));
        // Nothing of B changed.
        const after = await boundary.select(tx, target);
        expect(after.length, table).toBeGreaterThan(0);
      }
      const [project] = await tx<{ brand_name: string }[]>`
        select brand_name from public.projects where workspace_id = ${target.workspaceId}`;
      expect(project?.brand_name).toBe('Corvana CRM');
    });
  });

  it('refuses the functions too, saying nothing about the other workspace', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { alice, b, bRows, target } = await twoWorkspaces(tx);
      await expect(
        asUser(tx, alice, (as) => as`select public.edit_prompt_text(${bRows.promptId}, 'taken', false)`),
      ).rejects.toThrow(/Prompt not found/);
      await expect(
        asUser(tx, alice, (as) => as`select public.request_workspace_deletion(${b.id})`),
      ).rejects.toThrow(/Only the workspace Owner/);
      await expect(
        asUser(tx, alice, (as) => as`select public.cancel_workspace_deletion(${b.id})`),
      ).rejects.toThrow(/Only the workspace Owner/);
      await expect(
        asUser(tx, alice, (as) => as`select * from public.list_workspace_members(${b.id})`),
      ).rejects.toThrow(/Only Owners and Admins/);
      await expect(
        asUser(tx, alice, (as) => as`select public.add_rival(${bRows.projectId}, 'Intruder')`),
      ).rejects.toThrow(/Not a member/);
      await expect(
        asUser(tx, alice, (as) => as`select public.add_rival_site(${bRows.rivalBrandId}, 'x')`),
      ).rejects.toThrow(/Not a member/);
      // Steps 12, 13 and 14's functions, on rows of B's; one that does not exist reads the same.
      type Ids = Record<'project' | 'page' | 'fix' | 'report' | 'recipient' | 'view', string>;
      const calls: ((as: Tx, ids: Ids) => Promise<unknown>)[] = [
        (as, { project }) => as`select public.create_fix(${project}, 'community', 'Intruder')`,
        (as, { project }) => as`select public.request_site_check(${project})`,
        (as, { page }) => as`select public.mark_page_names_us(${page}, true)`,
        (as, { page }) => as`select public.request_page_check(${page})`,
        (as, { fix }) => as`select public.update_fix(${fix}, 'Taken', null, null, null)`,
        (as, { fix }) => as`select public.set_fix_status(${fix}, 'won', 'Taken')`,
        (as, { fix }) => as`select public.dismiss_fix_suggestion(${fix})`,
        (as, { fix }) => as`select public.request_fix_brief(${fix})`,
        (as, { project }) =>
          as`select public.set_report_schedule(${project}, 'weekly', true, 'monday', false)`,
        (as, { project }) =>
          as`select public.add_report_recipient(${project}, 'intruder@example.com', null, null, 'UTC')`,
        (as, { recipient }) => as`select public.update_report_recipient(${recipient}, 'x', null, 'UTC')`,
        (as, { recipient }) => as`select public.remove_report_recipient(${recipient})`,
        (as, { recipient }) => as`select public.resume_report_recipient(${recipient})`,
        (as, { project }) => as`select public.request_report(${project}, 'monthly', '2026-12-01')`,
        (as, { report }) => as`select public.approve_report(${report})`,
        (as, { report }) => as`select public.discard_report(${report})`,
        (as, { report }) => as`select public.comment_report(${report}, 'report', 'Intruder')`,
        (as, { report }) => as`select public.resend_report(${report})`,
        (as, { report }) => as`select public.request_report_pdf(${report})`,
        (as, { project }) => as`select public.issue_view_link(${project}, 'intruder')`,
        (as, { view }) => as`select public.set_view_sections(${view}, '{fixes}')`,
        (as, { view }) => as`select public.set_view_passcode(${view}, null)`,
        (as, { project }) => as`select public.set_alert_rule(${project}, 'sov_drop', false)`,
        (as, { project }) => as`select public.set_alert_quiet_hours(${project}, null)`,
        (as, { project }) => as`select public.set_alert_recipient(${project}, auth.uid(), true)`,
        (as, { project }) => as`select public.set_alert_channel(${project}, null, null)`,
        (as, { project }) => as`select public.mute_alerts(${project}, true)`,
      ];
      const nobody = '00000000-0000-4000-8000-000000000000';
      const none: Ids = {
        project: nobody,
        page: nobody,
        fix: nobody,
        report: nobody,
        recipient: nobody,
        view: nobody,
      };
      const theirs: Ids = {
        project: target.projectId,
        page: target.pageId,
        fix: target.fixId,
        report: target.reportId,
        recipient: target.recipientId,
        view: target.viewId,
      };
      for (const call of calls) {
        for (const ids of [theirs, none])
          await expect(
            asUser(tx, alice, (as) => call(as, ids)),
            call.toString(),
          ).rejects.toThrow(/Not a member of this project/);
        await expect(
          asAnon(tx, (as) => call(as, none)),
          call.toString(),
        ).rejects.toThrow(DENIED);
      }
      // The Slack of a workspace is its Owner's and its Admins' (step 14).
      const slack: ((as: Tx, workspaceId: string) => Promise<unknown>)[] = [
        (as, ws) =>
          as`select public.save_slack_connection(${ws}, 'T0INTRUDER', 'Intruder', 'U0BOT', 'forged')`,
        (as, ws) => as`select public.slack_token_box(${ws})`,
        (as, ws) => as`select public.remove_slack_connection(${ws})`,
      ];
      for (const call of slack) {
        for (const ws of [b.id, nobody])
          await expect(
            asUser(tx, alice, (as) => call(as, ws)),
            call.toString(),
          ).rejects.toThrow(/Only the Owner and Admins/);
        await expect(
          asAnon(tx, (as) => call(as, b.id)),
          call.toString(),
        ).rejects.toThrow(DENIED);
      }
      await expect(
        asUser(tx, alice, (as) => as`select public.set_alert_time_zone(${b.id}, 'UTC')`),
      ).rejects.toThrow(/Not a member of this workspace/);
    });
  });

  it('keeps a row from naming one workspace while belonging to another', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { alice, a, bRows } = await twoWorkspaces(tx);
      await expect(
        asUser(
          tx,
          alice,
          (as) => as`insert into public.brands (workspace_id, project_id, name, role)
                     values (${a.id}, ${bRows.projectId}, 'Sneaky', 'rival')`,
        ),
      ).rejects.toThrow(/foreign key/);
    });
  });

  it('gives the anonymous key nothing at all', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      await twoWorkspaces(tx);
      for (const [table, boundary] of Object.entries(BOUNDARIES)) {
        if (boundary.everyoneReads) continue;
        await expect(
          asAnon(tx, (as) => as`select * from ${as('public.' + table)}`),
          table,
        ).rejects.toThrow(DENIED);
      }
      await expect(
        asAnon(tx, (as) => as`select public.create_workspace('agency', 'x', 'IN')`),
      ).rejects.toThrow(DENIED);
      await expect(asAnon(tx, (as) => as`select public.accept_invite('x')`)).rejects.toThrow(DENIED);
    });
  });
});

describe('workspaces (SP-03)', () => {
  it('makes the creator the Owner and logs the creation', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await createUser(tx, 'alice');
      const ws = await createWorkspace(tx, alice, 'agency', '  Northlight Digital ');
      const members = await asUser(tx, alice, (as) => as`select user_id, role from public.members`);
      expect(members).toEqual([{ user_id: alice.id, role: 'owner' }]);
      const [row] = await tx`select name, billing_country, status from public.workspaces where id = ${ws.id}`;
      expect(row).toEqual({ name: 'Northlight Digital', billing_country: 'IN', status: 'active' });
      const log =
        await tx`select action, actor_id from public.audit_log where workspace_id = ${ws.id} order by id`;
      expect(log).toEqual([
        { action: 'member.added', actor_id: alice.id },
        { action: 'workspace.created', actor_id: alice.id },
      ]);
    });
  });

  it('lets a brand workspace hold exactly one project', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const tom = await createUser(tx, 'tom');
      const brand = await createWorkspace(tx, tom, 'brand', 'Brindle Pet Foods');
      const add = (name: string) =>
        asUser(
          tx,
          tom,
          (as) => as`insert into public.projects (workspace_id, brand_name, market, language)
                     values (${brand.id}, ${name}, 'UK', 'en')`,
        );
      await add('Brindle Pet Foods');
      await expect(add('A second brand')).rejects.toThrow(/exactly one project/);
      // The rule holds for the service role and the seed too, not only for people.
      await expect(
        tx.savepoint(
          (sp) => sp`insert into public.projects (workspace_id, brand_name, market, language)
                     values (${brand.id}, 'Seeded', 'UK', 'en')`,
        ),
      ).rejects.toThrow(/exactly one project/);

      const priya = await createUser(tx, 'priya');
      const agency = await createWorkspace(tx, priya, 'agency', 'Northlight Digital');
      for (const name of ['Corvana CRM', 'Halvora Skincare']) {
        await asUser(
          tx,
          priya,
          (as) => as`insert into public.projects (workspace_id, brand_name, market, language)
                     values (${agency.id}, ${name}, 'IN', 'en')`,
        );
      }
    });
  });
});

describe('roles (SP-04, section 4.3)', () => {
  async function team(tx: Tx) {
    const owner = await createUser(tx, 'owner');
    const admin = await createUser(tx, 'admin');
    const member = await createUser(tx, 'member');
    const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital');
    await tx`insert into public.members (workspace_id, user_id, role) values
      (${ws.id}, ${admin.id}, 'admin'), (${ws.id}, ${member.id}, 'member')`;
    return { owner, admin, member, ws };
  }

  it('keeps Members from inviting, seeing the team, the invites or the audit log', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { member, ws } = await team(tx);
      await expect(
        asUser(
          tx,
          member,
          (as) => as`insert into public.invites (workspace_id, email, role, token_hash)
                     values (${ws.id}, 'friend@example.com', 'member', ${sha256Hex('friend')})`,
        ),
      ).rejects.toThrow(RLS);
      expect(await asUser(tx, member, (as) => as`select user_id from public.members`)).toEqual([
        { user_id: member.id },
      ]);
      expect(await asUser(tx, member, (as) => as`select * from public.invites`)).toHaveLength(0);
      expect(await asUser(tx, member, (as) => as`select * from public.audit_log`)).toHaveLength(0);
      const promoted = await asUser(
        tx,
        member,
        (as) => as`update public.members set role = 'admin' where user_id = ${member.id}`,
      );
      expect(promoted.count).toBe(0);
      await expect(
        asUser(tx, member, (as) => as`select public.request_workspace_deletion(${ws.id})`),
      ).rejects.toThrow(/Only the workspace Owner/);
    });
  });

  it('lets Members work on projects', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { member, ws } = await team(tx);
      const rows = await fillWorkspace(tx, member, ws.id, { invite: false });
      expect(rows.promptId).toBeTruthy();
    });
  });

  it('keeps Admins from removing or demoting the Owner, or making anyone Owner', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, admin, member, ws } = await team(tx);
      const removed = await asUser(
        tx,
        admin,
        (as) => as`delete from public.members where workspace_id = ${ws.id} and user_id = ${owner.id}`,
      );
      expect(removed.count).toBe(0);
      const demoted = await asUser(
        tx,
        admin,
        (as) => as`update public.members set role = 'member' where user_id = ${owner.id}`,
      );
      expect(demoted.count).toBe(0);
      await expect(
        asUser(tx, admin, (as) => as`update public.members set role = 'owner' where user_id = ${member.id}`),
      ).rejects.toThrow(RLS);
      await expect(
        asUser(
          tx,
          admin,
          (as) => as`update public.members set user_id = ${admin.id} where user_id = ${member.id}`,
        ),
      ).rejects.toThrow(DENIED);
      await expect(
        asUser(tx, admin, (as) => as`select public.request_workspace_deletion(${ws.id})`),
      ).rejects.toThrow(/Only the workspace Owner/);
    });
  });

  it('lets Admins set roles and remove people, and logs each change', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, admin, member, ws } = await team(tx);
      const changed = await asUser(
        tx,
        admin,
        (as) => as`update public.members set role = 'admin' where user_id = ${member.id}`,
      );
      expect(changed.count).toBe(1);
      const removed = await asUser(
        tx,
        owner,
        (as) => as`delete from public.members where workspace_id = ${ws.id} and user_id = ${member.id}`,
      );
      expect(removed.count).toBe(1);
      const log = await asUser(
        tx,
        owner,
        (as) => as`select action, actor_id, entity_id, details from public.audit_log
                   where workspace_id = ${ws.id} and action in ('member.role_changed', 'member.removed') order by id`,
      );
      expect(log).toEqual([
        {
          action: 'member.role_changed',
          actor_id: admin.id,
          entity_id: member.id,
          details: { from: 'member', to: 'admin' },
        },
        { action: 'member.removed', actor_id: owner.id, entity_id: member.id, details: { role: 'admin' } },
      ]);
    });
  });
});

describe('invites (SP-06, section 4.5)', () => {
  async function invite(
    tx: Tx,
    by: TestUser,
    workspaceId: string,
    email: string,
    role: string,
    token: string,
  ) {
    await asUser(
      tx,
      by,
      (as) => as`insert into public.invites (workspace_id, email, role, token_hash)
                 values (${workspaceId}, ${email}, ${role}, ${sha256Hex(token)})`,
    );
  }
  const accept = (tx: Tx, user: TestUser, token: string) =>
    asUser(tx, user, async (as) => {
      const [row] = await as<
        { workspace_id: string }[]
      >`select public.accept_invite(${token}) as workspace_id`;
      return row?.workspace_id;
    });

  it('adds the invited person with the invited role, once, and logs it', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const arjun = await createUser(tx, 'arjun');
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital');
      await invite(tx, owner, ws.id, arjun.email, 'admin', 'token-for-arjun');

      const [row] = await tx<{ days: number; invited_by: string }[]>`
        select extract(day from expires_at - created_at)::int as days, invited_by
        from public.invites where workspace_id = ${ws.id}`;
      expect(row).toEqual({ days: 7, invited_by: owner.id });

      expect(await accept(tx, arjun, 'token-for-arjun')).toBe(ws.id);
      const [member] = await tx`select role, invited_by from public.members where user_id = ${arjun.id}`;
      expect(member).toEqual({ role: 'admin', invited_by: owner.id });
      await expect(accept(tx, arjun, 'token-for-arjun')).rejects.toThrow(/already been used/);

      const log = await tx<{ action: string }[]>`
        select action from public.audit_log where workspace_id = ${ws.id} order by id`;
      expect(log.map((entry) => entry.action)).toEqual([
        'member.added',
        'workspace.created',
        'invite.sent',
        'member.added',
        'invite.accepted',
      ]);
    });
  });

  it('refuses expired invites, other people, unknown tokens and owner invites', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const sana = await createUser(tx, 'sana');
      const stranger = await createUser(tx, 'stranger');
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital');
      await invite(tx, owner, ws.id, sana.email, 'member', 'token-for-sana');

      await expect(accept(tx, stranger, 'token-for-sana')).rejects.toThrow(/different email/);
      await expect(accept(tx, sana, 'not-a-token')).rejects.toThrow(/not valid/);

      await tx`update public.invites set expires_at = now() - interval '1 second' where workspace_id = ${ws.id}`;
      await expect(accept(tx, sana, 'token-for-sana')).rejects.toThrow(/expired/);

      await expect(invite(tx, owner, ws.id, 'boss@example.com', 'owner', 'x')).rejects.toThrow(
        /invites_role_not_owner/,
      );
      await expect(
        asUser(
          tx,
          owner,
          (as) => as`insert into public.invites (workspace_id, email, role, token_hash, expires_at)
                     values (${ws.id}, 'late@example.com', 'member', ${sha256Hex('late')}, now() + interval '1 year')`,
        ),
      ).rejects.toThrow(DENIED);
    });
  });

  it('restarts the seven days when the link is sent again, and logs resends and cancellations', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const rohan = await createUser(tx, 'rohan');
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital');
      await invite(tx, owner, ws.id, rohan.email, 'member', 'first-link');
      await tx`update public.invites set expires_at = now() - interval '1 day' where workspace_id = ${ws.id}`;

      await asUser(
        tx,
        owner,
        (as) =>
          as`update public.invites set token_hash = ${sha256Hex('second-link')} where workspace_id = ${ws.id}`,
      );
      await expect(accept(tx, rohan, 'first-link')).rejects.toThrow(/not valid/);
      expect(await accept(tx, rohan, 'second-link')).toBe(ws.id);

      await invite(tx, owner, ws.id, 'kabir@example.com', 'member', 'kabir-link');
      const cancelled = await asUser(
        tx,
        owner,
        (as) => as`delete from public.invites where email = 'kabir@example.com'`,
      );
      expect(cancelled.count).toBe(1);

      const log = await tx<{ action: string }[]>`
        select action from public.audit_log where workspace_id = ${ws.id} and entity = 'invite' order by id`;
      expect(log.map((entry) => entry.action)).toEqual([
        'invite.sent',
        'invite.resent',
        'invite.accepted',
        'invite.sent',
        'invite.cancelled',
      ]);
    });
  });
});

describe('prompt history (F2-20)', () => {
  it('turns a text edit into a new version and keeps the old one readable', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await createUser(tx, 'alice');
      const ws = await createWorkspace(tx, alice, 'agency', 'Northlight Digital');
      const { promptId } = await fillWorkspace(tx, alice, ws.id);

      const [next] = await asUser(
        tx,
        alice,
        (as) => as<{ id: string; version: number; supersedes_id: string; text: string }[]>`
          select id, version, supersedes_id, text
          from public.edit_prompt_text(${promptId}, '  best crm software for startups in india ', false)`,
      );
      expect(next).toMatchObject({
        version: 2,
        supersedes_id: promptId,
        text: 'best crm software for startups in india',
      });

      const versions = await asUser(
        tx,
        alice,
        (as) => as`select version, text, superseded_at is not null as superseded
                   from public.prompts where workspace_id = ${ws.id} order by version`,
      );
      expect(versions).toEqual([
        { version: 1, text: 'best crm for small business in india', superseded: true },
        { version: 2, text: 'best crm software for startups in india', superseded: false },
      ]);

      await expect(
        asUser(tx, alice, (as) => as`select public.edit_prompt_text(${promptId}, 'again', false)`),
      ).rejects.toThrow(/current version/);
      await expect(
        asUser(tx, alice, (as) => as`update public.prompts set text = 'in place' where id = ${next!.id}`),
      ).rejects.toThrow(DENIED);
      await expect(
        asUser(tx, alice, (as) => as`delete from public.prompts where id = ${next!.id}`),
      ).rejects.toThrow(DENIED);
      // Even the service role cannot rewrite history.
      await expect(
        tx.savepoint((sp) => sp`update public.prompts set text = 'in place' where id = ${next!.id}`),
      ).rejects.toThrow(/edit_prompt_text/);
      await expect(
        tx.savepoint((sp) => sp`update public.prompts set status = 'paused' where id = ${promptId}`),
      ).rejects.toThrow(/read-only/);
      const paused = await asUser(
        tx,
        alice,
        (as) => as`update public.prompts set status = 'paused' where id = ${next!.id}`,
      );
      expect(paused.count).toBe(1);
    });
  });
});

describe('workspace deletion (SP-33, section 4.6)', () => {
  it('lets only the Owner schedule it after 30 days notice, logs it, and lets them cancel', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital');
      const [scheduled] = await asUser(
        tx,
        owner,
        (as) => as<{ status: string; days: number }[]>`
          select status, extract(day from deletion_scheduled_for - deletion_requested_at)::int as days
          from public.request_workspace_deletion(${ws.id})`,
      );
      expect(scheduled).toEqual({ status: 'deletion_scheduled', days: 30 });
      await expect(
        asUser(tx, owner, (as) => as`select public.request_workspace_deletion(${ws.id})`),
      ).rejects.toThrow(/already scheduled/);

      const [cancelled] = await asUser(
        tx,
        owner,
        (as) => as<{ status: string }[]>`select status from public.cancel_workspace_deletion(${ws.id})`,
      );
      expect(cancelled?.status).toBe('active');

      const log = await asUser(
        tx,
        owner,
        (as) => as<{ action: string; actor_id: string }[]>`
          select action, actor_id from public.audit_log
          where workspace_id = ${ws.id} and entity = 'workspace' order by id`,
      );
      expect(log).toEqual([
        { action: 'workspace.created', actor_id: owner.id },
        { action: 'workspace.deletion_requested', actor_id: owner.id },
        { action: 'workspace.deletion_cancelled', actor_id: owner.id },
      ]);
    });
  });
});

describe('the audit log (SP-32)', () => {
  it('cannot be written, changed or emptied by anyone', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital');
      await expect(
        asUser(
          tx,
          owner,
          (as) =>
            as`insert into public.audit_log (workspace_id, action, entity) values (${ws.id}, 'forged', 'x')`,
        ),
      ).rejects.toThrow(DENIED);
      await expect(asUser(tx, owner, (as) => as`delete from public.audit_log`)).rejects.toThrow(DENIED);
      await expect(
        tx.savepoint((sp) => sp`delete from public.audit_log where workspace_id = ${ws.id}`),
      ).rejects.toThrow(/append-only/);
      await expect(tx.savepoint((sp) => sp`update public.audit_log set action = 'x'`)).rejects.toThrow(
        /append-only/,
      );
      // Emptying it runs the same refusal, from a trigger before TRUNCATE. The statement itself would
      // first wait for an exclusive lock on the table, and while the other packages' tests share this
      // database every write to the log would queue behind it, so the trigger is read from the catalog.
      expect(
        await tx<{ tgname: string; proname: string; tgenabled: string; before: boolean }[]>`
          select t.tgname, p.proname, t.tgenabled, (t.tgtype & 2) <> 0 as before
          from pg_trigger t join pg_proc p on p.oid = t.tgfoid
          where t.tgrelid = 'public.audit_log'::regclass and (t.tgtype & 32) <> 0`,
      ).toEqual([
        { tgname: 'audit_log_no_truncate', proname: 'refuse_audit_change', tgenabled: 'O', before: true },
      ]);
    });
  });
});

describe('consents (SP-33)', () => {
  it('belong to the person who gave them', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await createUser(tx, 'alice');
      const bob = await createUser(tx, 'bob');
      await asUser(
        tx,
        alice,
        (as) =>
          as`insert into public.consents (document, version) values ('terms', '2026-12-14'), ('privacy', '2026-12-14')`,
      );
      const mine = await asUser(
        tx,
        alice,
        (as) => as`select user_id, document, version from public.consents`,
      );
      expect(mine).toHaveLength(2);
      expect(mine.every((row) => row.user_id === alice.id)).toBe(true);
      expect(await asUser(tx, bob, (as) => as`select * from public.consents`)).toHaveLength(0);
    });
  });
});
