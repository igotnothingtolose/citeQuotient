-- Step 15: what every page says of a plan that was cancelled, or whose renewal was not paid (F8-13, F8-14).
--
-- As in 20261225054005_billing_access.sql, and two columns more. Every member sees them, because tracking
-- stops for all of them; what the plan costs and how it is paid stay the Owner's.

drop function public.plan_usage(uuid);
create function public.plan_usage(p_workspace_id uuid)
returns table (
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
  answers_used integer,
  period_start timestamptz,
  period_end timestamptz,
  status public.subscription_status,
  past_due_since timestamptz,
  paused_at timestamptz,
  closes_at timestamptz,
  -- When a plan that was cancelled stops; null while it goes on.
  cancels_at timestamptz,
  -- Whether the renewal that was not paid is still being charged to a saved payment method.
  charged_again boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_member(p_workspace_id) then
    raise exception 'Workspace not found' using errcode = '42501', hint = 'not_member';
  end if;

  return query
    select
      l.plan_id, l.plan_name, l.kind, l.tracking, l.white_label, l.started_at, l.ends_at, l.ended,
      l.projects, l.prompts, l.daily_prompts, l.audits,
      c.projects, c.prompts, c.daily_prompts,
      coalesce(private.audits_used(p_workspace_id, per.period_start, per.period_end), 0),
      coalesce(private.answers_collected(p_workspace_id, per.period_start, per.period_end), 0),
      per.period_start, per.period_end,
      s.status, s.past_due_since, s.paused_at, s.closes_at,
      case when s.cancel_at_period_end and s.status = 'active' then private.subscription_ends(s) end,
      coalesce(s.status = 'past_due' and s.provider_subscription_id is not null, false)
    from private.plan_limits(p_workspace_id) l
    cross join private.plan_counts(p_workspace_id) c
    left join private.plan_period(p_workspace_id) per on true
    left join public.subscriptions s on s.workspace_id = p_workspace_id;
end;
$$;

revoke all on function public.plan_usage(uuid) from public, anon, authenticated;
grant execute on function public.plan_usage(uuid) to authenticated, service_role;
