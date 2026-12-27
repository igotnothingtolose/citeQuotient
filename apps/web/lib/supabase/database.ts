import type { AuditReport, AuditTimes, ReportBranding, WorkspaceBranding } from '@cq/audit';
import type {
  CheckoutKind,
  CheckoutProblem,
  CheckoutState,
  Collection,
  Currency,
  GstinStatus,
  Interval,
  SubscriptionStatus,
  TaxTreatment,
} from '@cq/billing';
import type { LegalDocument } from '@cq/config/legal';
import type {
  AlertCadence,
  AlertChannel,
  AlertClosing,
  AlertNoticeState,
  AlertRule,
  AlertTelling,
  AnswerStatus,
  AuditPdfState,
  AuditState,
  CitationClass,
  CitationKind,
  ClassifiedBy,
  DeliveryState,
  Engine,
  ExtractionStatus,
  FactField,
  FixPriority,
  FixStatus,
  FixTarget,
  FixType,
  Language,
  Market,
  MetricBasis,
  PageDecider,
  PageVerdict,
  PlanAudience,
  PlanKind,
  RecipientPause,
  ReportKind,
  ReportSendDay,
  ReportState,
  ReportTrigger,
  SourceRequestKind,
  SourceSubtype,
  StoredBrand,
  StoredCitation,
  StoredMetricValue,
  Verdict,
  ViewSection,
} from '@cq/core';
import type { EvidenceRecord } from '@cq/evidence';
import type { ClientReport, ClientReportBranding } from '@cq/reports';
import type { ReportComments } from '@cq/reports/view';

/**
 * The part of the database the web app reaches through the Data API, written by hand in the shape
 * `supabase gen types` produces, so queries and their results are typed. Shapes are type aliases,
 * not interfaces: supabase-js needs rows it can index, and an interface collapses every query on
 * its table to `never`. Each step adds what its
 * screens use; the web integration tests run every query typed here against the real schema.
 * Tables the app only reads get no Insert or Update shape; the column grants of the access rules
 * migration decide what the app may write.
 */

export type WorkspaceType = 'agency' | 'brand';
export type WorkspaceStatus = 'active' | 'deletion_scheduled';
export type MemberRole = 'owner' | 'admin' | 'member';
export type MemberStatus = 'active' | 'suspended';
export type ProjectStatus = 'active' | 'paused' | 'archived';
export type PromptIntent = 'discovery' | 'comparison' | 'problem' | 'price' | 'brand';
export type PromptSchedule = 'weekly' | 'daily';
export type PromptStatus = 'active' | 'paused';
export type BrandRole = 'client' | 'rival';
export type AlertKind =
  | 'balance_low'
  | 'payment_required'
  | 'ip_not_allowed'
  | 'failure_rate'
  | 'queue_delay'
  | 'daily_spend'
  | 'low_coverage'
  | 'billing';
export type DeadLetterState = 'dead' | 'retry_requested' | 'discard_requested' | 'retried' | 'discarded';

type Never = { [_ in never]: never };

type ReadOnly<R> = {
  Row: R;
  Insert: Never;
  Update: Never;
  Relationships: [];
};

export type WorkspaceRow = {
  id: string;
  type: WorkspaceType;
  name: string;
  billing_country: string;
  plan_id: string | null;
  plan_started_at: string | null;
  /** When a trial or pilot ends; null for plans that run until changed. */
  plan_ends_at: string | null;
  /** The founders' limits for this workspace over its plan's (Agency Scale deals, pilots). */
  custom_limits: Record<string, number | null> | null;
  status: WorkspaceStatus;
  deletion_requested_at: string | null;
  deletion_scheduled_for: string | null;
  created_at: string;
};

/** Step 07: a plan, as data (F8-20). Prices are monthly, in minor units; a null limit is not limited. */
export type PlanRow = {
  id: string;
  name: string;
  kind: PlanKind;
  audience: PlanAudience;
  sort: number;
  is_public: boolean;
  self_serve: boolean;
  price_inr_minor: number | null;
  price_usd_minor: number | null;
  price_gbp_minor: number | null;
  projects_limit: number | null;
  prompts_limit: number | null;
  daily_prompts_limit: number | null;
  audits_limit: number | null;
  tracking: boolean;
  white_label: boolean;
  days: number | null;
  blurb: string;
  features: string[];
  created_at: string;
  updated_at: string;
};

/** plan_usage: a workspace's plan, its limits and what counts against them (step 07 section 4.4). */
export type PlanUsageRow = {
  plan_id: string | null;
  plan_name: string | null;
  kind: PlanKind | null;
  tracking: boolean | null;
  white_label: boolean | null;
  started_at: string | null;
  ends_at: string | null;
  ended: boolean | null;
  projects_limit: number | null;
  prompts_limit: number | null;
  daily_prompts_limit: number | null;
  audits_limit: number | null;
  projects_used: number;
  prompts_used: number;
  daily_prompts_used: number;
  audits_used: number;
  period_start: string | null;
  period_end: string | null;
};

/** What plan_usage adds since step 15: the answers collected, and how a paid plan stands. */
export type PlanStandingRow = {
  answers_used: number;
  status: SubscriptionStatus | null;
  past_due_since: string | null;
  paused_at: string | null;
  closes_at: string | null;
  /** When a plan that was cancelled stops; null while it goes on. */
  cancels_at: string | null;
  /** Whether the renewal that was not paid is still being charged to a saved payment method. */
  charged_again: boolean;
};

/** What a plan costs by the year or at the founding price, before tax (step 15, F8-11). */
export type PlanPriceRow = {
  plan_id: string;
  currency: Currency;
  interval: Interval;
  founding: boolean;
  amount_minor: number;
};

/** What a workspace is on and pays, for its Owner (step 15, F8-18): without the provider's ids. */
export type SubscriptionRow = {
  workspace_id: string;
  plan_id: string;
  status: SubscriptionStatus;
  currency: Currency;
  interval: Interval | null;
  price_minor: number | null;
  founding: boolean;
  founding_until: string | null;
  started_at: string;
  period_start: string | null;
  period_end: string | null;
  paid_until: string | null;
  collection: Collection | null;
  method_label: string | null;
  cancel_at_period_end: boolean;
  cancel_reason: string | null;
  next_plan_id: string | null;
  next_interval: Interval | null;
  next_founding: boolean | null;
  next_price_minor: number | null;
  past_due_since: string | null;
  paused_at: string | null;
  closes_at: string | null;
  updated_at: string;
};

/** Whom a workspace's invoices are made out to (step 15, F8-09); its country is the workspace's own. */
export type BillingDetailsRow = {
  workspace_id: string;
  legal_name: string;
  address: string;
  /** The state's GST code; null outside India. */
  state: string | null;
  gstin: string | null;
  gstin_status: GstinStatus | null;
  updated_at: string;
};

/** Our own company, as every invoice names it. */
export type SellerDetailsRow = {
  legal_name: string;
  address: string;
  state: string;
  gstin: string;
  sac: string;
  email: string;
};

/** A financial year's Letter of Undertaking, which an export's invoice quotes. */
export type SellerLutRow = { financial_year: string; arn: string };

/** What the Owner asked to pay for and what became of it (step 15 section 4.2). */
export type CheckoutRow = {
  id: string;
  workspace_id: string;
  kind: CheckoutKind;
  plan_id: string;
  interval: Interval;
  founding: boolean;
  currency: Currency;
  requested_at: string;
  state: CheckoutState;
  problem: CheckoutProblem | null;
  price_minor: number | null;
  collection: Collection | null;
  net_minor: number | null;
  tax_minor: number | null;
  total_minor: number | null;
  renews_minor: number | null;
  period_start: string | null;
  period_end: string | null;
  description: string | null;
  /** Razorpay's page, once the worker has opened it. */
  url: string | null;
  expires_at: string | null;
  opened_at: string | null;
  settled_at: string | null;
};

/** A payment as the Owner sees it: without the provider's ids and fees. */
export type PaymentRow = {
  id: string;
  workspace_id: string;
  applied: boolean;
  kind: CheckoutKind;
  plan_id: string;
  interval: Interval;
  founding: boolean;
  description: string;
  period_start: string;
  period_end: string;
  currency: Currency;
  tax_treatment: TaxTreatment;
  net_minor: number;
  cgst_minor: number;
  sgst_minor: number;
  igst_minor: number;
  total_minor: number;
  method_label: string;
  refunded_minor: number;
  paid_at: string;
};

/** What a tax invoice of ours says (step 15; F8-15), frozen on the day it was issued. */
export type InvoiceWords = {
  number: string;
  issued_on: string;
  seller_name: string;
  seller_address: string;
  seller_state: string;
  seller_gstin: string;
  seller_email: string;
  sac: string;
  buyer_name: string;
  buyer_address: string;
  buyer_country: string;
  buyer_state: string | null;
  buyer_gstin: string | null;
  lut_arn: string | null;
  description: string;
  currency: Currency;
  tax_treatment: TaxTreatment;
  net_minor: number;
  cgst_minor: number;
  sgst_minor: number;
  igst_minor: number;
  total_minor: number;
  method_label: string;
  paid_on: string;
};

