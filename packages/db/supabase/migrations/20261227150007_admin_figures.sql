-- Step 15: how the business does, for the founders (sections 4.1 and 4.9; F8-07, F8-16, F8-21): who pays, what
-- the days so far were paid for, what collecting and reading answers costs us, for each account and in all,
-- what the payment provider kept, and how DataForSEO answered. Each function that the console calls checks
-- that the caller is a founder (SP-31).

-- What each workspace cost us since a time, from the prices the providers charged: its share of every answer,
-- its pages, screenshots and model calls, the audits it deleted, and the requests it waited for that brought
-- no answer, or were asked again. Those are charged when they are posted, and one that several wait for is
-- split between them, as `private.audit_cost` does it. What an answer cost less its share is what sharing
-- it saved.
create function private.account_costs(p_since timestamptz)
returns table (
  workspace_id uuid,
  data_micros bigint,
  llm_micros bigint,
  answers bigint,
  reused double precision,
  saved_micros bigint
)
language sql
stable
security definer
set search_path = ''
as $$
  with unanswered as (
    select l.workspace_id,
      sum((case when l.answer_id is null then t.cost_micros else 0 end + coalesce(f.cost_micros, 0))
        / (select count(*) from public.answer_links o where o.task_id = t.id)) as micros
    from public.tasks t
    join public.answer_links l on l.task_id = t.id
    left join public.tasks f on f.id = t.retry_of
    where t.posted_at >= p_since and (l.answer_id is null or f.id is not null)
    group by l.workspace_id
  )
  select w.id, (coalesce(u.data, 0) + coalesce(n.micros, 0))::bigint, coalesce(u.llm, 0)::bigint, u.answers,
    coalesce(u.reused, 0)::double precision, coalesce(u.saved, 0)::bigint
  from public.workspaces w
  cross join lateral (
    select sum(e.cost_micros) filter (where e.kind <> 'llm_call') as data,
      sum(e.cost_micros) filter (where e.kind = 'llm_call') as llm,
      count(a.id) as answers,
      sum(1 - e.cost_micros::numeric / nullif(a.cost_micros, 0)) as reused,
      sum(a.cost_micros - e.cost_micros) as saved
    from public.usage_events e
    left join public.answers a on a.id = e.answer_id and e.kind = 'answer'
    where e.workspace_id = w.id and e.occurred_at >= p_since
  ) u
  left join unanswered n on n.workspace_id = w.id;
$$;

