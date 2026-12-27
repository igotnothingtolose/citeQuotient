import {
  CHECKOUT_KINDS,
  CHECKOUT_PROBLEMS,
  CHECKOUT_STATES,
  COLLECTIONS,
  CURRENCIES,
  GSTIN_STATUSES,
  INTERVALS,
  MANDATE_LIVES,
  NOTICE_KINDS,
  PROVIDERS as BILLING_PROVIDERS,
  SUBSCRIPTION_STATUSES,
  TAX_TREATMENTS,
} from '@cq/billing';
import {
  ALERT_CADENCES,
  ALERT_CHANNELS,
  ALERT_CLOSINGS,
  ALERT_NOTICE_STATES,
  ALERT_RULES,
  ALERT_TELLINGS,
  ANSWER_STATUSES,
  AUDIT_MAX_QUESTIONS,
  AUDIT_MAX_RIVALS,
  AUDIT_MIN_QUESTIONS,
  AUDIT_PDF_STATES,
  AUDIT_STATES,
  CITATION_CLASSES,
  CITATION_KINDS,
  CLIENT_LINK_KINDS,
  DEFAULT_QUIET_FROM,
  DELIVERY_STATES,
  ENGINES,
  EXTRACTION_STATUSES,
  FACT_FIELDS,
  FIX_PRIORITIES,
  FIX_STATUSES,
  FIX_TYPES,
  LANGUAGES,
  LLM_PROVIDERS,
  LLM_TIMINGS,
  MARKETS,
  METRIC_GRAINS,
  METRIC_NAMES,
  METRIC_STATES,
  NOISE_METRICS,
  PAGE_DECIDERS,
  PAGE_VERDICTS,
  PLAN_AUDIENCES,
  PLAN_KINDS,
  PROVIDER_QUEUES,
  PROVIDERS,
  RECIPIENT_PAUSES,
  REPORT_KINDS,
  REPORT_SEND_DAYS,
  REPORT_STATES,
  REPORT_TRIGGERS,
  SOURCE_REQUEST_KINDS,
  SOURCE_SUBTYPES,
  VERDICTS,
  VIEW_SECTIONS,
} from '@cq/core';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { authUsers } from 'drizzle-orm/supabase';

/*
 * The core schema of step 03 (section 4.2): workspaces, people and the project data every feature
 * builds on. Row-level security, the membership helpers and the history and audit triggers are
 * hand-written SQL in supabase/migrations (`pnpm db:generate --custom`), because Drizzle does not
 * write functions or triggers.
 *
 * Conventions (decision S03-02):
 * - Column keys are the database names (snake_case), so a row typed from this schema has the same
 *   shape as the row the Supabase Data API returns to the web app.
 * - Times are `timestamptz` read as ISO strings, as the Data API returns them; all times are UTC.
 * - Every table carries `workspace_id`, so each row-level security policy is one membership check
 *   (SP-05). Child tables reference their parent through (parent id, workspace_id), so a row can
 *   never name one workspace while belonging to another.
 */

const at = () => timestamp({ withTimezone: true, mode: 'string' });
const createdAt = () => at().notNull().defaultNow();

/** Lower-case host names with at least one dot; internationalised names in their xn-- form. */
const HOST_NAME = String.raw`^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$`;
/** A plausible email address: something, one @, a host name with a dot. Delivery proves the rest. */
const EMAIL = String.raw`^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$`;
/** The 15 characters of a GSTIN; its check character is `checkGstin`'s (packages/billing). */
const GSTIN = '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$';
/** An IANA time zone's name, such as `Asia/Kolkata`. */
const TIME_ZONE = '^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)*$';

// Enums -------------------------------------------------------------------------------------------

export const workspaceType = pgEnum('workspace_type', ['agency', 'brand']);
export const workspaceStatus = pgEnum('workspace_status', ['active', 'deletion_scheduled']);
export const memberRole = pgEnum('member_role', ['owner', 'admin', 'member']);
export const memberStatus = pgEnum('member_status', ['active', 'suspended']);
export const market = pgEnum('market', MARKETS);
export const language = pgEnum('language', LANGUAGES);
export const projectStatus = pgEnum('project_status', ['active', 'paused', 'archived']);
/** A client's project, or the hidden one an instant audit keeps its questions and answers in (step 10). */
export const projectKind = pgEnum('project_kind', ['tracking', 'audit']);
/** Outcomes of step 07's domain check (F8-02); "not_checked" until it runs (SP-35). */
export const domainCheckStatus = pgEnum('domain_check_status', [
  'not_checked',
  'live',
  'bot_protected',
  'parked',
  'unreachable',
]);
export const brandRole = pgEnum('brand_role', ['client', 'rival']);
/** Who named the brand: a person, the client's website, AI answers, or a file import (the demo data). */
export const brandSource = pgEnum('brand_source', ['user', 'website', 'answers', 'import']);
export const aliasScript = pgEnum('alias_script', ['latin', 'devanagari']);
export const factField = pgEnum('fact_field', FACT_FIELDS);
export const factSource = pgEnum('fact_source', ['website', 'user']);
export const promptIntent = pgEnum('prompt_intent', ['discovery', 'comparison', 'problem', 'price', 'brand']);
export const promptSchedule = pgEnum('prompt_schedule', ['weekly', 'daily']);
export const promptStatus = pgEnum('prompt_status', ['active', 'paused']);
export const consentDocument = pgEnum('consent_document', ['terms', 'privacy']);
/** What a plan is (step 07 section 4.3): free, paid, a custom deal, the trial or a pilot. */
export const planKind = pgEnum('plan_kind', PLAN_KINDS);
export const planAudience = pgEnum('plan_audience', PLAN_AUDIENCES);

// Workspaces and people ---------------------------------------------------------------------------

/**
 * The plans and their limits, held as data so prices and limits change without code (step 07
 * section 4.3; F8-20, R-23, FD-02). Prices are monthly, in minor units (paise, cents, pence), before
 * GST; GBP prices stay empty until the founders set them (gap G3). A null limit is not limited:
 * Agency Scale's limits are set per deal, on the workspace.
 */
export const plans = pgTable(
  'plans',
  {
    id: text().primaryKey(),
    name: text().notNull(),
    kind: planKind().notNull(),
    audience: planAudience().notNull(),
    sort: smallint().notNull(),
    /** Listed on the public /pricing page. */
    is_public: boolean().notNull().default(false),
    /** A person may choose it at sign-up; paid plans still need payment, which step 15 adds. */
    self_serve: boolean().notNull().default(false),
    price_inr_minor: bigint({ mode: 'number' }),
    price_usd_minor: bigint({ mode: 'number' }),
    price_gbp_minor: bigint({ mode: 'number' }),
    projects_limit: integer(),
    prompts_limit: integer(),
    daily_prompts_limit: integer(),
    /** Audits a month; over the whole trial or pilot for plans that end. */
    audits_limit: integer(),
    /** False for the Free audit plan: audits only, nothing tracked. */
    tracking: boolean().notNull(),
    white_label: boolean().notNull(),
    /** How long a trial or pilot lasts; null for plans that renew. */
    days: smallint(),
    blurb: text().notNull(),
    features: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    created_at: createdAt(),
    updated_at: at().notNull().defaultNow(),
  },
  (t) => [
    check('plans_id_format', sql`${t.id} ~ '^[a-z][a-z0-9_]{1,31}$'`),
    check('plans_name_length', sql`char_length(btrim(${t.name})) between 1 and 60`),
    check(
      'plans_prices_not_negative',
      sql`coalesce(${t.price_inr_minor}, 0) >= 0 and coalesce(${t.price_usd_minor}, 0) >= 0 and coalesce(${t.price_gbp_minor}, 0) >= 0`,
    ),
    check(
      'plans_limits_not_negative',
      sql`coalesce(${t.projects_limit}, 0) >= 0 and coalesce(${t.prompts_limit}, 0) >= 0 and coalesce(${t.daily_prompts_limit}, 0) >= 0 and coalesce(${t.audits_limit}, 0) >= 0`,
    ),
    check(
      'plans_days_for_timed_plans',
      sql`(${t.days} is not null) = (${t.kind} in ('trial', 'pilot')) and coalesce(${t.days}, 1) > 0`,
    ),
  ],
);

/** An agency or a brand account (SP-03), on one plan (step 07). */
export const workspaces = pgTable(
  'workspaces',
  {
    id: uuid().primaryKey().defaultRandom(),
    type: workspaceType().notNull(),
    name: text().notNull(),
    /** ISO 3166-1 alpha-2 code (GB for the United Kingdom); it decides tax and currency in step 15. */
    billing_country: text().notNull(),
    /** Null until the Owner chooses a plan or starts the trial at sign-up (step 07). */
    plan_id: text().references(() => plans.id, { onDelete: 'restrict' }),
    /** When the current plan started: audit allowances count from here, month by month. */
    plan_started_at: at(),
    /** When a trial or pilot ends; then tracking pauses and the data is kept (step 07 section 4.8). */
    plan_ends_at: at(),
    /**
     * Limits the founders set for this workspace over its plan's, for a custom deal such as Agency
     * Scale: `{"projects": 40, "prompts": 600, "daily_prompts": 60, "audits": 30}`, any of them.
     */
    custom_limits: jsonb(),
    status: workspaceStatus().notNull().default('active'),
    /** Set together when the Owner asks for deletion (SP-33); cleared if they cancel. */
    deletion_requested_at: at(),
    deletion_scheduled_for: at(),
    created_at: createdAt(),
  },
  (t) => [
    check('workspaces_name_length', sql`char_length(btrim(${t.name})) between 1 and 120`),
    check('workspaces_billing_country_format', sql`${t.billing_country} ~ '^[A-Z]{2}$'`),
    check(
      'workspaces_deletion_state',
      sql`(${t.status} = 'deletion_scheduled') = (${t.deletion_requested_at} is not null and ${t.deletion_scheduled_for} is not null)`,
    ),
    check(
      'workspaces_plan_dates',
      sql`(${t.plan_id} is not null or (${t.plan_started_at} is null and ${t.plan_ends_at} is null)) and (${t.plan_ends_at} is null or ${t.plan_started_at} is not null)`,
    ),
    check(
      'workspaces_custom_limits_object',
      sql`${t.custom_limits} is null or jsonb_typeof(${t.custom_limits}) = 'object'`,
    ),
    index('workspaces_plan_id_idx').on(t.plan_id),
  ],
);

/** Who belongs to a workspace, and with which role (SP-04). Seats are unlimited. */
export const members = pgTable(
  'members',
  {
    workspace_id: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    user_id: uuid()
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    role: memberRole().notNull(),
    status: memberStatus().notNull().default('active'),
    invited_by: uuid().references(() => authUsers.id, { onDelete: 'set null' }),
    /** The clock their alerts' quiet hours go by (step 14); null until they set one: the workspace's. */
    time_zone: text(),
    created_at: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.workspace_id, t.user_id] }),
    uniqueIndex('members_one_owner')
      .on(t.workspace_id)
      .where(sql`${t.role} = 'owner'`),
    index('members_user_id_idx').on(t.user_id),
    check(
      'members_time_zone',
      sql`${t.time_zone} ~ ${sql.raw(`'${TIME_ZONE}'`)} and char_length(${t.time_zone}) <= 64`,
    ),
  ],
);

/** Invitations by email (SP-06): only a SHA-256 hash of the token is stored; tokens are single-use. */
export const invites = pgTable(
  'invites',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    email: text().notNull(),
    role: memberRole().notNull(),
    token_hash: text().notNull(),
    /** Seven days from sending (step 03 section 4.5); the database sets it, not the caller. */
    expires_at: at()
      .notNull()
      .default(sql`now() + interval '7 days'`),
    accepted_at: at(),
    accepted_by: uuid().references(() => authUsers.id, { onDelete: 'set null' }),
    invited_by: uuid()
      .default(sql`auth.uid()`)
      .references(() => authUsers.id, { onDelete: 'set null' }),
    created_at: createdAt(),
  },
  (t) => [
    uniqueIndex('invites_token_hash_key').on(t.token_hash),
    uniqueIndex('invites_one_pending_per_email')
      .on(t.workspace_id, t.email)
      .where(sql`${t.accepted_at} is null`),
    index('invites_workspace_id_idx').on(t.workspace_id),
    check('invites_role_not_owner', sql`${t.role} <> 'owner'`),
    check(
      'invites_email_format',
      sql`${t.email} = lower(btrim(${t.email})) and ${t.email} ~ ${sql.raw(`'${EMAIL}'`)}`,
    ),
    check('invites_token_hash_format', sql`${t.token_hash} ~ '^[0-9a-f]{64}$'`),
  ],
);

// Projects and what they track (F2-01, F2-02) -----------------------------------------------------

/**
 * One brand tracked in one market and language (F2-01). A brand workspace holds exactly one. An
 * audit has a project of its own, of kind `audit` (step 10): the prospect's brands, questions and
 * extractions live in the same tables as a client's. It is archived from the start, so it is never
 * scheduled, listed or counted against a plan.
 */
export const projects = pgTable(
  'projects',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    brand_name: text().notNull(),
    market: market().notNull(),
    language: language().notNull(),
    status: projectStatus().notNull().default('active'),
    kind: projectKind().notNull().default('tracking'),
    created_at: createdAt(),
  },
  (t) => [
    unique('projects_id_workspace_id_key').on(t.id, t.workspace_id),
    index('projects_workspace_id_idx').on(t.workspace_id),
    check('projects_brand_name_length', sql`char_length(btrim(${t.brand_name})) between 1 and 120`),
    check('projects_audit_archived', sql`${t.kind} <> 'audit' or ${t.status} = 'archived'`),
  ],
);

/** The client's own domains; step 07's domain check fills in the final domain and the status. */
export const projectDomains = pgTable(
  'project_domains',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid().notNull(),
    project_id: uuid().notNull(),
    domain: text().notNull(),
    is_primary: boolean().notNull().default(false),
    final_domain: text(),
    check_status: domainCheckStatus().notNull().default('not_checked'),
    checked_at: at(),
    created_at: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'project_domains_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    uniqueIndex('project_domains_project_domain_key').on(t.project_id, t.domain),
    uniqueIndex('project_domains_one_primary')
      .on(t.project_id)
      .where(sql`${t.is_primary}`),
    check('project_domains_domain_format', sql`${t.domain} ~ ${sql.raw(`'${HOST_NAME}'`)}`),
    check(
      'project_domains_final_domain_format',
      sql`${t.final_domain} is null or ${t.final_domain} ~ ${sql.raw(`'${HOST_NAME}'`)}`,
    ),
  ],
);

/** The client brand of a project and its rivals; sub-brands point at their parent brand. */
export const brands = pgTable(
  'brands',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid().notNull(),
    project_id: uuid().notNull(),
    name: text().notNull(),
    role: brandRole().notNull(),
    parent_brand_id: uuid(),
    source: brandSource().notNull().default('user'),
    created_at: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'brands_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'brands_parent_fk',
      columns: [t.parent_brand_id, t.project_id],
      foreignColumns: [t.id, t.project_id],
    }).onDelete('cascade'),
    unique('brands_id_workspace_id_key').on(t.id, t.workspace_id),
    unique('brands_id_project_id_key').on(t.id, t.project_id),
    uniqueIndex('brands_project_name_key').on(t.project_id, sql`lower(${t.name})`),
    uniqueIndex('brands_one_client_per_project')
      .on(t.project_id)
      .where(sql`${t.role} = 'client' and ${t.parent_brand_id} is null`),
    check('brands_name_length', sql`char_length(btrim(${t.name})) between 1 and 120`),
    check('brands_parent_not_self', sql`${t.parent_brand_id} <> ${t.id}`),
  ],
);

/** The names a brand goes by. Date ranges handle rebrands (F2-20). */
export const brandAliases = pgTable(
  'brand_aliases',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid().notNull(),
    brand_id: uuid().notNull(),
    alias: text().notNull(),
    script: aliasScript().notNull(),
    match_case: boolean().notNull().default(false),
    /** Words that must appear near the alias for it to count, for names that are common words. */
    context_words: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    valid_from: date({ mode: 'string' }),
    valid_to: date({ mode: 'string' }),
    created_at: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'brand_aliases_brand_fk',
      columns: [t.brand_id, t.workspace_id],
      foreignColumns: [brands.id, brands.workspace_id],
    }).onDelete('cascade'),
    uniqueIndex('brand_aliases_brand_alias_key').on(t.brand_id, t.alias),
    check('brand_aliases_alias_length', sql`char_length(btrim(${t.alias})) between 1 and 120`),
    check(
      'brand_aliases_valid_range',
      sql`${t.valid_from} is null or ${t.valid_to} is null or ${t.valid_to} >= ${t.valid_from}`,
    ),
  ],
);

/** A rival's domains, optionally narrowed to the path of the product that competes. */
export const rivalDomains = pgTable(
  'rival_domains',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid().notNull(),
    brand_id: uuid().notNull(),
    domain: text().notNull(),
    product_path: text(),
    created_at: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'rival_domains_brand_fk',
      columns: [t.brand_id, t.workspace_id],
      foreignColumns: [brands.id, brands.workspace_id],
    }).onDelete('cascade'),
    unique('rival_domains_brand_domain_path_key').on(t.brand_id, t.domain, t.product_path).nullsNotDistinct(),
    check('rival_domains_domain_format', sql`${t.domain} ~ ${sql.raw(`'${HOST_NAME}'`)}`),
    check('rival_domains_product_path_format', sql`${t.product_path} is null or ${t.product_path} ~ '^/'`),
  ],
);

/** The facts sheet: what is true about the client, checked against answers in step 05. */
export const facts = pgTable(
  'facts',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid().notNull(),
    project_id: uuid().notNull(),
    field: factField().notNull(),
    value: text().notNull(),
    source: factSource().notNull().default('user'),
    /** The page a website fact was read from (step 07's facts sheet); null for the person's own. */
    source_url: text(),
    confirmed_at: at(),
    created_at: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'facts_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    index('facts_project_id_idx').on(t.project_id),
    check('facts_value_length', sql`char_length(btrim(${t.value})) between 1 and 500`),
    check(
      'facts_source_url',
      sql`${t.source_url} is null or (char_length(${t.source_url}) <= 2000 and ${t.source_url} ~ '^https?://')`,
    ),
  ],
);

/**
 * The questions a project tracks (F2-02). A row is one version: editing the text adds a new row
 * that supersedes the old one, which stays readable (F2-20). The current version of a prompt is
 * the row with no `superseded_at`. Scheduling logic arrives in step 08.
 */