/** What the PDF service prints: an invoice, or a credit note in the words of its invoice. */
export type PrintableDocument = InvoiceWords & { credits: CreditedInvoice | null };

/** What makes a document a credit note: the invoice it takes something back of, and why. */
export type CreditedInvoice = { number: string; issued_on: string; reason: string };

/** An invoice as the Owner reads it: without what the worker notes while it prints one. */
export type InvoiceRow = InvoiceWords & {
  id: string;
  workspace_id: string;
  payment_id: string;
  period_start: string;
  period_end: string;
  /** When its PDF was stored; null until then. */
  printed_at: string | null;
};

/** A credit note as the Owner reads it (step 15; F8-17): the rest of its words are its invoice's. */
export type CreditNoteRow = {
  id: string;
  workspace_id: string;
  invoice_id: string;
  number: string;
  issued_on: string;
  reason: string;
  refunded_on: string;
  net_minor: number;
  cgst_minor: number;
  sgst_minor: number;
  igst_minor: number;
  total_minor: number;
  /** When its PDF was stored; null until then. */
  printed_at: string | null;
};

/** How far a refund is: asked of the provider, taken on by it, and with the customer's bank, or not. */
export type RefundState = 'requested' | 'sent' | 'done' | 'refused' | 'returned';

/** admin_payments: a payment of the last 6 months as the founders see it, with what went back of it. */
export type AdminPaymentRow = {
  id: string;
  workspace_id: string;
  /** The workspace's, or its invoice's when the workspace is gone. */
  workspace_name: string | null;
  paid_at: string;
  description: string;
  /** False when it paid for nothing, and so has no invoice. */
  applied: boolean;
  currency: Currency;
  total_minor: number;
  refunded_minor: number;
  method_label: string;
  invoice_number: string | null;
  /** Whether the workspace is on a plan it pays for now. */
  plan_runs: boolean;
  refunds: {
    id: string;
    amount_minor: number;
    reason: string;
    state: RefundState;
    ends_plan: boolean;
    requested_at: string;
    error: string | null;
    credit_note: string | null;
  }[];
};

/** The copy of a workspace's data that its Owner asked for (step 15; F8-13), without how the worker gets on. */
export type DataExportRow = {
  workspace_id: string;
  /** Names its file. */
  id: string;
  requested_at: string;
  state: 'requested' | 'ready' | 'failed';
  finished_at: string | null;
  bytes: number | null;
};

/** billing_offer: whether this workspace can pay, in which currency, and at which prices. */
export type BillingOfferRow = {
  payments_open: boolean;
  currency: Currency;
  /** Our own state, which decides an Indian customer's tax; null until the founders have entered it. */
  seller_state: string | null;
  founding: boolean;
  /** For a workspace that took a founding place: the day its price ends. */
  founding_until: string | null;
  founding_left: number;
};

/** admin_billing_accounts: how a workspace pays, for the founders (step 15 section 4.10, gap G9). */
export type AdminBillingAccountRow = {
  workspace_id: string;
  workspace_name: string;
  billing_country: string;
  legal_name: string | null;
  gstin: string | null;
  gstin_status: GstinStatus | null;
  /** Null until it has a plan. */
  currency: Currency | null;
  /** What its billing country pays in. */
  usual_currency: Currency;
  /** It pays for a plan, or did until that ended: the price is in its currency. */
  priced: boolean;
};

/** admin_business: who pays and who tries, and what a month's answers cost us (step 15 section 4.1). */
export type AdminBusinessRow = {
  paying_agencies: number;
  founding_taken: number;
  paying_brands: number;
  annual_brands: number;
  trials: number;
  /** Within 7 days. */
  trials_ending: number;
  pilots: number;
  data_micros: number;
  llm_micros: number;
  answers: number;
  /** Answers that came from a question somebody else had asked in the same hour. */
  reused: number;
  saved_micros: number;
};

/** admin_income: what the days between two times were paid for, in one currency (step 15 section 4.9). */
export type AdminIncomeRow = {
  currency: Currency;
  net_minor: number;
  fee_currency: Currency | null;
  /** Without the GST in it. */
  fee_minor: number;
  total_without_fee_minor: number;
};

/** admin_fees: what the payment provider kept of a month's payments (step 15 section 4.9). */
export type AdminFeesRow = {
  /** "2026-12", in India. */
  month: string;
  currency: Currency;
  payments: number;
  total_minor: number;
  /** Null, as the fee and its GST, for payments whose fee is not known yet. */
  fee_currency: Currency | null;
  fee_minor: number | null;
  fee_tax_minor: number | null;
};

/** admin_account_costs: what an account cost us beside what it pays (step 15 section 4.1). */
export type AdminAccountCostRow = {
  workspace_id: string;
  workspace_name: string;
  plan_name: string | null;
  founding: boolean;
  currency: Currency | null;
  /** Null when it pays nothing. */
  price_minor: number | null;
  interval: Interval | null;
  /** Later than asked for when the workspace is younger. */
  since: string;
  cost_micros: number;
  saved_micros: number;
};

/** admin_status_codes: how DataForSEO answered; no code when it never did (step 15, F8-21). */
export type AdminStatusCodeRow = { status_code: number | null; message: string | null; requests: number };

/** admin_books: a month of our books, and its file for the accountant once it is made (step 15, F8-15). */
export type AdminBooksRow = {
  /** `2026-12`, as months run in India. */
  month: string;
  invoices: number;
  credit_notes: number;
  /** How many of its documents have no PDF yet. */
  unprinted: number;
  made_at: string | null;
  bytes: number | null;
};

/** admin_workspaces: a workspace as the founders' /admin lists it, with its Owner (step 07 section 4.6). */
export type AdminWorkspaceRow = PlanUsageRow & {
  id: string;
  name: string;
  type: WorkspaceType;
  status: WorkspaceStatus;
  billing_country: string;
  created_at: string;
  /** Null only if the Owner's account is gone. */
  owner_email: string | null;
  custom_limits: Record<string, number | null> | null;
};

/** admin_tracking_volume: a project's tracked prompts, for the planned volume on /admin (step 08). */
export type AdminTrackingVolumeRow = {
  workspace_id: string;
  workspace_name: string;
  workspace_type: WorkspaceType;
  plan_name: string | null;
  /** Whether the workspace's plan tracks at all; the scheduler skips the rest. */
  tracking: boolean;
  project_id: string;
  project_name: string;
  weekly_prompts: number;
  daily_prompts: number;
};

/** The founders' own limits for a workspace, over its plan's: a whole number, or null for not limited. */
export type CustomLimits = Partial<
  Record<'projects' | 'prompts' | 'daily_prompts' | 'audits', number | null>
>;

export type MemberRow = {
  workspace_id: string;
  user_id: string;
  role: MemberRole;
  status: MemberStatus;
  invited_by: string | null;
  created_at: string;
  /** The clock their quiet hours go by; null for the workspace's (step 14, F7-05). */
  time_zone: string | null;
};

export type InviteRow = {
  id: string;
  workspace_id: string;
  email: string;
  role: MemberRole;
  token_hash: string;
  expires_at: string;
  accepted_at: string | null;
  accepted_by: string | null;
  invited_by: string | null;
  created_at: string;
};

export type ProjectRow = {
  id: string;
  workspace_id: string;
  brand_name: string;
  market: Market;
  language: Language;
  status: ProjectStatus;
  created_at: string;
};

export type ProjectDomainRow = {
  id: string;
  workspace_id: string;
  project_id: string;
  domain: string;
  is_primary: boolean;
  final_domain: string | null;
  check_status: 'not_checked' | 'live' | 'bot_protected' | 'parked' | 'unreachable';
  checked_at: string | null;
  created_at: string;
};

export type BrandRow = {
  id: string;
  workspace_id: string;
  project_id: string;
  name: string;
  role: BrandRole;
  parent_brand_id: string | null;
  source: 'user' | 'website' | 'answers' | 'import';
  created_at: string;
};

export type BrandAliasRow = {
  id: string;
  workspace_id: string;
  brand_id: string;
  alias: string;
  script: 'latin' | 'devanagari';
  match_case: boolean;
  context_words: string[];
  valid_from: string | null;
  valid_to: string | null;
  created_at: string;
};

export type RivalDomainRow = {
  id: string;
  workspace_id: string;
  brand_id: string;
  domain: string;
  product_path: string | null;
  created_at: string;
};

/** The day a rival was added or removed (step 11, F4-09): written by a trigger alone. */
export type RivalChangeRow = {
  id: number;
  workspace_id: string;
  project_id: string;
  name: string;
  change: 'added' | 'removed';
  changed_at: string;
};

/**
 * Why a name stays out of a project's new-brand queue (step 11, S11-09): it is no brand and leaves
 * every count, or it is one the agency does not track and only leaves the queue.
 */
export type IgnoredReason = 'not_a_brand' | 'not_tracked';

