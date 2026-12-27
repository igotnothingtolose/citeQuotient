import { readFileSync } from 'node:fs';
import {
  CHECKOUT_KINDS,
  CHECKOUT_PROBLEMS,
  CHECKOUT_STATES,
  COLLECTIONS,
  CURRENCIES,
  GSTIN_STATUSES,
  INTERVALS,
  MANDATE_LIVES,
  PROVIDERS as BILLING_PROVIDERS,
  SUBSCRIPTION_STATUSES,
  TAX_TREATMENTS,
} from '@cq/billing';
import { LEGAL_DOCUMENTS } from '@cq/config/legal';
import {
  ALERT_CADENCES,
  ALERT_CHANNELS,
  ALERT_CLOSINGS,
  ALERT_NOTICE_STATES,
  ALERT_RULES,
  ALERT_TELLINGS,
  ANSWER_STATUSES,
  CITATION_CLASSES,
  CLIENT_LINK_KINDS,
  DELIVERY_STATES,
  ENGINES,
  EXTRACTION_STATUSES,
  FACT_FIELDS,
  LANGUAGES,
  LLM_PROVIDERS,
  LLM_TIMINGS,
  MARKETS,
  METRIC_GRAINS,
  METRIC_NAMES,
  METRIC_STATES,
  NOISE_METRICS,
  PLAN_AUDIENCES,
  PLAN_KINDS,
  PROVIDER_QUEUES,
  PROVIDERS,
  RECIPIENT_PAUSES,
  REPORT_KINDS,
  REPORT_SEND_DAYS,
  REPORT_STATES,
  REPORT_TRIGGERS,
  SOURCE_SUBTYPES,
  VERDICTS,
  VIEW_SECTIONS,
} from '@cq/core';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import * as schema from '../src/schema';
import { MIGRATIONS_DIR, migrationFiles } from './paths';

const tables = (Object.values(schema) as unknown[])
  .filter((value): value is PgTable => value instanceof PgTable)
  .map((table) => getTableConfig(table));
const migrations = migrationFiles()
  .map((file) => readFileSync(`${MIGRATIONS_DIR}${file}`, 'utf8'))
  .join('\n');

const STEP_03 = [
  'audit_log',
  'brand_aliases',
  'brands',
  'consents',
  'facts',
  'invites',
  'members',
  'project_domains',
  'projects',
  'prompts',
  'rival_domains',
  'workspaces',
];

/** Step 04's tables that a workspace owns: its checks, its links to shared answers, its usage. */
const STEP_04_WORKSPACE = ['answer_links', 'checks', 'usage_events'];

/**
 * Step 04's tables that belong to no workspace: answers are shared across customers (SP-16) and
 * reached through `answer_links`; the rest are the workers' and the founders' (SP-31).
 */
const STEP_04_SHARED = [
  'answers',
  'dead_letters',
  'ops_alerts',
  'ops_flags',
  'ops_snapshots',
  'page_fetches',
  'pages',
  'platform_admins',
  'robots_cache',
  'tasks',
];

/** Step 05's tables that a workspace owns: its extractions, its domain labels, its recomputes. */
const STEP_05_WORKSPACE = ['extraction_recomputes', 'extractions', 'project_domain_labels'];

/** Step 05's tables for the workers alone: the shared domain cache and the provider batches. */
const STEP_05_SHARED = ['domain_classes', 'llm_batches'];

/** Step 06's tables that a workspace owns: its metric values and the requests that compute them. */
const STEP_06_WORKSPACE = ['metric_requests', 'metric_values'];

/** Step 06's platform-wide noise parameters, from every workspace's answers (no workspace data). */
const STEP_06_SHARED = ['noise_params'];

/** Step 07's guided-setup requests to the worker, which a workspace owns. */
const STEP_07_WORKSPACE = ['setup_requests'];

/** Step 07's plans: prices and limits, the same for everyone (F8-20). */
const STEP_07_SHARED = ['plans'];

/** Step 08's weekly slot of each tracked question, across workspaces: the scheduler's alone (F2-07, SP-16). */
const STEP_08_SHARED = ['schedule_slots'];

