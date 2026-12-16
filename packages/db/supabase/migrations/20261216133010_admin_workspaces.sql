-- Step 07: the founders' workspace tools on /admin (section 4.6; G2, FD-10, decision S07-08).
--
-- The founders see every workspace with its Owner, plan and usage against the plan's limits; set
-- up a pilot workspace for an agency whose Owner has signed up; move a workspace to another plan
-- by hand, with its own limits for a deal; and extend a trial or a pilot. Each function checks
-- that the caller is in platform_admins (SP-31) and writes the change to the workspace's audit log,
-- where its Owner reads it as our team's (SP-32). Limits still bind only what is added later:
-- moving a workspace to a smaller plan stops nothing that already runs (F8-08).

-- Every workspace, newest first, with what its plan allows and what counts against it, as
-- plan_usage gives a workspace's members.
create function public.admin_workspaces()
returns table (
  id uuid,
  name text,
  type public.workspace_type,
  status public.workspace_status,
  billing_country text,
  created_at timestamptz,
  owner_email text,
  custom_limits jsonb,
  plan_id text,
  plan_name text,
  kind public.plan_kind,
  tracking boolean,
  white_label boolean,
  started_at timestamptz,
  ends_at timestamptz,
  ended boolean,
  projects_limit integer,
  prompts_limit integer,
  daily_prompts_limit integer,
  audits_limit integer,
  projects_used integer,
  prompts_used integer,
  daily_prompts_used integer,
  audits_used integer,
  period_start timestamptz,
  period_end timestamptz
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
      w.id, w.name, w.type, w.status, w.billing_country, w.created_at,
      (select u.email::text
       from public.members m
       join auth.users u on u.id = m.user_id
       where m.workspace_id = w.id and m.role = 'owner'
       limit 1),
      w.custom_limits,
      l.plan_id, l.plan_name, l.kind, l.tracking, l.white_label, l.started_at, l.ends_at, l.ended,
      l.projects, l.prompts, l.daily_prompts, l.audits,
      c.projects, c.prompts, c.daily_prompts,
      coalesce(private.audits_used(w.id, per.period_start, per.period_end), 0),
      per.period_start, per.period_end
    from public.workspaces w
    cross join lateral private.plan_limits(w.id) l
    cross join lateral private.plan_counts(w.id) c
    left join lateral private.plan_period(w.id) per on true
    order by w.created_at desc, w.id
    limit 500;
end;
$$;

-- A pilot workspace for an agency (section 4.6, Gate 2): an agency workspace on the pilot plan,
-- with 3 client projects and white-label reports, for 30 days. Its Owner is the person with this
-- address, who signs up and confirms it first, so a workspace is never handed to an address nobody
-- has shown they hold. They see it the next time they sign in.
create function public.admin_create_pilot_workspace(
  p_owner_email text,
  p_name text,
  p_billing_country text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  v_country text := upper(btrim(coalesce(p_billing_country, '')));
  v_plan public.plans;
  v_workspace public.workspaces;
begin
  if not private.is_platform_admin() then
    raise exception 'Only the founders can set up pilots' using errcode = '42501', hint = 'not_founder';
  end if;
  if char_length(v_name) not between 1 and 120 then
    raise exception 'The workspace needs a name' using errcode = '22023', hint = 'invalid_name';
  end if;
  if v_country !~ '^[A-Z]{2}$' then
    raise exception 'The billing country is a two-letter code' using errcode = '22023', hint = 'invalid_country';
  end if;

  select u.id into v_owner
  from auth.users u
  where lower(u.email) = lower(btrim(coalesce(p_owner_email, '')))
    and u.email_confirmed_at is not null
    and u.deleted_at is null
  order by u.created_at
  limit 1;
  if v_owner is null then
    raise exception 'No confirmed account uses that address' using errcode = '22023', hint = 'owner_unknown';
  end if;

  select * into v_plan from public.plans p where p.id = 'pilot';
  if not found then
    raise exception 'The pilot plan is missing' using errcode = '22023', hint = 'plan_unavailable';
  end if;

  insert into public.workspaces (type, name, billing_country, plan_id, plan_started_at, plan_ends_at)
  values (
    'agency', v_name, v_country, v_plan.id, now(),
    case when v_plan.days is null then null else now() + make_interval(days => v_plan.days) end
  )
  returning * into v_workspace;

  perform private.audit(v_workspace.id, 'pilot.created', 'workspace', v_workspace.id::text,
    jsonb_build_object('name', v_workspace.name, 'plan', v_plan.id, 'plan_name', v_plan.name,
      'ends_at', v_workspace.plan_ends_at));
  -- The members trigger logs "added … as Owner" with the founder as its author.
  insert into public.members (workspace_id, user_id, role) values (v_workspace.id, v_owner, 'owner');

  return v_workspace.id;
end;
$$;

-- Moves a workspace to another plan by hand (section 4.6): a pilot that becomes a customer, an
-- Agency Scale deal with its own limits, or a correction. The plan starts again today; a trial or
-- a pilot runs for its usual days unless `p_days` says otherwise. `p_limits` replaces the
-- workspace's own limits (projects, prompts, daily_prompts, audits: a whole number, or null for
-- not limited); null or {} leaves it on the plan's.
create function public.admin_set_plan(
  p_workspace_id uuid,
  p_plan_id text,
  p_days integer default null,
  p_limits jsonb default null
)
returns public.workspaces
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace public.workspaces;
  v_from text;
  v_plan public.plans;
  v_days integer;
  v_key text;
  v_value jsonb;
  v_number numeric;
begin
  if not private.is_platform_admin() then
    raise exception 'Only the founders can change plans by hand' using errcode = '42501', hint = 'not_founder';
  end if;

  select * into v_workspace from public.workspaces w where w.id = p_workspace_id for update;
  if not found then
    raise exception 'Workspace not found' using errcode = 'P0002', hint = 'workspace_not_found';
  end if;
  v_from := v_workspace.plan_id;

  select * into v_plan from public.plans p where p.id = p_plan_id;
  if not found or (v_plan.audience <> 'any' and v_plan.audience::text <> v_workspace.type::text) then
    raise exception 'That plan is not for this workspace' using errcode = '22023', hint = 'plan_unavailable';
  end if;

  v_days := coalesce(p_days, v_plan.days);
  if p_days is not null and (v_plan.days is null or p_days not between 1 and 365) then
    raise exception 'Only a trial or a pilot runs for a number of days, from 1 to 365' using
      errcode = '22023', hint = 'invalid_days';
  end if;

  if p_limits is not null and jsonb_typeof(p_limits) <> 'object' then
    raise exception 'Limits are an object' using errcode = '22023', hint = 'invalid_limits';
  end if;
  for v_key, v_value in select e.key, e.value from jsonb_each(coalesce(p_limits, '{}'::jsonb)) e loop
    if v_key not in ('projects', 'prompts', 'daily_prompts', 'audits') then
      raise exception 'Unknown limit %', v_key using errcode = '22023', hint = 'invalid_limits';
    end if;
    continue when jsonb_typeof(v_value) = 'null';
    if jsonb_typeof(v_value) <> 'number' then
      raise exception 'Limit % is not a number', v_key using errcode = '22023', hint = 'invalid_limits';
    end if;
    v_number := (v_value #>> '{}')::numeric;
    if v_number < 0 or v_number <> trunc(v_number) or v_number > 100000 then
      raise exception 'Limit % is not a whole number from 0 to 100000', v_key using
        errcode = '22023', hint = 'invalid_limits';
    end if;
  end loop;

  update public.workspaces w
  set plan_id = v_plan.id,
      plan_started_at = now(),
      plan_ends_at = case when v_days is null then null else now() + make_interval(days => v_days) end,
      custom_limits = nullif(p_limits, '{}'::jsonb)
  where w.id = p_workspace_id
  returning * into v_workspace;

  perform private.audit(p_workspace_id, 'plan.set_by_founders', 'workspace', p_workspace_id::text,
    jsonb_build_object('from', v_from, 'plan', v_plan.id, 'plan_name', v_plan.name,
      'ends_at', v_workspace.plan_ends_at, 'custom_limits', v_workspace.custom_limits));

  return v_workspace;
end;
$$;

-- Extends a trial or a pilot by some days (section 4.6): from its end, or from today once it has
-- ended, so tracking starts again after the pause of section 4.8.
create function public.admin_extend_plan(p_workspace_id uuid, p_days integer)
returns public.workspaces
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace public.workspaces;
  v_was timestamptz;
  v_plan_name text;
begin
  if not private.is_platform_admin() then
    raise exception 'Only the founders can extend plans' using errcode = '42501', hint = 'not_founder';
  end if;
  if p_days is null or p_days not between 1 and 365 then
    raise exception 'Extend by 1 to 365 days' using errcode = '22023', hint = 'invalid_days';
  end if;

  select * into v_workspace from public.workspaces w where w.id = p_workspace_id for update;
  if not found then
    raise exception 'Workspace not found' using errcode = 'P0002', hint = 'workspace_not_found';
  end if;
  if v_workspace.plan_ends_at is null then
    raise exception 'Only a trial or a pilot has an end to extend' using errcode = '22023',
      hint = 'plan_has_no_end';
  end if;
  v_was := v_workspace.plan_ends_at;

  update public.workspaces w
  set plan_ends_at = greatest(w.plan_ends_at, now()) + make_interval(days => p_days)
  where w.id = p_workspace_id
  returning * into v_workspace;

  select p.name into v_plan_name from public.plans p where p.id = v_workspace.plan_id;
  perform private.audit(p_workspace_id, 'plan.extended', 'workspace', p_workspace_id::text,
    jsonb_build_object('plan', v_workspace.plan_id, 'plan_name', v_plan_name, 'from', v_was,
      'ends_at', v_workspace.plan_ends_at, 'days', p_days));

  return v_workspace;
end;
$$;

-- Function privileges -----------------------------------------------------------------------------
-- Signed-in people may call them; each refuses anyone who is not a founder.

revoke all on function
  public.admin_workspaces(),
  public.admin_create_pilot_workspace(text, text, text),
  public.admin_set_plan(uuid, text, integer, jsonb),
  public.admin_extend_plan(uuid, integer)
from public, anon, authenticated;

grant execute on function
  public.admin_workspaces(),
  public.admin_create_pilot_workspace(text, text, text),
  public.admin_set_plan(uuid, text, integer, jsonb),
  public.admin_extend_plan(uuid, integer)
to authenticated, service_role;
