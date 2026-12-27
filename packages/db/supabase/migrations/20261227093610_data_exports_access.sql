-- Step 15, the copy of its data that a workspace's Owner can ask for (section 4.7; F8-13, SP-33; SP-05).
--
-- The web app cannot build one while somebody waits, so it files the wish here, and the worker makes the
-- file (packages/db/src/pipeline/data-exports.ts). The Owner alone sees it, as with everything about billing
-- (FD-15), also after the plan has ended and while a deletion is scheduled: that is when it is needed most.

revoke all on table public.data_exports from anon, authenticated;
grant select (workspace_id, id, requested_at, state, finished_at, bytes)
  on table public.data_exports to authenticated;
alter table public.data_exports enable row level security;

create policy data_exports_owner_select on public.data_exports
  for select to authenticated
  using (private.is_owner(workspace_id));

-- Its file -------------------------------------------------------------------------------------------
-- It goes with the row, whatever deletes that. Also when it was not finished: a worker that stopped halfway
-- may have stored it. The key is `dataExportObjectKey` in packages/adapters.

create function private.queue_export_file()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into private.files_to_delete (key)
  values (format('exports/%s/%s.zip', old.workspace_id, old.id))
  on conflict (key) do nothing;
  return null;
end;
$$;

create trigger data_exports_queue_files
  after delete on public.data_exports
  for each row execute function private.queue_export_file();

revoke all on function private.queue_export_file() from public, anon, authenticated;

-- Asking for one -------------------------------------------------------------------------------------

-- One that is being made is the one asked for. A new one takes the place of the last, but not of one that
-- was made a moment ago.
create function public.request_data_export(p_workspace_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_last public.data_exports;
begin
  if not private.is_owner(p_workspace_id) then
    raise exception 'Only the workspace Owner can export its data' using errcode = '42501', hint = 'not_owner';
  end if;
  -- Whoever asks twice at once waits here.
  perform 1 from public.workspaces w where w.id = p_workspace_id for update;
  select * into v_last from public.data_exports e where e.workspace_id = p_workspace_id;
  if v_last.state = 'requested' then
    return;
  end if;
  if v_last.state = 'ready' and v_last.finished_at > now() - interval '10 minutes' then
    raise exception 'A copy was made a few minutes ago' using hint = 'export_rate';
  end if;

  delete from public.data_exports e where e.workspace_id = p_workspace_id;
  insert into public.data_exports (workspace_id, requested_by) values (p_workspace_id, (select auth.uid()));
  perform private.audit(p_workspace_id, 'workspace.export_requested', 'workspace', p_workspace_id::text);
end;
$$;

revoke all on function public.request_data_export(uuid) from public, anon;
grant execute on function public.request_data_export(uuid) to authenticated;