export const prompts = pgTable(
  'prompts',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid().notNull(),
    project_id: uuid().notNull(),
    text: text().notNull(),
    intent: promptIntent().notNull(),
    language: language().notNull(),
    country: market().notNull(),
    schedule: promptSchedule().notNull().default('weekly'),
    priority_rank: integer(),
    status: promptStatus().notNull().default('active'),
    /** The text names the client (one of its aliases): kept out of headline numbers (F2-03). */
    is_branded: boolean().notNull().default(false),
    version: integer().notNull().default(1),
    supersedes_id: uuid(),
    superseded_at: at(),
    created_at: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'prompts_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    unique('prompts_id_project_id_key').on(t.id, t.project_id),
    foreignKey({
      name: 'prompts_supersedes_fk',
      columns: [t.supersedes_id, t.project_id],
      foreignColumns: [t.id, t.project_id],
    }),
    uniqueIndex('prompts_supersedes_once')
      .on(t.supersedes_id)
      .where(sql`${t.supersedes_id} is not null`),
    index('prompts_project_id_idx').on(t.project_id),
    check('prompts_text_length', sql`char_length(btrim(${t.text})) between 1 and 500`),
    check(
      'prompts_version_history',
      sql`(${t.version} = 1) = (${t.supersedes_id} is null) and ${t.version} >= 1`,
    ),
    check('prompts_priority_rank_positive', sql`${t.priority_rank} is null or ${t.priority_rank} >= 1`),
  ],
);

// Collection pipeline (step 04) -------------------------------------------------------------------
//
// Answers are shared across customers (SP-16): one DataForSEO task and one answer serve every
// project that asks the same question in the same hour, so `tasks` and `answers` carry no
// workspace. A workspace reaches an answer only through its own `answer_links`; nothing it can read
// names another workspace's links, or the cost split that would reveal them. `tasks`, the page
// cache and the operations tables are for the workers (service role) and the founders' /admin.

export const engine = pgEnum('engine', ENGINES);
export const provider = pgEnum('provider', PROVIDERS);
export const providerQueue = pgEnum('provider_queue', PROVIDER_QUEUES);
export const answerStatus = pgEnum('answer_status', ANSWER_STATUSES);
/**
 * A task's life: `pending` (to post, from `not_before`), `posting` (claimed by the submit worker),
 * `posted` (DataForSEO has it), `collected` (its answer is stored) or `failed` (ended without an
 * answer: refused at posting, replaced by a retry, or never heard of again).
 */
export const taskState = pgEnum('task_state', ['pending', 'posting', 'posted', 'collected', 'failed']);
export const checkStatus = pgEnum('check_status', ['open', 'complete', 'partial']);
export const usageKind = pgEnum('usage_kind', ['answer', 'page_fetch', 'llm_call', 'audit', 'screenshot']);
/** How the page fetcher read a page (SP-25, SP-26). */
export const fetchMethod = pgEnum('fetch_method', ['own', 'content_parsing', 'content_parsing_js']);
/** What the fetcher got: text, a labelled PDF or video, or "not checked" with a reason (SP-35). */
export const pageStatus = pgEnum('page_status', ['ok', 'pdf', 'video', 'not_checked']);
export const alertKind = pgEnum('alert_kind', [
  'balance_low',
  'payment_required',
  'ip_not_allowed',
  'failure_rate',
  'queue_delay',
  'daily_spend',
  // An engine gave a project too few answers to judge its share of voice by (step 14; F7-09).
  'low_coverage',
  // Money that does not match our records, or a payment provider that refuses us (step 15 section 4.2).
  'billing',
]);
export const deadLetterState = pgEnum('dead_letter_state', [
  'dead',
  'retry_requested',
  'discard_requested',
  'retried',
  'discarded',
]);

/** Whole millionths of a currency unit (decision S04-02): DataForSEO's $0.0012 is 1,200. */
const micros = () => bigint({ mode: 'number' }).notNull().default(0);
const currency = () => text().notNull().default('USD');

/**
 * One DataForSEO task: one run of one question on one engine in one hour. The unique key (cache
 * key, run, attempt) means a re-sent job finds the task already there and posts nothing (SP-08).
 * Our id travels in the task's tag, so a pingback can be matched even before the provider's id is
 * stored.
 */
export const tasks = pgTable(
  'tasks',
  {
    id: uuid().primaryKey().defaultRandom(),
    unique_key: text().notNull(),
    provider: provider().notNull().default('dataforseo'),
    provider_task_id: text(),
    engine: engine().notNull(),
    queue: providerQueue().notNull(),
    run_index: smallint().notNull(),
    /** 1, or 2 for the single retry after a search engine error (40101). */
    attempt: smallint().notNull().default(1),
    retry_of: uuid(),
    cache_key: text().notNull(),
    prompt_text: text().notNull(),
    location_code: integer().notNull(),
    language_code: text().notNull(),
    device: text().notNull(),
    state: taskState().notNull().default('pending'),
    /** Not posted before this time: a back-off after 40205 or a failed call. */
    not_before: at(),
    post_attempts: smallint().notNull().default(0),
    claimed_at: at(),
    posted_at: at(),
    pingback_at: at(),
    fetched_at: at(),
    fetch_count: integer().notNull().default(0),
    /** When an audit asked for it again in Live mode, once, because it was late (step 10; F1-08). */
    live_at: at(),
    status_code: integer(),
    status_message: text(),
    /** What the post cost, and the Live request's cost with it. */
    cost_micros: micros(),
    currency: currency(),
    created_at: createdAt(),
  },
  (t) => [
    uniqueIndex('tasks_unique_key_key').on(t.unique_key),
    uniqueIndex('tasks_provider_task_id_key')
      .on(t.provider, t.provider_task_id)
      .where(sql`${t.provider_task_id} is not null`),
    foreignKey({ name: 'tasks_retry_of_fk', columns: [t.retry_of], foreignColumns: [t.id] }),
    index('tasks_state_idx').on(t.state, t.engine, t.queue),
    index('tasks_cache_key_idx').on(t.cache_key, t.run_index),
    index('tasks_posted_at_idx').on(t.posted_at),
    // Deleting a task asks whether another one is its retry (step 15).
    index('tasks_retry_of_idx')
      .on(t.retry_of)
      .where(sql`${t.retry_of} is not null`),
    check('tasks_run_index_range', sql`${t.run_index} between 1 and 20`),
    check('tasks_attempt_range', sql`${t.attempt} between 1 and 2`),
    check('tasks_cache_key_format', sql`${t.cache_key} ~ '^[0-9a-f]{64}$'`),
    check('tasks_prompt_text_length', sql`char_length(btrim(${t.prompt_text})) between 1 and 500`),
    check('tasks_cost_not_negative', sql`${t.cost_micros} >= 0`),
  ],
);

/**
 * The common answer record (step 04 section 4.2, SP-13, F3-01): one row per collected task, whatever
 * the engine. The raw response is stored first, at `raw_object_key` (SP-12); brands and flags are
 * added per project by step 05.
 */
export const answers = pgTable(
  'answers',
  {
    id: uuid().primaryKey().defaultRandom(),
    task_id: uuid()
      .notNull()
      .references(() => tasks.id),
    provider: provider().notNull(),
    engine: engine().notNull(),
    /** The model the provider reports; empty for the Google engines, which report none (S04-01). */
    model_label: text(),
    location_code: integer().notNull(),
    language_code: text().notNull(),
    device: text().notNull(),
    captured_at: at(),
    prompt_text: text().notNull(),
    cache_key: text().notNull(),
    run_index: smallint().notNull(),
    status: answerStatus().notNull(),
    status_code: integer(),
    status_message: text(),
    markdown: text().notNull().default(''),
    /** [{url, domain, title, kind: website | business_profile, position}] */
    citations: jsonb().notNull().default([]),
    fanout_queries: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** ChatGPT's own brand list: [{title, category}]. */
    provider_brand_entities: jsonb().notNull().default([]),
    /** ChatGPT's local-business lists: [{title, domain, url, address, phone, rating, reviews_count}]. */
    local_businesses: jsonb().notNull().default([]),
    searched_domains: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    check_url: text(),
    raw_object_key: text().notNull(),
    raw_bytes: integer().notNull(),
    cost_micros: micros(),
    currency: currency(),
    created_at: createdAt(),
  },
  (t) => [
    uniqueIndex('answers_task_id_key').on(t.task_id),
    index('answers_cache_key_idx').on(t.cache_key, t.run_index),
    check('answers_citations_array', sql`jsonb_typeof(${t.citations}) = 'array'`),
    check('answers_entities_array', sql`jsonb_typeof(${t.provider_brand_entities}) = 'array'`),
    check('answers_local_businesses_array', sql`jsonb_typeof(${t.local_businesses}) = 'array'`),
    check('answers_raw_bytes_positive', sql`${t.raw_bytes} > 0`),
    check('answers_ok_has_text', sql`${t.status} <> 'ok' or char_length(${t.markdown}) > 0`),
  ],
);

/**
 * One check: every run of one prompt version on every engine, scheduled for one time (F2-08).
 * Complete when every run has returned or ended in a handled status; partial when runs are still
 * missing 24 hours after posting, with its run count (F2-20).
 */
export const checks = pgTable(
  'checks',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid().notNull(),
    project_id: uuid().notNull(),
    prompt_version_id: uuid().notNull(),
    scheduled_for: at().notNull(),
    posted_at: at().notNull().defaultNow(),
    closed_at: at(),
    status: checkStatus().notNull().default('open'),
    runs_expected: smallint().notNull(),
    runs_returned: smallint().notNull().default(0),
    /**
     * Whether the prompt was branded when the check was opened, set by the database from the
     * prompt version (step 08, F2-03): re-marking a prompt moves it at its next check.
     */
    is_branded: boolean().notNull().default(false),
    created_at: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'checks_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'checks_prompt_fk',
      columns: [t.prompt_version_id, t.project_id],
      foreignColumns: [prompts.id, prompts.project_id],
    }).onDelete('cascade'),
    unique('checks_id_project_id_key').on(t.id, t.project_id),
    uniqueIndex('checks_prompt_scheduled_key').on(t.prompt_version_id, t.scheduled_for),
    index('checks_project_id_idx').on(t.project_id),
    // The alerts' worker looks for a project's latest checks every few seconds (step 14).
    index('checks_project_scheduled_idx').on(t.project_id, t.scheduled_for),
    index('checks_open_idx')
      .on(t.posted_at)
      .where(sql`${t.status} = 'open'`),
    check(
      'checks_runs_range',
      sql`${t.runs_expected} >= 1 and ${t.runs_returned} between 0 and ${t.runs_expected}`,
    ),
    check('checks_closed_state', sql`(${t.status} = 'open') = (${t.closed_at} is null)`),
  ],
);

/**
 * Which project waits for, or received, which answer (section 4.2). A project's run is linked to a
 * task; when the task's answer arrives, every waiting link gets it. Each link belongs to a check or
 * to an audit (step 10).
 */
export const answerLinks = pgTable(
  'answer_links',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid().notNull(),
    project_id: uuid().notNull(),
    prompt_version_id: uuid().notNull(),
    check_id: uuid(),
    audit_id: uuid(),
    engine: engine().notNull(),
    run_index: smallint().notNull(),
    cache_key: text().notNull(),
    task_id: uuid()
      .notNull()
      .references(() => tasks.id),
    answer_id: uuid().references(() => answers.id),
    answered_at: at(),
    created_at: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'answer_links_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'answer_links_prompt_fk',
      columns: [t.prompt_version_id, t.project_id],
      foreignColumns: [prompts.id, prompts.project_id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'answer_links_check_fk',
      columns: [t.check_id, t.project_id],
      foreignColumns: [checks.id, checks.project_id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'answer_links_audit_fk',
      columns: [t.audit_id, t.project_id],
      foreignColumns: [audits.id, audits.project_id],
    }).onDelete('cascade'),
    uniqueIndex('answer_links_check_run_key')
      .on(t.check_id, t.engine, t.run_index)
      .where(sql`${t.check_id} is not null`),
    // A check asks one question; an audit asks all of its own.
    uniqueIndex('answer_links_audit_run_key')
      .on(t.audit_id, t.prompt_version_id, t.engine, t.run_index)
      .where(sql`${t.audit_id} is not null`),
    index('answer_links_task_id_idx').on(t.task_id),
    index('answer_links_answer_id_idx').on(t.answer_id),
    index('answer_links_project_id_idx').on(t.project_id),
    check('answer_links_check_or_audit', sql`(${t.check_id} is null) <> (${t.audit_id} is null)`),
    check('answer_links_answered', sql`(${t.answer_id} is null) = (${t.answered_at} is null)`),
  ],
);

/**
 * Usage for the meter (step 15, F8-21): answers collected per linked project and page fetches. The
 * cost is for the founders' cost view only: a shared answer's cost is split evenly across its
 * links (a proposal), which would reveal sharing, so customers never read it. `source` makes each
 * event idempotent.
 */
export const usageEvents = pgTable(
  'usage_events',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    workspace_id: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    project_id: uuid(),
    kind: usageKind().notNull(),
    quantity: integer().notNull().default(1),
    cost_micros: micros(),
    currency: currency(),
    answer_id: uuid().references(() => answers.id),
    source: text().notNull(),
    occurred_at: at().notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'usage_events_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    uniqueIndex('usage_events_source_key').on(t.source),
    index('usage_events_workspace_occurred_idx').on(t.workspace_id, t.occurred_at),
    // What an audit cost, and what goes with a project that is deleted (step 10).
    index('usage_events_project_id_idx').on(t.project_id),
    index('usage_events_answer_id_idx').on(t.answer_id),
    check('usage_events_quantity_positive', sql`${t.quantity} > 0`),
    check('usage_events_cost_not_negative', sql`${t.cost_micros} >= 0`),
  ],
);

/** The page fetcher's 30-day cache, one row per normalised URL (SP-25, SP-37). */
export const pages = pgTable(
  'pages',
  {
    id: uuid().primaryKey().defaultRandom(),
    normalized_url: text().notNull(),
    url: text().notNull(),
    final_url: text(),
    method: fetchMethod().notNull(),
    status: pageStatus().notNull(),
    /** Why a page is "not checked": robots, blocked, login, not_found, http_error, timeout ... */
    reason: text(),
    http_status: integer(),
    content_type: text(),
    title: text(),
    /** The main text in reader mode, at most what the 2 MB cap let through. */
    text: text(),
    json_ld: jsonb().notNull().default([]),
    /** The server's `Last-Modified`, unless it only gives the time it was asked (step 12; F5-08). */
    last_modified: at(),
    /**
     * What reader mode leaves out, one piece to a line: comments, menus, sidebars and footers, what
     * the images say of themselves ("image: " and the alt text or the file's name), and the sites the
     * page links to ("link: "). A brand that is only here, or only a logo, makes "does not name you" a
     * doubt, not a claim (F5-05, F5-14). Null for a page that came through Content Parsing, which gives
     * the main text alone.
     */
    other_text: text(),
    truncated: boolean().notNull().default(false),
    bytes: integer().notNull().default(0),
    elapsed_ms: integer().notNull().default(0),
    cost_micros: micros(),
    currency: currency(),
    fetched_at: at().notNull().defaultNow(),
    expires_at: at().notNull(),
  },
  (t) => [
    uniqueIndex('pages_normalized_url_key').on(t.normalized_url),
    check('pages_json_ld_array', sql`jsonb_typeof(${t.json_ld}) = 'array'`),
    check('pages_reason_when_not_checked', sql`(${t.status} = 'not_checked') = (${t.reason} is not null)`),
  ],
);

/** Every fetch the fetcher made, for spend and failure rates: method, status, time and cost. */
export const pageFetches = pgTable(
  'page_fetches',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    page_id: uuid().references(() => pages.id, { onDelete: 'set null' }),
    url: text().notNull(),
    method: fetchMethod().notNull(),
    status: pageStatus().notNull(),
    reason: text(),
    http_status: integer(),
    elapsed_ms: integer().notNull().default(0),
    cost_micros: micros(),
    currency: currency(),
    fetched_at: at().notNull().defaultNow(),
  },
  (t) => [index('page_fetches_fetched_at_idx').on(t.fetched_at)],
);

/** robots.txt per origin, kept 24 hours (SP-25). */
export const robotsCache = pgTable('robots_cache', {
  origin: text().primaryKey(),
  /** The file as served; null when there is none (every path allowed) or it could not be read. */
  body: text(),
  http_status: integer(),
  fetched_at: at().notNull().defaultNow(),
  expires_at: at().notNull(),
});

// Operations: the founders' /admin view (step 04 sections 4.7 and 4.8) ------------------------------

/** The founders, who see /admin. Added by hand with SQL (docs/runbooks/deployment.md). */
export const platformAdmins = pgTable('platform_admins', {
  user_id: uuid()
    .primaryKey()
    .references(() => authUsers.id, { onDelete: 'cascade' }),
  note: text(),
  created_at: createdAt(),
});

/** Switches the workers obey, such as the pause on submissions after 40200 or 40210. */
export const opsFlags = pgTable('ops_flags', {
  key: text().primaryKey(),
  value: jsonb().notNull().default({}),
  updated_at: at().notNull().defaultNow(),
});

/**
 * Alerts to the founders, never to customers (SP-31): one open alert per kind and subject (the
 * engine or queue it is about; empty for account-wide alerts such as the balance).
 */
export const opsAlerts = pgTable(
  'ops_alerts',
  {
    id: uuid().primaryKey().defaultRandom(),
    kind: alertKind().notNull(),
    subject: text().notNull().default(''),
    message: text().notNull(),
    details: jsonb().notNull().default({}),
    raised_at: at().notNull().defaultNow(),
    last_seen_at: at().notNull().defaultNow(),
    times_seen: integer().notNull().default(1),
    resolved_at: at(),
  },
  (t) => [
    uniqueIndex('ops_alerts_one_open')
      .on(t.kind, t.subject)
      .where(sql`${t.resolved_at} is null`),
    index('ops_alerts_raised_at_idx').on(t.raised_at.desc()),
  ],
);

/** What the workers saw at one moment: queues, balance, spend and failure rates, for /admin. */
export const opsSnapshots = pgTable(
  'ops_snapshots',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    taken_at: at().notNull().defaultNow(),
    /** {queue: {waiting, active, delayed, failed, oldest_waiting_seconds}} */
    queues: jsonb().notNull().default({}),
    balance_micros: bigint({ mode: 'number' }),
    daily_spend_micros: bigint({ mode: 'number' }).notNull().default(0),
    daily_budget_micros: bigint({ mode: 'number' }),
    /** {engine: {finished, failed, rate}} over the rolling window. */
    failure_rates: jsonb().notNull().default({}),
    dead_letters: integer().notNull().default(0),
  },
  (t) => [index('ops_snapshots_taken_at_idx').on(t.taken_at.desc())],
);

/** Jobs that kept failing (SP-08), mirrored from BullMQ so /admin can inspect, retry or discard them. */
export const deadLetters = pgTable(
  'dead_letters',
  {
    id: uuid().primaryKey().defaultRandom(),
    queue: text().notNull(),
    job_id: text().notNull(),
    job_name: text().notNull(),
    data: jsonb().notNull().default({}),
    error: text().notNull(),
    attempts: integer().notNull(),
    failed_at: at().notNull().defaultNow(),
    state: deadLetterState().notNull().default('dead'),
    requested_by: uuid().references(() => authUsers.id, { onDelete: 'set null' }),
    requested_at: at(),
    resolved_at: at(),
  },
  (t) => [
    uniqueIndex('dead_letters_open_job_key')
      .on(t.queue, t.job_id)
      .where(sql`${t.state} in ('dead', 'retry_requested', 'discard_requested')`),
    index('dead_letters_failed_at_idx').on(t.failed_at.desc()),
  ],
);

