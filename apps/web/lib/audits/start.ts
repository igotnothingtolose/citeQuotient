import { namesInAnswers, rivalSites } from '@cq/audit';
import type { Language, Market } from '@cq/core';
import { registeredDomain } from '@cq/onboarding';
import type { PromptIntent } from '@cq/onboarding/prompts';
import type { AuditRow } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import {
  saveProjectSetup,
  toSetupAnswer,
  type SetupAnswer,
  type SetupSaveFailure,
} from '../workspaces/setup';
import type { Done } from '../workspaces/flows';
import { fetchAuditDomains } from './audits';
import { trackAudit } from './flows';

/*
 * "Start tracking this brand" (step 10; F8-04, F8-06): what project setup takes over from a published
 * audit, so nothing is typed twice. Everything stays a suggestion: the person confirms the aliases and
 * the prompts as in any setup, and create_project_setup still takes each site from its own check.
 */

/** A domain's answered check, as the wizard holds it. */
export type DomainCheck = Extract<SetupAnswer, { kind: 'domain' | 'rival' }>;

export interface AuditStart {
  readonly auditId: string;
  readonly brandName: string;
  readonly category: string;
  readonly market: Market;
  readonly language: Language;
  /** The audited domains, the brand's main one first. */
  readonly domains: readonly string[];
  /**
   * Their checks in the same order, while the worker still has every one of them (7 days). Empty
   * otherwise: the domains are then checked again.
   */
  readonly checks: readonly DomainCheck[];
  /** What the answers call the brand, beside its own name and its domains. */
  readonly names: readonly string[];
  /** The rivals it was compared with, typed or found in the answers. */
  readonly rivals: readonly {
    readonly name: string;
    readonly names: readonly string[];
    /** Its own site, when the answers cite it; still to be checked. */
    readonly site: string | null;
  }[];
  readonly questions: readonly {
    readonly text: string;
    readonly intent: PromptIntent;
    readonly language: Language;
  }[];
}

/** At most 25 questions on four engines, three times each. */
const ANSWERS_READ = 300;
/** The workspace's newest domain checks, among which the audit's are looked for. */
const CHECKS_READ = 100;

export async function fetchAuditStart(supabase: AppSupabase, audit: AuditRow): Promise<AuditStart> {
  const [domains, answers, checks] = await Promise.all([
    fetchAuditDomains(supabase, audit),
    supabase.from('extractions').select('brands').eq('project_id', audit.project_id).limit(ANSWERS_READ),
    supabase
      .from('setup_requests')
      .select('id, kind, state, result')
      .eq('workspace_id', audit.workspace_id)
      .eq('kind', 'domain')
      .eq('state', 'done')
      .order('created_at', { ascending: false })
      .limit(CHECKS_READ),
  ]);
  if (answers.error) throw new Error(`Could not read an audit's answers: ${answers.error.message}`);
  if (checks.error) throw new Error(`Could not read the domain checks: ${checks.error.message}`);

  const accepted = new Map<string, DomainCheck>();
  for (const row of checks.data) {
    const answer = toSetupAnswer(row);
    if (answer.state !== 'done' || !('site' in answer) || answer.site.verdict === 'blocked') continue;
    const { host } = answer.site;
    // The newest check of a domain comes first.
    if (host && !accepted.has(host)) accepted.set(host, answer);
  }
  const found = domains.flatMap((domain) => accepted.get(domain) ?? []);

  const typed = audit.rivals.length > 0;
  const rivals = typed
    ? audit.rivals
    : (audit.report?.shareOfVoice.rows ?? []).filter((row) => row.found).map((row) => row.name);
  const cited = rivalSites(
    rivals.map((name) => ({ id: name, name })),
    (audit.report?.sites ?? []).map((row) => row.site),
    audit.category,
  );
  // Setup suggests the domains as aliases itself.
  const own = new Set(domains.flatMap((domain) => [domain, registeredDomain(domain)]));
  return {
    auditId: audit.id,
    brandName: audit.brand_name,
    category: audit.category,
    market: audit.market,
    language: audit.language,
    domains,
    checks: found.length === domains.length ? found : [],
    names: namesInAnswers(answers.data, audit.brand_name, audit.category).filter(
      (name) => !own.has(name.toLowerCase()),
    ),
    rivals: rivals.map((name) => ({
      name,
      names: namesInAnswers(answers.data, name, audit.category),
      site: cited.find((row) => row.rivalId === name)?.site ?? null,
    })),
    questions: audit.questions.map(({ text, intent }) => ({ text, intent, language: audit.language })),
  };
}

/**
 * "Start tracking": the project as confirmed, tied to the audit it came from, if any. The project
 * stands either way: an audit deleted meanwhile has nothing left to tie it to.
 */
export async function startTracking(
  supabase: AppSupabase,
  workspaceId: string,
  draft: unknown,
  auditId?: string,
): Promise<Done<{ projectId: string }> | SetupSaveFailure> {
  const saved = await saveProjectSetup(supabase, workspaceId, draft);
  if (saved.ok && auditId !== undefined) await trackAudit(supabase, auditId, saved.projectId);
  return saved;
}