-- The figures on top of the console. Costs and answers count since the time given, the 1st of the month.
create function public.admin_business(p_month timestamptz)
returns table (
  paying_agencies integer,
  founding_taken integer,
  paying_brands integer,
  annual_brands integer,
  trials integer,
  trials_ending integer,
  pilots integer,
  data_micros bigint,
  llm_micros bigint,
  answers bigint,
  reused bigint,
  saved_micros bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_platform_admin() then
    raise exception 'Only the founders can see how the business does' using errcode = '42501',
      hint = 'not_founder';
  end if;

  return query
    with accounts as (
      select w.type, s.interval, p.kind, s.period_end,
        s.price_minor is not null and s.status in ('active', 'past_due') as pays,
        s.status = 'trialing' and s.period_end > now() as tries
      from public.subscriptions s
      join public.workspaces w on w.id = s.workspace_id
      join public.plans p on p.id = s.plan_id
    ), who as (
      select (count(*) filter (where a.pays and a.type = 'agency'))::integer as agencies,
        (count(*) filter (where a.pays and a.type = 'brand'))::integer as brands,
        (count(*) filter (where a.pays and a.type = 'brand' and a.interval = 'year'))::integer as annual,
        (count(*) filter (where a.tries and a.kind = 'trial'))::integer as trials,
        (count(*) filter (where a.tries and a.kind = 'trial'
          and a.period_end <= now() + interval '7 days'))::integer as ending,
        (count(*) filter (where a.tries and a.kind = 'pilot'))::integer as pilots
      from accounts a
    ), costs as (
      select coalesce(sum(c.data_micros), 0)::bigint as data, coalesce(sum(c.llm_micros), 0)::bigint as llm,
        coalesce(sum(c.answers), 0)::bigint as answers, coalesce(round(sum(c.reused)), 0)::bigint as reused,
        coalesce(sum(c.saved_micros), 0)::bigint as saved
      from private.account_costs(p_month) c
    )
    select who.agencies,
      (select count(*)::integer from public.founding_places f where f.taken_at is not null),
      who.brands, who.annual, who.trials, who.ending, who.pilots,
      costs.data, costs.llm, costs.answers, costs.reused, costs.saved
    from who cross join costs;
end;
$$;

-- What the days between two times were paid for, in each currency: a payment before tax and less what went
-- back counts evenly over the days it pays for, so a year paid ahead is no richer month than any other.
-- What the provider kept of it, without the GST that we claim back, is spread the same way; it keeps that
-- also of money that goes back. Payments whose fee is not known yet are added up apart.
create function public.admin_income(p_from timestamptz, p_to timestamptz)
returns table (
  currency public.billing_currency,
  net_minor bigint,
  fee_currency public.billing_currency,
  fee_minor bigint,
  total_without_fee_minor bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_platform_admin() then
    raise exception 'Only the founders can see what was earned' using errcode = '42501', hint = 'not_founder';
  end if;

  return query
    select p.currency,
      round(sum(case when p.applied
        then d.share * p.net_minor * (p.total_minor - p.refunded_minor) / p.total_minor else 0 end))::bigint,
      p.fee_currency,
      round(sum(d.share * (coalesce(p.fee_minor, 0) - coalesce(p.fee_tax_minor, 0))))::bigint,
      round(sum(case when p.fee_minor is null then d.share * p.total_minor else 0 end))::bigint
    from public.payments p
    cross join lateral (
      select (extract(epoch from least(p.period_end, p_to) - greatest(p.period_start, p_from))
        / extract(epoch from p.period_end - p.period_start))::numeric as share
    ) d
    where p.period_start < p_to and p.period_end > p_from
    group by p.currency, p.fee_currency
    order by p.currency, p.fee_currency nulls last;
end;
$$;

-- What the provider kept of each month's payments (section 4.9), the latest month first. Months are those of
-- the invoices: they begin at midnight in India.
create function public.admin_fees(p_since timestamptz)
returns table (
  month text,
  currency public.billing_currency,
  payments integer,
  total_minor bigint,
  fee_currency public.billing_currency,
  fee_minor bigint,
  fee_tax_minor bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_platform_admin() then
    raise exception 'Only the founders can see the payment fees' using errcode = '42501', hint = 'not_founder';
  end if;

  return query
    select to_char(private.billing_day(p.paid_at), 'YYYY-MM') as month, p.currency, count(*)::integer,
      sum(p.total_minor)::bigint, p.fee_currency, sum(p.fee_minor - p.fee_tax_minor)::bigint,
      sum(p.fee_tax_minor)::bigint
    from public.payments p
    where p.paid_at >= p_since
    group by 1, p.currency, p.fee_currency
    order by 1 desc, p.currency, p.fee_currency nulls last;
end;
$$;

-- What each account cost us since a time beside what it pays, those that pay first. `since` is later for a
-- workspace that is younger (at most 200).
create function public.admin_account_costs(p_since timestamptz)
returns table (
  workspace_id uuid,
  workspace_name text,
  plan_name text,
  founding boolean,
  currency public.billing_currency,
  price_minor bigint,
  "interval" public.billing_interval,
  since timestamptz,
  cost_micros bigint,
  saved_micros bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_platform_admin() then
    raise exception 'Only the founders can see what every account costs' using errcode = '42501',
      hint = 'not_founder';
  end if;

  return query
    select w.id, w.name, p.name, coalesce(s.founding, false), s.currency, s.price_minor, s.interval,
      greatest(p_since, w.created_at), c.data_micros + c.llm_micros, c.saved_micros
    from private.account_costs(p_since) c
    join public.workspaces w on w.id = c.workspace_id
    left join public.plans p on p.id = w.plan_id
    left join public.subscriptions s on s.workspace_id = w.id and s.status in ('active', 'past_due', 'trialing')
    where s.price_minor is not null or c.data_micros + c.llm_micros > 0
    order by (s.price_minor is not null) desc, c.data_micros + c.llm_micros desc, w.id
    limit 200;
end;
$$;

-- The last status that DataForSEO gave each request since a time, and of those that still wait to be posted.
-- One that came back was posted at most two days before, when the worker gives up on it.
create function public.admin_status_codes(p_since timestamptz)
returns table (status_code integer, message text, requests integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_platform_admin() then
    raise exception 'Only the founders can see how the providers answer' using errcode = '42501',
      hint = 'not_founder';
  end if;

  return query
    select t.status_code, max(t.status_message), count(*)::integer
    from public.tasks t
    where (t.posted_at >= p_since - interval '2 days' or t.posted_at is null)
      and (t.state = 'pending'
        or coalesce(t.fetched_at, t.posted_at, t.claimed_at, t.created_at) >= p_since)
      and (t.status_code is not null or t.state = 'failed')
    group by t.status_code
    order by 3 desc, 1;
end;
$$;

revoke all on function
  private.account_costs(timestamptz),
  public.admin_business(timestamptz),
  public.admin_income(timestamptz, timestamptz),
  public.admin_fees(timestamptz),
  public.admin_account_costs(timestamptz),
  public.admin_status_codes(timestamptz)
from public, anon, authenticated;
grant execute on function private.account_costs(timestamptz) to service_role;
grant execute on function
  public.admin_business(timestamptz),
  public.admin_income(timestamptz, timestamptz),
  public.admin_fees(timestamptz),
  public.admin_account_costs(timestamptz),
  public.admin_status_codes(timestamptz)
to authenticated;
