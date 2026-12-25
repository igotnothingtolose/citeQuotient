-- Step 15: the subscription record, billing periods and what a plan that stopped means (F8-07, F8-08,
-- F8-14, F8-18, F8-20; step 15 sections 4.1, 4.2, 4.5 and 4.8).
--
-- `subscriptions` is the one record of what a workspace is on. Two ways lead to it. A plan that nobody
-- pays us for online (the trial, the Free plan, a pilot, a plan the founders gave) is still set on the
-- workspace, as since step 07, and the subscription follows. A plan that is paid for is changed on the
-- subscription by step 15's functions and the worker, and the workspace follows. Each write is mirrored
-- once, by the triggers below, so the two never tell different stories.

-- Prices (section 4.5) ----------------------------------------------------------------------------
-- Rows and not sums, so they are the requirements' to the paisa: a year is ten months, and the founding
-- price is 40% off, rounded as the offer says it (₹5,999 and not ₹5,999.40). A year at the founding price
-- is ten founding months. No pounds until the founders set them (gap G3). A brand has no founding price.

insert into public.plan_prices (plan_id, currency, interval, founding, amount_minor)
values
  ('brand', 'INR', 'year', false, 2999000),
  ('brand', 'USD', 'year', false, 39000),
  ('starter', 'INR', 'year', false, 9999000),
  ('starter', 'INR', 'month', true, 599900),
  ('starter', 'INR', 'year', true, 5999000),
  ('starter', 'USD', 'year', false, 119000),
  ('starter', 'USD', 'month', true, 7140),
  ('starter', 'USD', 'year', true, 71400),
  ('growth', 'INR', 'year', false, 24999000),
  ('growth', 'INR', 'month', true, 1499900),
  ('growth', 'INR', 'year', true, 14999000),
  ('growth', 'USD', 'year', false, 299000),
  ('growth', 'USD', 'month', true, 17940),
  ('growth', 'USD', 'year', true, 179400);

-- The billing calendar ----------------------------------------------------------------------------
-- As `dayOf`, `startOfDay` and `addMonths` in packages/billing: days start at midnight in India, and a
-- subscription that began on the 31st renews on the last day of a shorter month.

create function private.billing_day(p_at timestamptz)
returns date
language sql
immutable
set search_path = ''
as $$
  select (p_at at time zone 'Asia/Kolkata')::date;
$$;

create function private.start_of_billing_day(p_day date)
returns timestamptz
language sql
immutable
set search_path = ''
as $$
  select p_day::timestamp at time zone 'Asia/Kolkata';
$$;

create function private.add_billing_months(p_day date, p_months integer, p_anchor integer)
returns date
language sql
immutable
set search_path = ''
as $$
  select f.first + (least(p_anchor, extract(day from f.first + interval '1 month' - interval '1 day')::integer) - 1)
  from (select (date_trunc('month', p_day::timestamp) + make_interval(months => p_months))::date as first) f;
$$;

-- The currency a billing country pays in: rupees in India, pounds in the UK once there are prices in
-- them, dollars elsewhere. The founders can make an exception on the subscription.
create function private.currency_for(p_country text)
returns public.billing_currency
language sql
stable
security definer
set search_path = ''
as $$
  select (case
    when p_country = 'IN' then 'INR'
    when p_country = 'GB' and exists (select 1 from public.plans p where p.price_gbp_minor > 0) then 'GBP'
    else 'USD'
  end)::public.billing_currency;
$$;

-- The subscription and the workspace's plan -------------------------------------------------------

-- A plan was set on the workspace itself: whoever did it, nobody pays us for it online. An exception from
-- the usual currency stays. A plan that is being paid for cannot be replaced this way, or the provider
-- would go on charging for one the workspace no longer has.
create function private.subscription_follows_workspace()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_start timestamptz := coalesce(new.plan_started_at, new.created_at);
begin
  if exists (
    select 1 from public.subscriptions s
    where s.workspace_id = new.id and s.price_minor is not null and s.status in ('active', 'past_due')
  ) then
    raise exception 'This plan is paid for, so it changes on the billing page' using hint = 'plan_is_paid';
  end if;
  delete from public.subscriptions s where s.workspace_id = new.id and new.plan_id is null;
  if new.plan_id is null then
    return null;
  end if;

  insert into public.subscriptions (
    workspace_id, plan_id, status, currency, started_at, period_start, period_end
  )
  values (
    new.id, new.plan_id,
    (case when new.plan_ends_at is null then 'active' else 'trialing' end)::public.subscription_status,
    private.currency_for(new.billing_country), v_start,
    case when new.plan_ends_at is not null then v_start end, new.plan_ends_at
  )
  on conflict (workspace_id) do update
  set plan_id = excluded.plan_id,
      status = excluded.status,
      started_at = excluded.started_at,
      period_start = excluded.period_start,
      period_end = excluded.period_end,
      interval = null, price_minor = null, founding = false, founding_until = null, anchor_day = null,
      paid_until = null, collection = null, provider = null, provider_customer_id = null,
      provider_subscription_id = null, method_label = null, cancel_at_period_end = false,
      cancel_reason = null, next_plan_id = null, next_interval = null, next_founding = null,
      past_due_since = null, paused_at = null, closes_at = null, updated_at = now();
  return null;
