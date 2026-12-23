import { ENGINES, FIX_STATUSES, FIX_STATUS_LABELS, FIX_TYPES, measuredUntil } from '@cq/core';
import { text } from '../auth/input';
import { formatDay } from '../format';
import type { FixTargetArg } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import { refused, type Done, type Failure } from '../workspaces/flows';
import { isUuid } from '../workspaces/ids';
import { WORKSPACE_MESSAGES } from '../workspaces/messages';
import { ownerOfValue, type FixOwner } from './fix-choices';
import { fetchPeople } from './reads';

/*
 * What a person can do on the fix list (step 12 sections 4.5 to 4.7; F5-09 to F5-11): add a fix, change
 * it, give it to somebody, say where it stands, and ask for its brief again. The database keeps the
 * rules of "Done" and "Won" and checks each change with the person's own session (SP-05).
 */

const fail = (error: string): Failure => ({ ok: false, error });

/**
 * A page's address as somebody types it, with https:// where they left it out; null for none, and
 * undefined for what is no web address.
 */
export function pageAddress(typed: string): string | null | undefined {
  const address = typed.trim();
  if (address === '') return null;
  const full = address.includes('://') ? address : `https://${address}`;
  if (!URL.canParse(full)) return undefined;
  const { protocol, hostname, href } = new URL(full);
  return /^https?:$/.test(protocol) && hostname.includes('.') && href.length <= 2000 ? href : undefined;
}

/** A day of the calendar as `YYYY-MM-DD`: the 30th of February is none. */
function isDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value);
}

/** What the "Add a fix" and "Edit fix" dialogs send, as the form holds it. */
export interface FixForm {
  readonly title: unknown;
  readonly page: unknown;
  readonly dueOn: unknown;
  readonly notes: unknown;
  readonly ownerRole: unknown;
  readonly ownerId: unknown;
  /** The questions ticked, and the engines they should move on. */
  readonly promptIds: readonly unknown[];
  readonly engines: readonly unknown[];
}

interface FixFields {
  readonly title: string;
  readonly page: string | null;
  readonly dueOn: string | null;
  readonly notes: string;
  readonly owner: FixOwner;
  readonly targets: FixTargetArg[];
}

/** The form's fields, or the first thing wrong with them, in the order the dialog shows them. */
function fieldsOf(form: FixForm): FixFields | Failure {
  const role = text(form.ownerRole).trim().replace(/\s+/g, ' ');
  const person = text(form.ownerId);
  if (role.length > 60 || (person !== '' && !isUuid(person))) return fail(WORKSPACE_MESSAGES.fixOwner);
  const title = text(form.title).trim().replace(/\s+/g, ' ');
  if (title === '' || title.length > 200) return fail(WORKSPACE_MESSAGES.fixTitle);
  const page = pageAddress(text(form.page));
  if (page === undefined) return fail(WORKSPACE_MESSAGES.fixPage);
  const dueOn = text(form.dueOn);
  if (dueOn !== '' && !isDay(dueOn)) return fail(WORKSPACE_MESSAGES.fixDue);
  const engines = ENGINES.filter((engine) => form.engines.includes(engine));
  if (!form.promptIds.every(isUuid)) return fail(WORKSPACE_MESSAGES.fixTargets);
  if (form.promptIds.length > 0 && engines.length === 0) return fail(WORKSPACE_MESSAGES.fixEngines);
  const notes = text(form.notes).trim();
  if (notes.length > 4000) return fail(WORKSPACE_MESSAGES.fixNotes);
  return {
    title,
    page,
    dueOn: dueOn === '' ? null : dueOn,
    notes,
    owner: { role: role === '' ? null : role, person: person === '' ? null : person },
    targets: form.promptIds.map((prompt_id) => ({
      prompt_id,
      // Every engine is kept as "all of them", which stays true when an engine is added.
      engines: engines.length === ENGINES.length ? null : engines,
    })),
  };
}

const isFailure = (value: FixFields | Failure): value is Failure => 'ok' in value;

/** "Add a fix" (F5-09); its brief is asked for with it (F5-10). */
export async function addFix(
  supabase: AppSupabase,
  { projectId, type, ...form }: FixForm & { readonly projectId: unknown; readonly type: unknown },
): Promise<Done<{ id: string }> | Failure> {
  if (!isUuid(projectId)) return fail(WORKSPACE_MESSAGES.projectNotFound);
  const known = FIX_TYPES.find((each) => each === type);
  if (!known) return fail(WORKSPACE_MESSAGES.fixType);
  const fields = fieldsOf(form);
  if (isFailure(fields)) return fields;
  const { data, error } = await supabase.rpc('create_fix', {
    p_project_id: projectId,
    p_type: known,
    p_title: fields.title,
    p_targets: fields.targets,
    p_page_url: fields.page,
    p_owner_role: fields.owner.role,
    p_owner_id: fields.owner.person,
    p_due_on: fields.dueOn,
    p_notes: fields.notes,
  });
  return error ? refused(error, 'Adding a fix') : { ok: true, id: data };
}

/**
 * "Edit fix". Its questions are sent only when somebody changed them: they are settled once the fix is
 * done. Its owner is changed only when this form changed it, so a choice made in the list meanwhile stays.
 */
