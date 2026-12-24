import {
  addDays,
  dayStart,
  dueAt,
  isTimeZone,
  MARKET_TIME_ZONES,
  nextSendDay,
  periodHolding,
  periodSentOn,
  prepareAt,
  previousPeriod,
  REPORT_LEAD_HOURS,
  REPORT_SEND_DAYS,
  utcDay,
  type Market,
  type ReportKind,
  type ReportPeriod,
  type ReportSendDay,
  type ReportTrigger,
} from '@cq/core';
import { AUDIT_PDF_ATTEMPTS, AUDIT_PDF_STALE_MS } from './audits';
import { atomic, HOUR_MS, iso, json, MINUTE_MS, type Db } from './db';
import { weekAllIn } from './report-input';
import { isTracked } from './sources';

/*
 * A client report's way through the database (step 13; F6-06, F6-07, F6-10): filed by its schedule or by
 * a person, made and frozen, let out or held for approval, printed, and emailed at 9:00 on each reader's
 * own clock. The worker's looks can overlap, so whatever one of them takes up it claims first, and what a
 * restart leaves unfinished is taken up again once its claim has gone stale. Workers only.
 */

/** Longer than reading the answers and asking the model take together. */
export const REPORT_STALE_MS = 5 * MINUTE_MS;
export const REPORT_ATTEMPTS = 3;
/** Longer than fetching a PDF and one attempt at sending it. */
export const DELIVERY_STALE_MS = 2 * MINUTE_MS;

// Filing (F6-06) -------------------------------------------------------------------------------------

/** How long after its day a report is still made, for a worker that was away. */
const CATCH_UP_DAYS = 3;

/** A schedule whose day has come and whose report is not there yet. */
export interface DueSchedule {
  readonly projectId: string;
  readonly workspaceId: string;
  readonly kind: ReportKind;
  readonly sendOn: ReportSendDay;
  /** The day it sends on. */
  readonly day: string;
  readonly hold: boolean;
  /** The time zones of the people it goes to; the market's own when there is nobody yet. */
  readonly zones: readonly string[];
}

/**
 * The schedules with a report to be made by now: two hours before the first of its readers is due it
 * (S13-06). Only of projects that are tracked: a paused one, or one whose plan has ended, gets no new
 * reports (F6-14). One that was turned on after its first reader's 9:00 starts with the next day.
 */
export async function dueSchedules(db: Db, now: Date): Promise<DueSchedule[]> {
  const today = utcDay(now);
  // 9:00 in Auckland is still the evening before in UTC, so tomorrow's reports can be due today.
  const days = REPORT_SEND_DAYS.map((on) => ({ on, day: nextSendDay(on, addDays(today, -CATCH_UP_DAYS)) }))
    // At most one of each: no two Mondays, and no two firsts of a month, are this close.
    .filter(({ day }) => day <= addDays(today, 1));
  if (days.length === 0) return [];
  const rows = await db<
    {
      project_id: string;
      workspace_id: string;
      kind: ReportKind;
      send_on: ReportSendDay;
      day: string;
      hold: boolean;
      since: Date;
      market: Market;
      zones: string[];
    }[]
  >`
    select s.project_id, s.workspace_id, s.kind, s.send_on, d.day::text as day, s.hold, s.since, p.market,
      coalesce((select jsonb_agg(distinct r.time_zone) from public.report_recipients r
                where r.project_id = s.project_id and r.paused is null and r.removed_at is null), '[]') as zones
    from public.report_schedules s
    join jsonb_to_recordset(${json(db, days)}) as d("on" text, day date) on d."on" = s.send_on::text
    join public.projects p on p.id = s.project_id and p.kind = 'tracking'
    join public.workspaces w on w.id = p.workspace_id and w.status = 'active'
    where s.enabled and ${isTracked(db)}
      and not exists (select 1 from public.client_reports r
                      where r.project_id = s.project_id and r.kind = s.kind and r.trigger = 'schedule'
                        and r.send_on = d.day)
    order by s.project_id, s.kind`;
  return rows.flatMap((row) => {
    const known = row.zones.filter(isTimeZone);
    const zones = known.length > 0 ? known : [MARKET_TIME_ZONES[row.market]];
    const first = Math.min(...zones.map((zone) => dueAt(row.day, zone).getTime()));
    if (first <= row.since.getTime() || now.getTime() < first - REPORT_LEAD_HOURS * HOUR_MS) return [];
    return [
      {
        projectId: row.project_id,
        workspaceId: row.workspace_id,
        kind: row.kind,
        sendOn: row.send_on,
        day: row.day,
        hold: row.hold,
        zones,
      },
    ];
  });
}