/** Step 09's links a client opens one answer of a project with, without an account (section 4.4). */
const STEP_09_WORKSPACE = ['client_links', 'screenshots'];

/** Step 10's instant audits, and the branding their reports carry (F1-13). */
const STEP_10_WORKSPACE = ['audits', 'workspace_branding'];

/** Step 11's names a project ignores, and the days its rivals changed (F4-08, F4-12). */
const STEP_11_WORKSPACE = ['ignored_names', 'rival_changes'];

/** Step 11's global ignore list, which the founders keep for every project (F4-08). */
const STEP_11_SHARED = ['global_ignored_names'];

/** Step 12's cited sites and pages, the client's site checks, the fix list and what the worker is asked for. */
const STEP_12_WORKSPACE = [
  'cited_sites',
  'fix_targets',
  'fixes',
  'site_checks',
  'source_pages',
  'source_requests',
  'source_snapshots',
];

/** Step 13's client reports: when they go out, to whom, the reports themselves and each email (F6). */
const STEP_13_WORKSPACE = ['client_reports', 'report_deliveries', 'report_recipients', 'report_schedules'];

/** Step 14's alerts: how each project is watched, what the rules found, who was told, and Slack (F7). */
const STEP_14_WORKSPACE = [
  'alert_checks',
  'alert_notices',
  'alert_recipients',
  'alert_settings',
  'alerts',
  'slack_connections',
];

/** Step 15's billing: what each workspace is on and pays (F8). */
const STEP_15_WORKSPACE = [
  'billing_details',
  'billing_notices',
  'checkouts',
  'credit_notes',
  'data_exports',
  'founding_places',
  'invoices',
  'payments',
  'refunds',
  'subscriptions',
];

/**
 * Step 15's annual and founding prices, the same for everyone (F8-11, F8-20), our own company's details, and
 * what the worker keeps of the payment provider: its prices and its messages.
 */
const STEP_15_SHARED = [
  'monthly_books',
  'plan_prices',
  'provider_prices',
  'seller_details',
  'seller_luts',
  'webhook_events',
];

const SHARED = [
  ...STEP_04_SHARED,
  ...STEP_05_SHARED,
  ...STEP_06_SHARED,
  ...STEP_07_SHARED,
  ...STEP_08_SHARED,
  ...STEP_11_SHARED,
  ...STEP_15_SHARED,
];

const columnsOf = (name: string) =>
  tables.find((table) => table.name === name)?.columns.map((column) => column.name) ?? [];