export async function editFix(
  supabase: AppSupabase,
  workspaceId: string,
  {
    fixId,
    ownerBefore,
    targetsChanged,
    ...form
  }: FixForm & {
    readonly fixId: unknown;
    /** The owner the form was opened with. */
    readonly ownerBefore: { readonly role: unknown; readonly id: unknown };
    readonly targetsChanged: boolean;
  },
): Promise<Done | Failure> {
  if (!isUuid(fixId)) return fail(WORKSPACE_MESSAGES.fixGone);
  const fields = fieldsOf(targetsChanged ? form : { ...form, promptIds: [] });
  if (isFailure(fields)) return fields;
  const { error } = await supabase.rpc('update_fix', {
    p_fix_id: fixId,
    p_title: fields.title,
    p_page_url: fields.page,
    p_due_on: fields.dueOn,
    p_notes: fields.notes,
    p_targets: targetsChanged ? fields.targets : null,
  });
  if (error) return refused(error, 'Changing a fix');
  const { role, person } = fields.owner;
  if ((role ?? '') === text(ownerBefore.role) && (person ?? '') === text(ownerBefore.id)) return { ok: true };
  return giveFix(supabase, workspaceId, fixId, fields.owner);
}

async function giveFix(
  supabase: AppSupabase,
  workspaceId: string,
  fixId: string,
  owner: FixOwner,
): Promise<Done | Failure> {
  const { data, error } = await supabase
    .from('fixes')
    .update({ owner_role: owner.role, owner_id: owner.person })
    .eq('workspace_id', workspaceId)
    .eq('id', fixId)
    .select('id');
  // The person left the workspace since the list was opened, or the role is not one.
  if (error?.code === '23503' || error?.code === '23514') return fail(WORKSPACE_MESSAGES.fixOwner);
  if (error) return refused(error, 'Setting a fix’s owner');
  return data.length > 0 ? { ok: true } : fail(WORKSPACE_MESSAGES.fixGone);
}

/** The owner menu in the list: a role, a person, or nobody (F5-09). */
export async function setFixOwner(
  supabase: AppSupabase,
  workspaceId: string,
  { fixId, owner: choice }: { readonly fixId: unknown; readonly owner: unknown },
): Promise<Done<{ notice: string }> | Failure> {
  if (!isUuid(fixId)) return fail(WORKSPACE_MESSAGES.fixGone);
  const owner = ownerOfValue(choice);
  if (!owner) return fail(WORKSPACE_MESSAGES.fixOwner);
  const given = await giveFix(supabase, workspaceId, fixId, owner);
  if (!given.ok) return given;
  if (owner.person === null)
    return { ok: true, notice: owner.role === null ? 'Owner removed.' : `Owner set: ${owner.role}.` };
  const person = (await fetchPeople(supabase, workspaceId)).find(({ user_id }) => user_id === owner.person);
  return { ok: true, notice: person ? `Owner set: ${person.name}.` : 'Owner set.' };
}

/**
 * Where a fix stands (F5-09). "Won" takes evidence of a rise beyond normal swing, or a note that says
 * why without it (F5-11); the database refuses it otherwise.
 */
export async function setFixStatus(
  supabase: AppSupabase,
  {
    fixId,
    status: asked,
    note,
  }: { readonly fixId: unknown; readonly status: unknown; readonly note: unknown },
  now: Date,
): Promise<Done<{ notice: string }> | Failure> {
  if (!isUuid(fixId)) return fail(WORKSPACE_MESSAGES.fixGone);
  const status = FIX_STATUSES.find((known) => known === asked);
  if (!status) return fail(WORKSPACE_MESSAGES.fixStatus);
  const why = text(note).trim();
  const { error } = await supabase.rpc('set_fix_status', {
    p_fix_id: fixId,
    p_status: status,
    p_note: why === '' ? null : why,
  });
  if (error) return refused(error, 'Changing where a fix stands');
  if (status === 'won')
    return {
      ok: true,
      notice:
        why === ''
          ? 'Confirmed as Won. It will show in the next report’s before and after.'
          : 'Marked as Won with your note.',
    };
  if (status !== 'done') return { ok: true, notice: `Status: ${FIX_STATUS_LABELS[status]}.` };
  return { ok: true, notice: await doneNotice(supabase, fixId, now) };
}

/** Until when a fix that was just marked done is watched, or that it has no question to watch. */
async function doneNotice(supabase: AppSupabase, fixId: string, now: Date): Promise<string> {
  const [fix, targets] = await Promise.all([
    supabase.from('fixes').select('done_at').eq('id', fixId).maybeSingle(),
    supabase.from('fix_targets').select('prompt_id').eq('fix_id', fixId).limit(1),
  ]);
  if (targets.data?.length === 0) return 'Marked done. It has no target questions, so nothing is measured.';
  const done = fix.data?.done_at ?? null;
  if (done === null) return 'Marked done.';
  return `Marked done. Measuring its target questions until ${formatDay(measuredUntil(new Date(done)), now)}.`;
}

/** "Not yet" on a suggested "Won": it comes back when another week of answers is in (F5-11). */
export async function putOffSuggestion(supabase: AppSupabase, fixId: unknown): Promise<Done | Failure> {
  if (!isUuid(fixId)) return fail(WORKSPACE_MESSAGES.fixGone);
  const { error } = await supabase.rpc('dismiss_fix_suggestion', { p_fix_id: fixId });
  return error ? refused(error, 'Putting a suggestion off') : { ok: true };
}

/** Has a fix's brief written, or written again from the latest answers (F5-10). */
export async function askForBrief(supabase: AppSupabase, fixId: unknown): Promise<Done | Failure> {
  if (!isUuid(fixId)) return fail(WORKSPACE_MESSAGES.fixGone);
  const { error } = await supabase.rpc('request_fix_brief', { p_fix_id: fixId });
  return error ? refused(error, 'Asking for a brief') : { ok: true };
}
