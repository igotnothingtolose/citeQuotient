import { reportDate } from '@cq/audit';
import {
  LANGUAGE_LABELS,
  LIMIT_WARN_SHARE,
  MARKET_LABELS,
  countOf,
  formatCount,
  periodDay,
  runsOutOn,
} from '@cq/core';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AUDITS_LISTED, fetchAudits, runsAudits } from '../../../../../lib/audits/audits';
import {
  auditDate,
  auditStatus,
  byPeriod,
  linkState,
  type AuditListItem,
} from '../../../../../lib/audits/list';
import { fetchProgress } from '../../../../../lib/audits/progress';
import { formatDate } from '../../../../../lib/format';
import { createClient } from '../../../../../lib/supabase/server';
import { requireWorkspace } from '../../../../../lib/workspaces/access';
import { getPlanUsage, type PlanUsage } from '../../../../../lib/workspaces/plans';
import { Icon } from '../../../shell/icons';
import { Empty, Notice, PageHead } from '../../../shell/parts';

export const metadata: Metadata = { title: 'Audits' };

/** Running audits said above the list; more than these is rare, and all are in the list. */
const RUNNING_SHOWN = 3;

/**
 * A workspace's instant audits (step 10; F1-13, F1-18), as the prototype lists them: how many the
 * plan has left, what is running, and each audit with its link. Agencies, and brands whose plan has
 * audits or that ran some in their trial.
 */
export default async function AuditsPage(props: PageProps<'/w/[workspaceId]/audits'>) {
  const { workspaceId } = await props.params;
  const { workspace } = await requireWorkspace(workspaceId, `/w/${workspaceId}/audits`);
  const supabase = await createClient();
  const [usage, audits] = await Promise.all([
    getPlanUsage(workspace.id),
    fetchAudits(supabase, workspace.id),
  ]);
  const runs = runsAudits(workspace, usage);
  if (!runs && audits.length === 0) notFound();
  const now = new Date();
  const base = `/w/${workspace.id}/audits`;
  const agency = workspace.type === 'agency';

  const running = audits.filter((audit) => auditStatus(audit, now) === 'running').slice(0, RUNNING_SHOWN);
  const answers = await Promise.all(
    running.map(async (audit) =>
      ((await fetchProgress(supabase, audit.id))?.engines ?? []).reduce((sum, e) => sum + e.answered, 0),
    ),
  );
  const { current, earlier } = byPeriod(audits, usage.periodStart);
  const newAudit = (label: string) => (
    <Link href={`${base}/new`} className="btn pri">
      <Icon name="zap" size={16} />
      {label}
    </Link>
  );
  return (
    <div className="wrap">
      <PageHead
        title="Audits"
        sub={
          agency
            ? 'A branded AI-visibility audit for any domain in about 10 minutes: the conversation starter for every sale.'
            : 'How AI answer engines talk about any domain, in about 10 minutes.'
        }
        actions={runs ? newAudit('New audit') : undefined}
      />
      {runs ? <Allowance usage={usage} now={now} /> : null}
      {running.map((audit, index) => (
        <Notice
          key={audit.id}
          tone="info"
          icon="refresh"
          action={
            <Link href={`${base}/${audit.id}`} className="btn sm">
              Watch it
            </Link>
          }
        >
          <b>Audit running for {audit.brand_name}.</b>{' '}
          {audit.state === 'drafting'
            ? 'Its questions are being drafted.'
            : `${formatCount(answers[index]!)} answers in so far.`}
        </Notice>
      ))}
      {audits.length === 0 ? (
        <div className="card">
          <Empty title="No audits yet" actions={newAudit('Run your first audit')}>
            Enter a domain, a category and up to five rivals. The audit asks 20 buyer questions on 4 engines,
            3 times each, and turns the answers into a report you can send.
          </Empty>
        </div>
      ) : (
        <>
          {usage.periodStart ? (
            <>
              <h2 className="sec">{periodName(usage)}</h2>
              <p className="secsub">
                {current.length} {current.length === 1 ? 'audit' : 'audits'} since{' '}
                {formatDate(usage.periodStart)}
              </p>
              {current.length > 0 ? (
                <AuditTable audits={current} agency={agency} base={base} now={now} />
              ) : (
                <p className="muted">None yet.</p>
              )}
            </>
          ) : null}
          {earlier.length > 0 ? (
            <>
              <h2 className="sec mt24">Earlier</h2>
              <p className="secsub">
                Results are reused for 24 hours; links expire after 90 days unless extended.
              </p>
              <AuditTable audits={earlier} agency={agency} base={base} now={now} />
            </>
          ) : null}
          {audits.length === AUDITS_LISTED ? (
            <p className="small muted mt12">The newest {AUDITS_LISTED} audits are listed.</p>
          ) : null}
        </>
      )}
    </div>
  );
}

const periodName = (usage: PlanUsage): string =>
  usage.kind === 'trial' ? 'In your trial' : usage.kind === 'pilot' ? 'In your pilot' : 'This period';