// Records -----------------------------------------------------------------------------------------

/**
 * Append-only record of billing events, member changes and deletions (SP-32). It has no foreign
 * keys on purpose: entries outlive the workspace and the people they mention. Only the database's
 * own functions and triggers write it; a trigger refuses every update and delete.
 */
export const auditLog = pgTable(
  'audit_log',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    workspace_id: uuid().notNull(),
    actor_id: uuid(),
    action: text().notNull(),
    entity: text().notNull(),
    entity_id: text(),
    details: jsonb().notNull().default({}),
    created_at: createdAt(),
  },
  (t) => [index('audit_log_workspace_created_idx').on(t.workspace_id, t.created_at.desc())],
);

/**
 * Consent to the terms and the privacy policy, with the version accepted (SP-33). Kept per
 * person, not per workspace: people accept at sign-up, before they belong to any workspace.
 */
export const consents = pgTable(
  'consents',
  {
    id: uuid().primaryKey().defaultRandom(),
    user_id: uuid()
      .notNull()
      .default(sql`auth.uid()`)
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    document: consentDocument().notNull(),
    version: text().notNull(),
    accepted_at: createdAt(),
  },
  (t) => [
    uniqueIndex('consents_user_document_version_key').on(t.user_id, t.document, t.version),
    check('consents_version_length', sql`char_length(${t.version}) between 1 and 40`),
  ],
);

// Step 05: extraction ----------------------------------------------------------------------------
// One extraction per answer and project (section 4.4): the brands the answer names in order, how
// it describes them, its sources classified for the project, the flags and the wrong-fact claims.
// The workers write extractions; members read them, without the LLM record and its cost. When a
// project's brands, aliases, rivals, domains, labels or facts change, a trigger files a recompute
// request that the workers turn into re-mapped extractions (F3-14, F4-07).

export const extractionStatus = pgEnum('extraction_status', EXTRACTION_STATUSES);
export const llmTiming = pgEnum('llm_timing', LLM_TIMINGS);
export const llmProvider = pgEnum('llm_provider', LLM_PROVIDERS);
export const citationClass = pgEnum('citation_class', CITATION_CLASSES);
export const sourceSubtype = pgEnum('source_subtype', SOURCE_SUBTYPES);
/**
 * A provider batch's life: `submitted` (the provider has it; the poll job asks until it ends),
 * `ended` (its results are read and applied), or `failed` (the provider refused or lost it; its
 * extractions went back to wait for the next batch).
 */
export const llmBatchState = pgEnum('llm_batch_state', ['submitted', 'ended', 'failed']);

/**
 * One weekly batch sent to the extraction model's batch API (SP-23, SP-37, F2-19). `items` lists
 * each extraction in the order sent, with the short brand ids and facts sheet its request used, so
 * results map back to the brands as they were (Gemini returns results by position).
 */
export const llmBatches = pgTable(
  'llm_batches',
  {
    id: uuid().primaryKey().defaultRandom(),
    provider: llmProvider().notNull(),
    model: text().notNull(),
    provider_batch_id: text().notNull(),
    state: llmBatchState().notNull().default('submitted'),
    /** [{extraction_id, ids: {b1: brand id, ...}, facts_hash}], in the order sent. */
    items: jsonb().notNull(),
    item_count: integer().notNull(),
    submitted_at: at().notNull().defaultNow(),
    polled_at: at(),
    poll_count: integer().notNull().default(0),
    ended_at: at(),
    error: text(),
  },
  (t) => [
    uniqueIndex('llm_batches_provider_batch_key').on(t.provider, t.provider_batch_id),
    index('llm_batches_open_idx')
      .on(t.submitted_at)
      .where(sql`${t.state} = 'submitted'`),
    check('llm_batches_items_array', sql`jsonb_typeof(${t.items}) = 'array'`),
    check(
      'llm_batches_item_count',
      sql`${t.item_count} = jsonb_array_length(${t.items}) and ${t.item_count} > 0`,
    ),
    check('llm_batches_ended', sql`(${t.state} = 'submitted') = (${t.ended_at} is null)`),
  ],
);

export const extractions = pgTable(
  'extractions',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid().notNull(),
    project_id: uuid().notNull(),
    answer_id: uuid()
      .notNull()
      .references(() => answers.id),
    extractor_version: text().notNull(),
    status: extractionStatus().notNull(),
    /** The model whose output the extraction uses, as its provider labels it; null without one. */
    llm_model: text(),
    llm_timing: llmTiming(),
    /** [{position, brand_id, name, role, first_offset, mention_count, spans, sentiment, phrases, found_by}] */
    brands: jsonb().notNull().default([]),
    /** Doubtful alias matches no stage confirmed: [{brand_id, alias, start, end, reason}]. */
    review: jsonb().notNull().default([]),
    /** Brands the project does not track, for step 11's queue (F4-11): [{name, first_offset, seen_by}]. */
    new_brands: jsonb().notNull().default([]),
    /** Statements about the client checked against its facts sheet: [{fact_field, claimed_value, contradicts, quote}]. */
    claims: jsonb().notNull().default([]),
    /** Every citation, classified for the project (F3-05 to F3-07). */
    citations: jsonb().notNull().default([]),
    /** Cited websites, each host once per class and brand, for domain shares (F3-06). */
    domains: jsonb().notNull().default([]),
    no_sources: boolean().notNull(),
    cited_not_named: boolean().notNull(),
    named_not_cited: boolean().notNull(),
    /** Workers only: the skip rule, every call, the stored model output a recompute re-maps, why it failed. */
    llm: jsonb().notNull(),
    /** The facts sheet the claims were judged against; a change needs a new LLM call. */
    facts_hash: text().notNull(),
    /**
     * A recompute asked for a new LLM call: the facts sheet changed, or an answer the skip rule
     * passed now names a tracked brand. The row keeps its re-mapped content, and counts, until the
     * call's result replaces it.
     */
    llm_queued: boolean().notNull().default(false),
    /** The batch a weekly answer (or a queued call) waits for. */
    batch_id: uuid().references(() => llmBatches.id, { onDelete: 'set null' }),
    /** What this extraction's LLM calls cost, for the founders' cost view (WK-05). */
    cost_micros: micros(),
    currency: currency(),
    /** When the content was last computed: extracted, or re-mapped by a recompute. */
    extracted_at: at().notNull().defaultNow(),
    created_at: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'extractions_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    uniqueIndex('extractions_answer_project_key').on(t.answer_id, t.project_id),
    index('extractions_project_id_idx').on(t.project_id),
    index('extractions_waiting_idx')
      .on(t.created_at)
      .where(sql`${t.status} = 'pending_llm' or ${t.llm_queued}`),
    index('extractions_batch_id_idx')
      .on(t.batch_id)
      .where(sql`${t.batch_id} is not null`),
    check('extractions_brands_array', sql`jsonb_typeof(${t.brands}) = 'array'`),
    check('extractions_review_array', sql`jsonb_typeof(${t.review}) = 'array'`),
    check('extractions_new_brands_array', sql`jsonb_typeof(${t.new_brands}) = 'array'`),
    check('extractions_claims_array', sql`jsonb_typeof(${t.claims}) = 'array'`),
    check('extractions_citations_array', sql`jsonb_typeof(${t.citations}) = 'array'`),
    check('extractions_domains_array', sql`jsonb_typeof(${t.domains}) = 'array'`),
    check('extractions_llm_object', sql`jsonb_typeof(${t.llm}) = 'object'`),
    check(
      'extractions_batch_only_waiting',
      sql`${t.batch_id} is null or ${t.status} = 'pending_llm' or ${t.llm_queued}`,
    ),
    check('extractions_model_with_timing', sql`(${t.llm_model} is null) = (${t.llm_timing} is null)`),
    check('extractions_cost_not_negative', sql`${t.cost_micros} >= 0`),
  ],
);

/**
 * A project's own labels for domains (F3-14), overriding every built-in rule: a partner's site as
 * the client's, a site as a rival's, or a directory as a review site. Labels belong to the project
 * and change only its own extractions.
 */
export const projectDomainLabels = pgTable(
  'project_domain_labels',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid().notNull(),
    project_id: uuid().notNull(),
    domain: text().notNull(),
    class: citationClass().notNull(),
    /** The rival the domain belongs to; for an own label, a sub-brand (empty means the client). */
    brand_id: uuid(),
    /** For a third-party label: what kind of site it is (empty means other). */
    subtype: sourceSubtype(),
    created_at: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'project_domain_labels_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'project_domain_labels_brand_fk',
      columns: [t.brand_id, t.project_id],
      foreignColumns: [brands.id, brands.project_id],
    }).onDelete('cascade'),
    uniqueIndex('project_domain_labels_project_domain_key').on(t.project_id, t.domain),
    check('project_domain_labels_domain_format', sql`${t.domain} ~ ${sql.raw(`'${HOST_NAME}'`)}`),
    check('project_domain_labels_rival_brand', sql`${t.class} <> 'rival' or ${t.brand_id} is not null`),
    check('project_domain_labels_brand_class', sql`${t.brand_id} is null or ${t.class} in ('own', 'rival')`),
    check('project_domain_labels_subtype_class', sql`${t.subtype} is null or ${t.class} = 'third_party'`),
  ],
);

/**
 * What the per-domain classifier learned about a site no list or project knows (F3-12): asked
 * once, kept for every project. Sites are public, so the cache is shared; only workers use it.
 */
export const domainClasses = pgTable(
  'domain_classes',
  {
    site: text().primaryKey(),
    class: citationClass().notNull(),
    subtype: sourceSubtype(),
    model: text().notNull(),
    classified_at: at().notNull().defaultNow(),
  },
  (t) => [
    check('domain_classes_site_format', sql`${t.site} ~ ${sql.raw(`'${HOST_NAME}'`)}`),
    check('domain_classes_learned_class', sql`${t.class} in ('community', 'third_party')`),
    check('domain_classes_subtype_class', sql`${t.subtype} is null or ${t.class} = 'third_party'`),
  ],
);

/**
 * A project's past extractions to recompute (F3-14, F4-07), filed by triggers when its brands,
 * aliases, rivals, domains, labels or facts change. A burst of edits shares one open request;
 * `needs_llm` marks a facts change, the one change that needs new LLM calls.
 */
export const extractionRecomputes = pgTable(
  'extraction_recomputes',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    workspace_id: uuid().notNull(),
    project_id: uuid().notNull(),
    needs_llm: boolean().notNull().default(false),
    /** The tables whose changes filed or joined the request. */
    reasons: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    requested_at: at().notNull().defaultNow(),
    started_at: at(),
    finished_at: at(),
    extractions_updated: integer(),
    llm_calls_queued: integer(),
    error: text(),
  },
  (t) => [
    foreignKey({
      name: 'extraction_recomputes_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    uniqueIndex('extraction_recomputes_open_key')
      .on(t.project_id)
      .where(sql`${t.started_at} is null`),
    index('extraction_recomputes_waiting_idx')
      .on(t.requested_at)
      .where(sql`${t.finished_at} is null`),
    check('extraction_recomputes_finished', sql`${t.finished_at} is null or ${t.started_at} is not null`),
  ],
);

// Metric layer (step 06) --------------------------------------------------------------------------

export const metricGrain = pgEnum('metric_grain', METRIC_GRAINS);
export const metricName = pgEnum('metric_name', METRIC_NAMES);
export const metricState = pgEnum('metric_state', METRIC_STATES);
export const metricVerdict = pgEnum('metric_verdict', VERDICTS);
/** Noise parameters per engine, and for every engine together. */
export const noiseEngine = pgEnum('noise_engine', [...ENGINES, 'all']);
export const noiseMetric = pgEnum('noise_metric', NOISE_METRICS);
/** Where an estimate came from: the 4-week repeat's run folders, or the tracked checks themselves. */
export const noiseSource = pgEnum('noise_source', ['repeat', 'tracking']);

/**
 * Every number the screens, reports and alerts read (step 06 section 4.6; SP-34): one row per
 * metric of a project's week, either per prompt version, engine and check (`grain` prompt) or
 * rolled up by project, engine, intent, language and week (`grain` week). A null engine, intent
 * or language means "all"; `model_label` is set only on the rows of an engine split by label
 * (SP-36). Each row holds the MetricValue of `packages/core`: a value or a state, its counts and
 * intervals, what it is based on and its verdict. The metrics job replaces a project's week as a
 * whole, so a row is never edited.
 */
export const metricValues = pgTable(
  'metric_values',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    workspace_id: uuid().notNull(),
    project_id: uuid().notNull(),
    /** The Monday of the week (UTC). */
    week: date({ mode: 'string' }).notNull(),
    grain: metricGrain().notNull(),
    check_id: uuid(),
    /** The day the check was scheduled for. */
    checked_on: date({ mode: 'string' }),
    prompt_version_id: uuid(),
    engine: engine(),
    intent: promptIntent(),
    language: language(),
    /** The branded panel's rows (F2-04); headline rows are false. */
    branded: boolean().notNull().default(false),
    /** The tracked brand the value is about; null for values about the answers themselves. */
    brand_id: uuid(),
    model_label: text(),
    metric: metricName().notNull(),
    value: doublePrecision(),
    state: metricState(),
    numerator: doublePrecision(),
    denominator: doublePrecision(),
    range_low: doublePrecision(),
    range_high: doublePrecision(),
    bootstrap_low: doublePrecision(),
    bootstrap_high: doublePrecision(),
    interval_low: doublePrecision(),
    interval_high: doublePrecision(),
    runs: smallint().notNull(),
    n_valid: integer().notNull(),
    n_requested: integer().notNull(),
    coverage: doublePrecision(),
    /** [{engine, label}], label null where the engine discloses none. */
    model_labels: jsonb().notNull().default([]),
    llm_failed: integer().notNull().default(0),
    llm_unavailable: integer().notNull().default(0),
    pending: integer().notNull().default(0),
    verdict: metricVerdict(),
    /** The 2σ band the verdict was checked against, in the metric's unit. */
    noise_band: doublePrecision(),
    /** What a metric needs beyond a value: an F4 cell, label counts, a source breakdown, moments. */
    detail: jsonb(),
    computed_at: at().notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'metric_values_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'metric_values_check_fk',
      columns: [t.check_id, t.project_id],
      foreignColumns: [checks.id, checks.project_id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'metric_values_prompt_fk',
      columns: [t.prompt_version_id, t.project_id],
      foreignColumns: [prompts.id, prompts.project_id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'metric_values_brand_fk',
      columns: [t.brand_id, t.project_id],
      foreignColumns: [brands.id, brands.project_id],
    }).onDelete('cascade'),
    unique('metric_values_series_key')
      .on(
        t.project_id,
        t.week,
        t.grain,
        t.check_id,
        t.engine,
        t.intent,
        t.language,
        t.branded,
        t.brand_id,
        t.model_label,
        t.metric,
      )
      .nullsNotDistinct(),
    index('metric_values_project_week_idx').on(t.project_id, t.week),
    index('metric_values_check_id_idx').on(t.check_id),
    check('metric_values_value_or_state', sql`(${t.value} is null) <> (${t.state} is null)`),
    check(
      'metric_values_grain_scope',
      sql`(${t.grain} = 'prompt') = (${t.check_id} is not null and ${t.prompt_version_id} is not null and ${t.checked_on} is not null)`,
    ),
    check('metric_values_week_monday', sql`extract(isodow from ${t.week}) = 1`),
    check(
      'metric_values_counts',
      sql`${t.runs} >= 0 and ${t.n_valid} >= 0 and ${t.n_requested} >= ${t.n_valid}`,
    ),
    check('metric_values_verdict_value', sql`${t.verdict} is null or ${t.value} is not null`),
  ],
);

/**
 * A project's week to compute again (section 4.6), filed by triggers when one of its checks closes
 * or the extraction of one of its closed checks' answers is written or changed. A burst of changes
 * shares one open request per project and week; the metrics job takes it once it has been quiet
 * for a moment, so it runs after the extractions rather than in the middle of them.
 */
export const metricRequests = pgTable(
  'metric_requests',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    workspace_id: uuid().notNull(),
    project_id: uuid().notNull(),
    /** The Monday of the week (UTC). */
    week: date({ mode: 'string' }).notNull(),
    /** The tables whose changes filed or joined the request. */
    reasons: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    requested_at: at().notNull().defaultNow(),
    started_at: at(),
    finished_at: at(),
    rows_written: integer(),
    error: text(),
  },
  (t) => [
    foreignKey({
      name: 'metric_requests_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    uniqueIndex('metric_requests_open_key')
      .on(t.project_id, t.week)
      .where(sql`${t.started_at} is null`),
    index('metric_requests_waiting_idx')
      .on(t.requested_at)
      .where(sql`${t.finished_at} is null`),
    // Whether a week's numbers are in, and came in well (step 14).
    index('metric_requests_project_week_idx').on(t.project_id, t.week),
    check('metric_requests_week_monday', sql`extract(isodow from ${t.week}) = 1`),
    check('metric_requests_finished', sql`${t.finished_at} is null or ${t.started_at} is not null`),
  ],
);

/**
 * Noise parameters (step 06 section 4.4; F7-10): ρ per engine and σ_repeat per engine and metric,
 * estimated first from the 4-week repeat and again each month from the tracked checks. Every
 * estimate is kept; the latest per engine and metric is the one in use. Platform-wide numbers, so
 * no workspace: only the workers read and write them, and each metric row stores the band it used.
 */
export const noiseParams = pgTable(
  'noise_params',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    engine: noiseEngine().notNull(),
    metric: noiseMetric().notNull(),
    rho: doublePrecision(),
    sigma: doublePrecision(),
    /** The sample sizes: clusters behind ρ, week-to-week changes behind σ. */
    rho_clusters: integer().notNull(),
    sigma_changes: integer().notNull(),
    weeks: smallint().notNull(),
    source: noiseSource().notNull(),
    estimated_at: at().notNull().defaultNow(),
  },
  (t) => [
    index('noise_params_latest_idx').on(t.engine, t.metric, t.estimated_at),
    check('noise_params_rho_range', sql`${t.rho} is null or ${t.rho} between 0 and 1`),
    check('noise_params_sigma_positive', sql`${t.sigma} is null or ${t.sigma} >= 0`),
    check('noise_params_sizes', sql`${t.rho_clusters} >= 0 and ${t.sigma_changes} >= 0 and ${t.weeks} >= 0`),
  ],
);

// Guided setup (step 07) --------------------------------------------------------------------------

/** What guided setup asks the worker to look at (section 4.2): a client's own domain, or a rival's. */
export const setupRequestKind = pgEnum('setup_request_kind', ['domain', 'rival', 'aliases', 'facts']);
export const setupRequestState = pgEnum('setup_request_state', ['pending', 'running', 'done', 'failed']);

/**
 * Guided setup's requests to the worker (step 07 section 4.2; F8-02 to F8-05). The web app reaches
 * no queue, makes no lookups and calls no LLM of its own, so it files what a person typed here; the
 * worker's setup job takes pending rows within seconds and writes its answer to `result`: a domain
 * or rival check (`SiteCheck` in `@cq/onboarding`), the LLM's check of brand names (`aliases`,
 * with the names in `params`) or the facts read from a site (`facts`). Members read their
 * workspace's rows; only the worker writes results. Rows are kept 7 days.
 */
