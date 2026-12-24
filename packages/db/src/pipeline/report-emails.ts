import type { EmailEvent } from '@cq/core';
import { atomic, iso, type Db } from './db';

/*
 * What becomes of the emails of client reports once they were sent (step 13; F6-11, F6-14): opens for the
 * archive, and an address that bounces or calls a report spam, to which nothing more goes in the whole
 * workspace (S13-09) until its agency has been told and has seen to it.
 */

/**
 * - `unknown`: no delivery of ours, such as one of another environment that shares the mail account;
 * - `known`: it had been noted before;
 * - `noted`: it is on the delivery now;
 * - `paused`: it is, and the address gets no more reports.
 */
export type EmailEventResult = 'unknown' | 'known' | 'noted' | 'paused';

/** Notes one event. Doing it twice changes nothing more, but for an open, which counts again. */
export async function recordEmailEvent(db: Db, event: EmailEvent, now: Date): Promise<EmailEventResult> {
  const { kind, delivery, detail } = event;
  const at = iso(new Date(event.at));
  const settle = async (
    tx: Db,
    changed: { readonly count: number },
  ): Promise<'unknown' | 'known' | 'noted'> => {
    if (changed.count > 0) return 'noted';
    const [found] = await tx`select 1 from public.report_deliveries d where d.id = ${delivery}`;
    return found ? 'known' : 'unknown';
  };
  switch (kind) {
    case 'delivered':
      return settle(
        db,
        await db`
          update public.report_deliveries d set delivered_at = ${at}
          where d.id = ${delivery} and d.delivered_at is null`,
      );
    case 'opened':
      return settle(
        db,
        await db`
          update public.report_deliveries d
          set opens = d.opens + 1, last_opened_at = greatest(d.last_opened_at, ${at}::timestamptz)
          where d.id = ${delivery}`,
      );
    case 'failed':
      // The service took it and could not send it after all.
      return settle(
        db,
        await db`
          update public.report_deliveries d
          set state = 'failed', sent_at = null, failure = ${detail ?? 'The mail service could not send it.'}
          where d.id = ${delivery} and d.state in ('due', 'sent')`,
      );
    case 'bounced':
    case 'complained':
      return atomic(db, async (tx) => {
        // Only the first counts: one that comes in again must not pause an address its agency has seen to.
        const changed = await tx<{ workspace_id: string; email: string }[]>`
          update public.report_deliveries d
          set bounced_at = case when ${kind === 'bounced'} then ${at}::timestamptz else d.bounced_at end,
            complained_at = case when ${kind === 'complained'} then ${at}::timestamptz else d.complained_at end
          where d.id = ${delivery}
            and case when ${kind === 'bounced'} then d.bounced_at else d.complained_at end is null
          returning d.workspace_id, d.email`;
        const [sent] = changed;
        if (!sent) return settle(tx, changed);
        // A complaint outweighs everything: nobody but the person themselves could want more (S13-09).
        await tx`
          update public.report_recipients r
          set paused = ${kind}::public.recipient_pause, paused_at = ${iso(now)}, paused_note = ${detail},
            told_at = null
          where r.workspace_id = ${sent.workspace_id} and r.email = ${sent.email}
            and (r.paused is null or (${kind === 'complained'} and r.paused <> 'complained'))`;
        await tx`
          update public.report_deliveries d set state = 'cancelled'
          where d.workspace_id = ${sent.workspace_id} and d.email = ${sent.email} and d.state = 'due'`;
        return 'paused';
      });
  }
}

/** An address whose reports were paused, which its agency has not been told of yet. */
export interface PauseToTell {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly email: string;
  readonly reason: 'bounced' | 'complained';
  /** What the receiving server said. */
  readonly note: string | null;
  readonly pausedAt: Date;
  /** The projects whose reports it was getting. */
  readonly projects: readonly { readonly id: string; readonly name: string }[];
  /** The Owner and the Admins. */
  readonly tell: readonly { readonly userId: string; readonly email: string }[];
}

/**
 * Takes the pauses nobody was told of, marking them as told: two looks at once take different ones. One
 * whose notice cannot be sent goes back with `releasePause`.
 */
export async function claimPauses(db: Db, now: Date): Promise<PauseToTell[]> {
  const rows = await db<
    {
      workspace_id: string;
      workspace_name: string;
      project_id: string;
      project_name: string;
      email: string;
      paused: 'bounced' | 'complained';
      paused_at: Date;
      paused_note: string | null;
      tell: { id: string; email: string }[];
    }[]
  >`
    with claimed as (
      update public.report_recipients r set told_at = ${iso(now)}
      where r.paused in ('bounced', 'complained') and r.told_at is null and r.removed_at is null
      returning r.workspace_id, r.project_id, r.email, r.paused, r.paused_at, r.paused_note
    )
    select c.*, w.name as workspace_name, p.brand_name as project_name,
      coalesce((
        select jsonb_agg(jsonb_build_object('id', u.id, 'email', u.email) order by m.role, u.email)
        from public.members m
        join auth.users u on u.id = m.user_id
        where m.workspace_id = c.workspace_id and m.role in ('owner', 'admin') and m.status = 'active'
      ), '[]') as tell
    from claimed c
    join public.workspaces w on w.id = c.workspace_id
    join public.projects p on p.id = c.project_id
    order by c.workspace_id, c.email, p.brand_name`;

  const pauses = new Map<string, PauseToTell>();
  for (const row of rows) {
    const key = `${row.workspace_id}|${row.email}`;
    const project = { id: row.project_id, name: row.project_name };
    const known = pauses.get(key);
    pauses.set(
      key,
      known
        ? { ...known, projects: [...known.projects, project] }
        : {
            workspaceId: row.workspace_id,
            workspaceName: row.workspace_name,
            email: row.email,
            reason: row.paused,
            note: row.paused_note,
            pausedAt: row.paused_at,
            projects: [project],
            tell: row.tell.map((each) => ({ userId: each.id, email: each.email })),
          },
    );
  }
  return [...pauses.values()];
}

/** Gives a pause back, so that a later look tells of it. */
export async function releasePause(
  db: Db,
  pause: Pick<PauseToTell, 'workspaceId' | 'email'>,
  claimedAt: Date,
): Promise<void> {
  await db`
    update public.report_recipients r set told_at = null
    where r.workspace_id = ${pause.workspaceId} and r.email = ${pause.email} and r.told_at = ${iso(claimedAt)}`;
}
