-- Step 08: the planned tracking volume on the founders' /admin (section 7's cost check; F2-18).
--
-- Every active project in an active workspace, with the prompts the scheduler checks (current,
-- active versions), weekly and daily, and whether the workspace's plan lets it track at all. The
-- console turns these into answers and planned cost a month with the metric layer's volume formula
-- (`monthlyCost` in packages/core), and shows each project's weekly hour from its id. Actual costs
-- per project come with step 15's cost view (F8-07). Founders only, like admin_workspaces (SP-31).

create function public.admin_tracking_volume()
returns table (
  workspace_id uuid,
  workspace_name text,
  workspace_type public.workspace_type,
  plan_name text,
  tracking boolean,
  project_id uuid,
  project_name text,
  weekly_prompts integer,
  daily_prompts integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_platform_admin() then
    raise exception 'Only the founders can see every workspace' using errcode = '42501', hint = 'not_founder';
  end if;

  return query
    select
      w.id, w.name, w.type, l.plan_name, private.plan_allows_tracking(w.id),
      p.id, p.brand_name,
      (count(*) filter (where q.schedule = 'weekly'))::integer,
      (count(*) filter (where q.schedule = 'daily'))::integer
    from public.projects p
    join public.workspaces w on w.id = p.workspace_id
    cross join lateral private.plan_limits(w.id) l
    left join public.prompts q
      on q.project_id = p.id and q.superseded_at is null and q.status = 'active'
    where w.status = 'active' and p.status = 'active'
    group by w.id, w.name, w.type, l.plan_name, p.id, p.brand_name
    order by w.name, p.brand_name, p.id
    limit 1000;
end;
$$;

revoke all on function public.admin_tracking_volume() from public, anon, authenticated;
grant execute on function public.admin_tracking_volume() to authenticated, service_role;