export const setupRequests = pgTable(
  'setup_requests',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    kind: setupRequestKind().notNull(),
    /** What the person typed, as they typed it. */
    input: text().notNull(),
    /** What an alias or facts request asks about: the names and category, or the site (step 07). */
    params: jsonb(),
    state: setupRequestState().notNull().default('pending'),
    result: jsonb(),
    requested_by: uuid()
      .notNull()
      .default(sql`auth.uid()`)
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    attempts: smallint().notNull().default(0),
    created_at: createdAt(),
    started_at: at(),
    finished_at: at(),
  },
  (t) => [
    index('setup_requests_workspace_idx').on(t.workspace_id, t.created_at),
    index('setup_requests_requested_by_idx').on(t.requested_by, t.created_at),
    index('setup_requests_waiting_idx')
      .on(t.created_at)
      .where(sql`${t.state} in ('pending', 'running')`),
    check('setup_requests_input_length', sql`char_length(${t.input}) between 1 and 500`),
    check('setup_requests_result', sql`(${t.state} = 'done') = (${t.result} is not null)`),
    check('setup_requests_attempts', sql`${t.attempts} >= 0`),
    check(
      'setup_requests_params',
      sql`${t.params} is null or (jsonb_typeof(${t.params}) = 'object' and octet_length(${t.params}::text) <= 8000)`,
    ),
  ],
);

// Tracking schedule (step 08) ---------------------------------------------------------------------

/**
 * The weekly slot of each question tracked anywhere (step 08 section 4.1; F2-07, SP-16): the prompt
 * as keyed, location, language and device (`slotKey` in `@cq/adapters`), and the hour of the week,
 * from 0 for Monday 00:00 UTC, its weekly checks run in. The first project to ask a question gives
 * it its own slot; every later project asking it is placed in that hour, so their runs share one
 * set of DataForSEO tasks. The scheduler alone reads and writes it: the Data API sees no rows, so
 * nobody can learn who else tracks a prompt.
 */
export const scheduleSlots = pgTable(
  'schedule_slots',
  {
    slot_key: text().primaryKey(),
    hour_of_week: smallint().notNull(),
    created_at: createdAt(),
    /** The last hour a check was opened in this slot, so unused slots can be told apart. */
    last_used_at: at(),
  },
  (t) => [
    check('schedule_slots_key', sql`${t.slot_key} ~ '^[0-9a-f]{64}$'`),
    check('schedule_slots_hour', sql`${t.hour_of_week} between 0 and 167`),
  ],
);

// Client links (steps 09 and 13) -------------------------------------------------------------------
// What a client opens without an account, under an unguessable token: one frozen report with the answers
// it cites (step 09 section 4.4; F3-10, F6-10), or the live view of its project (F6-12).

export const clientLinkKind = pgEnum('client_link_kind', CLIENT_LINK_KINDS);
export const viewSection = pgEnum('view_section', VIEW_SECTIONS);

/**
 * A link a client opens without signing in, read-only. It opens one project and nothing else, and stops
 * when it is revoked, the project archived or the agency gone; then it shows the agency's contact details.
 */
export const clientLinks = pgTable(
  'client_links',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid().notNull(),
    project_id: uuid().notNull(),
    kind: clientLinkKind().notNull(),
    /** The report it opens; a live view opens none. */
    report_id: uuid(),
    /**
     * 32 random bytes in base64url. Kept as it is beside what it opens, as an audit's is: a member may
     * copy the link for as long as it works.
     */
    token: text().notNull(),
    /** Its SHA-256: the public pages look the link up by this (S03-04). */
    token_hash: text().notNull(),
    /** The agency's name in the link's path (F6-02), as it was when the link was made. */
    agency_path: text().notNull(),
    created_by: uuid()
      .default(sql`auth.uid()`)
      .references(() => authUsers.id, { onDelete: 'set null' }),
    created_at: createdAt(),
    /** A revoked link opens nothing again. */
    revoked_at: at(),
    /** What a live view shows, in the agency's choice (F6-12). */
    sections: viewSection().array(),
    /** The passcode as bcrypt hashes it; nobody reads it back. */
    passcode_hash: text(),
    /** What a member sees of it. */
    has_passcode: boolean()
      .notNull()
      .generatedAlwaysAs(sql`passcode_hash is not null`),
    /** Wrong passcodes in a row, and until when no other is taken. */
    passcode_tries: smallint().notNull().default(0),
    passcode_locked_until: at(),
    /** People who opened it, the workspace's own left out. */
    views: integer().notNull().default(0),
    last_viewed_at: at(),
  },
  (t) => [
    foreignKey({
      name: 'client_links_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'client_links_report_fk',
      columns: [t.report_id, t.project_id],
      foreignColumns: [clientReports.id, clientReports.project_id],
    }).onDelete('cascade'),
    uniqueIndex('client_links_token_hash_key').on(t.token_hash),
    uniqueIndex('client_links_report_id_key')
      .on(t.report_id)
      .where(sql`${t.report_id} is not null`),
    uniqueIndex('client_links_one_view_key')
      .on(t.project_id)
      .where(sql`${t.kind} = 'view' and ${t.revoked_at} is null`),
    index('client_links_project_id_idx').on(t.project_id),
    index('client_links_created_by_idx').on(t.created_by),
    check(
      'client_links_token_format',
      sql`${t.token} ~ '^[A-Za-z0-9_-]{43}$' and ${t.token_hash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      'client_links_agency_path',
      sql`char_length(${t.agency_path}) <= 40 and ${t.agency_path} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`,
    ),
    check(
      'client_links_opens',
      sql`(${t.kind} = 'report') = (${t.report_id} is not null) and (${t.kind} = 'view') = (${t.sections} is not null)`,
    ),
    check('client_links_sections', sql`${t.sections} is null or cardinality(${t.sections}) >= 1`),
    check('client_links_passcode', sql`${t.passcode_hash} is null or ${t.kind} = 'view'`),
    check('client_links_counts', sql`${t.views} >= 0 and ${t.passcode_tries} >= 0`),
  ],
);

// Screenshots on request (section 4.3; F3-12): the card renders from our stored copy, and a member
// may also ask for a picture of the Google results page an answer came from. DataForSEO draws it
// from a SERP task it still holds, for 7 days after the task was posted, at $0.004 a request, and
// keeps the image a day, so the worker copies it to our own storage at once.

export const screenshotState = pgEnum('screenshot_state', ['pending', 'running', 'done', 'failed']);

/**
 * One member's request for a screenshot of one answer's results page, filed with their own session
 * and taken by the worker (service role), which records what it cost. At most one live request per
 * answer; a failed one may be asked again while the window lasts. A workspace takes at most 50 a
 * month (UTC), counted from these rows.
 */
export const screenshots = pgTable(
  'screenshots',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid().notNull(),
    project_id: uuid().notNull(),
    link_id: uuid()
      .notNull()
      .references(() => answerLinks.id, { onDelete: 'cascade' }),
    state: screenshotState().notNull().default('pending'),
    requested_by: uuid()
      .default(sql`auth.uid()`)
      .references(() => authUsers.id, { onDelete: 'set null' }),
    requested_at: createdAt(),
    attempts: smallint().notNull().default(0),
    started_at: at(),
    finished_at: at(),
    /** What DataForSEO charged, in millionths of the currency: nothing until it was asked. */
    cost_micros: micros(),
    currency: currency(),
    /** Our copy of the image in R2, once taken. */
    image_key: text(),
    image_type: text(),
    image_bytes: integer(),
    /** Why it could not be taken, in words the card shows. */
    failure: text(),
  },
  (t) => [
    foreignKey({
      name: 'screenshots_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    uniqueIndex('screenshots_live_link_key')
      .on(t.link_id)
      .where(sql`${t.state} <> 'failed'`),
    // Deleting a workspace asks for the screenshots of each of its answers (step 15).
    index('screenshots_link_id_idx').on(t.link_id),
    index('screenshots_workspace_idx').on(t.workspace_id, t.requested_at),
    index('screenshots_waiting_idx')
      .on(t.requested_at)
      .where(sql`${t.state} in ('pending', 'running')`),
    check('screenshots_image', sql`(${t.state} = 'done') = (${t.image_key} is not null)`),
    check(
      'screenshots_image_shape',
      sql`${t.image_key} is null or (${t.image_type} in ('image/png', 'image/jpeg', 'image/webp') and ${t.image_bytes} > 0)`,
    ),
    check('screenshots_failure', sql`(${t.state} = 'failed') = (${t.failure} is not null)`),
    check('screenshots_attempts', sql`${t.attempts} >= 0`),
    check('screenshots_cost_not_negative', sql`${t.cost_micros} >= 0`),
  ],
);

// Instant audits (step 10) -----------------------------------------------------------------------

export const auditState = pgEnum('audit_state', AUDIT_STATES);
export const auditPdfState = pgEnum('audit_pdf_state', AUDIT_PDF_STATES);

/**
 * One instant audit of a prospect's domain (F1). The person fills in the first block; the worker
 * takes it from state to state and keeps the numbers of its own clock; the last block is the
 * report, frozen when it is published, and its link. Its questions, brands, facts and answer links
 * live in the audit's own project, so deleting that project deletes all of it. Members read their
 * workspace's audits; people change them only through the functions in the access migration.
 */
export const audits = pgTable(
  'audits',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid().notNull(),
    project_id: uuid().notNull(),
    created_by: uuid()
      .default(sql`auth.uid()`)
      .references(() => authUsers.id, { onDelete: 'set null' }),
    created_at: createdAt(),

    // What was asked for (F1-01, F1-02). The domain is the first one given, as the site check read it.
    domain: text().notNull(),
    brand_name: text().notNull(),
    category: text().notNull(),
    market: market().notNull(),
    language: language().notNull(),
    rivals: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    question_count: smallint().notNull(),
    /** Run as soon as the questions are drafted; otherwise they wait in `review` to be edited. */
    run_at_once: boolean().notNull().default(true),
    /** SHA-256 of the settings above, and of the settings and questions: the 24-hour reuse (section 4.6). */
    settings_key: text().notNull(),
    questions_key: text(),
    /** [{text, intent, branded, prompt_id}] in the order asked; `prompts` has them too once they are run. */
    questions: jsonb().notNull().default([]),

    // How far it is.
    state: auditState().notNull().default('drafting'),
    /** The clock of the 10 minutes: when the audit was run. */
    started_at: at(),
    submitted_at: at(),
    /** When its missing answers were asked for again in Live mode. */
    live_at: at(),
    /** When its most-cited pages were first read. */
    pages_at: at(),
    closed_at: at(),
    published_at: at(),
    failed_at: at(),
    /** Why it failed: a key of AUDIT_FAILURES in `@cq/audit`. */
    failure: text(),
    /** When a worker took the current stage, and how many times it has been taken. */
    stage_claimed_at: at(),
    stage_attempts: smallint().notNull().default(0),
    /** What the site check found: crawlers, llms.txt, key pages and facts (`SiteRead` in `@cq/audit`). */
    site: jsonb(),
    /** Seconds from the start at which each stage ended, and per engine when its answers were in. */
    timing: jsonb().notNull().default({}),
    answers_requested: smallint(),
    answers_returned: smallint(),
    /** Its whole data and model cost, set when it is published, for the founders' cost view (F1-18). */
    cost_micros: micros(),
    currency: currency(),

    // The report and its link (F1-13).
    report: jsonb(),
    branding: jsonb(),
    /**
     * 32 random bytes in base64url. Kept as it is, beside the report it opens: "Copy link" is offered
     * for as long as the audit is there.
     */
    link_token: text(),
    /** Its SHA-256: the public page looks the link up by this, as client links are (S03-04). */
    link_hash: text(),
    link_expires_at: at(),
    link_views: integer().notNull().default(0),
    last_viewed_at: at(),
    pdf_state: auditPdfState().notNull().default('none'),
    pdf_attempts: smallint().notNull().default(0),
    pdf_claimed_at: at(),
    /** The PDF's object key in R2. */
    pdf_key: text(),
    pdf_bytes: integer(),
    /** The client project "Start tracking this brand" made from it. */
    tracked_project_id: uuid().references(() => projects.id, { onDelete: 'set null' }),
  },
  (t) => [
    foreignKey({
      name: 'audits_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    unique('audits_id_project_id_key').on(t.id, t.project_id),
    uniqueIndex('audits_project_id_key').on(t.project_id),
    uniqueIndex('audits_link_hash_key')
      .on(t.link_hash)
      .where(sql`${t.link_hash} is not null`),
    index('audits_workspace_created_idx').on(t.workspace_id, t.created_at.desc()),
    index('audits_settings_idx').on(t.workspace_id, t.settings_key, t.created_at),
    index('audits_running_idx')
      .on(t.created_at)
      .where(sql`${t.state} in ('drafting', 'collecting', 'scoring') or ${t.pdf_state} = 'pending'`),
    check('audits_domain_format', sql`${t.domain} ~ ${sql.raw(`'${HOST_NAME}'`)}`),
    check('audits_brand_name_length', sql`char_length(btrim(${t.brand_name})) between 1 and 120`),
    check('audits_category_length', sql`char_length(btrim(${t.category})) between 1 and 120`),
    check('audits_rivals_count', sql`cardinality(${t.rivals}) <= ${sql.raw(String(AUDIT_MAX_RIVALS))}`),
    check(
      'audits_question_count',
      sql`${t.question_count} between ${sql.raw(String(AUDIT_MIN_QUESTIONS))} and ${sql.raw(String(AUDIT_MAX_QUESTIONS))}`,
    ),
    check('audits_questions_array', sql`jsonb_typeof(${t.questions}) = 'array'`),
    check('audits_settings_key_format', sql`${t.settings_key} ~ '^[0-9a-f]{64}$'`),
    check(
      'audits_questions_key_format',
      sql`${t.questions_key} is null or ${t.questions_key} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      'audits_started',
      sql`${t.state} in ('drafting', 'review', 'failed') or ${t.started_at} is not null`,
    ),
    check(
      'audits_published',
      sql`(${t.state} = 'published') = (${t.published_at} is not null) and (${t.state} <> 'published' or (${t.report} is not null and ${t.branding} is not null and ${t.link_token} is not null and ${t.link_expires_at} is not null))`,
    ),
    check(
      'audits_failed',
      sql`(${t.state} = 'failed') = (${t.failed_at} is not null) and (${t.state} = 'failed') = (${t.failure} is not null)`,
    ),
    check(
      'audits_link_format',
      sql`(${t.link_token} is null) = (${t.link_hash} is null) and (${t.link_token} is null or (${t.link_token} ~ '^[A-Za-z0-9_-]{43}$' and ${t.link_hash} ~ '^[0-9a-f]{64}$'))`,
    ),
    check(
      'audits_pdf',
      sql`(${t.pdf_state} = 'ready') = (${t.pdf_key} is not null) and (${t.pdf_state} = 'none' or ${t.state} = 'published')`,
    ),
    check(
      'audits_counts',
      sql`${t.stage_attempts} >= 0 and ${t.pdf_attempts} >= 0 and ${t.link_views} >= 0 and ${t.cost_micros} >= 0`,
    ),
  ],
);

/** The most characters of a stored logo: a data URL of about 220 KB of image. */
export const LOGO_MAX_CHARS = 300_000;

/**
 * An agency's own branding, set once for its workspace (F1-13, F6-01): what its audits, client reports,
 * their emails and its live views carry in place of ours. The logo is a small image kept as a data
 * URL, so a published report freezes the logo it was sent with. Owners and Admins change it.
 */
export const workspaceBranding = pgTable(
  'workspace_branding',
  {
    workspace_id: uuid()
      .primaryKey()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    display_name: text(),
    /** `#rrggbb`. */
    accent: text(),
    logo: text(),
    footer: text(),
    cta_label: text(),
    cta_url: text(),
    /** Who a report's email is from; the display name while it is empty. */
    sender_name: text(),
    /** Where a client's answer goes, and the contact a stopped link gives; the Owner while it is empty. */
    reply_to: text(),
    updated_by: uuid().references(() => authUsers.id, { onDelete: 'set null' }),
    updated_at: at().notNull().defaultNow(),
  },
  (t) => [
    check(
      'workspace_branding_lengths',
      sql`coalesce(char_length(btrim(${t.display_name})), 1) between 1 and 120 and coalesce(char_length(btrim(${t.footer})), 1) between 1 and 200 and coalesce(char_length(btrim(${t.cta_label})), 1) between 1 and 80`,
    ),
    check('workspace_branding_accent', sql`${t.accent} is null or ${t.accent} ~ '^#[0-9a-f]{6}$'`),
    // drizzle-kit ends a check at a semicolon, so a character class stands in for the one in a data URL.
    check(
      'workspace_branding_logo',
      sql`${t.logo} is null or (char_length(${t.logo}) <= ${sql.raw(String(LOGO_MAX_CHARS))} and ${t.logo} ~ '^data:image/(png|jpeg|webp|svg[+]xml)[[:punct:]]base64,[A-Za-z0-9+/]+=*$')`,
    ),
    check(
      'workspace_branding_cta_url',
      sql`${t.cta_url} is null or (char_length(${t.cta_url}) <= 500 and ${t.cta_url} ~ '^https?://[^[:space:]]+$')`,
    ),
    // It stands in an email's From header, so nothing that could end the name early.
    check(
      'workspace_branding_sender_name',
      sql`${t.sender_name} is null or (char_length(${t.sender_name}) between 1 and 80 and ${t.sender_name} !~ '[<>"@[:cntrl:]]')`,
    ),
    check(
      'workspace_branding_reply_to',
      sql`${t.reply_to} is null or (char_length(${t.reply_to}) <= 254 and ${t.reply_to} ~ ${sql.raw(`'${EMAIL}'`)})`,
    ),
  ],
);

// Competitor gaps (step 11) ------------------------------------------------------------------------

/**
 * Why a project ignores a name: it is not a brand (a publisher, a list fragment), so it leaves the
 * answers' brand lists, positions and share of voice; or it is a real brand nobody here tracks, which
 * still counts and only leaves the new-brand queue.
 */
export const ignoredReason = pgEnum('ignored_reason', ['not_a_brand', 'not_tracked']);
/** What a name on the global ignore list is (step 11 section 4.4). */
export const ignoredKind = pgEnum('ignored_kind', ['publisher', 'marketplace', 'generic']);
export const rivalChangeKind = pgEnum('rival_change_kind', ['added', 'removed']);

/**
 * Names a project's people ignored in its new-brand queue (F4-07, F4-08). A change files a recompute,
 * so the decision reaches past answers. A tracked brand's own names are never ignored.
 */
export const ignoredNames = pgTable(
  'ignored_names',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid().notNull(),
    project_id: uuid().notNull(),
    name: text().notNull(),
    reason: ignoredReason().notNull(),
    created_at: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'ignored_names_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    uniqueIndex('ignored_names_project_name_key').on(t.project_id, sql`lower(${t.name})`),
    check('ignored_names_name_length', sql`char_length(btrim(${t.name})) between 1 and 120`),
  ],
);

