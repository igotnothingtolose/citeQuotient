import { AUDIT_QUESTIONS, remaining } from '@cq/core';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { fetchAudit, fetchAuditDomains, runsAudits } from '../../../../../../lib/audits/audits';
import { auditCost } from '../../../../../../lib/audits/cost';
import { marketFor, type NewAuditValues } from '../../../../../../lib/audits/new-audit';
import { formatDate } from '../../../../../../lib/format';
import { createClient } from '../../../../../../lib/supabase/server';
import { requireWorkspace } from '../../../../../../lib/workspaces/access';
import { fetchBranding } from '../../../../../../lib/workspaces/branding';
import { WORKSPACE_MESSAGES } from '../../../../../../lib/workspaces/messages';
import { getPlanUsage, type PlanUsage } from '../../../../../../lib/workspaces/plans';
import { canManageBilling, canManageTeam } from '../../../../../../lib/workspaces/roles';
import { Notice, PageHead } from '../../../../shell/parts';
import { NewAuditForm } from './new-audit-form';

export const metadata: Metadata = { title: 'New audit' };

/** "Uses 1 of your 6 audits left this period.", in the prototype's words. */
function allowance(usage: PlanUsage): string {
  const left = remaining(usage.limits.audits, usage.used.audits);
  if (left === null) return '';
  if (usage.kind === 'trial' || usage.kind === 'pilot')
    return left === 1
      ? ` Uses the one audit left in your ${usage.kind}.`
      : ` Uses 1 of your ${left} audits left in your ${usage.kind}.`;
  return left === 1
    ? ' Uses the last of your audits this period.'
    : ` Uses 1 of your ${left} audits left this period.`;
}

/** Why no audit can start now, said before any of it is typed (F8-08). */
function blocked(usage: PlanUsage): { title: string; text: string } | null {
  if (!usage.planId) return { title: 'Choose a plan first.', text: WORKSPACE_MESSAGES.noPlan };
  if (usage.ended) return { title: 'This workspace’s plan has ended.', text: WORKSPACE_MESSAGES.planEnded };
  const limit = usage.limits.audits;
  if (limit === null || usage.used.audits < limit) return null;
  if (usage.kind === 'trial' || usage.kind === 'pilot')
    return {
      title: `You’ve used ${limit === 1 ? `your ${usage.kind}’s audit` : `all ${limit} audits of your ${usage.kind}`}.`,
      text: 'Tracking keeps running; a plan with more audits adds new ones.',
    };
  const renews = usage.periodEnd ? ` or ${formatDate(usage.periodEnd)}` : '';
  return {
    title: `You’ve used all ${limit} audits this period.`,
    text: `${usage.tracking ? 'Tracking keeps running; new audits' : 'New audits'} wait for an upgrade${renews}.`,
  };
}

/**
 * A new audit's first step (step 10 section 4.1; F1-01): the domain, what it sells, the market, the
 * language and up to five rivals. `?from=` starts from an earlier audit's details, such as one that
 * did not finish.
 */
export default async function NewAuditPage(props: PageProps<'/w/[workspaceId]/audits/new'>) {
  const { workspaceId } = await props.params;
  const { workspace } = await requireWorkspace(workspaceId, `/w/${workspaceId}/audits/new`);
  const usage = await getPlanUsage(workspace.id);
  if (!runsAudits(workspace, usage)) notFound();
  const agency = workspace.type === 'agency';
  const stop = blocked(usage);
  const head = (
    <PageHead
      title="New audit"
      eyebrow={workspace.name}
      sub={`About 10 minutes and about ${auditCost(AUDIT_QUESTIONS)} of data.${stop ? '' : allowance(usage)}`}
    />
  );
  if (stop) {
    return (
      <div className="wrap">
        {head}
        <Notice
          tone="warn"
          icon="warn"
          action={
            canManageBilling(workspace.role) ? (
              <Link
                href={usage.planId ? `/w/${workspace.id}/billing` : `/workspaces/${workspace.id}/plan`}
                className="btn sm pri"
              >
                {usage.planId && !usage.ended ? 'Upgrade' : 'Choose a plan'}
              </Link>
            ) : undefined
          }
        >
          <b>{stop.title}</b> {stop.text}
        </Notice>
      </div>
    );
  }

  const { from } = await props.searchParams;
  const supabase = await createClient();
  const look = usage.whiteLabel ? await fetchBranding(supabase, workspace.id) : null;
  const earlier = typeof from === 'string' ? await fetchAudit(supabase, workspace.id, from) : null;
  const start: NewAuditValues = earlier
    ? {
        domain: earlier.domain,
        others: (await fetchAuditDomains(supabase, earlier)).slice(1),
        brandName: earlier.brand_name,
        category: earlier.category,
        market: earlier.market,
        language: earlier.language,
        rivals: earlier.rivals,
        editFirst: !earlier.run_at_once,
      }
    : {
        domain: '',
        others: [],
        brandName: '',
        category: '',
        market: marketFor(workspace.billingCountry),
        language: 'en',
        rivals: [],
        editFirst: false,
      };
  return (
    <div className="wrap">
      {head}
      <NewAuditForm
        workspaceId={workspace.id}
        agency={agency}
        branding={usage.whiteLabel ? (look?.display_name ?? workspace.name) : null}
        // A report keeps the branding it is published with, so it is worth setting before the first one.
        brandingHref={
          usage.whiteLabel && look === null && canManageTeam(workspace.role)
            ? `/w/${workspace.id}/settings#branding`
            : null
        }
        start={start}
        billingHref={canManageBilling(workspace.role) ? `/w/${workspace.id}/billing` : null}
      />
    </div>
  );
}
