-- Step 15: what counts on a plan that was just paid for (F8-07).
--
-- A period starts at midnight in India on the day it is paid for, and a trial is often bought out of on its
-- first day, right after its one audit. That audit was the trial's: a plan counts its audits from the
-- moment it started. As in step 07 otherwise.

create or replace function private.audits_used(p_workspace_id uuid, p_from timestamptz, p_to timestamptz)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(u.quantity), 0)::integer
  from public.usage_events u
  left join public.subscriptions s on s.workspace_id = u.workspace_id and s.price_minor is not null
  where u.workspace_id = p_workspace_id and u.kind = 'audit' and u.occurred_at >= greatest(p_from, s.started_at)
    and u.occurred_at < p_to;
$$;