export type IgnoredNameRow = {
  id: string;
  workspace_id: string;
  project_id: string;
  name: string;
  reason: IgnoredReason;
  created_at: string;
};

/** What a name on the founders' list is, being no brand in any project (S11-10). */
export type IgnoredKind = 'publisher' | 'marketplace' | 'generic';

export type GlobalIgnoredNameRow = {
  id: string;
  name: string;
  kind: IgnoredKind;
  created_at: string;
};

export type PromptRow = {
  id: string;
  workspace_id: string;
  project_id: string;
  text: string;
  intent: PromptIntent;
  language: Language;
  country: Market;
  schedule: PromptSchedule;
  priority_rank: number | null;
  status: PromptStatus;
  is_branded: boolean;
  version: number;
  supersedes_id: string | null;
  superseded_at: string | null;
  created_at: string;
};

export type AuditLogRow = {
  id: number;
  workspace_id: string;
  actor_id: string | null;
  action: string;
  entity: string;
  entity_id: string | null;
  details: Record<string, unknown>;
  created_at: string;
};

export type TeamMemberRow = {
  user_id: string;
  email: string;
  full_name: string | null;
  role: MemberRole;
  status: MemberStatus;
  joined_at: string;
  last_sign_in_at: string | null;
};

/** Somebody in a workspace, by name alone: who a fix can be given to (step 12, F5-09). */
export type WorkspacePersonRow = { user_id: string; name: string };

// Step 07: guided setup's requests to the worker, and what the setup saves.

export type SetupRequestKind = 'domain' | 'rival' | 'aliases' | 'facts';
export type SetupRequestState = 'pending' | 'running' | 'done' | 'failed';

/** `result` is the worker's answer (`SiteCheck`, `NameChecksResult` or `FactsResult` in @cq/onboarding). */
export type SetupRequestRow = {
  id: string;
  workspace_id: string;
  kind: SetupRequestKind;
  input: string;
  params: Record<string, unknown> | null;
  state: SetupRequestState;
  result: Record<string, unknown> | null;
  requested_by: string;
  attempts: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
};

/** What create_project_setup saves, as the person confirmed it (lib/workspaces/setup.ts builds it). */
export type ProjectSetupPayload = {
  brand_name: string;
  market: Market;
  language: Language;
  /** Each own domain's check; the first is the primary domain. */
  domains: { request_id: string }[];
  aliases: SetupAliasPayload[];
  rivals: { name: string; request_id: string; aliases: SetupAliasPayload[] }[];
  facts: { field: string; value: string; source: 'website' | 'user'; source_url: string | null }[];
  prompts: {
    text: string;
    intent: PromptIntent;
    language: Language;
    schedule: PromptSchedule;
    is_branded: boolean;
  }[];
};

export type SetupAliasPayload = { alias: string; match_case: boolean; context_words: string[] };

// Step 04: the founders' operations tables, which /admin reads. Row-level security shows their rows
// to the people in platform_admins and to no one else; the workers write them.

export type PlatformAdminRow = {
  user_id: string;
  note: string | null;
  created_at: string;
};

export type OpsFlagRow = {
  key: string;
  value: Record<string, unknown>;
  updated_at: string;
};

export type OpsAlertRow = {
  id: string;
  kind: AlertKind;
  subject: string;
  message: string;
  details: Record<string, unknown>;
  raised_at: string;
  last_seen_at: string;
  times_seen: number;
  resolved_at: string | null;
};

/** What the workers' monitor saw; `queues` and `failure_rates` are JSON in the worker's shape. */
export type OpsSnapshotRow = {
  id: number;
  taken_at: string;
  queues: Record<string, unknown>;
  balance_micros: number | null;
  daily_spend_micros: number;
  daily_budget_micros: number | null;
  failure_rates: Record<string, unknown>;
  dead_letters: number;
};

export type DeadLetterRow = {
  id: string;
  queue: string;
  job_id: string;
  job_name: string;
  data: Record<string, unknown>;
  error: string;
  attempts: number;
  failed_at: string;
  state: DeadLetterState;
  requested_by: string | null;
  requested_at: string | null;
  resolved_at: string | null;
};

// Step 08: tracking. The screens read the metric layer's stored rows (SP-34) and the checks they
// rest on; the workers write both.

/** An interface's fields as a plain object type, which supabase-js can index (see the note at the top). */
type Plain<T> = { [K in keyof T]: T[K] };

/** A metric layer row as `metric_values` stores it (`storedMetricValue` and `metricRowOf` in @cq/core). */
export type MetricValueRow = Plain<StoredMetricValue & { id: number; computed_at: string }>;

export type CheckStatus = 'open' | 'complete' | 'partial';

export type CheckRow = {
  id: string;
  workspace_id: string;
  project_id: string;
  prompt_version_id: string;
  scheduled_for: string;
  posted_at: string;
  closed_at: string | null;
  status: CheckStatus;
  runs_expected: number;
  runs_returned: number;
  is_branded: boolean;
  created_at: string;
};

/**
 * One answer the answers screen lists (answers_behind): the run, the answer and this project's
 * extraction. `link_id` is the run's permalink (step 09, F3-14).
 */
export type AnswerBehindRow = {
  link_id: string;
  check_id: string;
  prompt_version_id: string;
  engine: Engine;
  run_index: number;
  answer_id: string | null;
  answered_at: string | null;
  status: AnswerStatus | null;
  model_label: string | null;
  captured_at: string | null;
  markdown: string | null;
  extraction_status: ExtractionStatus | null;
  brands: StoredBrand[] | null;
  citations: StoredCitation[] | null;
  no_sources: boolean | null;
  cited_not_named: boolean | null;
  named_not_cited: boolean | null;
  total: number;
};

/**
 * One answer in the processed CSV (answers_export; step 09 section 4.7): what its extraction
 * derived, never its text. The brands come without their phrases and spans, a website source
 * without its page title (a business profile keeps its name), so no answer text leaves the database.
 */
export type AnswerExportRow = {
  link_id: string;
  check_id: string;
  prompt_version_id: string;
  engine: Engine;
  run_index: number;
  answered_at: string | null;
  status: AnswerStatus | null;
  model_label: string | null;
  captured_at: string | null;
  extraction_status: ExtractionStatus | null;
  brands: Pick<StoredBrand, 'position' | 'brand_id' | 'name' | 'role' | 'sentiment'>[] | null;
  citations: (Omit<StoredCitation, 'title'> & { title?: string | null })[] | null;
  no_sources: boolean | null;
  cited_not_named: boolean | null;
  named_not_cited: boolean | null;
};

/** A project's own label for a domain (step 05; F3-14): it overrides every other rule. */
export type DomainLabelRow = {
  id: string;
  workspace_id: string;
  project_id: string;
  domain: string;
  class: CitationClass;
  brand_id: string | null;
  subtype: SourceSubtype | null;
  created_at: string;
};

/** The brands an answer names (step 05), of which the screens read no more than this themselves. */
export type ExtractionBrandsRow = {
  id: string;
  workspace_id: string;
  project_id: string;
  brands: StoredBrand[];
};

/** Step 05's re-classification of a project's past answers, as members may see it. */
export type ExtractionRecomputeRow = {
  id: number;
  workspace_id: string;
  project_id: string;
  needs_llm: boolean;
  reasons: string[];
  requested_at: string;
  started_at: string | null;
  finished_at: string | null;
  extractions_updated: number | null;
};

/** Step 06's computing of a project's week, as members may see it. */
export type MetricRequestRow = {
  id: number;
  workspace_id: string;
  project_id: string;
  week: string;
  reasons: string[];
  requested_at: string;
  started_at: string | null;
  finished_at: string | null;
};

/** One site the project's answers cite, per classification (cited_domains, step 09). */
export type CitedDomainRow = {
  site: string;
  class: CitationClass;
  brand_id: string | null;
  subtype: SourceSubtype | null;
  classified_by: ClassifiedBy;
  answers: number;
  urls: number;
};

/** A link a client opens without signing in (step 09 section 4.4), as members may read it. */
export type ClientLinkRow = {
  id: string;
  workspace_id: string;
  project_id: string;
  created_by: string | null;
  created_at: string;
  revoked_at: string | null;
  /** A report's own link, or a project's live view (step 13). */
  kind: 'report' | 'view';
  report_id: string | null;
  /** For the members who share it; anon reads nothing here. */
  token: string;
  /** The agency's part of the address, frozen with the link (F6-02). */
  agency_path: string;
  /** What a live view shows, in the page's order; null for a report's link. */
  sections: ViewSection[] | null;
  has_passcode: boolean;
  views: number;
  last_viewed_at: string | null;
};

/** What a page without an account may know of the workspace behind it (step 13; F6-12, F6-15). */
export type AgencyCard = {
  name: string;
  /** Its plan shows the agency's branding and none of ours. */
  white_label: boolean;
  branding: WorkspaceBranding | null;
  /** The reply-to address, or the Owner's until one is set. */
  contact: string | null;
};

/**
 * One answer under a client link (shared_evidence): the card and the branding of the report that cites
 * it, or why there is none. Null when no such link was ever issued.
 */