/** What a schedule's report covers, and since when a report of it would hold all there is to say. */
async function periodDue(
  db: Db,
  schedule: DueSchedule,
): Promise<{ readonly period: ReportPeriod; readonly whole: Date }> {
  const { projectId, sendOn, day } = schedule;
  if (sendOn !== 'friday') {
    const period = periodSentOn(sendOn, day);
    return { period, whole: dayStart(period.to) };
  }
  const week = periodHolding('weekly', day);
  const { allIn, lastIn } = await weekAllIn(db, projectId, week);
  const reported = await db`
    select 1 from public.client_reports r
    where r.project_id = ${projectId} and r.kind = 'weekly' and r.period_from = ${previousPeriod(week).from}
      and (r.state = 'released' or r.trigger = 'schedule')
    limit 1`;
  const period = periodSentOn(sendOn, day, { thisWeekIn: allIn, lastWeekReported: reported.length > 0 });
  const inAlready = period.from === week.from && allIn ? lastIn : null;
  return { period, whole: inAlready ?? dayStart(period.to) };
}

/**
 * Files a schedule's report, once: a new one, or a person's own draft of the same period, which becomes
 * the schedule's (S13-08). A draft that holds the whole period stays as somebody may have read it; one
 * made before that is made afresh. Nothing is filed for a period that a person has reported in full.
 */
export async function fileScheduledReport(
  db: Db,
  schedule: DueSchedule,
  now: Date,
): Promise<'filed' | 'taken' | null> {
  const { projectId, workspaceId, kind, day, hold } = schedule;
  return atomic(db, async (tx) => {
    const { period, whole } = await periodDue(tx, schedule);
    if (now < prepareAt(day, schedule.zones, period)) return null;
    const ofPeriod = tx`r.project_id = ${projectId} and r.kind = ${kind} and r.period_from = ${period.from}`;
    const done = await tx`
      select 1 from public.client_reports r
      where ${ofPeriod}
        and (r.trigger = 'schedule' or (r.state = 'released' and r.made_at >= ${iso(whole)}::timestamptz))`;
    if (done.length > 0) return null;

    const [kept] = await tx<{ id: string }[]>`
      update public.client_reports r set trigger = 'schedule', send_on = ${day}, hold = ${hold}
      where ${ofPeriod} and r.trigger = 'person' and r.state = 'held' and r.made_at >= ${iso(whole)}::timestamptz
      returning r.id`;
    if (kept) {
      await releaseUnheld(tx, kept.id);
      return 'taken';
    }
    const afresh = await tx`
      update public.client_reports r
      set trigger = 'schedule', send_on = ${day}, hold = ${hold}, created_at = ${iso(now)},
        state = 'preparing', attempts = 0, claimed_at = null, made_at = null, failure = null, report = null,
        branding = null
      where ${ofPeriod} and r.trigger = 'person' and r.state in ('preparing', 'held', 'failed')`;
    if (afresh.count > 0) return 'taken';
    const filed = await tx`
      insert into public.client_reports (workspace_id, project_id, kind, period_from, period_to, trigger, send_on,
                                         hold, created_at)
      values (${workspaceId}, ${projectId}, ${kind}, ${period.from}, ${period.to}, 'schedule', ${day}, ${hold},
              ${iso(now)})
      -- Another worker, or a person at this very moment, may have been first.
      on conflict do nothing`;
    return filed.count > 0 ? 'filed' : null;
  });
}