end;
$$;

-- The subscription changed: the workspace's plan and its end are read from it. Limits made for a deal go
-- with the plan they were made for.
create function private.workspace_follows_subscription()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.workspaces w
  set plan_id = new.plan_id,
      plan_started_at = new.started_at,
      plan_ends_at = case when new.status = 'trialing' or new.cancel_at_period_end then new.period_end end,
      custom_limits = case when w.plan_id is distinct from new.plan_id then null else w.custom_limits end
  where w.id = new.workspace_id;
  return null;
end;
$$;

-- Only what somebody writes is mirrored, and not the mirror's own write.
create trigger workspaces_set_subscription
  after insert or update of plan_id, plan_started_at, plan_ends_at on public.workspaces
  for each row when (pg_trigger_depth() = 0)
  execute function private.subscription_follows_workspace();

create trigger subscriptions_set_plan
  after insert or update on public.subscriptions
  for each row when (pg_trigger_depth() = 0)
  execute function private.workspace_follows_subscription();

-- The workspaces that have a plan already.
insert into public.subscriptions (workspace_id, plan_id, status, currency, started_at, period_start, period_end)
select w.id, w.plan_id,
       (case when w.plan_ends_at is null then 'active' else 'trialing' end)::public.subscription_status,
       private.currency_for(w.billing_country), coalesce(w.plan_started_at, w.created_at),
       case when w.plan_ends_at is not null then coalesce(w.plan_started_at, w.created_at) end, w.plan_ends_at
from public.workspaces w
where w.plan_id is not null;

-- What a plan allows, now that it can stop -------------------------------------------------------

