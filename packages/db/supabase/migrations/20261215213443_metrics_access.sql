-- Step 06: who may read and write the metric tables, and the triggers that file metric requests
-- (SP-05, SP-34; step 06 section 4.6).
--
-- Metric values belong to a workspace: its members read them through the Data API, as every
-- screen, report and alert does, so all of them read the same stored numbers. Only the metrics
-- job writes them (service role), replacing a project's week as a whole. Members may see whether
-- a week is being computed, but not the workers' error text.
--
-- Noise parameters are platform-wide statistics from every workspace's answers, with no workspace
-- data in them: the workers write them, and the founders in `platform_admins` may read them.

-- Metric requests ---------------------------------------------------------------------------------
-- A check closing, or the extraction of an answer of a closed check being written or changed,
-- files one open request for the project's week (a burst of changes joins it); the metrics job
-- takes it once it has been quiet for a moment. Weeks are Monday to Sunday in UTC.

create function private.request_metrics()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'checks' then
    insert into public.metric_requests as r (workspace_id, project_id, week, reasons)
    values (new.workspace_id, new.project_id, date_trunc('week', new.scheduled_for at time zone 'UTC')::date,
            array['checks'])
    on conflict (project_id, week) where started_at is null
    do update set
      reasons = case when 'checks' = any(r.reasons) then r.reasons else r.reasons || excluded.reasons end,
      requested_at = now();
  else
    insert into public.metric_requests as r (workspace_id, project_id, week, reasons)
    select distinct c.workspace_id, c.project_id, date_trunc('week', c.scheduled_for at time zone 'UTC')::date,
           array['extractions']
    from public.answer_links l
    join public.checks c on c.id = l.check_id
    where l.answer_id = new.answer_id and l.project_id = new.project_id and c.status <> 'open'
    on conflict (project_id, week) where started_at is null
    do update set
      reasons = case when 'extractions' = any(r.reasons) then r.reasons else r.reasons || excluded.reasons end,
      requested_at = now();
  end if;
  return null;
end;
$$;

revoke all on function private.request_metrics() from public, anon, authenticated;

create trigger checks_request_metrics
  after update of status on public.checks
  for each row when (old.status = 'open' and new.status <> 'open')
  execute function private.request_metrics();

create trigger extractions_request_metrics
  after insert or update of status, brands, citations on public.extractions
  for each row execute function private.request_metrics();

-- Table privileges --------------------------------------------------------------------------------

revoke all on table public.metric_values, public.metric_requests, public.noise_params from anon, authenticated;

grant select on table public.metric_values to authenticated;

-- Whether a week is being computed, for the screens; not the workers' error text.
grant select (id, workspace_id, project_id, week, reasons, requested_at, started_at, finished_at)
  on table public.metric_requests to authenticated;

grant select on table public.noise_params to authenticated;

-- Row-level security ------------------------------------------------------------------------------

alter table public.metric_values enable row level security;
alter table public.metric_requests enable row level security;
alter table public.noise_params enable row level security;

create policy "members read their metric values" on public.metric_values
  for select to authenticated using (private.is_member(workspace_id));

create policy "members read their metric requests" on public.metric_requests
  for select to authenticated using (private.is_member(workspace_id));

create policy "founders read noise parameters" on public.noise_params
  for select to authenticated using (private.is_platform_admin());
