import type { LegalDocument } from '@cq/config/legal';
import type { Language, Market } from '@cq/core';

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
  'balance_low' | 'payment_required' | 'ip_not_allowed' | 'failure_rate' | 'queue_delay' | 'daily_spend';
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
  status: WorkspaceStatus;
  deletion_requested_at: string | null;
  deletion_scheduled_for: string | null;
  created_at: string;
};

export type MemberRow = {
  workspace_id: string;
  user_id: string;
  role: MemberRole;
  status: MemberStatus;
  invited_by: string | null;
  created_at: string;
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
      /** Changed only through create_workspace and the deletion functions. */
      workspaces: ReadOnly<WorkspaceRow>;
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
      brands: ReadOnly<BrandRow>;
      brand_aliases: ReadOnly<BrandAliasRow>;
      /** Text changes only through edit_prompt_text, which keeps the history (F2-20). */
      prompts: ReadOnly<PromptRow>;
      audit_log: ReadOnly<AuditLogRow>;
      platform_admins: ReadOnly<PlatformAdminRow>;
      /** The founders change these only through the functions below. */
      ops_flags: ReadOnly<OpsFlagRow>;
      ops_alerts: ReadOnly<OpsAlertRow>;
      ops_snapshots: ReadOnly<OpsSnapshotRow>;
      dead_letters: ReadOnly<DeadLetterRow>;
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
      /** Founders only: the workers' monitor applies the decision to the queue (decision S04-08). */
      request_dead_letter_action: {
        Args: { p_id: string; p_action: 'retry' | 'discard' };
        Returns: undefined;
      };
      /** Founders only: lifts the pause after 40200, 40210 or 40207 and resolves its alerts. */
      resume_submissions: { Args: Record<PropertyKey, never>; Returns: undefined };
      resolve_ops_alert: { Args: { p_id: string }; Returns: undefined };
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
    };
    CompositeTypes: Never;
  };
};
