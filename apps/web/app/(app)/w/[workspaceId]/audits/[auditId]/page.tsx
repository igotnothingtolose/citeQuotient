import { reportDate, failureWords } from '@cq/audit';
import '@cq/audit/report.css';
import { AuditReportView } from '@cq/audit/view';
import {
  AUDIT_QUESTIONS,
  ENGINES,
  LANGUAGE_LABELS,
  MARKET_LABELS,
  RUNS_PER_CHECK,
  auditAnswers,
  auditLinkPath,
  formatCount,
  formatMicros,
} from '@cq/core';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { requireAudit } from '../../../../../../lib/audits/audits';
import { PRIORITY_PRICE_MICROS, auditCost } from '../../../../../../lib/audits/cost';
import { auditStatus, linkState } from '../../../../../../lib/audits/list';
import { fetchProgress, progressView } from '../../../../../../lib/audits/progress';
import { originFrom } from '../../../../../../lib/auth/request';
import { canReadFiles } from '../../../../../../lib/storage';
import type { AuditRow } from '../../../../../../lib/supabase/database';
import { createClient } from '../../../../../../lib/supabase/server';
import { requireWorkspace } from '../../../../../../lib/workspaces/access';
import { getPlanUsage } from '../../../../../../lib/workspaces/plans';
import { fetchClientAliases, listProjects } from '../../../../../../lib/workspaces/projects';
import { canManageTeam } from '../../../../../../lib/workspaces/roles';
import '../../../../audits.css';
import { deleteAuditAction, extendLinkAction, printAgainAction } from '../../../../actions';
import { ActionButton } from '../../../../shell/action-button';
import { CopyButton } from '../../../../shell/copy-button';
import { ConfirmButton } from '../../../../shell/dialog';
import { Icon } from '../../../../shell/icons';
import { Notice, PageHead } from '../../../../shell/parts';
import { RefreshEvery } from '../../../../shell/refresh-every';
import { QuestionEditor, QuestionsDrafting } from './questions';
import { RunningAudit } from './running';

export const metadata: Metadata = { title: 'Audit' };

/**
 * One audit (step 10 sections 4.1 and 4.5), wherever it stands: its questions being drafted or
 * checked, its stages while it runs, or its report with the link and the PDF. Every member opens it;
 * the database keeps it to the workspace (SP-05).
 */
export default async function AuditPage(props: PageProps<'/w/[workspaceId]/audits/[auditId]'>) {
  const { workspaceId, auditId } = await props.params;
  const { user, workspace } = await requireWorkspace(workspaceId, `/w/${workspaceId}/audits/${auditId}`);
  const audit = await requireAudit(workspace.id, auditId);
  const usage = await getPlanUsage(workspace.id);
  const { reused } = await props.searchParams;
  const now = new Date();
  const list = `/w/${workspace.id}/audits`;
  const details = [audit.domain, audit.category, MARKET_LABELS[audit.market]].join(' · ');
  const deletable = canManageTeam(workspace.role) || audit.created_by === user.id;
  const again = `${list}/new?from=${audit.id}`;
  const remove = deletable ? (
    <ConfirmButton
      action={deleteAuditAction}
      fields={{ workspaceId: workspace.id, auditId: audit.id }}
      label="Delete"
      className="btn ghost"
      icon="trash"
      title={`Delete the audit of ${audit.brand_name}?`}
      text={
        audit.state === 'published'
          ? 'Its report, its link and its PDF go at once, for whoever holds the link too. This cannot be undone, and the audit still counts in this period.'
          : 'It goes for good.'
      }
      confirm="Delete it"
      danger
    />
  ) : null;
  const all = (
    <Link href={list} className="btn">
      <Icon name="arrowl" size={16} />
      All audits
    </Link>
  );
  const notice =
    reused === undefined ? null : (
      <Notice tone="info" icon="clock">
        <b>This is today’s earlier audit of the same details.</b> Results are reused for 24 hours, so nothing
        was asked again and it counts once.
      </Notice>
    );

  switch (auditStatus(audit, now)) {
    case 'failed':
      return (
        <div className="wrap">
          <PageHead title={`Audit of ${audit.brand_name}`} sub={details} actions={all} />
          <Notice tone="bad" icon="warn">
            <b>This audit did not finish.</b> {failureWords(audit.failure)}
          </Notice>
          <div className="row">
            <Link href={again} className="btn pri">
              <Icon name="zap" size={16} />
              Start it again
            </Link>
            {remove}
          </div>
        </div>
      );

    case 'questions': {
      const drafting = audit.state === 'drafting';
      return (
        <div className="wrap">
          <PageHead title="New audit" eyebrow={workspace.name} sub={`${audit.brand_name} · ${details}`} />
          {notice}
          {drafting ? (
            <>
              <QuestionsDrafting />
              <RefreshEvery seconds={3} times={200} />
            </>
          ) : (
            <QuestionEditor
              workspaceId={workspace.id}
              auditId={audit.id}
              brand={audit.brand_name}
              names={await fetchClientAliases(await createClient(), audit.project_id)}
              drafted={audit.questions}
              priceMicros={PRIORITY_PRICE_MICROS}
              backHref={again}
              remove={remove}
            />
          )}
        </div>
      );
    }

    case 'running': {
      const row = await fetchProgress(await createClient(), audit.id);
      if (!row) notFound();
      const questions = row.questions || audit.question_count;
      const asked = `${questions} questions × ${ENGINES.length} engines × ${RUNS_PER_CHECK} runs`;
      return (
        <div className="wrap">
          {notice}
          <RunningAudit
            brand={audit.brand_name}
            details={`${details} · ${asked} = ${formatCount(auditAnswers(questions))} answers`}
            progressHref={`/api/workspaces/${workspace.id}/audits/${audit.id}/progress`}
            listHref={list}
            origin={originFrom(await headers())}
            start={progressView(row, { whiteLabel: usage.whiteLabel, token: audit.link_token })}
            cost={{
              answer: formatMicros(PRIORITY_PRICE_MICROS),
              audit: auditCost(questions),
              usual: auditCost(AUDIT_QUESTIONS),
            }}
          />
        </div>
      );
    }

    default:
      return (
        <div className="wrap">
          <PageHead title="Audit report" actions={all} />
          {notice}
          <ReportBar
            audit={audit}
            workspaceId={workspace.id}
            agency={workspace.type === 'agency'}
            origin={originFrom(await headers())}
            now={now}
            // A brand workspace tracks one brand: once it does, there is nothing left to start.
            track={workspace.type === 'agency' || (await listProjects(workspace.id)).length === 0}
            remove={remove}
          />
          {audit.report && audit.branding ? (
            <AuditReportView report={audit.report} branding={audit.branding} />
          ) : null}
        </div>
      );
  }
}