-- As in step 07, and `ended` also while a paid plan is paused over a payment or its cancelled period is
-- over: nothing new is added and nothing is tracked, and the data is kept (F8-14).
create or replace function private.plan_limits(p_workspace_id uuid)
returns table (
  plan_id text,
  plan_name text,
  kind public.plan_kind,
  tracking boolean,
  white_label boolean,
  started_at timestamptz,
  ends_at timestamptz,
  ended boolean,
  projects integer,
  prompts integer,
  daily_prompts integer,
  audits integer
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    p.id,
    p.name,
    p.kind,
    p.tracking,
    p.white_label,
    case when w.plan_id is null then null else coalesce(w.plan_started_at, w.created_at) end,
    w.plan_ends_at,
    coalesce(w.plan_ends_at <= now(), false) or coalesce(s.status in ('paused', 'cancelled'), false),
    case when w.custom_limits ? 'projects' then (w.custom_limits ->> 'projects')::integer else p.projects_limit end,
    case when w.custom_limits ? 'prompts' then (w.custom_limits ->> 'prompts')::integer else p.prompts_limit end,
    case when w.custom_limits ? 'daily_prompts' then (w.custom_limits ->> 'daily_prompts')::integer
      else p.daily_prompts_limit end,
    case when w.custom_limits ? 'audits' then (w.custom_limits ->> 'audits')::integer else p.audits_limit end
  from public.workspaces w
  left join public.plans p on p.id = w.plan_id
  left join public.subscriptions s on s.workspace_id = w.id
  where w.id = p_workspace_id;
$$;

-- The period that usage counts in (F8-07): the billing period of a plan that is paid for, month by month
-- within a year paid at once, because its audits are so many a month; the whole trial or pilot; or else
-- month by month from the day the plan started. It moves on by itself when the worker is late to renew.
create or replace function private.plan_period(p_workspace_id uuid, p_at timestamptz default now())
returns table (period_start timestamptz, period_end timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_sub public.subscriptions;
  v_at timestamptz := p_at;
  v_first date;
  v_start timestamptz;
  v_age interval;
  v_months integer;
begin
  select * into v_sub from public.subscriptions s where s.workspace_id = p_workspace_id;
  if not found then
    return;
  end if;
  if v_sub.status = 'trialing' then
    period_start := v_sub.period_start;
    period_end := v_sub.period_end;
    return next;
    return;
  end if;

  if v_sub.price_minor is not null then
    -- A plan that was cancelled has no period after its last.
    if v_sub.cancel_at_period_end then
      v_at := least(v_at, v_sub.period_end - interval '1 microsecond');
    end if;
    v_first := private.billing_day(v_sub.period_start);
    v_months := greatest(0, extract(year from age(private.billing_day(v_at), v_first))::integer * 12
      + extract(month from age(private.billing_day(v_at), v_first))::integer - 1);
    loop
      period_end := private.start_of_billing_day(
        private.add_billing_months(v_first, v_months + 1, v_sub.anchor_day));
      exit when period_end > v_at;
      v_months := v_months + 1;
    end loop;
    period_start := private.start_of_billing_day(
      private.add_billing_months(v_first, v_months, v_sub.anchor_day));
    return next;
    return;
  end if;

  v_start := v_sub.started_at;
  v_age := age(greatest(v_at, v_start), v_start);
  v_months := (extract(year from v_age) * 12 + extract(month from v_age))::integer;
  period_start := v_start + make_interval(months => v_months);
  period_end := v_start + make_interval(months => v_months + 1);
  -- A plan started on the 31st renews on the last day of shorter months: step on until `v_at` falls
  -- inside the period.
  while period_end <= v_at loop
    v_months := v_months + 1;
    period_start := period_end;
    period_end := v_start + make_interval(months => v_months + 1);
  end loop;
  while period_start > v_at and v_months > 0 loop
    v_months := v_months - 1;
    period_end := period_start;
    period_start := v_start + make_interval(months => v_months);
  end loop;
  return next;
end;
$$;

-- An agency that left takes its clients' links with it once its last period is over (F6-12, S13-11).
create or replace function private.link_stopped(p_link public.client_links)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_link.revoked_at is not null or not exists (
    select 1
    from public.workspaces w
    join public.projects p on p.workspace_id = w.id
    left join public.subscriptions s on s.workspace_id = w.id
    where w.id = p_link.workspace_id and w.status = 'active'
      and p.id = p_link.project_id and p.status <> 'archived'
      and not coalesce(s.cancel_at_period_end and s.period_end <= now(), false)
  );
$$;

-- The meter (section 4.1) -------------------------------------------------------------------------

-- The answers a workspace collected in a period: its own runs, whether or not another customer shares
-- them, which nobody is told (SP-16).
create function private.answers_collected(p_workspace_id uuid, p_from timestamptz, p_to timestamptz)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(u.quantity), 0)::integer
  from public.usage_events u
  where u.workspace_id = p_workspace_id and u.kind = 'answer' and u.occurred_at >= p_from
    and u.occurred_at < p_to;
$$;

-- As in step 07, with the answers collected and what the banner over every page says: that a payment
-- failed, that tracking is paused over it, or that the plan was cancelled, and when the account closes.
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
  closes_at timestamptz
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
      s.status, s.past_due_since, s.paused_at, s.closes_at
    from private.plan_limits(p_workspace_id) l
    cross join private.plan_counts(p_workspace_id) c
    left join private.plan_period(p_workspace_id) per on true
    left join public.subscriptions s on s.workspace_id = p_workspace_id;
end;
$$;

-- Privileges --------------------------------------------------------------------------------------

revoke all on function
  private.billing_day(timestamptz),
  private.start_of_billing_day(date),
  private.add_billing_months(date, integer, integer),
  private.currency_for(text),
  private.subscription_follows_workspace(),
  private.workspace_follows_subscription(),
  private.answers_collected(uuid, timestamptz, timestamptz)
from public, anon, authenticated;

revoke all on function public.plan_usage(uuid) from public, anon, authenticated;
grant execute on function public.plan_usage(uuid) to authenticated, service_role;

-- Prices are as public as the plans they belong to. The subscription is the Owner's to read (FD-15),
-- without the provider's ids, and nobody's to write but the functions' and the worker's.
revoke all on table public.plan_prices, public.subscriptions from anon, authenticated;
grant select on table public.plan_prices to anon, authenticated;
grant select (
  workspace_id, plan_id, status, currency, interval, price_minor, founding, founding_until, started_at,
  period_start, period_end, paid_until, collection, method_label, cancel_at_period_end, cancel_reason,
  next_plan_id, next_interval, next_founding, past_due_since, paused_at, closes_at, updated_at
) on table public.subscriptions to authenticated;

alter table public.plan_prices enable row level security;
alter table public.subscriptions enable row level security;

create policy "anyone reads the prices of the public plans" on public.plan_prices
  for select to anon, authenticated
  using (exists (select 1 from public.plans p where p.id = plan_id and p.is_public));
create policy "the Owner reads the subscription" on public.subscriptions
  for select to authenticated using (private.is_owner(workspace_id));