/**
 * The global ignore list (F4-08): publishers, marketplaces and generic words that are not brands in
 * anybody's project or audit. The founders keep it on /admin; a migration writes its first entries.
 */
export const globalIgnoredNames = pgTable(
  'global_ignored_names',
  {
    id: uuid().primaryKey().defaultRandom(),
    name: text().notNull(),
    kind: ignoredKind().notNull(),
    created_at: createdAt(),
  },
  (t) => [
    uniqueIndex('global_ignored_names_name_key').on(sql`lower(${t.name})`),
    check('global_ignored_names_name_length', sql`char_length(btrim(${t.name})) between 1 and 120`),
  ],
);

/**
 * When a project's rivals changed (F4-09, F4-12): the history is recomputed from stored answers, and
 * the screens mark the day. A trigger writes a row once the project has answers, never during setup.
 */
export const rivalChanges = pgTable(
  'rival_changes',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    workspace_id: uuid().notNull(),
    project_id: uuid().notNull(),
    /** The rival's name on that day; the brand itself may be gone. */
    name: text().notNull(),
    change: rivalChangeKind().notNull(),
    changed_at: at().notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'rival_changes_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    index('rival_changes_project_idx').on(t.project_id, t.changed_at),
  ],
);

// Source gaps and the fix list (step 12) ----------------------------------------------------------

export const citationKind = pgEnum('citation_kind', CITATION_KINDS);
export const pageVerdict = pgEnum('page_verdict', PAGE_VERDICTS);
export const pageDecider = pgEnum('page_decider', PAGE_DECIDERS);
export const fixType = pgEnum('fix_type', FIX_TYPES);
export const fixStatus = pgEnum('fix_status', FIX_STATUSES);
export const fixPriority = pgEnum('fix_priority', FIX_PRIORITIES);
export const sourceRequestKind = pgEnum('source_request_kind', SOURCE_REQUEST_KINDS);
export const sourceRequestState = pgEnum('source_request_state', ['pending', 'running', 'done', 'failed']);

const uuids = () =>
  uuid()
    .array()
    .notNull()
    .default(sql`'{}'::uuid[]`);
const engines = () =>
  engine()
    .array()
    .notNull()
    .default(sql`'{}'::public.engine[]`);

/**
 * What a project's sources were last counted from (F5-01): the 30 days, the valid non-branded answers
 * in them and in the 30 before, and the answers' run counts, coverage and model labels. The worker
 * writes it with `cited_sites` and `source_pages` whenever a check's numbers are in, and once a day.
 */
export const sourceSnapshots = pgTable(
  'source_snapshots',
  {
    project_id: uuid().primaryKey(),
    workspace_id: uuid().notNull(),
    /** From this day up to, not including, that one (UTC); the 30 days before end where it starts. */
    window_from: date({ mode: 'string' }).notNull(),
    window_to: date({ mode: 'string' }).notNull(),
    answers: integer().notNull(),
    previous_answers: integer().notNull(),
    /** `MetricBasis` in `@cq/core`. */
    basis: jsonb().notNull(),
    /** Brands the answers name and nobody tracks, most named first: a page's rivals beside ours (F5-05). */
    other_brands: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    computed_at: at().notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'source_snapshots_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    check('source_snapshots_window', sql`${t.window_from} < ${t.window_to}`),
    check('source_snapshots_answers', sql`${t.answers} >= 0 and ${t.previous_answers} >= 0`),
  ],
);

/**
 * Every site and business profile the project's answers cite in the 30 days, with how many of them
 * name the client (F5-02). The label is the metric layer's to give (`siteLabelOf`). Rewritten with
 * each snapshot, so a site no longer cited is no longer here.
 */