export type SharedEvidence =
  | { state: 'answer'; agency: AgencyCard; branding: ClientReportBranding; card: EvidenceRecord }
  | { state: 'missing'; agency: AgencyCard }
  | { state: 'stopped'; agency: AgencyCard };

/**
 * A client report behind its link (shared_report), as it was frozen, with the agency's comments. A draft
 * is there for the workspace's own people alone. Null when there is no such report to open.
 */
export type SharedReport =
  | {
      state: 'live';
      /** The agency's part of the link's address. */
      path: string;
      draft: boolean;
      send_on: string | null;
      released_at: string | null;
      report: ClientReport;
      branding: ClientReportBranding;
      comments: ReportComments;
      pdf: AuditPdfState;
    }
  | { state: 'stopped'; path: string; agency: AgencyCard };

/** When a project's monthly or weekly report goes out (step 13, F6-06). No row yet means it is off. */
export type ReportScheduleRow = {
  project_id: string;
  workspace_id: string;
  kind: ReportKind;
  enabled: boolean;
  send_on: ReportSendDay;
  /** Each report waits until somebody approves it. */
  hold: boolean;
  since: string;
  updated_by: string | null;
  updated_at: string;
};

/** Who a project's reports are emailed to (F6-06), and why nothing goes to an address any more (F6-14). */
export type ReportRecipientRow = {
  id: string;
  workspace_id: string;
  project_id: string;
  email: string;
  name: string | null;
  note: string | null;
  /** An IANA name, such as `Asia/Kolkata`. */
  time_zone: string;
  paused: RecipientPause | null;
  paused_at: string | null;
  /** What the mail service said when an email came back. */
  paused_note: string | null;
  /** Taken off the list; a paused address keeps its row, so that its pause outlives the list. */
  removed_at: string | null;
  created_by: string | null;
  created_at: string;
};

/** A client report as its workspace may read it (F6-11): never its file's key, nor the worker's claims. */
export type ClientReportRow = {
  id: string;
  workspace_id: string;
  project_id: string;
  kind: ReportKind;
  period_from: string;
  /** The day after its last. */
  period_to: string;
  trigger: ReportTrigger;
  requested_by: string | null;
  created_at: string;
  /** The day its schedule sends it on; null for one a person asked for. */
  send_on: string | null;
  hold: boolean;
  state: ReportState;
  made_at: string | null;
  /** A key of REPORT_FAILURES in `@cq/reports`. */
  failure: string | null;
  released_at: string | null;
  /** Null when it went out by itself. */
  released_by: string | null;
  /** Frozen once it is made; `readClientReport` and `readReportBranding` read these two. */
  report: ClientReport | null;
  branding: ClientReportBranding | null;
  baseline: boolean;
  comments: ReportComments;
  pdf_state: AuditPdfState;
  pdf_bytes: number | null;
};

/** One email of one report to one address (F6-10, F6-11). Sending a report again adds a round. */
export type ReportDeliveryRow = {
  id: string;
  workspace_id: string;
  project_id: string;
  report_id: string;
  recipient_id: string | null;
  email: string;
  name: string | null;
  round: number;
  due_at: string;
  state: DeliveryState;
  sent_at: string | null;
  with_pdf: boolean;
  /** Why it was given up on, in words. */
  failure: string | null;
  delivered_at: string | null;
  bounced_at: string | null;
  complained_at: string | null;
  opens: number;
  last_opened_at: string | null;
  created_at: string;
};

/** How one project is watched (step 14; F7-07). */
export type AlertSettingsRow = {
  project_id: string;
  workspace_id: string;
  sov_drop: boolean;
  new_rival: boolean;
  wrong_fact: boolean;
  /** The hour quiet hours start; null for none. */
  quiet_from: number | null;
  slack_channel_id: string | null;
  slack_channel_name: string | null;
  /** Slack's own word for why the channel took no message; until another is picked, email it is. */
  slack_failure: string | null;
  slack_failed_at: string | null;
  muted_until: string | null;
  muted_by: string | null;
  updated_at: string;
};

export type AlertRecipientRow = {
  project_id: string;
  user_id: string;
  workspace_id: string;
  created_at: string;
};

/** What a rule found, for as long as it is the same alert (F7-05); `readFinding` reads its facts. */
export type AlertRow = {
  id: string;
  workspace_id: string;
  /** Null for an engine's note, which is the workspace's. */
  project_id: string | null;
  rule: AlertRule;
  key: string;
  facts: Record<string, unknown>;
  opened_at: string;
  /** The day of the last check that found it. */
  seen_on: string;
  /** The day of the last check a message about it went out for, and its numbers then. */
  told_on: string | null;
  told_facts: Record<string, unknown> | null;
  quiet_checks: number;
  closed_at: string | null;
  closing: AlertClosing | null;
  closed_by: string | null;
};

/** A check the rules ran over (F7-01); `readCheckOutcome` reads what they made of it. */
export type AlertCheckRow = {
  project_id: string;
  workspace_id: string;
  cadence: AlertCadence;
  checked_on: string;
  judged_at: string;
  outcome: Record<string, unknown>;
};

/** One alert on its way to one person or channel (F7-06), without the worker's bookkeeping. */
export type AlertNoticeRow = {
  id: string;
  workspace_id: string;
  alert_id: string;
  told_on: string;
  told: AlertTelling;
  channel: AlertChannel;
  user_id: string | null;
  slack_channel_id: string | null;
  slack_channel_name: string | null;
  /** On an email that stands in for a Slack message: Slack's own word for why. */
  slack_failure: string | null;
  due_at: string;
  state: AlertNoticeState;
  sent_at: string | null;
  /** Why it was given up on, in words. */
  failure: string | null;
  created_at: string;
};

/** The Slack a workspace is connected to (SP-30). Its token is in no answer to a signed-in person. */
export type SlackConnectionRow = {
  workspace_id: string;
  team_id: string;
  team_name: string;
  connected_by: string | null;
  connected_at: string;
  /** When Slack took our access back, and why in its own word; both null while it works. */
  lost_at: string | null;
  lost_reason: string | null;
};

/** A line of a project's facts sheet, which wrong-fact alerts hold answers against (F7-04). */
export type FactRow = {
  id: string;
  workspace_id: string;
  project_id: string;
  field: FactField;
  value: string;
  source: 'website' | 'user';
  source_url: string | null;
  confirmed_at: string | null;
  created_at: string;
};

/** One stored number as the live view gets it: the metric layer's own row, without whose it is. */
export type SharedMetricRow = Plain<Omit<StoredMetricValue, 'workspace_id' | 'project_id'>>;

/**
 * A client's live view behind its link (shared_view; F6-12): the numbers of the sections the agency
 * chose and of no others. `locked` until the passcode is given. Null when there is no such view.
 */
export type SharedView =
  | {
      state: 'open';
      /** The agency's part of the link's address. */
      path: string;
      agency: AgencyCard;
      sections: ViewSection[];
      name: string;
      market: Market;
      client: { id: string; name: string } | null;
      /** The Monday of the latest week with numbers; null before the first check. */
      week: string | null;
      /** The UTC day of that week's latest check. */
      checked_on: string | null;
      /** Empty unless a section lists them. */
      questions: Pick<PromptRow, 'id' | 'text' | 'language' | 'intent'>[];
      brands: { id: string; name: string; role: 'client' | 'rival' }[];
      fixes: Pick<FixRow, 'title' | 'status'>[];
      rows: SharedMetricRow[];
    }
  | { state: 'locked'; path: string; agency: AgencyCard }
  | { state: 'stopped'; path: string; agency: AgencyCard };

/** What a try at a live view's passcode gives (unlock_view): a pass to keep, or why there is none. */
export type ViewUnlocked =
  | { state: 'open'; pass: string; until: string }
  | { state: 'wrong' }
  /** Too many wrong ones: nobody can try before then. */
  | { state: 'wait'; until: string }
  /** The link has stopped, or asks for no passcode any more. */
  | { state: 'closed' };

/** What the page behind an email's unsubscribe link says (report_emails; F6-14). */
export type ReportEmails = {
  on: boolean;
  /** The reader stopped them, so the reader may start them again. */
  can_resume: boolean;
  project: string;
  agency: AgencyCard;
};

/** One question of an audit as its row keeps it; `prompt_id` once it has been run. */
export type AuditQuestionRow = {
  text: string;
  intent: PromptIntent;
  branded: boolean;
  prompt_id?: string;
};

/** Seconds from the start by stage, and how each engine did when the audit closed (Gate 1's log). */
export type AuditTiming = AuditTimes & {
  pdf?: number;
  /** Questions taken from the templates because the model's were missing or wrong. */
  templates?: number;
  engines?: Partial<Record<Engine, AuditEngineTiming>>;
};

/** One engine of a closed audit. */
export type AuditEngineTiming = {
  requested: number;
  answered: number;
  /** Seconds from the start at which half and all of its answers were in. */
  median: number | null;
  last: number | null;
  live: number;
};

