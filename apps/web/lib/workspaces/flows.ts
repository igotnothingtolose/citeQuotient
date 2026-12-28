import { createHash, randomBytes } from 'node:crypto';
import { isBrandedPrompt } from '@cq/core';
import { inviteEmail } from '@cq/emails';
import { PRODUCT } from '@cq/ui';
import { parseEmail, text } from '../auth/input';
import { checkAuthLimit } from '../auth/rate-limit';
import { sendEmail } from '../email/send';
import type { InviteRow, TeamMemberRow, WorkspaceRow, WorkspaceType } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import { parseCountry } from './countries';
import { isUuid } from './ids';
import { WORKSPACE_MESSAGES, messageForHint } from './messages';
import { fetchClientAliases } from './projects';
import { isAssignableRole, type AssignableRole } from './roles';

/*
 * What the workspace screens do (step 03 sections 4.3 to 4.6), apart from Next.js so they can be
 * tested against a real database. Every call runs with the signed-in person's own session: the
 * database decides who may do what (row-level security and the access-rule functions), and these
 * functions turn its refusals into words. Server Actions are public endpoints, so input is checked
 * here too.
 */

export type Failure = { readonly ok: false; readonly error: string };
export type Done<T = object> = { readonly ok: true } & T;

export interface DbError {
  readonly code?: string;
  readonly hint?: string | null;
  readonly message?: string;
}

export function refused(error: DbError, context: string): Failure {
  // Expected refusals carry a hint; anything else is unexpected and worth a log line (no ids).
  if (!error.hint) console.error(`${context} failed:`, error.code ?? 'no code', error.message ?? '');
  return { ok: false, error: messageForHint(error.hint ?? undefined) };
}

// Workspaces ---------------------------------------------------------------------------------------

export const WORKSPACE_TYPES: readonly WorkspaceType[] = ['agency', 'brand'];

export function parseWorkspaceName(value: unknown): string | null {
  const name = text(value).trim().replace(/\s+/g, ' ');
  return name.length >= 1 && name.length <= 120 && !/\p{Cc}/u.test(name) ? name : null;
}

export type WorkspaceField = 'type' | 'name' | 'country';

/** Sign-up's Workspace step: an agency or a brand workspace, with its creator as Owner (SP-03). */
export async function createWorkspace(
  supabase: AppSupabase,
  input: { type: unknown; name: unknown; country: unknown },
): Promise<
  Done<{ workspace: WorkspaceRow }> | (Failure & { fields?: Partial<Record<WorkspaceField, string>> })
> {
  const type = WORKSPACE_TYPES.find((candidate) => candidate === input.type);
  const name = parseWorkspaceName(input.name);
  const country = parseCountry(input.country);
  const fields: Partial<Record<WorkspaceField, string>> = {};
  if (!type) fields.type = WORKSPACE_MESSAGES.workspaceType;
  if (!name) fields.name = WORKSPACE_MESSAGES.workspaceName;
  if (!country) fields.country = WORKSPACE_MESSAGES.billingCountry;
  if (!type || !name || !country) return { ok: false, error: 'Check the fields marked below.', fields };

  const { data, error } = await supabase.rpc('create_workspace', {
    p_type: type,
    p_name: name,
    p_billing_country: country,
  });
  if (error || !data) return refused(error ?? {}, 'Creating a workspace');
  return { ok: true, workspace: data };
}

/** "Delete my workspace" (SP-33): the Owner schedules it after 30 days' notice (S03-05). */
export async function requestDeletion(
  supabase: AppSupabase,
  workspaceId: string,
): Promise<Done<{ scheduledFor: string }> | Failure> {
  if (!isUuid(workspaceId)) return { ok: false, error: WORKSPACE_MESSAGES.notOwner };
  const { data, error } = await supabase.rpc('request_workspace_deletion', { p_workspace_id: workspaceId });
  if (error || !data?.deletion_scheduled_for) return refused(error ?? {}, 'Requesting deletion');
  return { ok: true, scheduledFor: data.deletion_scheduled_for };
}

export async function cancelDeletion(supabase: AppSupabase, workspaceId: string): Promise<Done | Failure> {
  if (!isUuid(workspaceId)) return { ok: false, error: WORKSPACE_MESSAGES.notOwner };
  const { error } = await supabase.rpc('cancel_workspace_deletion', { p_workspace_id: workspaceId });
  if (error) return refused(error, 'Cancelling deletion');
  return { ok: true };
}

// The team -----------------------------------------------------------------------------------------

export type PendingInvite = Pick<
  InviteRow,
  'id' | 'email' | 'role' | 'expires_at' | 'created_at' | 'invited_by'
>;

