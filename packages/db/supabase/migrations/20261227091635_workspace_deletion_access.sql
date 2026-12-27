-- Step 15, the end of a workspace (section 4.8; F8-14, SP-33). The worker deletes one whose day has come, in
-- one transaction (packages/db/src/pipeline/closing.ts). What that cannot take along is put down here: the
-- files in our storage, and the answers that other workspaces may share.

-- Its screenshots ------------------------------------------------------------------------------------
-- Whatever deletes a screenshot, its image goes too, as the PDFs of audits and reports do (step 10).

create function private.queue_screenshot_file()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into private.files_to_delete (key) values (old.image_key) on conflict (key) do nothing;
  return null;
end;
$$;

create trigger screenshots_queue_files
  after delete on public.screenshots
  for each row when (old.image_key is not null)
  execute function private.queue_screenshot_file();

revoke all on function private.queue_screenshot_file() from public, anon, authenticated;

-- Its answers ----------------------------------------------------------------------------------------
-- An answer that two workspaces asked for in the same hour is one row for both (SP-16). So each task that a
-- deleted workspace had is looked at by itself, a few hundred at a time, and goes when nobody else has it.

create table private.tasks_to_delete (
  task_id uuid primary key
);

alter table private.tasks_to_delete enable row level security;
revoke all on table private.tasks_to_delete from public, anon, authenticated;
grant select, insert, delete on table private.tasks_to_delete to service_role;

-- Cancelling a deletion ------------------------------------------------------------------------------
-- As in step 03, and new: a plan that has stopped gets its 30 days again. Else the workspace that its Owner
-- just kept would be deleted for its plan, maybe on the very same day.

create or replace function public.cancel_workspace_deletion(p_workspace_id uuid)
returns public.workspaces
language plpgsql
security definer
set search_path = ''
as $$
declare
  workspace public.workspaces;
begin
  if not private.is_owner(p_workspace_id) then
    raise exception 'Only the workspace Owner can cancel its deletion' using errcode = '42501', hint = 'not_owner';
  end if;

  update public.workspaces w
  set status = 'active', deletion_requested_at = null, deletion_scheduled_for = null
  where w.id = p_workspace_id and w.status = 'deletion_scheduled'
  returning * into workspace;

  if not found then
    raise exception 'No deletion is scheduled' using hint = 'deletion_not_scheduled';
  end if;

  update public.subscriptions s
  set closes_at = greatest(s.closes_at, private.start_of_billing_day(private.billing_day(now()) + 30)),
      updated_at = now()
  where s.workspace_id = p_workspace_id and s.closes_at is not null;

  perform private.audit(workspace.id, 'workspace.deletion_cancelled', 'workspace', workspace.id::text);

  return workspace;
end;
$$;