describe('the schema (steps 03 to 15)', () => {
  it('has the tables the steps list', () => {
    expect(tables.map((table) => table.name).sort()).toEqual(
      [
        ...STEP_03,
        ...STEP_04_WORKSPACE,
        ...STEP_05_WORKSPACE,
        ...STEP_06_WORKSPACE,
        ...STEP_07_WORKSPACE,
        ...STEP_09_WORKSPACE,
        ...STEP_10_WORKSPACE,
        ...STEP_11_WORKSPACE,
        ...STEP_12_WORKSPACE,
        ...STEP_13_WORKSPACE,
        ...STEP_14_WORKSPACE,
        ...STEP_15_WORKSPACE,
        ...SHARED,
      ].sort(),
    );
  });

  it('puts workspace_id on every table a workspace owns; consents belong to a person', () => {
    for (const table of tables.filter((t) => !SHARED.includes(t.name))) {
      const key = table.name === 'workspaces' ? 'id' : table.name === 'consents' ? 'user_id' : 'workspace_id';
      expect(
        table.columns.map((column) => column.name),
        table.name,
      ).toContain(key);
    }
    for (const name of SHARED) expect(columnsOf(name), name).not.toContain('workspace_id');
  });

  it('stores the model label, capture time and raw file on every answer (SP-36, SP-12)', () => {
    expect(columnsOf('answers')).toEqual(
      expect.arrayContaining(['model_label', 'captured_at', 'raw_object_key', 'engine', 'status']),
    );
  });

  it('keeps every cost in whole micros with its currency (S04-02)', () => {
    const costed = tables.filter((table) => table.columns.some((column) => column.name === 'cost_micros'));
    expect(costed.map((table) => table.name).sort()).toEqual([
      'answers',
      'audits',
      'extractions',
      'page_fetches',
      'pages',
      'screenshots',
      'tasks',
      'usage_events',
    ]);
    for (const table of costed) {
      const cost = table.columns.find((column) => column.name === 'cost_micros')!;
      expect(cost.getSQLType(), table.name).toBe('bigint');
      expect(columnsOf(table.name), table.name).toContain('currency');
    }
  });

  it('takes engines, providers, answer statuses and queues from @cq/core', () => {
    expect(schema.engine.enumValues).toEqual([...ENGINES]);
    expect(schema.provider.enumValues).toEqual([...PROVIDERS]);
    expect(schema.answerStatus.enumValues).toEqual([...ANSWER_STATUSES]);
    expect(schema.providerQueue.enumValues).toEqual([...PROVIDER_QUEUES]);
  });

  it('takes extraction statuses, timings, providers, source classes and fact fields from @cq/core', () => {
    expect(schema.extractionStatus.enumValues).toEqual([...EXTRACTION_STATUSES]);
    expect(schema.llmTiming.enumValues).toEqual([...LLM_TIMINGS]);
    expect(schema.llmProvider.enumValues).toEqual([...LLM_PROVIDERS]);
    expect(schema.citationClass.enumValues).toEqual([...CITATION_CLASSES]);
    expect(schema.sourceSubtype.enumValues).toEqual([...SOURCE_SUBTYPES]);
    expect(schema.factField.enumValues).toEqual([...FACT_FIELDS]);
  });

  it('takes metric names, grains, states, verdicts and noise metrics from @cq/core (SP-34)', () => {
    expect(schema.metricName.enumValues).toEqual([...METRIC_NAMES]);
    expect(schema.metricGrain.enumValues).toEqual([...METRIC_GRAINS]);
    expect(schema.metricState.enumValues).toEqual([...METRIC_STATES]);
    expect(schema.metricVerdict.enumValues).toEqual([...VERDICTS]);
    expect(schema.noiseMetric.enumValues).toEqual([...NOISE_METRICS]);
    expect(schema.noiseEngine.enumValues).toEqual([...ENGINES, 'all']);
  });

  it('stores every metric with what it is based on and the model labels behind it (DR-02, SP-35, SP-36)', () => {
    expect(columnsOf('metric_values')).toEqual(
      expect.arrayContaining([
        'value',
        'state',
        'numerator',
        'denominator',
        'range_low',
        'range_high',
        'bootstrap_low',
        'interval_low',
        'runs',
        'n_valid',
        'n_requested',
        'coverage',
        'model_labels',
        'model_label',
        'verdict',
        'noise_band',
      ]),
    );
    expect(columnsOf('noise_params')).toEqual(
      expect.arrayContaining([
        'engine',
        'metric',
        'rho',
        'sigma',
        'rho_clusters',
        'sigma_changes',
        'estimated_at',
      ]),
    );
  });

  it('keeps what a recompute needs on every extraction (section 4.4)', () => {
    expect(columnsOf('extractions')).toEqual(
      expect.arrayContaining([
        'extractor_version',
        'llm_model',
        'status',
        'llm',
        'facts_hash',
        'cost_micros',
      ]),
    );
  });

  it('enables row-level security on every table in a migration (SP-05)', () => {
    for (const table of tables) {
      expect(migrations, table.name).toContain(`alter table public.${table.name} enable row level security;`);
    }
  });

  it('stores consent to exactly the documents the app asks people to agree to (SP-33)', () => {
    expect([...schema.consentDocument.enumValues].sort()).toEqual([...LEGAL_DOCUMENTS].sort());
  });

  it('takes markets and languages from the Phase 1 scope in @cq/core (SC-03)', () => {
    expect(schema.market.enumValues).toEqual([...MARKETS]);
    expect(schema.language.enumValues).toEqual([...LANGUAGES]);
  });

  it('takes the kinds, days and states of client reports from @cq/core (F6-03 to F6-06, F6-12, F6-14)', () => {
    expect(schema.reportKind.enumValues).toEqual([...REPORT_KINDS]);
    expect(schema.reportSendDay.enumValues).toEqual([...REPORT_SEND_DAYS]);
    expect(schema.reportState.enumValues).toEqual([...REPORT_STATES]);
    expect(schema.reportTrigger.enumValues).toEqual([...REPORT_TRIGGERS]);
    expect(schema.deliveryState.enumValues).toEqual([...DELIVERY_STATES]);
    expect(schema.recipientPause.enumValues).toEqual([...RECIPIENT_PAUSES]);
    expect(schema.clientLinkKind.enumValues).toEqual([...CLIENT_LINK_KINDS]);
    expect(schema.viewSection.enumValues).toEqual([...VIEW_SECTIONS]);
  });

  it('takes the rules, closings and messages of alerts from @cq/core (F7-02 to F7-05, F7-11)', () => {
    expect(schema.alertRule.enumValues).toEqual([...ALERT_RULES]);
    expect(schema.alertCadence.enumValues).toEqual([...ALERT_CADENCES]);
    expect(schema.alertClosing.enumValues).toEqual([...ALERT_CLOSINGS]);
    expect(schema.alertTelling.enumValues).toEqual([...ALERT_TELLINGS]);
    expect(schema.alertChannel.enumValues).toEqual([...ALERT_CHANNELS]);
    expect(schema.alertNoticeState.enumValues).toEqual([...ALERT_NOTICE_STATES]);
  });

  it('takes the states, currencies and intervals of billing from @cq/billing (F8-18)', () => {
    expect(schema.subscriptionStatus.enumValues).toEqual([...SUBSCRIPTION_STATUSES]);
    expect(schema.billingCurrency.enumValues).toEqual([...CURRENCIES]);
    expect(schema.billingInterval.enumValues).toEqual([...INTERVALS]);
    expect(schema.billingProvider.enumValues).toEqual([...BILLING_PROVIDERS]);
    expect(schema.billingCollection.enumValues).toEqual([...COLLECTIONS]);
    expect(schema.checkoutKind.enumValues).toEqual([...CHECKOUT_KINDS]);
    expect(schema.checkoutState.enumValues).toEqual([...CHECKOUT_STATES]);
    expect(schema.checkoutProblem.enumValues).toEqual([...CHECKOUT_PROBLEMS]);
    expect(schema.mandateLife.enumValues).toEqual([...MANDATE_LIVES]);
    expect(schema.taxTreatment.enumValues).toEqual([...TAX_TREATMENTS]);
    expect(schema.gstinStatus.enumValues).toEqual([...GSTIN_STATUSES]);
  });

  it('holds plans as data: prices in minor units per currency, limits, and the kinds from @cq/core (F8-20)', () => {
    expect(schema.planKind.enumValues).toEqual([...PLAN_KINDS]);
    expect(schema.planAudience.enumValues).toEqual([...PLAN_AUDIENCES]);
    expect(columnsOf('plans')).toEqual(
      expect.arrayContaining([
        'price_inr_minor',
        'price_usd_minor',
        'price_gbp_minor',
        'projects_limit',
        'prompts_limit',
        'daily_prompts_limit',
        'audits_limit',
        'tracking',
        'white_label',
        'days',
      ]),
    );
    expect(columnsOf('workspaces')).toEqual(
      expect.arrayContaining(['plan_id', 'plan_started_at', 'plan_ends_at', 'custom_limits']),
    );
    // The rows themselves are data, written by a migration rather than by code (R-23).
    for (const id of ['free', 'brand', 'starter', 'growth', 'scale', 'trial', 'pilot']) {
      expect(migrations).toMatch(new RegExp(`\\('${id}', '`));
    }
  });

  it('keeps prompt history in the table itself (F2-20)', () => {
    const prompts = getTableConfig(schema.prompts).columns.map((column) => column.name);
    expect(prompts).toEqual(expect.arrayContaining(['version', 'supersedes_id', 'superseded_at']));
  });
});