/** Whether a pending invite's seven days are over; its link then no longer works. */
export function inviteExpired(invite: Pick<InviteRow, 'expires_at'>, now: number = Date.now()): boolean {
  return Date.parse(invite.expires_at) <= now;
}

export interface Team {
  readonly members: readonly TeamMemberRow[];
  readonly invites: readonly PendingInvite[];
}

/** Everyone in the workspace and every pending invite; only Owners and Admins may read them. */
export async function fetchTeam(
  supabase: AppSupabase,
  workspaceId: string,
): Promise<Done<{ team: Team }> | Failure> {
  const [members, invites] = await Promise.all([
    supabase.rpc('list_workspace_members', { p_workspace_id: workspaceId }),
    supabase
      .from('invites')
      .select('id, email, role, expires_at, created_at, invited_by')
      .eq('workspace_id', workspaceId)
      .is('accepted_at', null)
      .order('created_at'),
  ]);
  if (members.error) return refused(members.error, 'Reading the team');
  if (invites.error) return refused(invites.error, 'Reading invites');
  return { ok: true, team: { members: members.data, invites: invites.data } };
}

// Invites (SP-06, section 4.5) ----------------------------------------------------------------------

/** At most this many addresses in one "Invite people" form. */
export const MAX_INVITES_AT_ONCE = 20;

/** 32 random bytes, base64url: 256 bits, sent once by email and stored only as its SHA-256 (S03-04). */
const INVITE_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function isInviteToken(value: unknown): value is string {
  return typeof value === 'string' && INVITE_TOKEN.test(value);
}

export function hashInviteToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function newInviteToken(): { readonly token: string; readonly hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashInviteToken(token) };
}

/** Addresses separated by commas, semicolons, spaces or new lines; lower-cased and deduplicated. */
export function parseInviteEmails(value: unknown): { readonly emails: string[]; readonly invalid: string[] } {
  const emails: string[] = [];
  const invalid: string[] = [];
  for (const part of text(value).split(/[\s,;]+/)) {
    if (part === '') continue;
    const email = parseEmail(part);
    if (!email) invalid.push(part.slice(0, 80));
    else if (!emails.includes(email)) emails.push(email);
  }
  return { emails, invalid };
}

export interface TeamContext {
  readonly supabase: AppSupabase;
  /** For the invite-email limits. */
  readonly ip: string;
  /** Where the invite links point: this deployment. */
  readonly origin: string;
  readonly inviter: { readonly email: string; readonly name: string | null };
  readonly workspace: { readonly id: string; readonly name: string; readonly status: string };
}

export type InviteResult =
  /** A new invite, emailed. */
  | 'sent'
  /** The address already had a pending invite with this role: a new link replaced the old one. */
  | 'resent'
  /** Already in the workspace: nothing sent. */
  | 'member'
  /** Saved, but the email did not go out: Resend from the team list. */
  | 'not_emailed'
  /** Over the invite-email limit: nothing saved or sent. */
  | 'limited'
  /** The database refused or failed. */
  | 'failed';

export interface InviteOutcome {
  readonly email: string;
  readonly result: InviteResult;
}

async function emailInvite(
  ctx: TeamContext,
  invite: {
    readonly id: string;
    readonly email: string;
    readonly role: AssignableRole;
    readonly expires_at: string;
  },
  token: string,
): Promise<boolean> {
  const content = inviteEmail({
    product: PRODUCT.name,
    workspaceName: ctx.workspace.name,
    inviterName: ctx.inviter.name ?? ctx.inviter.email,
    role: invite.role,
    acceptUrl: `${ctx.origin}/invite/${token}`,
    expiresAt: new Date(invite.expires_at),
  });
  const sent = await sendEmail(
    { to: invite.email, ...content },
    // The same link is never sent twice: a retry of this exact email is a no-op at Resend.
    { idempotencyKey: `invite-${invite.id}-${hashInviteToken(token).slice(0, 16)}` },
  );
  return sent.ok;
}

/** Replaces a pending invite's link, which restarts its seven days, and emails the new one. */
async function sendNewLink(ctx: TeamContext, invite: PendingInvite): Promise<InviteResult> {
  if (!isAssignableRole(invite.role)) return 'failed';
  const { token, hash } = newInviteToken();
  const { data, error } = await ctx.supabase
    .from('invites')
    .update({ token_hash: hash })
    .eq('id', invite.id)
    .is('accepted_at', null)
    .select('id, email, role, expires_at')
    .maybeSingle();
  if (error || !data) {
    if (error) console.error('Replacing an invite link failed:', error.code ?? 'no code');
    return 'failed';
  }
  const emailed = await emailInvite(ctx, { ...data, role: invite.role }, token);
  return emailed ? 'resent' : 'not_emailed';
}