export const citedSites = pgTable(
  'cited_sites',
  {
    project_id: uuid().notNull(),
    workspace_id: uuid().notNull(),
    /** The site, or `profile:<name>` for a business profile. */
    site: text().notNull(),
    kind: citationKind().notNull(),
    class: citationClass().notNull(),
    subtype: sourceSubtype(),
    /** Whose site or profile it is, when it is a tracked brand's. */
    brand_id: uuid().references(() => brands.id, { onDelete: 'set null' }),
    /** The tracked brands a profile in doubt may belong to (step 09). */
    review_brand_ids: uuids(),
    answers: integer().notNull(),
    naming: integer().notNull(),
    prompt_ids: uuids(),
    engines: engines(),
    /** The answers behind the count, which the screen opens. */
    link_ids: uuids(),
  },
  (t) => [
    primaryKey({ columns: [t.project_id, t.site] }),
    foreignKey({
      name: 'cited_sites_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    index('cited_sites_brand_id_idx').on(t.brand_id),
    check('cited_sites_counts', sql`${t.answers} >= 1 and ${t.naming} between 0 and ${t.answers}`),
  ],
);

/**
 * The pages a project's answers cite: others' (F5-01) with what reading them found (F5-05), and the
 * client's own with the 30 days before (F5-03). A row outlives the 30 days while a fix, a person's
 * mark or a resolved gap needs it; its count is then 0.
 */
export const sourcePages = pgTable(
  'source_pages',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid().notNull(),
    project_id: uuid().notNull(),
    /** The page fetcher's normalised address, which says when two links are one page. */
    page_key: text().notNull(),
    url: text().notNull(),
    /** The title the engines cite it by, or the page's own once it was read. */
    title: text(),
    host: text(),
    site: text().notNull(),
    class: citationClass().notNull(),
    subtype: sourceSubtype(),
    answers: integer().notNull().default(0),
    /** Answers that cited it in the 30 days before: counted for the client's own pages. */
    previous_answers: integer(),
    /** Whether the change since then is more than normal swing (`ownCitedPages`, DR-02). */
    change_verdict: metricVerdict(),
    /** S(u), the page's priority (F5-06). */
    score: integer().notNull().default(0),
    prompt_ids: uuids(),
    engines: engines(),
    link_ids: uuids(),
    /** What reading it found; null until it was read. */
    verdict: pageVerdict(),
    decided_by: pageDecider(),
    /** Why it could not be read, or why nobody is sure. */
    reason: text(),
    /** What the address leads to: a page, or a video or PDF of which only the title was read. */
    page_kind: text(),
    /** The brands it names, rivals first: `{id, name}`, the id null for one nobody tracks. */
    named: jsonb().notNull().default([]),
    /** The passage that proves it, word for word. */
    snippet: text(),
    /** The page's own words when they suggest that a place on it is paid for (F5-10). */
    payment_note: text(),
    checked_at: at(),
    /** When it is read again: after 30 days, or sooner when it could not be read. */
    recheck_at: at(),
    /** The names it was searched for, so a new rival or alias has the stored copy searched again. */
    brands_key: text(),
    /** Since when it lists rivals and not the client, and when it began to name the client. */
    gap_since: at(),
    resolved_at: at(),
    /** A person's "names us": another spelling, or only a logo (F5-05). */
    names_us_at: at(),
    names_us_by: uuid().references(() => authUsers.id, { onDelete: 'set null' }),
  },
  (t) => [
    foreignKey({
      name: 'source_pages_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    uniqueIndex('source_pages_project_key').on(t.project_id, t.page_key),
    index('source_pages_site_idx').on(t.project_id, t.site),
    index('source_pages_names_us_by_idx').on(t.names_us_by),
    check('source_pages_counts', sql`${t.answers} >= 0 and ${t.previous_answers} >= 0 and ${t.score} >= 0`),
    check('source_pages_change', sql`${t.change_verdict} is null or ${t.previous_answers} is not null`),
    check('source_pages_named', sql`jsonb_typeof(${t.named}) = 'array'`),
    check(
      'source_pages_page_kind',
      sql`${t.page_kind} is null or ${t.page_kind} in ('page', 'video', 'pdf')`,
    ),
    check(
      'source_pages_checked',
      sql`(${t.verdict} is null) = (${t.checked_at} is null) and (${t.verdict} is null or ${t.verdict} = 'not_checked') = (${t.decided_by} is null)`,
    ),
    // "Does not name you" always comes with its proof (F5-05).
    check('source_pages_proof', sql`${t.verdict} <> 'rivals_not_you' or ${t.snippet} is not null`),
  ],
);

/**
 * Each check of the client's own site (F5-07, F5-08), as it was found: `SiteFindings` in `@cq/source-gaps`.
 * Monthly, and whenever a person asks.
 */
export const siteChecks = pgTable(
  'site_checks',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid().notNull(),
    project_id: uuid().notNull(),
    checked_at: at().notNull().defaultNow(),
    /** The pages that could be read. */
    pages: smallint().notNull(),
    findings: jsonb().notNull(),
  },
  (t) => [
    foreignKey({
      name: 'site_checks_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    index('site_checks_project_idx').on(t.project_id, t.checked_at.desc()),
    check('site_checks_pages', sql`${t.pages} >= 0`),
    check('site_checks_findings', sql`jsonb_typeof(${t.findings}) = 'object'`),
  ],
);

/**
 * The fix list (F5-09). A person adds a fix, or a site check does (`finding` says from what). Its
 * brief, its evidence and whether the evidence supports "Won" are the worker's to write; its status
 * changes through `set_fix_status`, which keeps the rules of "Done" and "Won" (F5-11).
 */
export const fixes = pgTable(
  'fixes',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid().notNull(),
    project_id: uuid().notNull(),
    type: fixType().notNull(),
    title: text().notNull(),
    /** The page it is about: one that lists rivals, or one of the client's own. */
    page_url: text(),
    /** The cited page it came from, whose proof and answers it opens. */
    source_page_id: uuid().references(() => sourcePages.id, { onDelete: 'set null' }),
    /** What a site check found, one key per finding. A finding, like a cited page, has one fix at a time. */
    finding: text(),
    /** The finding in words, which the brief starts from. */
    finding_note: text(),
    priority: fixPriority().notNull().default('normal'),
    status: fixStatus().notNull().default('todo'),
    owner_role: text(),
    /** The member linked as owner, if any (F5-09). */
    owner_id: uuid(),
    due_on: date({ mode: 'string' }),
    notes: text().notNull().default(''),
    /** Null for a fix a site check added. */
    created_by: uuid().references(() => authUsers.id, { onDelete: 'set null' }),
    created_at: createdAt(),
    /** `FixBrief` in `@cq/source-gaps`; null until it is written. */
    brief: jsonb(),
    brief_at: at(),
    /** From when its questions are watched (F5-11). */
    done_at: at(),
    won_at: at(),
    won_by: uuid().references(() => authUsers.id, { onDelete: 'set null' }),
    /** Why it counts as won without the evidence, in the person's words. */
    won_note: text(),
    /** `FixEvidence` in `@cq/core`, while it is watched and after. */
    evidence: jsonb(),
    evidence_at: at(),
    /** The evidence shows a rise beyond normal swing (`suggestsWon`). */
    won_supported: boolean().notNull().default(false),
    /** "Not yet": the weeks of "after" data there were when a person put the suggestion off. */
    dismissed_weeks: smallint(),
  },
  (t) => [
    foreignKey({
      name: 'fixes_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    unique('fixes_id_project_id_key').on(t.id, t.project_id),
    uniqueIndex('fixes_finding_key')
      .on(t.project_id, t.finding)
      .where(sql`${t.finding} is not null and ${t.status} <> 'won'`),
    uniqueIndex('fixes_source_page_key')
      .on(t.source_page_id)
      .where(sql`${t.source_page_id} is not null and ${t.status} <> 'won'`),
    index('fixes_project_idx').on(t.project_id, t.status),
    index('fixes_workspace_idx').on(t.workspace_id, t.created_at),
    index('fixes_source_page_id_idx').on(t.source_page_id),
    index('fixes_owner_idx').on(t.workspace_id, t.owner_id),
    index('fixes_created_by_idx').on(t.created_by),
    index('fixes_won_by_idx').on(t.won_by),
    check('fixes_title_length', sql`char_length(btrim(${t.title})) between 1 and 200`),
    check(
      'fixes_page_url',
      sql`${t.page_url} is null or (char_length(${t.page_url}) <= 2000 and ${t.page_url} ~ '^https?://')`,
    ),
    check(
      'fixes_owner_role_length',
      sql`${t.owner_role} is null or char_length(btrim(${t.owner_role})) between 1 and 60`,
    ),
    check('fixes_notes_length', sql`char_length(${t.notes}) <= 4000`),
    check('fixes_won_note_length', sql`char_length(${t.won_note}) <= 1000`),
    check('fixes_done', sql`(${t.status} in ('done', 'won')) = (${t.done_at} is not null)`),
    check('fixes_won', sql`(${t.status} = 'won') = (${t.won_at} is not null)`),
    // "Won" needs the evidence or a person's note (F5-11).
    check(
      'fixes_won_why',
      sql`${t.status} <> 'won' or ${t.won_supported} or char_length(btrim(coalesce(${t.won_note}, ''))) > 0`,
    ),
    check('fixes_evidence', sql`${t.evidence} is null or ${t.done_at} is not null`),
    check('fixes_brief', sql`(${t.brief} is null) = (${t.brief_at} is null)`),
  ],
);

/**
 * The questions a fix should move, on some engines or all of them (F5-09). An edited question's new
 * version takes the old one's place, so a target is always a question as it is asked now.
 */
export const fixTargets = pgTable(
  'fix_targets',
  {
    fix_id: uuid().notNull(),
    prompt_id: uuid().notNull(),
    project_id: uuid().notNull(),
    workspace_id: uuid().notNull(),
    /** Null for every engine. */
    engines: engine().array(),
  },
  (t) => [
    primaryKey({ columns: [t.fix_id, t.prompt_id] }),
    foreignKey({
      name: 'fix_targets_fix_fk',
      columns: [t.fix_id, t.project_id],
      foreignColumns: [fixes.id, fixes.project_id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'fix_targets_prompt_fk',
      columns: [t.prompt_id, t.project_id],
      foreignColumns: [prompts.id, prompts.project_id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'fix_targets_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    index('fix_targets_prompt_idx').on(t.prompt_id, t.project_id),
    index('fix_targets_project_idx').on(t.project_id),
    check('fix_targets_engines', sql`${t.engines} is null or cardinality(${t.engines}) >= 1`),
  ],
);

/**
 * What the worker is asked to do for a project's sources: read a cited page, check the client's own
 * site, write a fix's brief. The schedule files most of them (`requested_by` null); a person files the
 * rest from the screens through the functions of this step. One open request for each page, site and
 * brief. Rows are kept 35 days, because a project's page checks are counted over 30.
 */
export const sourceRequests = pgTable(
  'source_requests',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid().notNull(),
    project_id: uuid().notNull(),
    kind: sourceRequestKind().notNull(),
    page_id: uuid().references(() => sourcePages.id, { onDelete: 'cascade' }),
    fix_id: uuid().references(() => fixes.id, { onDelete: 'cascade' }),
    /** Read the page again now, not our stored copy of up to 30 days (F5-04). */
    fresh: boolean().notNull().default(false),
    state: sourceRequestState().notNull().default('pending'),
    requested_by: uuid().references(() => authUsers.id, { onDelete: 'set null' }),
    attempts: smallint().notNull().default(0),
    created_at: createdAt(),
    started_at: at(),
    finished_at: at(),
    /** Why it could not be done, in words the screen shows. */
    failure: text(),
  },
  (t) => [
    foreignKey({
      name: 'source_requests_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    uniqueIndex('source_requests_open_page_key')
      .on(t.page_id)
      .where(sql`${t.kind} = 'page_check' and ${t.state} in ('pending', 'running')`),
    uniqueIndex('source_requests_open_site_key')
      .on(t.project_id)
      .where(sql`${t.kind} = 'site_check' and ${t.state} in ('pending', 'running')`),
    uniqueIndex('source_requests_open_brief_key')
      .on(t.fix_id)
      .where(sql`${t.kind} = 'brief' and ${t.state} in ('pending', 'running')`),
    index('source_requests_waiting_idx')
      .on(t.created_at)
      .where(sql`${t.state} in ('pending', 'running')`),
    index('source_requests_project_idx').on(t.project_id, t.kind, t.created_at),
    index('source_requests_workspace_idx').on(t.workspace_id, t.created_at),
    index('source_requests_page_id_idx').on(t.page_id),
    index('source_requests_fix_id_idx').on(t.fix_id),
    index('source_requests_requested_by_idx').on(t.requested_by),
    check(
      'source_requests_target',
      sql`(${t.kind} = 'page_check') = (${t.page_id} is not null) and (${t.kind} = 'brief') = (${t.fix_id} is not null)`,
    ),
    check('source_requests_failure', sql`(${t.state} = 'failed') = (${t.failure} is not null)`),
    check('source_requests_attempts', sql`${t.attempts} >= 0`),
  ],
);

// Client reports (step 13) ------------------------------------------------------------------------

export const reportKind = pgEnum('report_kind', REPORT_KINDS);
export const reportSendDay = pgEnum('report_send_day', REPORT_SEND_DAYS);
export const reportState = pgEnum('report_state', REPORT_STATES);
export const reportTrigger = pgEnum('report_trigger', REPORT_TRIGGERS);
export const deliveryState = pgEnum('delivery_state', DELIVERY_STATES);
export const recipientPause = pgEnum('recipient_pause', RECIPIENT_PAUSES);

/** When a project's monthly report and weekly summary go out (F6-06). No row: that one is off. */
export const reportSchedules = pgTable(
  'report_schedules',
  {
    project_id: uuid().notNull(),
    workspace_id: uuid().notNull(),
    kind: reportKind().notNull(),
    enabled: boolean().notNull().default(false),
    send_on: reportSendDay().notNull(),
    /** Each report waits until someone at the agency approves it. */
    hold: boolean().notNull().default(true),
    /** When it was turned on or its day changed: it sends nothing that was due before. */
    since: at().notNull().defaultNow(),
    updated_by: uuid().references(() => authUsers.id, { onDelete: 'set null' }),
    updated_at: at().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.project_id, t.kind] }),
    foreignKey({
      name: 'report_schedules_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    index('report_schedules_workspace_idx').on(t.workspace_id),
    index('report_schedules_updated_by_idx').on(t.updated_by),
    check(
      'report_schedules_day',
      sql`(${t.kind} = 'monthly') = (${t.send_on} in ('first_of_month', 'second_working_day'))`,
    ),
  ],
);

/**
 * Who a project's reports are emailed to, each at 9:00 on their own clock (F6-06). Nothing is sent to an
 * address that bounced, called a report spam or unsubscribed; the agency sees which, and why (F6-14).
 */
export const reportRecipients = pgTable(
  'report_recipients',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid().notNull(),
    project_id: uuid().notNull(),
    email: text().notNull(),
    name: text(),
    /** What the agency noted about them, such as "Head of marketing". */
    note: text(),
    /** An IANA name, such as `Asia/Kolkata`. */
    time_zone: text().notNull(),
    paused: recipientPause(),
    paused_at: at(),
    /** What the mail service said when an email came back. */
    paused_note: text(),
    /** When the agency was emailed about a bounce or a complaint. */
    told_at: at(),
    /**
     * Taken off the list by the agency. A paused address keeps its row, so that adding it again cannot
     * undo the pause.
     */
    removed_at: at(),
    /** In every email's unsubscribe link. The worker alone reads it. */
    unsubscribe_token: text().notNull(),
    created_by: uuid().references(() => authUsers.id, { onDelete: 'set null' }),
    created_at: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'report_recipients_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    uniqueIndex('report_recipients_email_key').on(t.project_id, t.email),
    uniqueIndex('report_recipients_unsubscribe_key').on(t.unsubscribe_token),
    index('report_recipients_address_idx').on(t.workspace_id, t.email),
    index('report_recipients_created_by_idx').on(t.created_by),
    check(
      'report_recipients_email_format',
      sql`${t.email} = lower(btrim(${t.email})) and char_length(${t.email}) <= 254 and ${t.email} ~ ${sql.raw(`'${EMAIL}'`)}`,
    ),
    check(
      'report_recipients_lengths',
      sql`coalesce(char_length(btrim(${t.name})), 1) between 1 and 80 and coalesce(char_length(btrim(${t.note})), 1) between 1 and 120`,
    ),
    check(
      'report_recipients_time_zone',
      sql`${t.time_zone} ~ ${sql.raw(`'${TIME_ZONE}'`)} and char_length(${t.time_zone}) <= 64`,
    ),
    check('report_recipients_paused', sql`(${t.paused} is null) = (${t.paused_at} is null)`),
    check('report_recipients_removed', sql`${t.removed_at} is null or ${t.paused} is not null`),
    check('report_recipients_unsubscribe', sql`${t.unsubscribe_token} ~ '^[A-Za-z0-9_-]{43}$'`),
  ],
);

/**
 * One client report (F6): what was asked for, how far it is, and once it is made its numbers, words and
 * branding, frozen (SP-27). Its page is drawn from `report` alone, so checks that come in later change
 * nothing in it. The agency's comments stand beside the numbers, apart from them (F6-14).
 */
export const clientReports = pgTable(
  'client_reports',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid().notNull(),
    project_id: uuid().notNull(),
    kind: reportKind().notNull(),
    period_from: date({ mode: 'string' }).notNull(),
    /** The day after its last. */
    period_to: date({ mode: 'string' }).notNull(),
    trigger: reportTrigger().notNull(),
    requested_by: uuid().references(() => authUsers.id, { onDelete: 'set null' }),
    created_at: createdAt(),
    /** The day its schedule sends it on; null for one a person asked for, which goes out when approved. */
    send_on: date({ mode: 'string' }),
    hold: boolean().notNull(),

    state: reportState().notNull().default('preparing'),
    attempts: smallint().notNull().default(0),
    claimed_at: at(),
    made_at: at(),
    /** Why it could not be made: a key of REPORT_FAILURES in `@cq/reports`. */
    failure: text(),
    released_at: at(),
    /** Null when it went out by itself. */
    released_by: uuid().references(() => authUsers.id, { onDelete: 'set null' }),

    /** `ClientReport` in `@cq/reports`. */
    report: jsonb(),
    /** The agency's branding, sender and reply-to as they were when it was made. */
    branding: jsonb(),
    /** Its first: there was nothing before to compare with (F6-14). */
    baseline: boolean().notNull().default(false),
    /** The agency's words, by the place they stand beside (REPORT_COMMENT_PLACES). */
    comments: jsonb().notNull().default({}),

    pdf_state: auditPdfState().notNull().default('none'),
    pdf_attempts: smallint().notNull().default(0),
    pdf_claimed_at: at(),
    /** The PDF's object key in R2: kept while a newer one is printed, so its file can always be deleted. */
    pdf_key: text(),
    pdf_bytes: integer(),
  },
  (t) => [
    foreignKey({
      name: 'client_reports_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    unique('client_reports_id_project_id_key').on(t.id, t.project_id),
    // One draft of a period at a time: asking again makes it afresh.
    uniqueIndex('client_reports_draft_key')
      .on(t.project_id, t.kind, t.period_from)
      .where(sql`${t.state} in ('preparing', 'held', 'failed')`),
    // And a schedule reports a period once.
    uniqueIndex('client_reports_scheduled_key')
      .on(t.project_id, t.kind, t.period_from)
      .where(sql`${t.trigger} = 'schedule'`),
    index('client_reports_project_idx').on(t.project_id, t.created_at.desc()),
    index('client_reports_workspace_idx').on(t.workspace_id, t.created_at),
    index('client_reports_waiting_idx')
      .on(t.created_at)
      .where(sql`${t.state} = 'preparing' or ${t.pdf_state} = 'pending'`),
    index('client_reports_requested_by_idx').on(t.requested_by),
    index('client_reports_released_by_idx').on(t.released_by),
    check('client_reports_period', sql`${t.period_to} > ${t.period_from}`),
    check('client_reports_send_on', sql`(${t.trigger} = 'schedule') = (${t.send_on} is not null)`),
    check(
      'client_reports_made',
      sql`${t.state} not in ('held', 'released') or (${t.report} is not null and ${t.branding} is not null and ${t.made_at} is not null)`,
    ),
    check('client_reports_released', sql`(${t.state} = 'released') = (${t.released_at} is not null)`),
    check('client_reports_failed', sql`(${t.state} = 'failed') = (${t.failure} is not null)`),
    check('client_reports_comments', sql`jsonb_typeof(${t.comments}) = 'object'`),
    check(
      'client_reports_pdf',
      sql`(${t.pdf_state} <> 'ready' or ${t.pdf_key} is not null) and (${t.pdf_state} = 'none' or (${t.state} = 'released' and ${t.kind} = 'monthly'))`,
    ),
    check('client_reports_attempts', sql`${t.attempts} >= 0 and ${t.pdf_attempts} >= 0`),
  ],
);

/**
 * One email of one report to one address (F6-10, F6-11): when it is due, what became of it, and how often
 * it was opened. Sending a report again adds a round. The address is kept as it was sent to, so the
 * archive says who got a report after they leave the list.
 */
export const reportDeliveries = pgTable(
  'report_deliveries',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid().notNull(),
    project_id: uuid().notNull(),
    report_id: uuid().notNull(),
    recipient_id: uuid().references(() => reportRecipients.id, { onDelete: 'set null' }),
    email: text().notNull(),
    name: text(),
    /** 1 for the first sending. */
    round: smallint().notNull().default(1),
    due_at: at().notNull(),
    state: deliveryState().notNull().default('due'),
    attempts: smallint().notNull().default(0),
    claimed_at: at(),
    sent_at: at(),
    /** The email's id at Resend, which its events carry. */
    provider_id: text(),
    /** Whether the PDF went with it: a monthly report's does, unless it could not be printed. */
    with_pdf: boolean().notNull().default(false),
    /** Why it was given up on, in the mail service's words. */
    failure: text(),
    delivered_at: at(),
    bounced_at: at(),
    complained_at: at(),
    opens: integer().notNull().default(0),
    last_opened_at: at(),
    created_at: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'report_deliveries_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'report_deliveries_report_fk',
      columns: [t.report_id, t.project_id],
      foreignColumns: [clientReports.id, clientReports.project_id],
    }).onDelete('cascade'),
    uniqueIndex('report_deliveries_address_key').on(t.report_id, t.email, t.round),
    uniqueIndex('report_deliveries_provider_id_key')
      .on(t.provider_id)
      .where(sql`${t.provider_id} is not null`),
    index('report_deliveries_due_idx')
      .on(t.due_at)
      .where(sql`${t.state} = 'due'`),
    index('report_deliveries_project_idx').on(t.project_id),
    index('report_deliveries_workspace_idx').on(t.workspace_id, t.created_at),
    index('report_deliveries_recipient_id_idx').on(t.recipient_id),
    check('report_deliveries_sent', sql`(${t.state} = 'sent') = (${t.sent_at} is not null)`),
    check('report_deliveries_failed', sql`(${t.state} = 'failed') = (${t.failure} is not null)`),
    check('report_deliveries_counts', sql`${t.round} >= 1 and ${t.attempts} >= 0 and ${t.opens} >= 0`),
  ],
);

// Alerts to an agency (step 14) ---------------------------------------------------------------------

export const alertRule = pgEnum('alert_rule', ALERT_RULES);
export const alertCadence = pgEnum('alert_cadence', ALERT_CADENCES);
export const alertClosing = pgEnum('alert_closing', ALERT_CLOSINGS);
export const alertTelling = pgEnum('alert_telling', ALERT_TELLINGS);
export const alertChannel = pgEnum('alert_channel', ALERT_CHANNELS);
export const alertNoticeState = pgEnum('alert_notice_state', ALERT_NOTICE_STATES);

/**
 * How one project is watched (F7-07): which rules are on, when it is quiet, and the Slack channel its
 * alerts go to. Every tracked project has a row from its first day. The thresholds are in no table,
 * because nobody can set them.
 */
export const alertSettings = pgTable(
  'alert_settings',
  {
    project_id: uuid().primaryKey(),
    workspace_id: uuid().notNull(),
    sov_drop: boolean().notNull().default(true),
    new_rival: boolean().notNull().default(true),
    wrong_fact: boolean().notNull().default(true),
    /** The hour its quiet hours start; null for none. They end at 9:00 on each reader's clock (F7-05). */
    quiet_from: smallint().default(DEFAULT_QUIET_FROM),
    /** Null for email only. */
    slack_channel_id: text(),
    slack_channel_name: text(),
    /** What Slack said when it took no message for the channel: until another is picked, email it is. */
    slack_failure: text(),
    slack_failed_at: at(),
    /** Until then its alerts wait in the inbox (F7-05). */
    muted_until: at(),
    muted_by: uuid().references(() => authUsers.id, { onDelete: 'set null' }),
    updated_at: at().notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'alert_settings_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    index('alert_settings_workspace_idx').on(t.workspace_id),
    index('alert_settings_muted_by_idx').on(t.muted_by),
    check('alert_settings_quiet_from', sql`${t.quiet_from} between 18 and 23`),
    check(
      'alert_settings_slack_channel',
      sql`(${t.slack_channel_id} is null) = (${t.slack_channel_name} is null) and ${t.slack_channel_id} ~ '^[A-Z0-9]{2,32}$' and char_length(${t.slack_channel_name}) between 1 and 80`,
    ),
    check(
      'alert_settings_slack_failure',
      sql`(${t.slack_failure} is null) = (${t.slack_failed_at} is null) and (${t.slack_failure} is null or ${t.slack_channel_id} is not null)`,
    ),
  ],
);

/** Who gets a project's alerts by email (F7-06). Somebody who leaves the workspace leaves its lists too. */
export const alertRecipients = pgTable(
  'alert_recipients',
  {
    project_id: uuid().notNull(),
    user_id: uuid().notNull(),
    workspace_id: uuid().notNull(),
    created_at: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.project_id, t.user_id] }),
    foreignKey({
      name: 'alert_recipients_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'alert_recipients_member_fk',
      columns: [t.workspace_id, t.user_id],
      foreignColumns: [members.workspace_id, members.user_id],
    }).onDelete('cascade'),
    index('alert_recipients_member_idx').on(t.workspace_id, t.user_id),
  ],
);

/**
 * What the rules found, one row for as long as it is the same alert (F7-05): the rule and its `key` say
 * which series, name or claim it is about, and `facts` holds the numbers of the last check that found it.
 * An engine's note (F7-09) is the workspace's, belongs to no one project, and is closed from the start.
 */
export const alerts = pgTable(
  'alerts',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    project_id: uuid(),
    rule: alertRule().notNull(),
    key: text().notNull(),
    /** One rule's facts in `@cq/alerts`, whose messages and screens read them back. */
    facts: jsonb().notNull(),
    opened_at: at().notNull().defaultNow(),
    /** The day of the last check that found it. */
    seen_on: date({ mode: 'string' }).notNull(),
    /** The check of the last message about it that went out, and its numbers; null when none has. */
    told_on: date({ mode: 'string' }),
    told_facts: jsonb(),
    /** Checks in a row that could have found it again and did not (F7-11). */
    quiet_checks: smallint().notNull().default(0),
    closed_at: at(),
    closing: alertClosing(),
    /** Who did what closed it; null when it closed by itself. */
    closed_by: uuid().references(() => authUsers.id, { onDelete: 'set null' }),
  },
  (t) => [
    foreignKey({
      name: 'alerts_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    unique('alerts_id_workspace_id_key').on(t.id, t.workspace_id),
    // The same alert is open once.
    uniqueIndex('alerts_open_key')
      .on(t.project_id, t.key)
      .where(sql`${t.closed_at} is null`),
    index('alerts_key_idx').on(t.workspace_id, t.key, t.seen_on),
    index('alerts_project_idx').on(t.project_id, t.opened_at),
    index('alerts_workspace_idx').on(t.workspace_id, t.opened_at),
    index('alerts_closed_by_idx').on(t.closed_by),
    check('alerts_key_length', sql`char_length(${t.key}) between 1 and 200`),
    check(
      'alerts_facts',
      sql`jsonb_typeof(${t.facts}) = 'object' and coalesce(jsonb_typeof(${t.told_facts}), 'object') = 'object'`,
    ),
    check('alerts_told', sql`(${t.told_on} is null) = (${t.told_facts} is null)`),
    check('alerts_closed', sql`(${t.closed_at} is null) = (${t.closing} is null)`),
    check(
      'alerts_engine_note',
      sql`(${t.rule} = 'engine_changed') = (${t.project_id} is null) and (${t.project_id} is not null or ${t.closed_at} is not null)`,
    ),
    check('alerts_quiet_checks', sql`${t.quiet_checks} >= 0`),
  ],
);

/**
 * The checks the rules have run over (F7-01): each once, so that numbers worked out again later tell
 * nobody twice. `outcome` says how each share-of-voice series stood, which the settings page shows while
 * a rule is still learning (F7-10).
 */
export const alertChecks = pgTable(
  'alert_checks',
  {
    project_id: uuid().notNull(),
    workspace_id: uuid().notNull(),
    cadence: alertCadence().notNull(),
    /** The Monday of a week's check, or the day of a daily one. */
    checked_on: date({ mode: 'string' }).notNull(),
    judged_at: at().notNull().defaultNow(),
    /** `CheckOutcome` in `@cq/alerts`. */
    outcome: jsonb().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.project_id, t.cadence, t.checked_on] }),
    foreignKey({
      name: 'alert_checks_project_fk',
      columns: [t.project_id, t.workspace_id],
      foreignColumns: [projects.id, projects.workspace_id],
    }).onDelete('cascade'),
    index('alert_checks_workspace_idx').on(t.workspace_id),
    check('alert_checks_outcome', sql`jsonb_typeof(${t.outcome}) = 'object'`),
  ],
);

/**
 * One alert on its way to one person or one Slack channel (F7-05, F7-06): when it may go, and what became
 * of it. All that is due for the same place goes in one message, whose id its rows share.
 */
export const alertNotices = pgTable(
  'alert_notices',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid().notNull(),
    alert_id: uuid().notNull(),
    /** The day of the check it is told for, and how. */
    told_on: date({ mode: 'string' }).notNull(),
    told: alertTelling().notNull(),
    channel: alertChannel().notNull(),
    /** Who is emailed. */
    user_id: uuid().references(() => authUsers.id, { onDelete: 'cascade' }),
    /** Where Slack posts it, with the channel's name on that day. */
    slack_channel_id: text(),
    slack_channel_name: text(),
    /** Set on an email that stands in for a Slack message, with what Slack said (section 4.4). */
    slack_failure: text(),
    due_at: at().notNull(),
    state: alertNoticeState().notNull().default('due'),
    message_id: uuid(),
    attempts: smallint().notNull().default(0),
    claimed_at: at(),
    sent_at: at(),
    /** The email's id at Resend, or the Slack message's time stamp. */
    provider_id: text(),
    /** Why it was given up on. */
    failure: text(),
    created_at: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'alert_notices_alert_fk',
      columns: [t.alert_id, t.workspace_id],
      foreignColumns: [alerts.id, alerts.workspace_id],
    }).onDelete('cascade'),
    // An alert waits once for each place: what a later check adds changes the row that waits.
    uniqueIndex('alert_notices_email_due_key')
      .on(t.alert_id, t.user_id)
      .where(sql`${t.state} = 'due' and ${t.channel} = 'email'`),
    uniqueIndex('alert_notices_slack_due_key')
      .on(t.alert_id, t.slack_channel_id)
      .where(sql`${t.state} = 'due' and ${t.channel} = 'slack'`),
    index('alert_notices_due_idx')
      .on(t.due_at)
      .where(sql`${t.state} = 'due'`),
    index('alert_notices_alert_idx').on(t.alert_id, t.told_on),
    index('alert_notices_message_idx').on(t.message_id),
    index('alert_notices_workspace_idx').on(t.workspace_id, t.created_at),
    index('alert_notices_user_id_idx').on(t.user_id),
    check(
      'alert_notices_place',
      sql`(${t.channel} = 'email') = (${t.user_id} is not null) and (${t.channel} = 'slack') = (${t.slack_channel_id} is not null) and (${t.slack_channel_id} is null) = (${t.slack_channel_name} is null)`,
    ),
    check('alert_notices_sent', sql`(${t.state} = 'sent') = (${t.sent_at} is not null)`),
    check('alert_notices_failed', sql`(${t.state} = 'failed') = (${t.failure} is not null)`),
    check('alert_notices_attempts', sql`${t.attempts} >= 0`),
  ],
);

/**
 * The Slack workspace our app is installed in, one for each of ours (F7-06, SP-30). The bot token is
 * encrypted by the web app and opened by the worker; the key is in their settings and never here.
 */
export const slackConnections = pgTable(
  'slack_connections',
  {
    workspace_id: uuid()
      .primaryKey()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    team_id: text().notNull(),
    team_name: text().notNull(),
    bot_user_id: text().notNull(),
    /** `sealToken` in `@cq/slack`; null once Slack has taken the token back. */
    token_box: text(),
    connected_by: uuid().references(() => authUsers.id, { onDelete: 'set null' }),
    connected_at: at().notNull().defaultNow(),
    /** When the token stopped working, and why: the app was removed from Slack, say (section 4.7). */
    lost_at: at(),
    lost_reason: text(),
    /** When the Owner and the Admins were told so. */
    told_at: at(),
  },
  (t) => [
    index('slack_connections_team_idx').on(t.team_id),
    index('slack_connections_connected_by_idx').on(t.connected_by),
    check(
      'slack_connections_names',
      sql`${t.team_id} ~ '^[A-Z0-9]{2,32}$' and ${t.bot_user_id} ~ '^[A-Z0-9]{2,32}$' and char_length(btrim(${t.team_name})) between 1 and 255`,
    ),
    check('slack_connections_token_box', sql`char_length(${t.token_box}) between 20 and 2000`),
    check(
      'slack_connections_lost',
      sql`(${t.lost_at} is null) = (${t.token_box} is not null) and (${t.lost_at} is null) = (${t.lost_reason} is null) and (${t.told_at} is null or ${t.lost_at} is not null)`,
    ),
  ],
);

// Step 15: usage meter, limits and billing (F8) -----------------------------------------------------