/** An instant audit as its workspace may read it (step 10): never what it cost, nor its file's key. */
export type AuditRow = {
  id: string;
  workspace_id: string;
  /** The project that holds its answers: archived, and opened by no screen. */
  project_id: string;
  created_by: string | null;
  created_at: string;
  domain: string;
  brand_name: string;
  category: string;
  market: Market;
  language: Language;
  rivals: string[];
  question_count: number;
  run_at_once: boolean;
  questions: AuditQuestionRow[];
  state: AuditState;
  started_at: string | null;
  closed_at: string | null;
  published_at: string | null;
  failed_at: string | null;
  failure: string | null;
  timing: AuditTiming;
  answers_requested: number | null;
  answers_returned: number | null;
  report: AuditReport | null;
  branding: ReportBranding | null;
  link_token: string | null;
  link_expires_at: string | null;
  link_views: number;
  last_viewed_at: string | null;
  pdf_state: AuditPdfState;
  pdf_bytes: number | null;
  tracked_project_id: string | null;
};

/** What create_audit takes: each domain as its accepted check, never as the browser says it is. */
export type AuditIntakePayload = {
  domains: { request_id: string }[];
  brand_name: string;
  category: string;
  market: Market;
  language: Language;
  rivals: string[];
  questions?: number;
  run_at_once: boolean;
};

/** The audit that was started, or the one from the last 24 hours that answers the same question. */
export type AuditStarted = { audit_id: string; reused: boolean };

/** How far one engine of a running audit is (audit_progress). */
export type AuditEngineProgress = {
  engine: Engine;
  requested: number;
  answered: number;
  failed: number;
  no_overview: number;
  live: number;
  extracted: number;
};

/** A running audit (audit_progress); null for someone outside its workspace. */
export type AuditProgressRow = {
  state: AuditState;
  questions: number;
  drafted: boolean;
  started_at: string | null;
  published_at: string | null;
  failure: string | null;
  timing: AuditTiming;
  pdf_state: AuditPdfState;
  now: string;
  engines: AuditEngineProgress[];
};

/** One line of the founders' audit log (admin_audits): timings and cost, for Gate 1 and F1-18. */
export type AdminAuditRow = {
  id: string;
  workspace_name: string;
  domain: string;
  brand_name: string;
  market: Market;
  language: Language;
  questions: number;
  state: AuditState;
  failure: string | null;
  created_at: string;
  started_at: string | null;
  published_at: string | null;
  timing: AuditTiming;
  answers_requested: number | null;
  answers_returned: number | null;
  /** Everything spent on it, added up when it is published or stops; 0 until then. */
  cost_micros: number;
  /** The part of it that its model calls took; the rest is DataForSEO's. */
  model_micros: number;
  currency: string;
  pdf_bytes: number | null;
};

/** An agency's name, mark, colour and call to action on every report (F1-13, F6-01). */
export type WorkspaceBrandingRow = {
  workspace_id: string;
  display_name: string | null;
  accent: string | null;
  logo: string | null;
  footer: string | null;
  cta_label: string | null;
  cta_url: string | null;
  /** The name report emails come from, and where answers to them go (step 13). */
  sender_name: string | null;
  reply_to: string | null;
  updated_by: string | null;
  updated_at: string;
};
type BrandingFields = Omit<WorkspaceBrandingRow, 'workspace_id' | 'updated_by' | 'updated_at'>;

/**
 * An audit's report behind its public link (shared_audit): the report and the branding frozen with
 * it, or why there is none, in the same name. Null when no such link was ever issued.
 */
export type SharedAudit =
  | {
      state: 'live';
      report: AuditReport;
      branding: ReportBranding;
      published_at: string;
      expires_at: string;
      pdf: AuditPdfState;
    }
  | { state: 'expired'; branding: ReportBranding; expired_at: string }
  | { state: 'stopped'; branding: ReportBranding };

export type ScreenshotState = 'pending' | 'running' | 'done' | 'failed';

/** A request for a screenshot of an answer's results page (step 09 section 4.3): never its cost. */
export type ScreenshotRow = {
  id: string;
  workspace_id: string;
  project_id: string;
  link_id: string;
  state: ScreenshotState;
  requested_by: string | null;
  requested_at: string;
  started_at: string | null;
  finished_at: string | null;
  image_key: string | null;
  image_type: string | null;
  image_bytes: number | null;
  failure: string | null;
};

/**
 * What the evidence card shows of screenshots (answer_screenshot): whether this answer's results
 * page can still be taken, the workspace's count this month and the latest request. `offer_ends`
 * is null for an answer with nothing to take (ChatGPT, Gemini, no answer).
 */
export type ScreenshotOffer = {
  offer_ends: string | null;
  open: boolean;
  used: number;
  cap: number;
  price_micros: number;
  currency: string;
  latest: {
    id: string;
    state: ScreenshotState;
    requested_at: string;
    finished_at: string | null;
    image_type: string | null;
    failure: string | null;
  } | null;
};

/** The flags the answers screen filters on (step 09, F3-05). */
export type AnswerFlag = 'cited_not_named' | 'named_not_cited' | 'no_sources';

/** When a project's sources were counted, over which days and which answers (step 12, DR-02). */
export type SourceSnapshotRow = {
  project_id: string;
  workspace_id: string;
  /** From this day up to, not including, `window_to` (UTC). */
  window_from: string;
  window_to: string;
  answers: number;
  previous_answers: number;
  basis: Plain<MetricBasis>;
  other_brands: string[];
  computed_at: string;
};

/** A site or business profile the answers of the last 30 days cite (step 12, F5-02). */
export type CitedSiteRow = {
  project_id: string;
  workspace_id: string;
  /** The site, or `profile:<name>` for a business profile. */
  site: string;
  kind: CitationKind;
  class: CitationClass;
  subtype: SourceSubtype | null;
  brand_id: string | null;
  /** The tracked brands a profile in doubt may belong to. */
  review_brand_ids: string[];
  answers: number;
  naming: number;
  prompt_ids: string[];
  engines: Engine[];
  link_ids: string[];
};

/** A page the answers cite, with what reading it found (step 12, F5-01 to F5-06). */
export type SourcePageRow = {
  id: string;
  workspace_id: string;
  project_id: string;
  page_key: string;
  url: string;
  title: string | null;
  host: string | null;
  site: string;
  class: CitationClass;
  subtype: SourceSubtype | null;
  answers: number;
  /** Answers that cited it in the 30 days before; the client's own pages only. */
  previous_answers: number | null;
  /** Whether the change since then is more than normal swing. */
  change_verdict: Verdict | null;
  score: number;
  prompt_ids: string[];
  engines: Engine[];
  link_ids: string[];
  /** Null until somebody read it. */
  verdict: PageVerdict | null;
  decided_by: PageDecider | null;
  reason: string | null;
  page_kind: 'page' | 'video' | 'pdf' | null;
  /** `readNamed` in `@cq/source-gaps` reads it. */
  named: unknown;
  snippet: string | null;
  payment_note: string | null;
  checked_at: string | null;
  recheck_at: string | null;
  brands_key: string | null;
  gap_since: string | null;
  resolved_at: string | null;
  names_us_at: string | null;
  names_us_by: string | null;
};

/** A check of the client's own site (step 12, F5-07 and F5-08). */
export type SiteCheckRow = {
  id: string;
  workspace_id: string;
  project_id: string;
  checked_at: string;
  pages: number;
  /** `readSiteFindings` in `@cq/source-gaps` reads it. */
  findings: unknown;
};

/** A fix (step 12, F5-09 to F5-12). */
export type FixRow = {
  id: string;
  workspace_id: string;
  project_id: string;
  type: FixType;
  title: string;
  page_url: string | null;
  source_page_id: string | null;
  finding: string | null;
  finding_note: string | null;
  priority: FixPriority;
  status: FixStatus;
  owner_role: string | null;
  owner_id: string | null;
  due_on: string | null;
  notes: string;
  /** Null for a fix a site check added. */
  created_by: string | null;
  created_at: string;
  /** `readFixBrief` and `readFixEvidence` in `@cq/source-gaps` read these two. */
  brief: unknown;
  brief_at: string | null;
  done_at: string | null;
  won_at: string | null;
  won_by: string | null;
  won_note: string | null;
  evidence: unknown;
  evidence_at: string | null;
  won_supported: boolean;
  dismissed_weeks: number | null;
};

export type FixTargetRow = {
  fix_id: string;
  prompt_id: string;
  project_id: string;
  workspace_id: string;
  engines: Engine[] | null;
};

export type SourceRequestState = 'pending' | 'running' | 'done' | 'failed';

/** What the worker is asked to do for a project's sources (step 12). */
export type SourceRequestRow = {
  id: string;
  workspace_id: string;
  project_id: string;
  kind: SourceRequestKind;
  page_id: string | null;
  fix_id: string | null;
  fresh: boolean;
  state: SourceRequestState;
  requested_by: string | null;
  attempts: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  failure: string | null;
};

/** The questions of a fix as its functions take them. */
export type FixTargetArg = Plain<FixTarget>;