async function overInviteLimit(ctx: TeamContext): Promise<boolean> {
  try {
    const result = await checkAuthLimit(ctx.supabase, 'invite', { ip: ctx.ip, email: ctx.inviter.email });
    return !result.ok;
  } catch (error) {
    console.error('Invite limit check failed:', error instanceof Error ? error.message : error);
    return true;
  }
}

/**
 * "Invite people": one invite per address, emailed with a single-use link (S03-04). An address
 * that already has a pending invite gets a new link; with a different role, the old invite is
 * cancelled and a new one sent. Owners and Admins only, which the database enforces.
 */
export async function sendInvites(
  ctx: TeamContext,
  input: { emails: unknown; role: unknown },
): Promise<
  Done<{ outcomes: InviteOutcome[] }> | (Failure & { fields?: { emails?: string; role?: string } })
> {
  const { emails, invalid } = parseInviteEmails(input.emails);
  if (invalid.length > 0) {
    return {
      ok: false,
      error: 'Check the fields marked below.',
      fields: { emails: `Not an email address: ${invalid.join(', ')}` },
    };
  }
  if (emails.length === 0) {
    return {
      ok: false,
      error: 'Check the fields marked below.',
      fields: { emails: WORKSPACE_MESSAGES.inviteEmails },
    };
  }
  if (emails.length > MAX_INVITES_AT_ONCE) {
    return {
      ok: false,
      error: 'Check the fields marked below.',
      fields: { emails: WORKSPACE_MESSAGES.inviteTooMany },
    };
  }
  if (!isAssignableRole(input.role)) {
    return {
      ok: false,
      error: 'Check the fields marked below.',
      fields: { role: WORKSPACE_MESSAGES.inviteRole },
    };
  }
  const role = input.role;
  if (ctx.workspace.status !== 'active') return { ok: false, error: WORKSPACE_MESSAGES.deletionScheduled };

  const current = await fetchTeam(ctx.supabase, ctx.workspace.id);
  if (!current.ok) return current;
  const members = new Set(current.team.members.map((member) => member.email));

  const outcomes: InviteOutcome[] = [];
  let limited = false;
  for (const email of emails) {
    if (members.has(email)) {
      outcomes.push({ email, result: 'member' });
      continue;
    }
    limited ||= await overInviteLimit(ctx);
    if (limited) {
      outcomes.push({ email, result: 'limited' });
      continue;
    }
    const pending = current.team.invites.find((invite) => invite.email === email);
    if (pending && pending.role === role) {
      outcomes.push({ email, result: await sendNewLink(ctx, pending) });
      continue;
    }
    if (pending) {
      const { error } = await ctx.supabase
        .from('invites')
        .delete()
        .eq('id', pending.id)
        .is('accepted_at', null);
      if (error) {
        console.error('Replacing an invite failed:', error.code ?? 'no code');
        outcomes.push({ email, result: 'failed' });
        continue;
      }
    }
    const { token, hash } = newInviteToken();
    const { data, error } = await ctx.supabase
      .from('invites')
      .insert({ workspace_id: ctx.workspace.id, email, role, token_hash: hash })
      .select('id, email, role, expires_at')
      .single();
    if (error || !data) {
      if (error) console.error('Saving an invite failed:', error.code ?? 'no code');
      outcomes.push({ email, result: 'failed' });
      continue;
    }
    outcomes.push({
      email,
      result: (await emailInvite(ctx, { ...data, role }, token)) ? 'sent' : 'not_emailed',
    });
  }
  return { ok: true, outcomes };
}

/** "Resend": a new link for a pending invite, which restarts its seven days. */
export async function resendInvite(
  ctx: TeamContext,
  inviteId: unknown,
): Promise<Done<{ result: InviteResult }> | Failure> {
  if (!isUuid(inviteId)) return { ok: false, error: WORKSPACE_MESSAGES.inviteNotPending };
  if (ctx.workspace.status !== 'active') return { ok: false, error: WORKSPACE_MESSAGES.deletionScheduled };
  const { data, error } = await ctx.supabase
    .from('invites')
    .select('id, email, role, expires_at, created_at, invited_by')
    .eq('id', inviteId)
    .eq('workspace_id', ctx.workspace.id)
    .is('accepted_at', null)
    .maybeSingle();
  if (error) return refused(error, 'Reading an invite');
  if (!data) return { ok: false, error: WORKSPACE_MESSAGES.inviteNotPending };
  if (await overInviteLimit(ctx)) return { ok: true, result: 'limited' };
  return { ok: true, result: await sendNewLink(ctx, data) };
}