export const billingCurrency = pgEnum('billing_currency', CURRENCIES);
export const billingInterval = pgEnum('billing_interval', INTERVALS);
export const billingProvider = pgEnum('billing_provider', BILLING_PROVIDERS);
export const billingCollection = pgEnum('billing_collection', COLLECTIONS);
export const subscriptionStatus = pgEnum('subscription_status', SUBSCRIPTION_STATUSES);

/**
 * What the plans cost by the year and at the founding price (section 4.5), before tax. A plan's monthly
 * list price is on its own row of `plans`, so each price is written once. No price, not for sale.
 */
export const planPrices = pgTable(
  'plan_prices',
  {
    plan_id: text()
      .notNull()
      .references(() => plans.id, { onDelete: 'cascade' }),
    currency: billingCurrency().notNull(),
    interval: billingInterval().notNull(),
    founding: boolean().notNull(),
    amount_minor: bigint({ mode: 'number' }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.plan_id, t.currency, t.interval, t.founding] }),
    check('plan_prices_not_the_list_price', sql`${t.interval} = 'year' or ${t.founding}`),
    check('plan_prices_positive', sql`${t.amount_minor} > 0`),
  ],
);

/**
 * The one record of what a workspace is on (F8-18), whichever provider takes the money: its plan, what it
 * pays, the period it is in and what happens when that ends. `workspaces.plan_id` and its dates, which the
 * limits read, follow it by a trigger, and it follows them when a plan is set without payment (a trial, a
 * pilot, a plan the founders gave). A subscription is billed when it has a price.
 */
export const subscriptions = pgTable(
  'subscriptions',
  {
    workspace_id: uuid()
      .primaryKey()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    plan_id: text()
      .notNull()
      .references(() => plans.id, { onDelete: 'restrict' }),
    status: subscriptionStatus().notNull(),
    /** By the billing country, unless the founders made an exception (section 4.10). */
    currency: billingCurrency().notNull(),
    interval: billingInterval(),
    /** The price of one interval, before tax. Null when we charge nothing: a trial, a pilot, a deal. */
    price_minor: bigint({ mode: 'number' }),
    founding: boolean().notNull().default(false),
    /** The founding price is kept until this day (F8-11). */
    founding_until: date({ mode: 'string' }),
    started_at: at().notNull(),
    /** The period the workspace is in; null for a plan without one (Free, or set by the founders). */
    period_start: at(),
    period_end: at(),
    /** The day of the month it renews on, which a shorter month does not change. */
    anchor_day: smallint(),
    /** The end of the last period that is paid for. */
    paid_until: at(),
    collection: billingCollection(),
    provider: billingProvider(),
    provider_customer_id: text(),
    /** The mandate the provider charges by itself; null when the renewal is paid by a link. */
    provider_subscription_id: text(),
    /** "Visa card ending 4366", as the billing page shows it. Never a number or an address. */
    method_label: text(),
    cancel_at_period_end: boolean().notNull().default(false),
    cancel_reason: text(),
    /** What it changes to at the renewal: a smaller plan, months in place of a year, or the list price. */
    next_plan_id: text().references(() => plans.id, { onDelete: 'restrict' }),
    next_interval: billingInterval(),
    next_founding: boolean(),
    next_price_minor: bigint({ mode: 'number' }),
    /** Since when a renewal is unpaid; when tracking paused over it; when the account closes (F8-14). */
    past_due_since: at(),
    paused_at: at(),
    closes_at: at(),
    updated_at: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('subscriptions_provider_subscription_key').on(t.provider_subscription_id),
    index('subscriptions_plan_id_idx').on(t.plan_id),
    index('subscriptions_next_plan_id_idx').on(t.next_plan_id),
    index('subscriptions_period_end_idx')
      .on(t.period_end)
      .where(sql`${t.price_minor} is not null`),
    index('subscriptions_closes_at_idx')
      .on(t.closes_at)
      .where(sql`${t.closes_at} is not null`),
    check(
      'subscriptions_billed',
      sql`${t.price_minor} is null or (${t.price_minor} > 0 and num_nulls(${t.interval}, ${t.period_start}, ${t.period_end}, ${t.anchor_day}, ${t.paid_until}, ${t.collection}, ${t.provider}) = 0)`,
    ),
    check(
      'subscriptions_not_billed',
      sql`${t.price_minor} is not null or (${t.status} in ('trialing', 'active') and num_nonnulls(${t.interval}, ${t.anchor_day}, ${t.paid_until}, ${t.collection}, ${t.provider}, ${t.provider_subscription_id}, ${t.next_plan_id}, ${t.past_due_since}, ${t.paused_at}, ${t.closes_at}) = 0 and not ${t.founding} and not ${t.cancel_at_period_end})`,
    ),
    check('subscriptions_trial_has_an_end', sql`${t.status} <> 'trialing' or ${t.period_end} is not null`),
    check('subscriptions_period', sql`${t.price_minor} is null or ${t.period_end} > ${t.period_start}`),
    check('subscriptions_anchor_day', sql`${t.anchor_day} between 1 and 31`),
    check('subscriptions_founding_until', sql`${t.founding} = (${t.founding_until} is not null)`),
    check(
      'subscriptions_next',
      sql`num_nonnulls(${t.next_plan_id}, ${t.next_interval}, ${t.next_founding}, ${t.next_price_minor}) in (0, 4)`,
    ),
    check('subscriptions_past_due', sql`${t.status} <> 'past_due' or ${t.past_due_since} is not null`),
    check('subscriptions_paused', sql`${t.status} <> 'paused' or ${t.paused_at} is not null`),
    check(
      'subscriptions_closing',
      sql`(${t.closes_at} is not null) = (${t.status} in ('paused', 'cancelled'))`,
    ),
    check('subscriptions_cancelled', sql`${t.status} <> 'cancelled' or ${t.cancel_at_period_end}`),
    check('subscriptions_cancel_reason', sql`char_length(${t.cancel_reason}) between 1 and 500`),
    check('subscriptions_method_label', sql`char_length(${t.method_label}) between 1 and 80`),
  ],
);

/** Whether a GSTIN is still registered: a founder looks it up on the GST portal (gap G9). */
export const gstinStatus = pgEnum('gstin_status', GSTIN_STATUSES);
export const checkoutKind = pgEnum('checkout_kind', CHECKOUT_KINDS);
export const checkoutState = pgEnum('checkout_state', CHECKOUT_STATES);
export const checkoutProblem = pgEnum('checkout_problem', CHECKOUT_PROBLEMS);
export const mandateLife = pgEnum('mandate_life', MANDATE_LIVES);
export const taxTreatment = pgEnum('tax_treatment', TAX_TREATMENTS);

/** Whom a workspace's invoices are made out to (F8-09). Its country is the workspace's own. */
export const billingDetails = pgTable(
  'billing_details',
  {
    workspace_id: uuid()
      .primaryKey()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    legal_name: text().notNull(),
    address: text().notNull(),
    /** The state's GST code, which decides CGST and SGST or IGST; null outside India. */
    state: text(),
    /** Optional: without one an invoice is business-to-consumer. */
    gstin: text(),
    gstin_status: gstinStatus(),
    updated_by: uuid().references(() => authUsers.id, { onDelete: 'set null' }),
    updated_at: at().notNull().defaultNow(),
  },
  (t) => [
    index('billing_details_updated_by_idx').on(t.updated_by),
    check('billing_details_legal_name', sql`char_length(btrim(${t.legal_name})) between 1 and 200`),
    check('billing_details_address', sql`char_length(btrim(${t.address})) between 1 and 500`),
    check('billing_details_state', sql`${t.state} ~ '^[0-9]{2}$'`),
    check(
      'billing_details_gstin',
      sql`${t.gstin} is null or (${t.state} is not null and ${t.gstin} ~ ${sql.raw(`'${GSTIN}'`)} and left(${t.gstin}, 2) = ${t.state})`,
    ),
    check('billing_details_gstin_status', sql`(${t.gstin} is null) = (${t.gstin_status} is null)`),
  ],
);

/** Our own company, as every invoice names it: one row, which the founders keep in `/admin`. */
export const sellerDetails = pgTable(
  'seller_details',
  {
    only_one: boolean().primaryKey().default(true),
    legal_name: text().notNull(),
    address: text().notNull(),
    state: text().notNull(),
    gstin: text().notNull(),
    /** The service accounting code of what we sell, as the chartered accountant confirms it. */
    sac: text().notNull(),
    /** Where a customer writes to about an invoice. */
    email: text().notNull(),
    updated_by: uuid().references(() => authUsers.id, { onDelete: 'set null' }),
    updated_at: at().notNull().defaultNow(),
  },
  (t) => [
    index('seller_details_updated_by_idx').on(t.updated_by),
    check('seller_details_only_one', sql`${t.only_one}`),
    check('seller_details_legal_name', sql`char_length(btrim(${t.legal_name})) between 1 and 200`),
    check('seller_details_address', sql`char_length(btrim(${t.address})) between 1 and 500`),
    check(
      'seller_details_gstin',
      sql`${t.gstin} ~ ${sql.raw(`'${GSTIN}'`)} and left(${t.gstin}, 2) = ${t.state}`,
    ),
    check('seller_details_sac', sql`${t.sac} ~ '^[0-9]{4,8}$'`),
    check('seller_details_email', sql`${t.email} ~ ${sql.raw(`'${EMAIL}'`)}`),
  ],
);

/** Our Letters of Undertaking, one per financial year: without that year's, no export is invoiced. */
export const sellerLuts = pgTable(
  'seller_luts',
  {
    /** `2026-27`, April to March. */
    financial_year: text().primaryKey(),
    /** The acknowledgement's reference number, as the invoice quotes it. */
    arn: text().notNull(),
    saved_by: uuid().references(() => authUsers.id, { onDelete: 'set null' }),
    saved_at: at().notNull().defaultNow(),
  },
  (t) => [
    index('seller_luts_saved_by_idx').on(t.saved_by),
    check('seller_luts_financial_year', sql`${t.financial_year} ~ '^20[0-9]{2}-[0-9]{2}$'`),
    check('seller_luts_arn', sql`${t.arn} ~ '^[A-Z0-9]{15}$'`),
  ],
);

/**
 * The founding price's 25 places (F8-11): a row each, so a twenty-sixth cannot exist. A place is held while
 * its agency is at the payment page, taken with the first payment, and never given to another after that,
 * the workspace deleted or not.
 */
export const foundingPlaces = pgTable(
  'founding_places',
  {
    place: smallint().primaryKey(),
    workspace_id: uuid().references(() => workspaces.id, { onDelete: 'set null' }),
    held_until: at(),
    taken_at: at(),
    /** The founding price is kept until this day: 24 months from the first payment at it. */
    locked_until: date({ mode: 'string' }),
  },
  (t) => [
    uniqueIndex('founding_places_workspace_key').on(t.workspace_id),
    check('founding_places_count', sql`${t.place} between 1 and 25`),
    check(
      'founding_places_taken',
      sql`(${t.taken_at} is null) = (${t.locked_until} is null) and (${t.taken_at} is null or ${t.held_until} is null)`,
    ),
  ],
);

/**
 * What an Owner asks to pay for, or the worker asks them to (section 4.2). The web app files the choice and
 * never an amount; the worker works out what it costs, opens the provider's page for it and watches what
 * becomes of it. The mandate that a page set up lives on here (`mandate_state`).
 */
export const checkouts = pgTable(
  'checkouts',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    kind: checkoutKind().notNull(),
    plan_id: text()
      .notNull()
      .references(() => plans.id, { onDelete: 'restrict' }),
    interval: billingInterval().notNull(),
    founding: boolean().notNull(),
    currency: billingCurrency().notNull(),
    /** Null when the worker asks: a renewal that is paid by a link. */
    requested_by: uuid().references(() => authUsers.id, { onDelete: 'set null' }),
    requested_at: at().notNull().defaultNow(),
    state: checkoutState().notNull().default('requested'),
    problem: checkoutProblem(),
    /** The plan's price for one interval, before tax. */
    price_minor: bigint({ mode: 'number' }),
    collection: billingCollection(),
    /** What the page charges now; null when it only approves a mandate. */
    net_minor: bigint({ mode: 'number' }),
    tax_minor: bigint({ mode: 'number' }),
    total_minor: bigint({ mode: 'number' }),
    tax_treatment: taxTreatment(),
    /** What the mandate charges at each renewal, tax included. */
    renews_minor: bigint({ mode: 'number' }),
    period_start: at(),
    period_end: at(),
    anchor_day: smallint(),
    description: text(),
    provider: billingProvider(),
    mandate_id: text(),
    link_id: text(),
    /** The provider's page. */
    url: text(),
    expires_at: at(),
    opened_at: at(),
    settled_at: at(),
    mandate_state: mandateLife(),
    /** The worker's bookkeeping. */
    claimed_at: at(),
    attempts: smallint().notNull().default(0),
    checked_at: at(),
    error: text(),
  },
  (t) => [
    index('checkouts_workspace_idx').on(t.workspace_id, t.requested_at),
    index('checkouts_plan_id_idx').on(t.plan_id),
    index('checkouts_requested_by_idx').on(t.requested_by),
    // One is being opened and one is open: the worker closes the old page before it opens a new one.
    uniqueIndex('checkouts_one_requested')
      .on(t.workspace_id)
      .where(sql`${t.state} = 'requested'`),
    uniqueIndex('checkouts_one_open')
      .on(t.workspace_id)
      .where(sql`${t.state} = 'open'`),
    uniqueIndex('checkouts_mandate_key').on(t.mandate_id),
    uniqueIndex('checkouts_link_key').on(t.link_id),
    index('checkouts_mandates_idx')
      .on(t.workspace_id)
      .where(sql`${t.mandate_state} in ('live', 'ending')`),
    check(
      'checkouts_open',
      sql`${t.state} not in ('open', 'done') or (num_nulls(${t.price_minor}, ${t.collection}, ${t.period_start}, ${t.period_end}, ${t.anchor_day}, ${t.description}, ${t.provider}) = 0)`,
    ),
    check(
      'checkouts_page',
      sql`${t.state} <> 'open' or (num_nonnulls(${t.mandate_id}, ${t.link_id}) = 1 and num_nulls(${t.url}, ${t.expires_at}, ${t.opened_at}) = 0)`,
    ),
    check('checkouts_one_way', sql`num_nonnulls(${t.mandate_id}, ${t.link_id}) <= 1`),
    check('checkouts_url', sql`${t.url} ~ '^https://' and char_length(${t.url}) <= 2000`),
    check(
      'checkouts_charge',
      sql`num_nonnulls(${t.net_minor}, ${t.tax_minor}, ${t.total_minor}) in (0, 3) and (${t.net_minor} is null or (${t.net_minor} > 0 and ${t.tax_minor} >= 0 and ${t.total_minor} = ${t.net_minor} + ${t.tax_minor}))`,
    ),
    check('checkouts_tax_treatment', sql`(${t.net_minor} is null) = (${t.tax_treatment} is null)`),
    check('checkouts_settled', sql`(${t.state} in ('requested', 'open')) = (${t.settled_at} is null)`),
    check('checkouts_problem', sql`(${t.state} = 'failed') = (${t.problem} is not null)`),
    check('checkouts_mandate_state', sql`${t.mandate_state} is null or ${t.mandate_id} is not null`),
    check('checkouts_description', sql`char_length(${t.description}) between 1 and 500`),
    check('checkouts_error', sql`char_length(${t.error}) <= 300`),
  ],
);

/** The recurring prices we made at the provider, tax included: made once and used again. */
export const providerPrices = pgTable(
  'provider_prices',
  {
    plan_id: text()
      .notNull()
      .references(() => plans.id, { onDelete: 'cascade' }),
    currency: billingCurrency().notNull(),
    interval: billingInterval().notNull(),
    amount_minor: bigint({ mode: 'number' }).notNull(),
    provider_price_id: text().notNull(),
    created_at: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.plan_id, t.currency, t.interval, t.amount_minor] }),
    uniqueIndex('provider_prices_id_key').on(t.provider_price_id),
  ],
);

/** What the provider told us, once a message, and whether we have acted on it (section 4.2). Only ids. */
export const webhookEvents = pgTable(
  'webhook_events',
  {
    id: text().primaryKey(),
    type: text().notNull(),
    occurred_at: at().notNull(),
    mandate_id: text(),
    link_id: text(),
    payment_id: text(),
    refund_id: text(),
    received_at: at().notNull().defaultNow(),
    handled_at: at(),
  },
  (t) => [
    index('webhook_events_received_at_idx').on(t.received_at),
    index('webhook_events_waiting_idx')
      .on(t.received_at)
      .where(sql`${t.handled_at} is null`),
    check(
      'webhook_events_names',
      sql`char_length(${t.id}) between 1 and 100 and char_length(${t.type}) between 1 and 60`,
    ),
  ],
);

/**
 * Every payment the provider took for us (section 4.2). The ledger outlives the workspace, as the law wants
 * of an invoice's records, so it names the workspace without referring to its row; nothing in it is ever
 * changed but the provider's fee, once that is known, and what was refunded.
 */
export const payments = pgTable(
  'payments',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid().notNull(),
    checkout_id: uuid(),
    /** False for money that paid for nothing, such as a charge on a mandate already replaced. */
    applied: boolean().notNull().default(true),
    kind: checkoutKind().notNull(),
    plan_id: text().notNull(),
    interval: billingInterval().notNull(),
    founding: boolean().notNull(),
    description: text().notNull(),
    period_start: at().notNull(),
    period_end: at().notNull(),
    currency: billingCurrency().notNull(),
    tax_treatment: taxTreatment().notNull(),
    net_minor: bigint({ mode: 'number' }).notNull(),
    cgst_minor: bigint({ mode: 'number' }).notNull(),
    sgst_minor: bigint({ mode: 'number' }).notNull(),
    igst_minor: bigint({ mode: 'number' }).notNull(),
    total_minor: bigint({ mode: 'number' }).notNull(),
    provider: billingProvider().notNull(),
    provider_payment_id: text().notNull(),
    method_label: text().notNull(),
    /** What the provider kept, in the currency it settles in, and the GST in that. */
    fee_currency: billingCurrency(),
    fee_minor: bigint({ mode: 'number' }),
    fee_tax_minor: bigint({ mode: 'number' }),
    refunded_minor: bigint({ mode: 'number' }).notNull().default(0),
    paid_at: at().notNull(),
    created_at: createdAt(),
  },
  (t) => [
    uniqueIndex('payments_provider_payment_key').on(t.provider_payment_id),
    index('payments_workspace_idx').on(t.workspace_id, t.paid_at),
    index('payments_paid_at_idx').on(t.paid_at),
    check(
      'payments_total',
      sql`${t.net_minor} > 0 and ${t.total_minor} = ${t.net_minor} + ${t.cgst_minor} + ${t.sgst_minor} + ${t.igst_minor}`,
    ),
    check(
      'payments_tax',
      sql`case ${t.tax_treatment} when 'cgst_sgst' then ${t.igst_minor} = 0 and ${t.cgst_minor} = ${t.sgst_minor} and ${t.cgst_minor} >= 0 when 'igst' then ${t.cgst_minor} = 0 and ${t.sgst_minor} = 0 and ${t.igst_minor} >= 0 else ${t.cgst_minor} = 0 and ${t.sgst_minor} = 0 and ${t.igst_minor} = 0 end`,
    ),
    check('payments_refunded', sql`${t.refunded_minor} between 0 and ${t.total_minor}`),
    check('payments_fee', sql`num_nonnulls(${t.fee_currency}, ${t.fee_minor}, ${t.fee_tax_minor}) in (0, 3)`),
    check(
      'payments_words',
      sql`char_length(${t.description}) between 1 and 500 and char_length(${t.method_label}) between 1 and 80`,
    ),
  ],
);