/** Lets a report out that waits for nobody's approval, once there is somebody to send it to. */
async function releaseUnheld(tx: Db, reportId: string): Promise<boolean> {
  const released = await tx`
    select private.release_report(r.id, null) from public.client_reports r
    where r.id = ${reportId} and r.state = 'held' and not r.hold
      and exists (select 1 from public.report_recipients p
                  where p.project_id = r.project_id and p.paused is null and p.removed_at is null)`;
  return released.count > 0;
}

// Making (F6-07, SP-27) ------------------------------------------------------------------------------

/** A scheduled report waits this long at most for answers that are still coming or being read. */
const WAIT_FOR_ANSWERS_HOURS = 24;
/** And any report this long for the metrics of answers that are in. */
const WAIT_FOR_METRICS_HOURS = 1;

export interface ReportToMake {
  readonly id: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly period: ReportPeriod;
  readonly trigger: ReportTrigger;
  readonly attempt: number;
  readonly claimedAt: Date;
}

/**
 * Takes the next report to make, a person's first. A scheduled one waits for the period's last answers
 * and for the model that reads them; a person's shows what is in, as the screens do.
 */
export async function claimReport(db: Db, now: Date): Promise<ReportToMake | null> {
  const before = (ms: number) => iso(new Date(now.getTime() - ms));
  const [row] = await db<
    {
      id: string;
      workspace_id: string;
      project_id: string;
      kind: ReportKind;
      period_from: string;
      period_to: string;
      trigger: ReportTrigger;
      attempts: number;
    }[]
  >`
    update public.client_reports r set claimed_at = ${iso(now)}, attempts = r.attempts + 1
    where r.id = (
      select q.id
      from public.client_reports q
      join public.projects p on p.id = q.project_id
      join public.workspaces w on w.id = p.workspace_id
      where q.state = 'preparing' and q.attempts < ${REPORT_ATTEMPTS}
        and w.status = 'active' and ${isTracked(db)}
        and (q.claimed_at is null or q.claimed_at <= ${before(REPORT_STALE_MS)}::timestamptz)
        and not exists (
          select 1 from public.metric_requests m
          where m.project_id = q.project_id and m.finished_at is null
            and m.requested_at > ${before(WAIT_FOR_METRICS_HOURS * HOUR_MS)}::timestamptz)
        and (q.trigger = 'person'
          or q.created_at <= ${before(WAIT_FOR_ANSWERS_HOURS * HOUR_MS)}::timestamptz
          or not exists (
            select 1 from public.checks c
            where c.project_id = q.project_id
              and c.scheduled_for >= q.period_from::timestamp at time zone 'UTC'
              and c.scheduled_for < q.period_to::timestamp at time zone 'UTC'
              and (c.status = 'open' or exists (
                select 1 from public.answer_links l
                join public.extractions e on e.answer_id = l.answer_id and e.project_id = l.project_id
                where l.check_id = c.id and e.status = 'pending_llm'))))
      order by q.trigger = 'schedule', q.created_at, q.id
      limit 1
      for update of q skip locked)
    returning r.id, r.workspace_id, r.project_id, r.kind, r.period_from::text as period_from,
              r.period_to::text as period_to, r.trigger, r.attempts`;
  return row
    ? {
        id: row.id,
        workspaceId: row.workspace_id,
        projectId: row.project_id,
        period: { kind: row.kind, from: row.period_from, to: row.period_to },
        trigger: row.trigger,
        attempt: row.attempts,
        claimedAt: now,
      }
    : null;
}

/** What `clientReportBranding` decides the look of a report from, as the workspace has it now. */
export interface ReportBrandingRow {
  readonly whiteLabel: boolean;
  readonly workspaceName: string;
  readonly branding: {
    readonly display_name: string | null;
    readonly accent: string | null;
    readonly logo: string | null;
    readonly footer: string | null;
    readonly cta_label: string | null;
    readonly cta_url: string | null;
    readonly sender_name: string | null;
    readonly reply_to: string | null;
  } | null;
  readonly ownerEmail: string | null;
}