/** "Cancel": the link stops working; the database logs it. */
export async function cancelInvite(
  supabase: AppSupabase,
  workspaceId: string,
  inviteId: unknown,
): Promise<Done | Failure> {
  if (!isUuid(inviteId)) return { ok: false, error: WORKSPACE_MESSAGES.inviteNotPending };
  const { data, error } = await supabase
    .from('invites')
    .delete()
    .eq('id', inviteId)
    .eq('workspace_id', workspaceId)
    .is('accepted_at', null)
    .select('id');
  if (error) return refused(error, 'Cancelling an invite');
  if (data.length === 0) return { ok: false, error: WORKSPACE_MESSAGES.inviteNotPending };
  return { ok: true };
}

/** Admin or Member, for anyone but the Owner; the database logs the change. */
export async function changeRole(
  supabase: AppSupabase,
  workspaceId: string,
  input: { userId: unknown; role: unknown },
): Promise<Done | Failure> {
  if (!isUuid(input.userId)) return { ok: false, error: WORKSPACE_MESSAGES.memberNotFound };
  if (!isAssignableRole(input.role)) return { ok: false, error: WORKSPACE_MESSAGES.inviteRole };
  const { data, error } = await supabase
    .from('members')
    .update({ role: input.role })
    .eq('workspace_id', workspaceId)
    .eq('user_id', input.userId)
    .neq('role', 'owner')
    .select('user_id');
  if (error) return refused(error, 'Changing a role');
  // No row: the person left, is the Owner, or the caller may not manage the team (row-level security).
  if (data.length === 0) return { ok: false, error: WORKSPACE_MESSAGES.memberNotFound };
  return { ok: true };
}

/** "Remove": anyone but the Owner and the person asking; the database logs it. */
export async function removeMember(
  supabase: AppSupabase,
  workspaceId: string,
  input: { userId: unknown; selfId: string },
): Promise<Done | Failure> {
  if (!isUuid(input.userId)) return { ok: false, error: WORKSPACE_MESSAGES.memberNotFound };
  if (input.userId === input.selfId) return { ok: false, error: WORKSPACE_MESSAGES.removeSelf };
  const { data, error } = await supabase
    .from('members')
    .delete()
    .eq('workspace_id', workspaceId)
    .eq('user_id', input.userId)
    .neq('role', 'owner')
    .select('user_id');
  if (error) return refused(error, 'Removing someone');
  if (data.length === 0) return { ok: false, error: WORKSPACE_MESSAGES.memberNotFound };
  return { ok: true };
}

/** Accepting an invite as the signed-in person; returns the workspace joined. */
export async function acceptInvite(
  supabase: AppSupabase,
  token: unknown,
): Promise<Done<{ workspaceId: string }> | Failure> {
  if (!isInviteToken(token)) return { ok: false, error: WORKSPACE_MESSAGES.inviteInvalid };
  const { data, error } = await supabase.rpc('accept_invite', { p_token: token });
  if (error || !data) return refused(error ?? {}, 'Accepting an invite');
  return { ok: true, workspaceId: data };
}

// Prompts (F2-02, F2-20) ---------------------------------------------------------------------------

export function parsePromptText(value: unknown): string | null {
  const prompt = text(value).trim().replace(/\s+/g, ' ');
  return prompt.length >= 1 && prompt.length <= 500 && !/\p{Cc}/u.test(prompt) ? prompt : null;
}

/**
 * Editing a prompt's text saves a new version; the old one stays readable (F2-20, S03-06). Whether
 * the new text is branded is worked out here from the client's names (F2-03), never taken from the
 * form.
 */
export async function editPromptText(
  supabase: AppSupabase,
  input: { promptId: unknown; text: unknown },
): Promise<Done<{ version: number; branded: boolean; changed: boolean }> | Failure> {
  if (!isUuid(input.promptId)) return { ok: false, error: WORKSPACE_MESSAGES.promptNotFound };
  const prompt = parsePromptText(input.text);
  if (!prompt) return { ok: false, error: WORKSPACE_MESSAGES.promptText };
  const { data: row, error } = await supabase
    .from('prompts')
    .select('project_id')
    .eq('id', input.promptId)
    .maybeSingle();
  if (error) return refused(error, 'Reading a prompt');
  if (!row) return { ok: false, error: WORKSPACE_MESSAGES.promptNotFound };
  const branded = isBrandedPrompt(prompt, await fetchClientAliases(supabase, row.project_id));
  const result = await supabase.rpc('edit_prompt_text', {
    p_prompt_id: input.promptId,
    p_text: prompt,
    p_is_branded: branded,
  });
  if (result.error || !result.data) return refused(result.error ?? {}, 'Editing a prompt');
  // The same text again makes no new version: the database hands back the current one.
  return {
    ok: true,
    version: result.data.version,
    branded: result.data.is_branded,
    changed: result.data.id !== input.promptId,
  };
}
