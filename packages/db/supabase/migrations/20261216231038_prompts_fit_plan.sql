-- Step 08: on a downgrade, prompts fit the new plan (section 4.3, decision S08-08) ------------------
-- When a workspace moves to another plan (the founders' /admin now, a downgrade at renewal from
-- step 15) and tracks more than the new plan allows, the lowest-priority prompts over the new limit
-- pause and daily prompts over the new daily limit go back to the weekly schedule. Nothing is
-- deleted: their history is kept, and they can be resumed (or made daily again) within the plan.
-- Highest priority first: a priority rank (1 first, none last), daily before weekly, then the
-- oldest. Limits changed by hand on the same plan still stop nothing (S07-02). Each change is
-- written to the workspace's audit log.

create function private.fit_prompts_to_plan(p_workspace_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan record;
  v_weekly uuid[] := '{}';
  v_paused uuid[] := '{}';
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
  end if;

  if cardinality(v_weekly) > 0 or cardinality(v_paused) > 0 then
    perform private.audit(p_workspace_id, 'plan.prompts_fitted', 'workspace', p_workspace_id::text,
      jsonb_build_object(
        'plan', v_plan.plan_id,
        'prompts_limit', v_plan.prompts,
        'daily_prompts_limit', v_plan.daily_prompts,
        'paused', to_jsonb(v_paused),
        'made_weekly', to_jsonb(v_weekly)
      ));
  end if;
end;
$$;

create function private.fit_prompts_after_plan_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.fit_prompts_to_plan(new.id);
  return null;
end;
$$;

revoke all on function private.fit_prompts_to_plan(uuid), private.fit_prompts_after_plan_change()
from public, anon, authenticated;

create trigger workspaces_fit_prompts_to_plan
  after update of plan_id on public.workspaces
  for each row when (old.plan_id is distinct from new.plan_id)
  execute function private.fit_prompts_after_plan_change();
