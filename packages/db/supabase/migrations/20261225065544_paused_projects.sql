-- Step 15: what a smaller plan pauses (F8-13, F6-12; step 15 section 4.7, step 13 section 4.8).
--
-- A move to a smaller plan pauses the prompts it has no room for, lowest priority first (step 08). A project
-- that is left without a prompt that runs is paused with them, so nobody gets a report about nothing; its
-- history stays. It goes on by itself once one of its prompts runs again.

-- As in step 08, and the projects.
create or replace function private.fit_prompts_to_plan(p_workspace_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan record;
  v_weekly uuid[] := '{}';
  v_paused uuid[] := '{}';
  v_projects uuid[] := '{}';
begin
  select * into v_plan from private.plan_limits(p_workspace_id);
  if not found then
    return;
  end if;

  if v_plan.daily_prompts is not null then
    with ranked as (
      select q.id,
             row_number() over (order by q.priority_rank asc nulls last, q.created_at, q.id) as place
      from public.prompts q
      join public.projects p on p.id = q.project_id
      where q.workspace_id = p_workspace_id and q.status = 'active' and q.superseded_at is null
        and q.schedule = 'daily' and p.status <> 'archived'
    ), moved as (
      update public.prompts q
      set schedule = 'weekly'
      from ranked r
      where q.id = r.id and r.place > v_plan.daily_prompts
      returning q.id
    )
    select coalesce(array_agg(m.id order by m.id), '{}') into v_weekly from moved m;
  end if;

  if v_plan.prompts is not null then
    with ranked as (
      select q.id,
             row_number() over (
               order by q.priority_rank asc nulls last, (q.schedule = 'daily') desc, q.created_at, q.id
             ) as place
      from public.prompts q
      join public.projects p on p.id = q.project_id
      where q.workspace_id = p_workspace_id and q.status = 'active' and q.superseded_at is null
        and p.status <> 'archived'
    ), paused as (
      update public.prompts q
      set status = 'paused'
      from ranked r
      where q.id = r.id and r.place > v_plan.prompts
      returning q.id
    )
    select coalesce(array_agg(m.id order by m.id), '{}') into v_paused from paused m;

    with stopped as (
      update public.projects p
      set status = 'paused'
      where p.workspace_id = p_workspace_id and p.status = 'active'
        and exists (select 1 from public.prompts q where q.id = any (v_paused) and q.project_id = p.id)
        and not exists (
          select 1 from public.prompts q
          where q.project_id = p.id and q.status = 'active' and q.superseded_at is null
        )
      returning p.id
    )
    select coalesce(array_agg(s.id order by s.id), '{}') into v_projects from stopped s;
  end if;

  if cardinality(v_weekly) > 0 or cardinality(v_paused) > 0 then
    perform private.audit(p_workspace_id, 'plan.prompts_fitted', 'workspace', p_workspace_id::text,
      jsonb_build_object(
        'plan', v_plan.plan_id,
        'prompts_limit', v_plan.prompts,
        'daily_prompts_limit', v_plan.daily_prompts,
        'paused', to_jsonb(v_paused),
        'projects_paused', to_jsonb(v_projects),
        'made_weekly', to_jsonb(v_weekly)
      ));
  end if;
end;
$$;

create function private.wake_project()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.projects p set status = 'active' where p.id = new.project_id and p.status = 'paused';
  return null;
end;
$$;

revoke all on function private.wake_project() from public, anon, authenticated;

create trigger prompts_wake_project
  after insert or update of status on public.prompts
  for each row when (new.status = 'active')
  execute function private.wake_project();