/** "9 of 15 audits used this period", with the pace: the plan's allowance as a bar (F8-08). */
function Allowance({ usage, now }: { usage: PlanUsage; now: Date }) {
  const limit = usage.limits.audits;
  const used = usage.used.audits;
  const { periodStart, periodEnd } = usage;
  if (!usage.planId || limit === 0) return null;
  const when =
    usage.kind === 'trial' ? 'in your trial' : usage.kind === 'pilot' ? 'in your pilot' : 'this period';
  const period = periodStart && periodEnd ? { start: periodStart, end: periodEnd } : null;
  const share = limit === null ? 0 : Math.min(1, used / limit);
  const pace = period && !usage.ended ? runsOutOn(limit, used, period, now) : null;
  return (
    <div className="card mb16">
      <div className="row between">
        <div>
          <b>
            {limit === null ? countOf('audits', used) : `${used} of ${countOf('audits', limit)}`} used {when}
          </b>
          {period ? (
            <p className="small muted">
              {/* A period ends as the next one starts; its last day is the moment before. */}
              {formatDate(period.start)} – {formatDate(new Date(Date.parse(period.end) - 1))}
              {usage.ended
                ? ''
                : ` · day ${periodDay(period, now).day} of ${periodDay(period, now).days}${
                    pace
                      ? ` · at this pace you run out around day ${pace.day} (${formatDate(pace.date)})`
                      : ''
                  }`}
            </p>
          ) : null}
        </div>
        <span className={share >= LIMIT_WARN_SHARE ? 'tag warn' : 'tag'}>
          {limit === null ? 'Not limited' : `${Math.max(0, limit - used)} left`}
        </span>
      </div>
      {limit === null ? null : (
        <div
          className={
            share >= 1 ? 'meter mt12 full' : share >= LIMIT_WARN_SHARE ? 'meter mt12 warn' : 'meter mt12'
          }
          aria-hidden="true"
        >
          <i style={{ width: `${share * 100}%` }} />
        </div>
      )}
    </div>
  );
}

function AuditTable({
  audits,
  agency,
  base,
  now,
}: {
  audits: readonly AuditListItem[];
  agency: boolean;
  base: string;
  now: Date;
}) {
  return (
    <div className="tblwrap">
      <table className="tbl stack audits-tbl">
        <thead>
          <tr>
            <th>{agency ? 'Prospect' : 'Brand'}</th>
            <th>Category</th>
            <th>Captured</th>
            <th>Answers</th>
            <th>Status</th>
            <th className="r">Link views</th>
            <th>Link expires</th>
            <th>
              <span className="sr">Open</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {audits.map((audit) => (
            <AuditLine key={audit.id} audit={audit} agency={agency} base={base} now={now} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function AuditLine({
  audit,
  agency,
  base,
  now,
}: {
  audit: AuditListItem;
  agency: boolean;
  base: string;
  now: Date;
}) {
  const link = linkState(audit, now);
  const published = audit.state === 'published';
  return (
    <tr className="click">
      <td>
        <Link href={`${base}/${audit.id}`} className="rowlink">
          <b>{audit.brand_name}</b>
          <br />
          <span className="small muted">{audit.domain}</span>
        </Link>
      </td>
      <td className="small">
        {audit.category}
        <br />
        <span className="muted">
          {MARKET_LABELS[audit.market]} · {LANGUAGE_LABELS[audit.language]}
        </span>
      </td>
      <td className="small">
        {audit.started_at ? (
          reportDate(auditDate(audit), audit.market)
        ) : (
          <span className="muted">Not run yet</span>
        )}
      </td>
      <td className="num">
        {published ? (
          `${formatCount(audit.answers_returned ?? 0)} of ${formatCount(audit.answers_requested ?? 0)}`
        ) : (
          <span className="muted">–</span>
        )}
      </td>
      <td>
        <StatusPill audit={audit} agency={agency} now={now} />
      </td>
      <td className="num r">
        {published ? formatCount(audit.link_views) : <span className="muted">–</span>}
      </td>
      <td className="small">
        {link === null ? (
          <span className="muted">–</span>
        ) : link.expired ? (
          <span className="pill p-dash">Expired {reportDate(link.until, audit.market)}</span>
        ) : (
          reportDate(link.until, audit.market)
        )}
        {link?.extended ? (
          <>
            <br />
            <span className="muted">extended</span>
          </>
        ) : null}
      </td>
      <td>
        <Icon name="right" size={16} />
      </td>
    </tr>
  );
}

function StatusPill({ audit, agency, now }: { audit: AuditListItem; agency: boolean; now: Date }) {
  switch (auditStatus(audit, now)) {
    case 'client':
      return (
        <span className="pill p-up">
          <Icon name="check" size={12} /> {agency ? 'Tracking as a client' : 'Tracking'}
        </span>
      );
    case 'new':
      return <span className="pill p-info">New</span>;
    case 'ready':
      return <span className="pill p-line">Ready</span>;
    case 'running':
      return <span className="pill p-info">Running</span>;
    case 'questions':
      return (
        <span className="pill p-dash">
          {audit.state === 'drafting' ? 'Drafting questions' : 'Questions to check'}
        </span>
      );
    case 'failed':
      return <span className="pill p-bad">Did not finish</span>;
  }
}