export async function reportBrandingRow(db: Db, workspaceId: string): Promise<ReportBrandingRow> {
  const [row] = await db<
    {
      name: string;
      white_label: boolean | null;
      branding: ReportBrandingRow['branding'];
      owner: string | null;
    }[]
  >`
    select w.name, l.white_label, private.owner_email(w.id) as owner,
           case when b.workspace_id is null then null
             else jsonb_build_object('display_name', b.display_name, 'accent', b.accent, 'logo', b.logo,
                                     'footer', b.footer, 'cta_label', b.cta_label, 'cta_url', b.cta_url,
                                     'sender_name', b.sender_name, 'reply_to', b.reply_to)
           end as branding
    from public.workspaces w
    left join private.plan_limits(w.id) l on true
    left join public.workspace_branding b on b.workspace_id = w.id
    where w.id = ${workspaceId}`;
  return {
    whiteLabel: row?.white_label ?? false,
    workspaceName: row?.name ?? '',
    branding: row?.branding ?? null,
    ownerEmail: row?.owner ?? null,
  };
}

/**
 * Freezes a made report with its branding, gives it its link, and lets it out when nobody has to approve
 * it. Null when it was asked for again, taken over or discarded while it was being made: then this one is
 * not stored. A draft that is made afresh keeps its link.
 */
export async function publishReport(
  db: Db,
  job: Pick<ReportToMake, 'id' | 'claimedAt'>,
  made: {
    /** `ClientReport` and `ClientReportBranding` in `@cq/reports`. */
    readonly report: unknown;
    readonly branding: unknown;
    readonly baseline: boolean;
    readonly agencyPath: string;
  },
  now: Date,
): Promise<'held' | 'released' | null> {
  return atomic(db, async (tx) => {
    const [row] = await tx<{ id: string; workspace_id: string; project_id: string }[]>`
      update public.client_reports r
      set state = 'held', report = ${json(tx, made.report)}, branding = ${json(tx, made.branding)},
        baseline = ${made.baseline}, made_at = ${iso(now)}, claimed_at = null
      where r.id = ${job.id} and r.state = 'preparing' and r.claimed_at = ${iso(job.claimedAt)}::timestamptz
      returning r.id, r.workspace_id, r.project_id`;
    if (!row) return null;
    const linked = await tx`select 1 from public.client_links l where l.report_id = ${row.id}`;
    if (linked.length === 0)
      await tx`
        select private.add_client_link(${row.workspace_id}, ${row.project_id}, 'report', ${made.agencyPath}, ${row.id})`;
    return (await releaseUnheld(tx, row.id)) ? 'released' : 'held';
  });
}

/** Ends a report that cannot be made, by the reason its agency is told: a key of REPORT_FAILURES. */
export async function failReport(
  db: Db,
  job: Pick<ReportToMake, 'id' | 'claimedAt'>,
  failure: string,
): Promise<void> {
  await db`
    update public.client_reports r set state = 'failed', failure = ${failure}, claimed_at = null
    where r.id = ${job.id} and r.state = 'preparing' and r.claimed_at = ${iso(job.claimedAt)}::timestamptz`;
}

/**
 * Ends the reports nobody will make: tried three times without ever finishing, or waiting in a project
 * that is not tracked any more. Making one costs a model call, which an ended plan does not pay for.
 */
export async function endLostReports(
  db: Db,
  now: Date,
  failures: { readonly tried: string; readonly untracked: string },
): Promise<number> {
  const rows = await db`
    update public.client_reports r
    set state = 'failed', claimed_at = null,
      failure = case when r.attempts >= ${REPORT_ATTEMPTS} then ${failures.tried} else ${failures.untracked} end
    from public.projects p
    join public.workspaces w on w.id = p.workspace_id
    where p.id = r.project_id and r.state = 'preparing'
      and (r.claimed_at is null or r.claimed_at <= ${iso(new Date(now.getTime() - REPORT_STALE_MS))}::timestamptz)
      and (r.attempts >= ${REPORT_ATTEMPTS} or w.status <> 'active' or not ${isTracked(db)})`;
  return rows.count;
}