export type Database = {
  public: {
    Tables: {
      consents: {
        Row: {
          id: string;
          user_id: string;
          document: LegalDocument;
          version: string;
          accepted_at: string;
        };
        /** user_id defaults to the signed-in person; the policies allow no one else. */
        Insert: { document: LegalDocument; version: string };
        Update: Never;
        Relationships: [];
      };
      /** Changed only through create_workspace, choose_plan and the deletion functions. */
      workspaces: ReadOnly<WorkspaceRow>;
      /** Anyone reads the public plans; signed-in people read every plan. Only migrations change them. */
      plans: ReadOnly<PlanRow>;
      plan_prices: ReadOnly<PlanPriceRow>;
      subscriptions: ReadOnly<SubscriptionRow>;
      /** Step 15: billing is the Owner's to read, and the functions' and the worker's to write. */
      billing_details: ReadOnly<BillingDetailsRow>;
      seller_details: ReadOnly<SellerDetailsRow>;
      seller_luts: ReadOnly<SellerLutRow>;
      checkouts: ReadOnly<CheckoutRow>;
      payments: ReadOnly<PaymentRow>;
      invoices: ReadOnly<InvoiceRow>;
      credit_notes: ReadOnly<CreditNoteRow>;
      data_exports: ReadOnly<DataExportRow>;
      members: {
        Row: MemberRow;
        /** People join only through create_workspace and accept_invite. */
        Insert: Never;
        Update: { role?: MemberRole };
        Relationships: [];
      };
      invites: {
        Row: InviteRow;
        /** invited_by defaults to the signed-in person and expires_at to seven days from now. */
        Insert: { workspace_id: string; email: string; role: MemberRole; token_hash: string };
        /** A new token is a resend: the database restarts the seven days. */
        Update: { token_hash?: string };
        Relationships: [];
      };
      projects: ReadOnly<ProjectRow>;
      project_domains: ReadOnly<ProjectDomainRow>;
      brands: {
        Row: BrandRow;
        /**
         * A product kept apart from its brand (step 11 section 4.5). Rivals are added through add_rival;
         * removing a brand takes its names, sites and numbers along.
         */
        Insert: Pick<BrandRow, 'workspace_id' | 'project_id' | 'name' | 'role'> & {
          parent_brand_id: string;
        };
        Update: Never;
        Relationships: [];
      };
      brand_aliases: {
        Row: BrandAliasRow;
        /** Project setup's Aliases and Rivals cards (steps 08 and 11): names after guided setup. */
        Insert: Pick<BrandAliasRow, 'workspace_id' | 'brand_id' | 'alias' | 'script'> &
          Partial<Pick<BrandAliasRow, 'match_case' | 'context_words'>>;
        Update: Partial<Pick<BrandAliasRow, 'alias' | 'script' | 'match_case' | 'context_words'>>;
        Relationships: [];
      };
      /** Written from an accepted check alone, by add_rival and add_rival_site. */
      rival_domains: ReadOnly<RivalDomainRow>;
      rival_changes: ReadOnly<RivalChangeRow>;
      ignored_names: {
        Row: IgnoredNameRow;
        /** The new-brand queue's "Ignore"; a name put back is deleted, never edited. */
        Insert: Pick<IgnoredNameRow, 'workspace_id' | 'project_id' | 'name' | 'reason'>;
        Update: Never;
        Relationships: [];
      };
      prompts: {
        Row: PromptRow;
        /** The prompt screen's Add prompt (step 08, F2-02): the columns members may write. */
        Insert: Pick<PromptRow, 'workspace_id' | 'project_id' | 'text' | 'intent' | 'language' | 'country'> &
          Partial<Pick<PromptRow, 'schedule' | 'priority_rank' | 'status' | 'is_branded'>>;
        /**
         * Pausing, resuming, intent and schedule (step 08, F2-02), and re-marking by the client's
         * names (F2-03). Text changes only through edit_prompt_text, which keeps the history (F2-20).
         */
        Update: Partial<
          Pick<
            PromptRow,
            'intent' | 'language' | 'country' | 'schedule' | 'priority_rank' | 'status' | 'is_branded'
          >
        >;
        Relationships: [];
      };
      audit_log: ReadOnly<AuditLogRow>;
      setup_requests: {
        Row: SetupRequestRow;
        /** requested_by defaults to the signed-in person; state and result are the worker's. */
        Insert: {
          workspace_id: string;
          kind: SetupRequestKind;
          input: string;
          params?: Record<string, unknown> | null;
        };
        Update: Never;
        Relationships: [];
      };
      platform_admins: ReadOnly<PlatformAdminRow>;
      /** The founders change these only through the functions below. */
      ops_flags: ReadOnly<OpsFlagRow>;
      ops_alerts: ReadOnly<OpsAlertRow>;
      ops_snapshots: ReadOnly<OpsSnapshotRow>;
      dead_letters: ReadOnly<DeadLetterRow>;
      global_ignored_names: {
        Row: GlobalIgnoredNameRow;
        /** The founders' own to add to and take from, by row-level security (step 11, F4-08). */
        Insert: Pick<GlobalIgnoredNameRow, 'name' | 'kind'>;
        Update: Never;
        Relationships: [];
      };
      metric_values: ReadOnly<MetricValueRow>;
      metric_requests: ReadOnly<MetricRequestRow>;
      checks: ReadOnly<CheckRow>;
      project_domain_labels: {
        Row: DomainLabelRow;
        /** Project setup's Domain labels card (step 09, F3-14). */
        Insert: Pick<DomainLabelRow, 'workspace_id' | 'project_id' | 'domain' | 'class'> &
          Partial<Pick<DomainLabelRow, 'brand_id' | 'subtype'>>;
        Update: Partial<Pick<DomainLabelRow, 'class' | 'brand_id' | 'subtype'>>;
        Relationships: [];
      };
      /** Filed by the triggers, run by step 05's worker. */
      extractions: ReadOnly<ExtractionBrandsRow>;
      extraction_recomputes: ReadOnly<ExtractionRecomputeRow>;
      /** Step 13's reports and live client view create and revoke them. */
      client_links: ReadOnly<ClientLinkRow>;
      screenshots: {
        Row: ScreenshotRow;
        /** The answer alone: who asked, the state, the image and the cost are the database's and the worker's. */
        Insert: Pick<ScreenshotRow, 'workspace_id' | 'project_id' | 'link_id'>;
        Update: Never;
        Relationships: [];
      };
      /** Step 12: counted and read by the worker; people change them through the functions below. */
      source_snapshots: ReadOnly<SourceSnapshotRow>;
      cited_sites: ReadOnly<CitedSiteRow>;
      source_pages: ReadOnly<SourcePageRow>;
      site_checks: ReadOnly<SiteCheckRow>;
      fixes: {
        Row: FixRow;
        Insert: Never;
        /** Who a fix belongs to; the rest changes through the functions below, which keep its rules. */
        Update: Partial<Pick<FixRow, 'owner_role' | 'owner_id'>>;
        Relationships: [];
      };
      fix_targets: ReadOnly<FixTargetRow>;
      source_requests: ReadOnly<SourceRequestRow>;
      /** Step 10: started, changed and deleted only through the functions below. */
      audits: ReadOnly<AuditRow>;
      /** Step 13: changed only through the functions below; the worker makes and sends. */
      report_schedules: ReadOnly<ReportScheduleRow>;
      report_recipients: ReadOnly<ReportRecipientRow>;
      client_reports: ReadOnly<ClientReportRow>;
      report_deliveries: ReadOnly<ReportDeliveryRow>;
      /** Step 14: changed only through the functions below; the worker finds and tells. */
      alert_settings: ReadOnly<AlertSettingsRow>;
      alert_recipients: ReadOnly<AlertRecipientRow>;
      alerts: ReadOnly<AlertRow>;
      alert_checks: ReadOnly<AlertCheckRow>;
      alert_notices: ReadOnly<AlertNoticeRow>;
      slack_connections: ReadOnly<SlackConnectionRow>;
      facts: {
        Row: FactRow;
        /** Project setup's Facts sheet card (step 14, F7-04): what a person writes, they have confirmed. */
        Insert: Pick<FactRow, 'workspace_id' | 'project_id' | 'field' | 'value' | 'source' | 'confirmed_at'>;
        Update: Partial<Pick<FactRow, 'field' | 'value' | 'source' | 'source_url' | 'confirmed_at'>>;
        Relationships: [];
      };
      workspace_branding: {
        Row: WorkspaceBrandingRow;
        /** Owners and Admins; a trigger tidies the fields and notes who changed them. */
        Insert: Pick<WorkspaceBrandingRow, 'workspace_id'> & Partial<BrandingFields>;
        Update: Partial<BrandingFields>;
        Relationships: [];
      };
    };
    Views: Never;
    Functions: {
      record_auth_attempt: {
        Args: { p_bucket: string; p_window_seconds: number };
        Returns: { attempts: number; window_ends_at: string }[];
      };
      create_workspace: {
        Args: { p_type: WorkspaceType; p_name: string; p_billing_country: string };
        Returns: WorkspaceRow;
      };
      accept_invite: { Args: { p_token: string }; Returns: string };
      request_workspace_deletion: { Args: { p_workspace_id: string }; Returns: WorkspaceRow };
      cancel_workspace_deletion: { Args: { p_workspace_id: string }; Returns: WorkspaceRow };
      edit_prompt_text: {
        Args: { p_prompt_id: string; p_text: string; p_is_branded: boolean };
        Returns: PromptRow;
      };
      list_workspace_members: { Args: { p_workspace_id: string }; Returns: TeamMemberRow[] };
      /** Every member may ask: the names of the people in the workspace, and nothing else about them. */
      workspace_people: { Args: { p_workspace_id: string }; Returns: WorkspacePersonRow[] };
      /** The Owner's first plan: the 14-day trial or the Free plan (paid plans start with payment). */
      choose_plan: { Args: { p_workspace_id: string; p_plan_id: string }; Returns: WorkspaceRow };
      plan_usage: { Args: { p_workspace_id: string }; Returns: (PlanUsageRow & PlanStandingRow)[] };
      /** Step 15, the Owner's: whom the invoices are made out to, and what they can buy. */
      save_billing_details: {
        Args: {
          p_workspace_id: string;
          p_legal_name: string;
          p_address: string;
          p_state: string | null;
          p_gstin: string | null;
        };
        Returns: undefined;
      };
      billing_offer: { Args: { p_workspace_id: string }; Returns: BillingOfferRow[] };
      /** What an invoice says, for its page while the PDF service prints it. */
      printable_invoice: { Args: { p_token: string }; Returns: PrintableDocument | null };
      /** How many of the 25 founding places are left, for anybody. */
      founding_places_left: { Args: Record<PropertyKey, never>; Returns: number };
      /** Files what to pay for; the worker opens the page. Returns the checkout's id. */
      request_checkout: {
        Args: {
          p_workspace_id: string;
          p_kind: CheckoutKind;
          p_plan_id?: string | null;
          p_interval?: Interval | null;
        };
        Returns: string;
      };
      change_plan_at_renewal: {
        Args: { p_workspace_id: string; p_plan_id: string; p_interval: Interval };
        Returns: undefined;
      };
      cancel_subscription: {
        Args: { p_workspace_id: string; p_reason: string | null };
        Returns: undefined;
      };
      keep_subscription: { Args: { p_workspace_id: string }; Returns: undefined };
      /** Asks for a copy of the workspace's data; the worker makes it (section 4.7). */
      request_data_export: { Args: { p_workspace_id: string }; Returns: undefined };
      /** Founders only (step 15): our own details, each year's Letter of Undertaking, and payment itself. */
      save_seller_details: {
        Args: { p_legal_name: string; p_address: string; p_gstin: string; p_sac: string; p_email: string };
        Returns: undefined;
      };
      save_seller_lut: { Args: { p_financial_year: string; p_arn: string }; Returns: undefined };
      set_payments_open: { Args: { p_on: boolean }; Returns: undefined };
      /** Founders only (step 15): how each workspace pays, what the GST portal says, and exceptions. */
      admin_billing_accounts: { Args: Record<PropertyKey, never>; Returns: AdminBillingAccountRow[] };
      admin_set_gstin_status: {
        Args: { p_workspace_id: string; p_gstin: string; p_status: GstinStatus };
        Returns: undefined;
      };
      admin_set_currency: { Args: { p_workspace_id: string; p_currency: Currency }; Returns: undefined };
      /** Founders only (step 15): how the business does, what accounts cost us, and the providers' answers. */
      admin_business: { Args: { p_month: string }; Returns: AdminBusinessRow[] };
      admin_income: { Args: { p_from: string; p_to: string }; Returns: AdminIncomeRow[] };
      admin_fees: { Args: { p_since: string }; Returns: AdminFeesRow[] };
      admin_account_costs: { Args: { p_since: string }; Returns: AdminAccountCostRow[] };
      admin_status_codes: { Args: { p_since: string }; Returns: AdminStatusCodeRow[] };
      admin_books: { Args: Record<PropertyKey, never>; Returns: AdminBooksRow[] };
      /** Founders only (step 15): what was paid in the last 6 months, and giving some of it back. */
      admin_payments: { Args: Record<PropertyKey, never>; Returns: AdminPaymentRow[] };
      admin_refund_payment: {
        Args: { p_payment_id: string; p_amount_minor: number; p_reason: string; p_end_plan: boolean };
        Returns: string;
      };
      /** Saves guided setup in one transaction; returns the new project's id. */
      create_project_setup: {
        Args: { p_workspace_id: string; p_setup: ProjectSetupPayload };
        Returns: string;
      };
      /**
       * Step 11 (F4-07): a rival by name, with its checked website unless it comes from the
       * new-brand queue; returns the brand's id.
       */
      add_rival: {
        Args: {
          p_project_id: string;
          p_name: string;
          p_request_id?: string | null;
          p_aliases?: SetupAliasPayload[] | null;
        };
        Returns: string;
      };
      add_rival_site: { Args: { p_brand_id: string; p_request_id: string }; Returns: undefined };
      /** Founders only: the workers' monitor applies the decision to the queue (decision S04-08). */
      request_dead_letter_action: {
        Args: { p_id: string; p_action: 'retry' | 'discard' };
        Returns: undefined;
      };
      /** Founders only: lifts the pause after 40200, 40210 or 40207 and resolves its alerts. */
      resume_submissions: { Args: Record<PropertyKey, never>; Returns: undefined };
      resolve_ops_alert: { Args: { p_id: string }; Returns: undefined };
      /** Founders only (step 07 section 4.6): every workspace with its Owner, plan and usage. */
      admin_workspaces: { Args: Record<PropertyKey, never>; Returns: AdminWorkspaceRow[] };
      /** Founders only (step 08): every active project's weekly and daily prompts. */
      admin_tracking_volume: { Args: Record<PropertyKey, never>; Returns: AdminTrackingVolumeRow[] };
      /** Founders only: an agency's pilot workspace for a confirmed account; returns its id. */
      admin_create_pilot_workspace: {
        Args: { p_owner_email: string; p_name: string; p_billing_country: string };
        Returns: string;
      };
      /** Founders only: another plan by hand, with the workspace's own limits for a deal. */
      admin_set_plan: {
        Args: {
          p_workspace_id: string;
          p_plan_id: string;
          p_days?: number | null;
          p_limits?: CustomLimits | null;
        };
        Returns: WorkspaceRow;
      };
      /** Step 08 (F2-17): the answers of these checks, a page at a time, as the caller may read them. */
      answers_behind: {
        Args: {
          p_project_id: string;
          p_check_ids: string[];
          p_engine?: Engine | null;
          p_brand_id?: string | null;
          p_phrase?: string | null;
          p_limit?: number;
          p_offset?: number;
          /** Step 09: one run of 3. */
          p_run?: number | null;
          /** Step 09: answers with this flag, once extracted. */
          p_flag?: AnswerFlag | null;
          /** Step 12: only these answers, those that cite a site or a page. */
          p_link_ids?: string[] | null;
        };
        Returns: AnswerBehindRow[];
      };
      /** Step 09 (section 4.7): the same answers' derived fields for the processed CSV, 1,000 at a time. */
      answers_export: {
        Args: {
          p_project_id: string;
          p_check_ids: string[];
          p_engine?: Engine | null;
          p_brand_id?: string | null;
          p_phrase?: string | null;
          p_run?: number | null;
          p_flag?: AnswerFlag | null;
          p_limit?: number;
          p_offset?: number;
          p_link_ids?: string[] | null;
        };
        Returns: AnswerExportRow[];
      };
      /**
       * Step 09 (F3-01, F3-14): one answer's evidence card, by its permalink, as the caller may read
       * it; null when the link is not in this project or not theirs.
       */
      evidence_answer: {
        Args: { p_project_id: string; p_link_id: string };
        Returns: EvidenceRecord | null;
      };
      /** Step 09 (F3-14): every site the project's answers cite, per classification. */
      cited_domains: { Args: { p_project_id: string }; Returns: CitedDomainRow[] };
      /** Step 09 (section 4.4): one answer under a client link, without a session. */
      shared_evidence: { Args: { p_token: string; p_link_id: string }; Returns: SharedEvidence | null };
      /** Step 13 (F6-10): a client report behind its link, without a session. */
      shared_report: { Args: { p_token: string }; Returns: SharedReport | null };
      /** Step 13 (F6-12): a client's live view behind its link, and its passcode. */
      shared_view: { Args: { p_token: string; p_pass: string | null }; Returns: SharedView | null };
      unlock_view: { Args: { p_token: string; p_passcode: string }; Returns: ViewUnlocked };
      /** Step 13 (F6-12): the members' side: a new link in place of the old, its sections, its passcode. */
      issue_view_link: { Args: { p_project_id: string; p_agency_path: string }; Returns: string };
      set_view_sections: { Args: { p_link_id: string; p_sections: string[] }; Returns: undefined };
      set_view_passcode: { Args: { p_link_id: string; p_passcode: string | null }; Returns: undefined };
      /** Step 13 (F6-11): one opening of a report or a live view, the workspace's own people left out. */
      count_link_view: { Args: { p_token: string }; Returns: undefined };
      /** Step 13 (F6-14): whether a reader gets a project's reports by email, and the reader's own say in it. */
      report_emails: { Args: { p_token: string }; Returns: ReportEmails | null };
      set_report_emails: { Args: { p_token: string; p_on: boolean }; Returns: undefined };
      /** Step 13 (F6-06, F6-14): when a project's reports go out, and to whom. */
      set_report_schedule: {
        Args: {
          p_project_id: string;
          p_kind: string;
          p_enabled: boolean;
          p_send_on: string;
          p_hold: boolean;
        };
        Returns: undefined;
      };
      /** Returns the recipient's id. One that bounced before, or unsubscribed, comes back paused. */
      add_report_recipient: {
        Args: {
          p_project_id: string;
          p_email: string;
          p_name?: string | null;
          p_note?: string | null;
          p_time_zone: string;
        };
        Returns: string;
      };
      update_report_recipient: {
        Args: { p_recipient_id: string; p_name: string | null; p_note: string | null; p_time_zone: string };
        Returns: undefined;
      };
      remove_report_recipient: { Args: { p_recipient_id: string }; Returns: undefined };
      /** After a bounce alone, in every project of the workspace. */
      resume_report_recipient: { Args: { p_recipient_id: string }; Returns: undefined };
      /** Step 13 (F6-06, F6-07): "Generate now"; returns the report's id. */
      request_report: {
        Args: { p_project_id: string; p_kind: string; p_from: string };
        Returns: string;
      };
      approve_report: { Args: { p_report_id: string }; Returns: undefined };
      discard_report: { Args: { p_report_id: string }; Returns: undefined };
      /** The agency's words beside a number; null takes them away (F6-14). */
      comment_report: {
        Args: { p_report_id: string; p_place: string; p_comment: string | null };
        Returns: undefined;
      };
      /** Step 13 (F6-11): sends a report again, to whoever is on the list now; returns to how many. */
      resend_report: { Args: { p_report_id: string }; Returns: number };
      request_report_pdf: { Args: { p_report_id: string }; Returns: undefined };
      answer_screenshot: { Args: { p_link_id: string }; Returns: ScreenshotOffer | null };
      /** Step 10 (F1-13): the report behind its public link, without a session. */
      shared_audit: { Args: { p_token: string }; Returns: SharedAudit | null };
      /** Step 10: one opening of a live link, the workspace's own people left out. */
      count_audit_view: { Args: { p_token: string }; Returns: undefined };
      /** Step 10 (F1-01, F1-18): drafts an audit and, unless its questions are edited first, runs it. */
      create_audit: {
        Args: { p_workspace_id: string; p_intake: AuditIntakePayload };
        Returns: AuditStarted;
      };
      run_audit: {
        Args: { p_audit_id: string; p_questions: Omit<AuditQuestionRow, 'prompt_id'>[] };
        Returns: AuditStarted;
      };
      audit_progress: { Args: { p_audit_id: string }; Returns: AuditProgressRow | null };
      /** 90 more days; returns the link's new last day. */
      extend_audit_link: { Args: { p_audit_id: string }; Returns: string };
      /** Prints the report's PDF again after it failed. */
      request_audit_pdf: { Args: { p_audit_id: string }; Returns: undefined };
      /** "Start tracking this brand": ties the audit to the client project made from it. */
      track_audit: { Args: { p_audit_id: string; p_project_id: string }; Returns: undefined };
      delete_audit: { Args: { p_audit_id: string }; Returns: undefined };
      /** Step 12 (F5-09): adds a fix and asks for its brief; returns the fix's id. */
      create_fix: {
        Args: {
          p_project_id: string;
          p_type: FixType;
          p_title: string;
          p_targets?: FixTargetArg[];
          p_page_id?: string | null;
          p_page_url?: string | null;
          p_owner_role?: string | null;
          p_owner_id?: string | null;
          p_due_on?: string | null;
          p_notes?: string | null;
        };
        Returns: string;
      };
      /** Without `p_targets` its questions stay; once it is done they are settled (S12-09). */
      update_fix: {
        Args: {
          p_fix_id: string;
          p_title: string;
          p_page_url: string | null;
          p_due_on: string | null;
          p_notes: string;
          p_targets?: FixTargetArg[] | null;
        };
        Returns: undefined;
      };
      /** "Won" needs the evidence or a note (F5-11). */
      set_fix_status: {
        Args: { p_fix_id: string; p_status: FixStatus; p_note?: string | null };
        Returns: undefined;
      };
      dismiss_fix_suggestion: { Args: { p_fix_id: string }; Returns: undefined };
      request_fix_brief: { Args: { p_fix_id: string }; Returns: undefined };
      /** A person's "names us", or taking it back (F5-05). */
      mark_page_names_us: { Args: { p_page_id: string; p_names: boolean }; Returns: undefined };
      request_page_check: { Args: { p_page_id: string }; Returns: undefined };
      request_site_check: { Args: { p_project_id: string }; Returns: undefined };
      /**
       * Step 14 (F7-05 to F7-07): how a project is watched. The Owner and the Admins say; anybody may put
       * themself on a list or take themself off it.
       */
      set_alert_rule: { Args: { p_project_id: string; p_rule: string; p_on: boolean }; Returns: undefined };
      set_alert_quiet_hours: { Args: { p_project_id: string; p_from: number | null }; Returns: undefined };
      set_alert_recipient: {
        Args: { p_project_id: string; p_user_id: string; p_on: boolean };
        Returns: undefined;
      };
      set_alert_channel: {
        Args: { p_project_id: string; p_channel_id: string | null; p_channel_name: string | null };
        Returns: undefined;
      };
      /**
       * The workspace's Slack, for the Owner and the Admins (SP-30). A box is an encrypted token
       * (`sealToken` in `@cq/slack`). Saving and removing return the one that is not needed any more, to be
       * given up in Slack too; null when there is none, or another workspace still uses that Slack.
       */
      save_slack_connection: {
        Args: {
          p_workspace_id: string;
          p_team_id: string;
          p_team_name: string;
          p_bot_user_id: string;
          p_token_box: string;
        };
        Returns: string | null;
      };
      slack_token_box: { Args: { p_workspace_id: string }; Returns: string | null };
      remove_slack_connection: { Args: { p_workspace_id: string }; Returns: string | null };
      /** Mutes a project for 7 days, or ends that; returns until when. */
      mute_alerts: { Args: { p_project_id: string; p_on: boolean }; Returns: string | null };
      /** The clock of the person who asks, in every project of the workspace. */
      set_alert_time_zone: { Args: { p_workspace_id: string; p_time_zone: string }; Returns: undefined };
      /** Whether alerts are on for everybody (S14-20), and the founders' switch. */
      client_alerts_on: { Args: Record<PropertyKey, never>; Returns: boolean };
      set_client_alerts: { Args: { p_on: boolean }; Returns: undefined };
      /** Founders only. */
      admin_audits: { Args: Record<PropertyKey, never>; Returns: AdminAuditRow[] };
      /** Founders only: a trial or pilot runs some days longer. */
      admin_extend_plan: { Args: { p_workspace_id: string; p_days: number }; Returns: WorkspaceRow };
    };
    Enums: {
      consent_document: LegalDocument;
      workspace_type: WorkspaceType;
      workspace_status: WorkspaceStatus;
      member_role: MemberRole;
      member_status: MemberStatus;
      market: Market;
      language: Language;
      project_status: ProjectStatus;
      prompt_intent: PromptIntent;
      prompt_schedule: PromptSchedule;
      prompt_status: PromptStatus;
      brand_role: BrandRole;
      alert_kind: AlertKind;
      dead_letter_state: DeadLetterState;
      plan_kind: PlanKind;
      plan_audience: PlanAudience;
      setup_request_kind: SetupRequestKind;
      setup_request_state: SetupRequestState;
      engine: Engine;
      answer_status: AnswerStatus;
      check_status: CheckStatus;
      extraction_status: ExtractionStatus;
      audit_state: AuditState;
      audit_pdf_state: AuditPdfState;
      report_kind: ReportKind;
      report_send_day: ReportSendDay;
      report_state: ReportState;
      report_trigger: ReportTrigger;
      recipient_pause: RecipientPause;
      delivery_state: DeliveryState;
      alert_rule: AlertRule;
      alert_cadence: AlertCadence;
      alert_closing: AlertClosing;
      alert_telling: AlertTelling;
      alert_channel: AlertChannel;
      alert_notice_state: AlertNoticeState;
      fact_field: FactField;
      fix_type: FixType;
      fix_status: FixStatus;
      fix_priority: FixPriority;
      page_verdict: PageVerdict;
      page_decider: PageDecider;
      source_request_kind: SourceRequestKind;
      source_request_state: SourceRequestState;
    };
    CompositeTypes: Never;
  };
};