/**
 * Our tax invoices (F8-09, F8-15), numbered in sequence within a financial year without a gap: one for every
 * payment that paid for something. Who sold to whom is written on each as it was that day, so an invoice
 * reads the same later on, whatever changed since. Like the payments it outlives the workspace, and only
 * its printing is ever written to it afterwards. The same goes for the refunds and credit notes below.
 */
export const invoices = pgTable(
  'invoices',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid().notNull(),
    payment_id: uuid()
      .notNull()
      .references(() => payments.id, { onDelete: 'restrict' }),
    financial_year: text().notNull(),
    sequence: integer().notNull(),
    /** `INV/2026-27/0142`. */
    number: text().notNull(),
    issued_on: date({ mode: 'string' }).notNull(),
    seller_name: text().notNull(),
    seller_address: text().notNull(),
    seller_state: text().notNull(),
    seller_gstin: text().notNull(),
    seller_email: text().notNull(),
    sac: text().notNull(),
    buyer_name: text().notNull(),
    buyer_address: text().notNull(),
    buyer_country: text().notNull(),
    /** The place of supply within India; null for an export. */
    buyer_state: text(),
    /** Null when there was no valid one that day: the invoice is business-to-consumer (F8-17). */
    buyer_gstin: text(),
    /** The Letter of Undertaking an export went out under. */
    lut_arn: text(),
    description: text().notNull(),
    period_start: at().notNull(),
    period_end: at().notNull(),
    currency: billingCurrency().notNull(),
    tax_treatment: taxTreatment().notNull(),
    net_minor: bigint({ mode: 'number' }).notNull(),
    cgst_minor: bigint({ mode: 'number' }).notNull(),
    sgst_minor: bigint({ mode: 'number' }).notNull(),
    igst_minor: bigint({ mode: 'number' }).notNull(),
    total_minor: bigint({ mode: 'number' }).notNull(),
    method_label: text().notNull(),
    paid_on: date({ mode: 'string' }).notNull(),
    /** The PDF is in our storage since then. */
    printed_at: at(),
    /** While the PDF service prints it, the page it prints opens for this token, and for nobody after that. */
    print_token: text(),
    print_claimed_at: at(),
    print_attempts: smallint().notNull().default(0),
    created_at: createdAt(),
  },
  (t) => [
    uniqueIndex('invoices_payment_key').on(t.payment_id),
    uniqueIndex('invoices_sequence_key').on(t.financial_year, t.sequence),
    index('invoices_workspace_idx').on(t.workspace_id, t.issued_on),
    index('invoices_to_print_idx')
      .on(t.created_at)
      .where(sql`${t.printed_at} is null`),
    check(
      'invoices_number',
      sql`${t.sequence} between 1 and 9999 and ${t.financial_year} ~ '^20[0-9]{2}-[0-9]{2}$' and ${t.number} = 'INV/' || ${t.financial_year} || '/' || lpad(${t.sequence}::text, 4, '0')`,
    ),
    check('invoices_seller_gstin', sql`left(${t.seller_gstin}, 2) = ${t.seller_state}`),
    check('invoices_buyer_gstin', sql`left(${t.buyer_gstin}, 2) = ${t.buyer_state}`),
    // Where the customer is decides the tax (S15-03).
    check(
      'invoices_place',
      sql`case ${t.tax_treatment} when 'export_lut' then ${t.buyer_country} <> 'IN' and ${t.buyer_state} is null and ${t.lut_arn} is not null else ${t.buyer_country} = 'IN' and ${t.buyer_state} is not null and ${t.lut_arn} is null and (${t.tax_treatment} = 'cgst_sgst') = (${t.buyer_state} = ${t.seller_state}) end`,
    ),
    check(
      'invoices_total',
      sql`${t.net_minor} > 0 and ${t.total_minor} = ${t.net_minor} + ${t.cgst_minor} + ${t.sgst_minor} + ${t.igst_minor}`,
    ),
    check(
      'invoices_tax',
      sql`case ${t.tax_treatment} when 'cgst_sgst' then ${t.igst_minor} = 0 and ${t.cgst_minor} = ${t.sgst_minor} and ${t.cgst_minor} >= 0 when 'igst' then ${t.cgst_minor} = 0 and ${t.sgst_minor} = 0 and ${t.igst_minor} >= 0 else ${t.cgst_minor} = 0 and ${t.sgst_minor} = 0 and ${t.igst_minor} = 0 end`,
    ),
    check('invoices_printing', sql`${t.printed_at} is null or ${t.print_token} is null`),
  ],
);

export const refundState = pgEnum('refund_state', ['requested', 'sent', 'done', 'refused', 'returned']);

/**
 * Money that goes back (step 15 section 4.10; F8-17). One of us decides it on /admin, and the worker asks the
 * provider for it: it is `sent` once the provider has taken it on, which is when our books count it, and
 * `done` once it has reached the customer's bank. The provider may also refuse it, and then nothing was given
 * back; or the bank may return it, and then the money is still owed. One that somebody made on the provider's
 * own site is entered here as well.
 */
export const refunds = pgTable(
  'refunds',
  {
    /** Our reference at the provider, which gives back once for each. */
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid().notNull(),
    payment_id: uuid()
      .notNull()
      .references(() => payments.id, { onDelete: 'restrict' }),
    /** In the payment's currency, tax included. */
    amount_minor: bigint({ mode: 'number' }).notNull(),
    /** The credit note gives it. */
    reason: text().notNull(),
    /** The plan that was paid for ends with it. */
    ends_plan: boolean().notNull().default(false),
    /** Null for one that was made on the provider's site. */
    requested_by: uuid().references(() => authUsers.id, { onDelete: 'set null' }),
    requested_at: at().notNull().defaultNow(),
    state: refundState().notNull().default('requested'),
    /** When the provider was last asked for it, and how often. */
    asked_at: at(),
    attempts: smallint().notNull().default(0),
    provider_refund_id: text(),
    sent_at: at(),
    settled_at: at(),
    /** Why it was refused or returned, or why the provider has not answered yet. */
    error: text(),
  },
  (t) => [
    uniqueIndex('refunds_provider_refund_key').on(t.provider_refund_id),
    // One at a time, so nobody gives the same money back twice while the first is on its way.
    uniqueIndex('refunds_requested_key')
      .on(t.payment_id)
      .where(sql`${t.state} = 'requested'`),
    index('refunds_payment_idx').on(t.payment_id),
    index('refunds_requested_by_idx').on(t.requested_by),
    index('refunds_sent_idx')
      .on(t.sent_at)
      .where(sql`${t.state} = 'sent'`),
    check('refunds_amount', sql`${t.amount_minor} > 0`),
    check('refunds_reason', sql`char_length(btrim(${t.reason})) between 1 and 200`),
    check(
      'refunds_sent',
      sql`(${t.state} in ('sent', 'done', 'returned')) = (${t.sent_at} is not null) and (${t.sent_at} is null) = (${t.provider_refund_id} is null)`,
    ),
    check(
      'refunds_settled',
      sql`(${t.state} in ('done', 'refused', 'returned')) = (${t.settled_at} is not null)`,
    ),
    check(
      'refunds_error',
      sql`char_length(${t.error}) between 1 and 300 and (${t.state} not in ('refused', 'returned') or ${t.error} is not null)`,
    ),
  ],
);

/**
 * Our credit notes (F8-09, F8-17): one for each refund of a payment that has an invoice, numbered in a series
 * of their own. The parties, the service and the currency are the invoice's.
 */
export const creditNotes = pgTable(
  'credit_notes',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid().notNull(),
    refund_id: uuid()
      .notNull()
      .references(() => refunds.id, { onDelete: 'restrict' }),
    invoice_id: uuid()
      .notNull()
      .references(() => invoices.id, { onDelete: 'restrict' }),
    financial_year: text().notNull(),
    sequence: integer().notNull(),
    /** `CN/2026-27/0001`. */
    number: text().notNull(),
    issued_on: date({ mode: 'string' }).notNull(),
    reason: text().notNull(),
    refunded_on: date({ mode: 'string' }).notNull(),
    net_minor: bigint({ mode: 'number' }).notNull(),
    cgst_minor: bigint({ mode: 'number' }).notNull(),
    sgst_minor: bigint({ mode: 'number' }).notNull(),
    igst_minor: bigint({ mode: 'number' }).notNull(),
    total_minor: bigint({ mode: 'number' }).notNull(),
    /** As on an invoice. */
    printed_at: at(),
    print_token: text(),
    print_claimed_at: at(),
    print_attempts: smallint().notNull().default(0),
    created_at: createdAt(),
  },
  (t) => [
    uniqueIndex('credit_notes_refund_key').on(t.refund_id),
    uniqueIndex('credit_notes_sequence_key').on(t.financial_year, t.sequence),
    index('credit_notes_invoice_idx').on(t.invoice_id),
    index('credit_notes_workspace_idx').on(t.workspace_id, t.issued_on),
    index('credit_notes_to_print_idx')
      .on(t.created_at)
      .where(sql`${t.printed_at} is null`),
    check(
      'credit_notes_number',
      sql`${t.sequence} between 1 and 9999 and ${t.financial_year} ~ '^20[0-9]{2}-[0-9]{2}$' and ${t.number} = 'CN/' || ${t.financial_year} || '/' || lpad(${t.sequence}::text, 4, '0')`,
    ),
    check(
      'credit_notes_total',
      sql`${t.net_minor} > 0 and least(${t.cgst_minor}, ${t.igst_minor}) = 0 and greatest(${t.cgst_minor}, ${t.igst_minor}) >= 0 and ${t.sgst_minor} = ${t.cgst_minor} and ${t.total_minor} = ${t.net_minor} + ${t.cgst_minor} + ${t.sgst_minor} + ${t.igst_minor}`,
    ),
    check('credit_notes_printing', sql`${t.printed_at} is null or ${t.print_token} is null`),
  ],
);

/**
 * The books of each month that is over, made once as a ZIP file for the accountant (F8-15): its invoices and
 * credit notes with their PDFs, and the money that came in and went back. The file is in our storage.
 */
export const monthlyBooks = pgTable(
  'monthly_books',
  {
    /** `2026-12`, as months run in India. */
    month: text().primaryKey(),
    /** The size of its file. */
    bytes: bigint({ mode: 'number' }).notNull(),
    made_at: at().notNull(),
  },
  (t) => [
    check('monthly_books_month', sql`${t.month} ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$'`),
    check('monthly_books_bytes', sql`${t.bytes} > 0`),
  ],
);

export const billingNoticeKind = pgEnum('billing_notice_kind', NOTICE_KINDS);
export const billingNoticeState = pgEnum('billing_notice_state', ['due', 'sent', 'failed']);

/**
 * The emails about its plan that a workspace's Owner is due or has had (step 15 sections 4.5 to 4.8; F8-11
 * to F8-14), each occasion once. One that is overtaken before it goes, by a payment say, is taken off
 * again. A plan that stopped takes the workspace's data with it only after its `closing` email went (SP-33).
 */
export const billingNotices = pgTable(
  'billing_notices',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspace_id: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    kind: billingNoticeKind().notNull(),
    /** What it is about: a day, or the payment page it brings. */
    about: text().notNull(),
    due_at: at().notNull(),
    state: billingNoticeState().notNull().default('due'),
    attempts: smallint().notNull().default(0),
    claimed_at: at(),
    sent_at: at(),
    /** Why it did not arrive. */
    failure: text(),
    created_at: createdAt(),
  },
  (t) => [
    uniqueIndex('billing_notices_occasion_key').on(t.workspace_id, t.kind, t.about),
    index('billing_notices_due_idx')
      .on(t.due_at)
      .where(sql`${t.state} = 'due'`),
    check('billing_notices_about', sql`char_length(${t.about}) between 1 and 60`),
    check('billing_notices_sent', sql`(${t.state} = 'sent') = (${t.sent_at} is not null)`),
    check('billing_notices_failed', sql`(${t.state} = 'failed') = (${t.failure} is not null)`),
    check('billing_notices_failure', sql`char_length(${t.failure}) between 1 and 300`),
  ],
);

export const exportState = pgEnum('export_state', ['requested', 'ready', 'failed']);

/**
 * The copy of its data that a workspace's Owner asked for (step 15 section 4.7; F8-13): its projects,
 * prompts, metrics, reports and fix list in one ZIP file. One at a time: a new one takes the place of the
 * last. Its file is removed a week later, or with the workspace.
 */
export const dataExports = pgTable(
  'data_exports',
  {
    workspace_id: uuid()
      .primaryKey()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    /** Names its file, so a newer copy never writes over an older one. */
    id: uuid().notNull().defaultRandom(),
    requested_by: uuid().references(() => authUsers.id, { onDelete: 'set null' }),
    requested_at: at().notNull().defaultNow(),
    state: exportState().notNull().default('requested'),
    /** When a worker may take it; again, if whoever took it last does not finish it. */
    due_at: at().notNull().defaultNow(),
    attempts: smallint().notNull().default(0),
    finished_at: at(),
    /** The size of its file. */
    bytes: bigint({ mode: 'number' }),
  },
  (t) => [
    index('data_exports_requested_by_idx').on(t.requested_by),
    check('data_exports_finished', sql`(${t.state} = 'requested') = (${t.finished_at} is null)`),
    check('data_exports_ready', sql`(${t.state} = 'ready') = (${t.bytes} is not null)`),
    check('data_exports_counts', sql`${t.attempts} >= 0 and ${t.bytes} > 0`),
  ],
);

// Row types, shaped as the Data API returns them --------------------------------------------------

export type Workspace = typeof workspaces.$inferSelect;
export type Member = typeof members.$inferSelect;
export type Invite = typeof invites.$inferSelect;
export type Project = typeof projects.$inferSelect;
export type ProjectDomain = typeof projectDomains.$inferSelect;
export type Brand = typeof brands.$inferSelect;
export type BrandAlias = typeof brandAliases.$inferSelect;
export type RivalDomain = typeof rivalDomains.$inferSelect;
export type Fact = typeof facts.$inferSelect;
export type Prompt = typeof prompts.$inferSelect;
export type AuditEntry = typeof auditLog.$inferSelect;
export type Consent = typeof consents.$inferSelect;

export type WorkspaceType = (typeof workspaceType.enumValues)[number];
export type MemberRole = (typeof memberRole.enumValues)[number];
export type PromptIntent = (typeof promptIntent.enumValues)[number];
export type BrandRole = (typeof brandRole.enumValues)[number];
export type FactField = (typeof factField.enumValues)[number];
export type ConsentDocument = (typeof consentDocument.enumValues)[number];
export type Task = typeof tasks.$inferSelect;
export type Answer = typeof answers.$inferSelect;
export type Check = typeof checks.$inferSelect;
export type AnswerLink = typeof answerLinks.$inferSelect;
export type UsageEvent = typeof usageEvents.$inferSelect;
export type Page = typeof pages.$inferSelect;
export type OpsAlert = typeof opsAlerts.$inferSelect;
export type OpsSnapshot = typeof opsSnapshots.$inferSelect;
export type DeadLetter = typeof deadLetters.$inferSelect;
export type TaskState = (typeof taskState.enumValues)[number];
export type CheckStatus = (typeof checkStatus.enumValues)[number];
export type UsageKind = (typeof usageKind.enumValues)[number];
export type FetchMethod = (typeof fetchMethod.enumValues)[number];
export type PageStatus = (typeof pageStatus.enumValues)[number];
export type AlertKind = (typeof alertKind.enumValues)[number];
export type DeadLetterState = (typeof deadLetterState.enumValues)[number];
export type LlmBatch = typeof llmBatches.$inferSelect;
export type ExtractionRow = typeof extractions.$inferSelect;
export type ProjectDomainLabel = typeof projectDomainLabels.$inferSelect;
export type DomainClass = typeof domainClasses.$inferSelect;
export type ExtractionRecompute = typeof extractionRecomputes.$inferSelect;
export type LlmBatchState = (typeof llmBatchState.enumValues)[number];
export type MetricValueRow = typeof metricValues.$inferSelect;
export type NoiseParamRow = typeof noiseParams.$inferSelect;
export type MetricRequest = typeof metricRequests.$inferSelect;
export type SetupRequest = typeof setupRequests.$inferSelect;
export type ScheduleSlot = typeof scheduleSlots.$inferSelect;
export type ClientLink = typeof clientLinks.$inferSelect;
export type Screenshot = typeof screenshots.$inferSelect;
export type ScreenshotState = (typeof screenshotState.enumValues)[number];
export type Audit = typeof audits.$inferSelect;
export type WorkspaceBrandingRow = typeof workspaceBranding.$inferSelect;
export type SourceSnapshot = typeof sourceSnapshots.$inferSelect;
export type CitedSiteRow = typeof citedSites.$inferSelect;
export type SourcePage = typeof sourcePages.$inferSelect;
export type SiteCheckRow = typeof siteChecks.$inferSelect;
export type Fix = typeof fixes.$inferSelect;
export type FixTargetRow = typeof fixTargets.$inferSelect;
export type SourceRequest = typeof sourceRequests.$inferSelect;
export type SourceRequestState = (typeof sourceRequestState.enumValues)[number];
export type ReportSchedule = typeof reportSchedules.$inferSelect;
export type ReportRecipient = typeof reportRecipients.$inferSelect;
export type ClientReportRow = typeof clientReports.$inferSelect;
export type ReportDelivery = typeof reportDeliveries.$inferSelect;
export type AlertSettings = typeof alertSettings.$inferSelect;
export type AlertRecipient = typeof alertRecipients.$inferSelect;
export type AlertRow = typeof alerts.$inferSelect;
export type AlertCheck = typeof alertChecks.$inferSelect;
export type AlertNotice = typeof alertNotices.$inferSelect;
export type SlackConnection = typeof slackConnections.$inferSelect;
export type PlanPrice = typeof planPrices.$inferSelect;
export type Subscription = typeof subscriptions.$inferSelect;
export type BillingDetails = typeof billingDetails.$inferSelect;
export type SellerDetails = typeof sellerDetails.$inferSelect;
export type SellerLut = typeof sellerLuts.$inferSelect;
export type FoundingPlace = typeof foundingPlaces.$inferSelect;
export type CheckoutRow = typeof checkouts.$inferSelect;
export type ProviderPrice = typeof providerPrices.$inferSelect;
export type WebhookEvent = typeof webhookEvents.$inferSelect;
export type PaymentRow = typeof payments.$inferSelect;
export type InvoiceRow = typeof invoices.$inferSelect;
export type BillingNotice = typeof billingNotices.$inferSelect;