// The PDF (F6-10, SP-28) ----------------------------------------------------------------------------

export interface ReportPdfJob {
  readonly id: string;
  /** Its link: what is printed is the page a client opens. */
  readonly agencyPath: string;
  readonly token: string;
  readonly attempt: number;
  readonly claimedAt: Date;
}

/** Takes the next monthly report to print, whose link is open. */
export async function claimReportPdf(db: Db, now: Date): Promise<ReportPdfJob | null> {
  const [row] = await db<{ id: string; pdf_attempts: number; agency_path: string; token: string }[]>`
    with next as (
      select q.id, l.agency_path, l.token
      from public.client_reports q
      join public.client_links l on l.report_id = q.id
      where q.pdf_state = 'pending' and not private.link_stopped(l)
        and (q.pdf_claimed_at is null
          or q.pdf_claimed_at <= ${iso(new Date(now.getTime() - AUDIT_PDF_STALE_MS))}::timestamptz)
      order by q.released_at, q.id
      limit 1
      for update of q skip locked)
    update public.client_reports r set pdf_claimed_at = ${iso(now)}, pdf_attempts = r.pdf_attempts + 1
    from next where r.id = next.id
    returning r.id, r.pdf_attempts, next.agency_path, next.token`;
  return row
    ? {
        id: row.id,
        agencyPath: row.agency_path,
        token: row.token,
        attempt: row.pdf_attempts,
        claimedAt: now,
      }
    : null;
}

/**
 * Notes where a printed PDF is stored. False when a comment was added while it was printed, so that it is
 * printed again, or when the report was deleted: its file is then put down for removal.
 */
export async function saveReportPdf(
  db: Db,
  job: Pick<ReportPdfJob, 'id' | 'claimedAt'>,
  pdf: { readonly key: string; readonly bytes: number },
): Promise<boolean> {
  return atomic(db, async (tx) => {
    const ready = await tx`
      update public.client_reports r
      set pdf_state = 'ready', pdf_key = ${pdf.key}, pdf_bytes = ${pdf.bytes}, pdf_claimed_at = null
      where r.id = ${job.id} and r.pdf_state = 'pending' and r.pdf_claimed_at = ${iso(job.claimedAt)}::timestamptz`;
    if (ready.count === 1) return true;
    // The file is there all the same, so the row says where, and deleting the report removes it.
    const kept = await tx`update public.client_reports r set pdf_key = ${pdf.key} where r.id = ${job.id}`;
    if (kept.count === 0)
      await tx`
        insert into private.files_to_delete (key) values (${pdf.key}) on conflict (key) do nothing`;
    return false;
  });
}

/**
 * A print that failed. It is tried again once its claim has gone stale, and given up after the last
 * attempt: the emails go with the link alone then, and the agency can ask for the PDF again.
 */
export async function failReportPdf(
  db: Db,
  job: Pick<ReportPdfJob, 'id' | 'claimedAt' | 'attempt'>,
  last: number = AUDIT_PDF_ATTEMPTS,
): Promise<void> {
  if (job.attempt < last) return;
  await db`
    update public.client_reports r set pdf_state = 'failed', pdf_claimed_at = null
    where r.id = ${job.id} and r.pdf_state = 'pending' and r.pdf_claimed_at = ${iso(job.claimedAt)}::timestamptz`;
}

// The emails (F6-06, F6-10) ---------------------------------------------------------------------------

