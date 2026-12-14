import { LANGUAGES, MARKETS } from '@cq/core';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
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

// Enums -------------------------------------------------------------------------------------------

export const workspaceType = pgEnum('workspace_type', ['agency', 'brand']);
export const workspaceStatus = pgEnum('workspace_status', ['active', 'deletion_scheduled']);
export const memberRole = pgEnum('member_role', ['owner', 'admin', 'member']);
export const memberStatus = pgEnum('member_status', ['active', 'suspended']);
export const market = pgEnum('market', MARKETS);
export const language = pgEnum('language', LANGUAGES);
export const projectStatus = pgEnum('project_status', ['active', 'paused', 'archived']);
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
export const factField = pgEnum('fact_field', [
  'price',
  'plan',
  'location',
  'service',
  'founding_year',
  'other',
]);
export const factSource = pgEnum('fact_source', ['website', 'user']);
export const promptIntent = pgEnum('prompt_intent', ['discovery', 'comparison', 'problem', 'price', 'brand']);
export const promptSchedule = pgEnum('prompt_schedule', ['weekly', 'daily']);
export const promptStatus = pgEnum('prompt_status', ['active', 'paused']);
export const consentDocument = pgEnum('consent_document', ['terms', 'privacy']);

// Workspaces and people ---------------------------------------------------------------------------

/** An agency or a brand account (SP-03). Plans and their limits arrive in step 07. */
export const workspaces = pgTable(
  'workspaces',
  {
    id: uuid().primaryKey().defaultRandom(),
    type: workspaceType().notNull(),
    name: text().notNull(),
    /** ISO 3166-1 alpha-2 code (GB for the United Kingdom); it decides tax and currency in step 15. */
    billing_country: text().notNull(),
    /** The plan's key; the plans table and its foreign key arrive in step 07. */
    plan_id: text(),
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
    created_at: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.workspace_id, t.user_id] }),
    uniqueIndex('members_one_owner')
      .on(t.workspace_id)
      .where(sql`${t.role} = 'owner'`),
    index('members_user_id_idx').on(t.user_id),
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

/** One brand tracked in one market and language (F2-01). A brand workspace holds exactly one. */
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
    created_at: createdAt(),
  },
  (t) => [
    unique('projects_id_workspace_id_key').on(t.id, t.workspace_id),
    index('projects_workspace_id_idx').on(t.workspace_id),
    check('projects_brand_name_length', sql`char_length(btrim(${t.brand_name})) between 1 and 120`),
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