/** The prototype's bar above the report: whose it is, its link, its PDF and what comes next. */
function ReportBar({
  audit,
  workspaceId,
  agency,
  origin,
  now,
  track,
  remove,
}: {
  audit: AuditRow;
  workspaceId: string;
  agency: boolean;
  origin: string;
  now: Date;
  /** Whether the workspace can still make a project of it. */
  track: boolean;
  remove: ReactNode;
}) {
  const link = linkState(audit, now);
  // A link that has run out is extended before it is handed on again.
  const path = audit.link_token && link && !link.expired ? auditLinkPath(audit.link_token) : null;
  const fields = { workspaceId, auditId: audit.id };
  return (
    <div className="card mb16">
      <div className="row between">
        <div>
          <div className="row" style={{ gap: 8 }}>
            <b style={{ fontSize: 16 }}>{audit.brand_name}</b>
            {audit.tracked_project_id ? (
              <span className="pill p-up">{agency ? 'Tracking as a client' : 'Tracking'}</span>
            ) : null}
          </div>
          <p className="small muted mt8">
            {[
              audit.domain,
              audit.category,
              MARKET_LABELS[audit.market],
              LANGUAGE_LABELS[audit.language],
              `captured ${reportDate(audit.started_at ?? audit.created_at, audit.market)}`,
              `${formatCount(audit.answers_returned ?? 0)} of ${formatCount(audit.answers_requested ?? 0)} answers`,
              `${formatCount(audit.link_views)} link ${audit.link_views === 1 ? 'view' : 'views'}`,
            ].join(' · ')}
          </p>
        </div>
        <div className="row">
          {path ? <CopyButton text={`${origin}${path}`} label="Copy link" /> : null}
          <PdfButton audit={audit} fields={fields} expired={link?.expired ?? true} />
          {path ? (
            <a className="btn" href={path} target="_blank" rel="noopener">
              <Icon name="eye" size={16} />
              {agency ? 'Open as the prospect sees it' : 'Open as others see it'}
            </a>
          ) : null}
          {audit.tracked_project_id ? (
            <Link href={`/w/${workspaceId}/projects/${audit.tracked_project_id}`} className="btn">
              {agency ? 'Open client' : 'Open your brand'}
            </Link>
          ) : track ? (
            <Link href={`/w/${workspaceId}/projects/new?audit=${audit.id}`} className="btn pri">
              <Icon name="plus" size={16} />
              Start tracking this brand
            </Link>
          ) : null}
        </div>
      </div>
      <div className="row mt12 small">
        {link ? (
          <span className={link.expired ? 'pill p-dash' : 'muted'}>
            Link {link.expired ? 'expired' : 'expires'} {reportDate(link.until, audit.market)}
          </span>
        ) : null}
        <ActionButton
          action={extendLinkAction}
          fields={fields}
          label="Extend 90 days"
          busy="Extending…"
          className="linkbtn"
        />
        <span className="muted">
          No login needed to view ·{' '}
          {audit.branding?.owner === 'agency'
            ? `${audit.branding.name}’s branding on every page, ours on none`
            : 'Our branding on every page'}
        </span>
        <span style={{ flex: 1 }} />
        {remove}
      </div>
    </div>
  );
}

/** The PDF, wherever it stands. It is printed from the page behind the link, so the link must work. */
function PdfButton({
  audit,
  fields,
  expired,
}: {
  audit: AuditRow;
  fields: Readonly<Record<string, string>>;
  expired: boolean;
}) {
  if (audit.pdf_state === 'ready') {
    return canReadFiles() ? (
      <a className="btn" href={`/api/workspaces/${fields.workspaceId}/audits/${audit.id}/pdf`}>
        <Icon name="download" size={16} />
        Download PDF
      </a>
    ) : (
      <span className="small muted">The PDF is made, but this server cannot read the storage it is in.</span>
    );
  }
  if (audit.pdf_state === 'pending') {
    return (
      <>
        <span className="small muted" role="status">
          Making the PDF…
        </span>
        <RefreshEvery seconds={5} />
      </>
    );
  }
  if (expired) return <span className="small muted">Extend the link to make the PDF.</span>;
  return (
    <ActionButton
      action={printAgainAction}
      fields={fields}
      label={audit.pdf_state === 'failed' ? 'Make the PDF again' : 'Make the PDF'}
      busy="Asking for it…"
      icon="file"
    />
  );
}