export interface DeliveryToSend {
  readonly id: string;
  readonly attempt: number;
  readonly dueAt: Date;
  readonly email: string;
  readonly name: string | null;
  /** In the link that stops this reader's emails. */
  readonly unsubscribeToken: string;
  /** `ClientReport` in `@cq/reports`, and `ClientReportBranding` without its logo: no email carries it. */
  readonly report: unknown;
  readonly branding: unknown;
  readonly agencyPath: string;
  readonly token: string;
  /** The PDF to attach: a monthly report's, unless it could not be printed. */
  readonly pdfKey: string | null;
}

/** Calls off the emails that have nobody or nothing left to go to: their link opens nothing any more. */
export async function cancelStoppedDeliveries(db: Db): Promise<number> {
  const rows = await db`
    update public.report_deliveries d set state = 'cancelled'
    from public.client_links l
    where d.state = 'due' and l.report_id = d.report_id and private.link_stopped(l)`;
  return rows.count;
}

/** Takes the next email that is due. A monthly report's waits for its PDF, or until there will be none. */
export async function claimDelivery(db: Db, now: Date): Promise<DeliveryToSend | null> {
  const [row] = await db<
    {
      id: string;
      attempts: number;
      due_at: Date;
      email: string;
      name: string | null;
      unsubscribe_token: string;
      report: unknown;
      branding: unknown;
      agency_path: string;
      token: string;
      pdf_key: string | null;
    }[]
  >`
    with next as (
      select q.id, p.unsubscribe_token, s.report, s.branding - 'logo' as branding, l.agency_path, l.token,
             case when s.pdf_state = 'ready' then s.pdf_key end as pdf_key
      from public.report_deliveries q
      join public.client_reports s on s.id = q.report_id
      join public.client_links l on l.report_id = s.id
      join public.report_recipients p on p.id = q.recipient_id
      where q.state = 'due' and q.due_at <= ${iso(now)}::timestamptz
        and (q.claimed_at is null
          or q.claimed_at <= ${iso(new Date(now.getTime() - DELIVERY_STALE_MS))}::timestamptz)
        and s.pdf_state <> 'pending'
      order by q.due_at, q.report_id, q.id
      limit 1
      for update of q skip locked)
    update public.report_deliveries d set claimed_at = ${iso(now)}, attempts = d.attempts + 1
    from next where d.id = next.id
    returning d.id, d.attempts, d.due_at, d.email, d.name, next.unsubscribe_token, next.report, next.branding,
              next.agency_path, next.token, next.pdf_key`;
  return row
    ? {
        id: row.id,
        attempt: row.attempts,
        dueAt: row.due_at,
        email: row.email,
        name: row.name,
        unsubscribeToken: row.unsubscribe_token,
        report: row.report,
        branding: row.branding,
        agencyPath: row.agency_path,
        token: row.token,
        pdfKey: row.pdf_key,
      }
    : null;
}

/**
 * Notes an email that went. It went even if it was called off in the same moment; but one the mail service
 * has already said it could not send stays failed.
 */
export async function noteSent(
  db: Db,
  deliveryId: string,
  sent: { readonly providerId: string | null; readonly withPdf: boolean },
  now: Date,
): Promise<void> {
  await db`
    update public.report_deliveries d
    set state = 'sent', sent_at = ${iso(now)}, provider_id = ${sent.providerId}, with_pdf = ${sent.withPdf},
      claimed_at = null
    where d.id = ${deliveryId} and d.state in ('due', 'cancelled')`;
}

/** Gives an email up, with why, as the Reports page says it after "Not sent". */
export async function failDelivery(db: Db, deliveryId: string, failure: string): Promise<void> {
  await db`
    update public.report_deliveries d set state = 'failed', failure = ${failure}, claimed_at = null
    where d.id = ${deliveryId} and d.state = 'due'`;
}

/** Gives up every email that is due, where there is no way to send one. */
export async function failDueDeliveries(db: Db, now: Date, failure: string): Promise<number> {
  const rows = await db`
    update public.report_deliveries d set state = 'failed', failure = ${failure}, claimed_at = null
    where d.state = 'due' and d.due_at <= ${iso(now)}::timestamptz`;
  return rows.count;
}
