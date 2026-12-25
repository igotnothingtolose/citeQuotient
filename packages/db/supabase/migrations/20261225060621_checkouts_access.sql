-- Step 15: what an Owner may ask to pay for, change and cancel, and whom invoices are made out to (F8-09,
-- F8-11, F8-13, F8-17; step 15 sections 4.2, 4.3, 4.5, 4.7 and 4.10; FD-15).
--
-- The web app files a choice with the Owner's own session and never an amount: the worker works out what it
-- costs and opens Razorpay's page for it. A change that costs nothing now, a smaller plan or a cancel, is
-- written here at once, and the worker sees to it that the provider follows.

-- What things cost, and when ---------------------------------------------------------------------

-- As `priceOf` in packages/billing. Null when the plan is not for sale that way.
create function private.plan_price(
  p_plan_id text,
  p_currency public.billing_currency,
  p_interval public.billing_interval,
  p_founding boolean
)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p_interval = 'month' and not p_founding then (
      select nullif(case p_currency when 'INR' then p.price_inr_minor when 'USD' then p.price_usd_minor
        else p.price_gbp_minor end, 0)::bigint
      from public.plans p
      where p.id = p_plan_id
    )
    else (
      select r.amount_minor
      from public.plan_prices r
      where r.plan_id = p_plan_id and r.currency = p_currency and r.interval = p_interval
        and r.founding = p_founding
    )
  end;
$$;

-- As `financialYear` in packages/billing: April to March.
create function private.financial_year(p_day date)
returns text
language sql
immutable
set search_path = ''
as $$
  select y.first::text || '-' || lpad(((y.first + 1) % 100)::text, 2, '0')
  from (select extract(year from p_day)::integer - case when extract(month from p_day) < 4 then 1 else 0 end) y (first);
$$;

-- Until when a cancelled plan may be used: to the end of what is paid for, which is a period later when
-- the next one was paid ahead of time.
create function private.subscription_ends(p_subscription public.subscriptions)
returns timestamptz
language sql
immutable
set search_path = ''
as $$
  select greatest(p_subscription.period_end, p_subscription.paid_until);
$$;

-- The three functions of the first billing migration that ask it.

create or replace function private.workspace_follows_subscription()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.workspaces w
  set plan_id = new.plan_id,
      plan_started_at = new.started_at,
      plan_ends_at = case
        when new.status = 'trialing' then new.period_end
        when new.cancel_at_period_end then private.subscription_ends(new)
      end,
      custom_limits = case when w.plan_id is distinct from new.plan_id then null else w.custom_limits end
  where w.id = new.workspace_id;
  return null;
end;
$$;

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
      and not coalesce(s.cancel_at_period_end and private.subscription_ends(s) <= now(), false)
  );
$$;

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
      v_at := least(v_at, private.subscription_ends(v_sub) - interval '1 microsecond');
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

-- As in the first billing migration, with the price of a change that was waiting.
create or replace function private.subscription_follows_workspace()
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
      next_price_minor = null, past_due_since = null, paused_at = null, closes_at = null,
      updated_at = now();
  return null;
end;
$$;

-- Whether anybody can pay --------------------------------------------------------------------------
-- The founders open payment on /admin once Razorpay is set up and our own details are in: an invoice
-- cannot be made without them, and an export needs this financial year's Letter of Undertaking.

create function private.payments_open(p_country text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.ops_flags f where f.key = 'payments_open')
    and exists (select 1 from public.seller_details)
    and (p_country = 'IN' or exists (
      select 1 from public.seller_luts l
      where l.financial_year = private.financial_year(private.billing_day(now()))
    ));
$$;

-- The founding places (section 4.5) ----------------------------------------------------------------

insert into public.founding_places (place) select generate_series(1, 25);

-- How many are left for somebody who has none. One that is held while its agency is at the payment page
-- counts as gone until then.
create function public.founding_places_left()
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer
  from public.founding_places f
  where f.taken_at is null and (f.held_until is null or f.held_until <= now());
$$;

-- Holds a place for a workspace, or says that it may not have the founding price: they are all gone, or
-- its 24 months are over. One at a time, so the last place is not promised twice.
create function private.hold_founding_place(p_workspace_id uuid, p_until timestamptz)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_own public.founding_places;
begin
  perform pg_advisory_xact_lock(hashtextextended('founding_places', 0));
  select * into v_own from public.founding_places f where f.workspace_id = p_workspace_id;
  if found and v_own.taken_at is not null then
    return v_own.locked_until > private.billing_day(now());
  end if;
  if not found then
    select * into v_own
    from public.founding_places f
    where f.taken_at is null and (f.held_until is null or f.held_until <= now())
    order by f.place
    limit 1;
    if not found then
      return false;
    end if;
  end if;
  update public.founding_places f
  set workspace_id = p_workspace_id, held_until = greatest(f.held_until, p_until)
  where f.place = v_own.place;
  return true;
end;
$$;

-- Billing details (section 4.3) --------------------------------------------------------------------
-- The country is the workspace's own and never changes. In India the state decides the tax, and a GSTIN is
-- optional; its check character is looked at again when an invoice is made.

create function public.save_billing_details(
  p_workspace_id uuid,
  p_legal_name text,
  p_address text,
  p_state text default null,
  p_gstin text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_country text;
  v_gstin text := nullif(upper(regexp_replace(coalesce(p_gstin, ''), '[\s-]', '', 'g')), '');
  v_state text := nullif(btrim(coalesce(p_state, '')), '');
begin
  if not private.is_owner(p_workspace_id) then
    raise exception 'Only the workspace Owner can change its billing details' using errcode = '42501',
      hint = 'not_owner';
  end if;
  select w.billing_country into v_country from public.workspaces w where w.id = p_workspace_id;
  if v_country <> 'IN' then
    v_gstin := null;
    v_state := null;
  elsif v_state is null then
    raise exception 'Billing details in India need a state' using errcode = '22023', hint = 'billing_state';
  end if;

  insert into public.billing_details as d (
    workspace_id, legal_name, address, state, gstin, gstin_status, updated_by
  )
  values (
    p_workspace_id, btrim(p_legal_name), btrim(p_address), v_state, v_gstin,
    case when v_gstin is not null then 'unchecked'::public.gstin_status end, (select auth.uid())
  )
  on conflict (workspace_id) do update
  set legal_name = excluded.legal_name, address = excluded.address, state = excluded.state,
      gstin = excluded.gstin,
      gstin_status = case when d.gstin = excluded.gstin then d.gstin_status else excluded.gstin_status end,
      updated_by = excluded.updated_by, updated_at = now();
  perform private.audit(p_workspace_id, 'billing_details.saved', 'workspace', p_workspace_id::text,
    jsonb_build_object('gstin', v_gstin is not null));
exception
  when check_violation or not_null_violation then
    raise exception 'The billing details are not complete' using errcode = '22023', hint = 'billing_details_invalid';
end;
$$;

-- What the billing page starts from: whether anybody can pay, in which currency, and whether this
-- workspace may have the founding price.
create function public.billing_offer(p_workspace_id uuid)
returns table (
  payments_open boolean,
  currency public.billing_currency,
  seller_state text,
  founding boolean,
  founding_until date,
  founding_left integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_owner(p_workspace_id) then
    raise exception 'Only the workspace Owner sees its billing' using errcode = '42501', hint = 'not_owner';
  end if;
  return query
    select
      private.payments_open(w.billing_country),
      coalesce(s.currency, private.currency_for(w.billing_country)),
      (select d.state from public.seller_details d),
      w.type = 'agency' and case
        when f.taken_at is not null then f.locked_until > private.billing_day(now())
        else coalesce(f.held_until > now(), false) or public.founding_places_left() > 0
      end,
      f.locked_until,
      public.founding_places_left()
    from public.workspaces w
    left join public.subscriptions s on s.workspace_id = w.id
    left join public.founding_places f on f.workspace_id = w.id
    where w.id = p_workspace_id;
end;
$$;

-- Going to the payment page (sections 4.2 and 4.7) -------------------------------------------------

-- Whether a plan is one this workspace can buy for itself.
create function private.plan_on_sale(p_workspace public.workspaces, p_plan_id text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.plans p
    where p.id = p_plan_id and p.kind = 'paid' and p.self_serve
      and (p.audience = 'any' or p.audience::text = p_workspace.type::text)
  );
$$;

-- Files what the Owner wants to pay for and returns its id, for the page to watch. Asking for the same
-- again while its page is still open gives that page back.
create function public.request_checkout(
  p_workspace_id uuid,
  p_kind public.checkout_kind,
  p_plan_id text default null,
  p_interval public.billing_interval default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace public.workspaces;
  v_sub public.subscriptions;
  v_live boolean;
  v_plan text := p_plan_id;
  v_interval public.billing_interval := p_interval;
  v_founding boolean;
  v_currency public.billing_currency;
  v_id uuid;
begin
  if not private.is_owner(p_workspace_id) then
    raise exception 'Only the workspace Owner can pay for it' using errcode = '42501', hint = 'not_owner';
  end if;
  select * into v_workspace from public.workspaces w where w.id = p_workspace_id for update;
  if v_workspace.status <> 'active' then
    raise exception 'This workspace is scheduled for deletion' using hint = 'workspace_unavailable';
  end if;
  if not private.payments_open(v_workspace.billing_country) then
    raise exception 'Payment is not open yet' using hint = 'payments_closed';
  end if;
  if not exists (select 1 from public.billing_details d where d.workspace_id = p_workspace_id) then
    raise exception 'Billing details come first: the invoice needs them' using hint = 'billing_details_missing';
  end if;

  select * into v_sub from public.subscriptions s where s.workspace_id = p_workspace_id for update;
  v_live := coalesce(v_sub.price_minor is not null and v_sub.status in ('active', 'past_due'), false);
  v_currency := coalesce(v_sub.currency, private.currency_for(v_workspace.billing_country));

  if p_kind = 'subscribe' then
    if v_live then
      raise exception 'This workspace pays for a plan already' using hint = 'plan_is_paid';
    end if;
    if exists (select 1 from public.plans p where p.id = v_sub.plan_id and p.kind = 'custom') then
      raise exception 'Our team set this plan up' using hint = 'plan_by_deal';
    end if;
  else
    if not v_live then
      raise exception 'There is no paid plan to change' using hint = 'subscription_not_active';
    end if;
    if v_sub.cancel_at_period_end then
      raise exception 'This plan was cancelled' using hint = 'subscription_ending';
    end if;
  end if;
  -- Also while the bank is still being asked for this period's money.
  if p_kind in ('upgrade', 'method') and (v_sub.status <> 'active' or v_sub.paid_until < v_sub.period_end) then
    raise exception 'The renewal comes first' using hint = 'payment_overdue';
  end if;
  if p_kind in ('upgrade', 'renewal') and v_sub.paid_until > v_sub.period_end then
    raise exception 'The next period is paid for already' using hint = 'renewal_paid';
  end if;

  if p_kind in ('renewal', 'method') then
    if p_kind = 'renewal' and v_sub.status = 'active'
       and (v_sub.provider_subscription_id is not null or v_sub.period_end - now() > interval '30 days') then
      raise exception 'Nothing is due yet' using hint = 'nothing_due';
    end if;
    v_plan := coalesce(v_sub.next_plan_id, v_sub.plan_id);
    v_interval := coalesce(v_sub.next_interval, v_sub.interval);
    v_founding := coalesce(v_sub.next_founding, v_sub.founding);
  else
    if v_interval is null or not private.plan_on_sale(v_workspace, v_plan)
       or private.plan_price(v_plan, v_currency, v_interval, false) is null then
      raise exception 'That plan is not for sale here' using errcode = '22023', hint = 'plan_unavailable';
    end if;
    v_founding := v_workspace.type = 'agency'
      and private.plan_price(v_plan, v_currency, v_interval, true) is not null
      and private.hold_founding_place(p_workspace_id, now() + interval '3 hours');
  end if;

  select c.id into v_id
  from public.checkouts c
  where c.workspace_id = p_workspace_id and c.kind = p_kind and c.plan_id = v_plan
    and c.interval = v_interval and c.founding = v_founding
    and (c.state = 'requested' or (c.state = 'open' and c.expires_at > now() + interval '10 minutes'));
  if found then
    return v_id;
  end if;

  if (select count(*) from public.checkouts c
      where c.workspace_id = p_workspace_id and c.requested_at > now() - interval '1 hour') >= 20 then
    raise exception 'Too many payment pages in an hour' using hint = 'checkout_rate';
  end if;
  -- One that was not opened yet makes way; an open page is closed by the worker, which first looks
  -- whether it was paid.
  update public.checkouts c
  set state = 'cancelled', settled_at = now()
  where c.workspace_id = p_workspace_id and c.state = 'requested';
  insert into public.checkouts (workspace_id, kind, plan_id, interval, founding, currency, requested_by)
  values (p_workspace_id, p_kind, v_plan, v_interval, v_founding, v_currency, (select auth.uid()))
  returning id into v_id;
  return v_id;
end;
$$;

-- Changes that cost nothing now (section 4.7) ------------------------------------------------------

-- What the plan becomes at its renewal: a smaller one, or months in place of a year. Naming the plan it is
-- on takes a change back.
create function public.change_plan_at_renewal(
  p_workspace_id uuid,
  p_plan_id text,
  p_interval public.billing_interval
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace public.workspaces;
  v_sub public.subscriptions;
  v_plan_name text;
  v_founding boolean;
  v_price bigint;
begin
  if not private.is_owner(p_workspace_id) then
    raise exception 'Only the workspace Owner can change its plan' using errcode = '42501', hint = 'not_owner';
  end if;
  select * into v_workspace from public.workspaces w where w.id = p_workspace_id for update;
  select * into v_sub from public.subscriptions s where s.workspace_id = p_workspace_id for update;
  if v_workspace.status <> 'active' or v_sub.price_minor is null or v_sub.status not in ('active', 'past_due') then
    raise exception 'There is no paid plan to change' using hint = 'subscription_not_active';
  end if;
  if v_sub.cancel_at_period_end then
    raise exception 'This plan was cancelled' using hint = 'subscription_ending';
  end if;
  if v_sub.paid_until > v_sub.period_end then
    raise exception 'The next period is paid for already' using hint = 'renewal_paid';
  end if;

  select p.name into v_plan_name from public.plans p where p.id = p_plan_id;
  if p_plan_id = v_sub.plan_id and p_interval = v_sub.interval then
    -- Nothing waits, or the list price does because the founding price ends then: that is no choice of theirs.
    if v_sub.next_plan_id is null
       or (v_sub.next_plan_id = v_sub.plan_id and v_sub.next_interval = v_sub.interval) then
      return;
    end if;
    update public.subscriptions s
    set next_plan_id = null, next_interval = null, next_founding = null, next_price_minor = null,
        updated_at = now()
    where s.workspace_id = p_workspace_id;
    perform private.audit(p_workspace_id, 'subscription.change_dropped', 'workspace', p_workspace_id::text,
      jsonb_build_object('plan', p_plan_id, 'plan_name', v_plan_name));
    return;
  end if;

  v_founding := coalesce(v_sub.founding_until > private.billing_day(v_sub.period_end), false)
    and private.plan_price(p_plan_id, v_sub.currency, p_interval, true) is not null;
  v_price := private.plan_price(p_plan_id, v_sub.currency, p_interval, v_founding);
  if v_price is null or not private.plan_on_sale(v_workspace, p_plan_id) then
    raise exception 'That plan is not for sale here' using errcode = '22023', hint = 'plan_unavailable';
  end if;
  update public.subscriptions s
  set next_plan_id = p_plan_id, next_interval = p_interval, next_founding = v_founding,
      next_price_minor = v_price, updated_at = now()
  where s.workspace_id = p_workspace_id;
  perform private.audit(p_workspace_id, 'subscription.change_scheduled', 'workspace', p_workspace_id::text,
    jsonb_build_object('plan', p_plan_id, 'plan_name', v_plan_name, 'interval', p_interval,
      'on', v_sub.period_end));
end;
$$;

-- Ends a paid plan: when what is paid for runs out, or at once when its renewal was not paid. The worker
-- stops the mandate.
create function private.end_subscription(p_workspace_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sub public.subscriptions;
begin
  select * into v_sub from public.subscriptions s where s.workspace_id = p_workspace_id for update;
  if not found or v_sub.price_minor is null or v_sub.status not in ('active', 'past_due')
     or v_sub.cancel_at_period_end then
    return;
  end if;
  update public.subscriptions s
  set status = case when v_sub.status = 'past_due' then 'cancelled' else s.status end,
      period_end = case when v_sub.status = 'past_due'
        then greatest(now(), s.period_start + interval '1 second') else s.period_end end,
      closes_at = case when v_sub.status = 'past_due'
        then private.start_of_billing_day(private.billing_day(now()) + 30) end,
      cancel_at_period_end = true, cancel_reason = p_reason, next_plan_id = null, next_interval = null,
      next_founding = null, next_price_minor = null, updated_at = now()
  where s.workspace_id = p_workspace_id
  returning * into v_sub;
  perform private.audit(p_workspace_id, 'subscription.cancelled', 'workspace', p_workspace_id::text,
    jsonb_build_object('access_until', private.subscription_ends(v_sub), 'reason', p_reason));
end;
$$;

create function public.cancel_subscription(p_workspace_id uuid, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sub public.subscriptions;
begin
  if not private.is_owner(p_workspace_id) then
    raise exception 'Only the workspace Owner can cancel its plan' using errcode = '42501', hint = 'not_owner';
  end if;
  perform 1 from public.workspaces w where w.id = p_workspace_id for update;
  select * into v_sub from public.subscriptions s where s.workspace_id = p_workspace_id;
  if v_sub.price_minor is null or v_sub.status not in ('active', 'past_due') then
    raise exception 'There is no paid plan to cancel' using hint = 'subscription_not_active';
  end if;
  perform private.end_subscription(p_workspace_id, nullif(left(btrim(coalesce(p_reason, '')), 500), ''));
end;
$$;

-- Takes a cancel back while the plan still runs. If its mandate was stopped by then, the worker asks for the
-- renewal by a page.
create function public.keep_subscription(p_workspace_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.is_owner(p_workspace_id) then
    raise exception 'Only the workspace Owner can keep its plan' using errcode = '42501', hint = 'not_owner';
  end if;
  perform 1 from public.workspaces w where w.id = p_workspace_id and w.status = 'active' for update;
  if not found then
    raise exception 'This workspace is scheduled for deletion' using hint = 'workspace_unavailable';
  end if;
  update public.subscriptions s
  set cancel_at_period_end = false, cancel_reason = null, updated_at = now()
  where s.workspace_id = p_workspace_id and s.status = 'active' and s.cancel_at_period_end
    and private.subscription_ends(s) > now();
  if not found then
    raise exception 'This plan has ended, or was not cancelled' using hint = 'subscription_not_active';
  end if;
  perform private.audit(p_workspace_id, 'subscription.kept', 'workspace', p_workspace_id::text);
end;
$$;

-- A workspace that is to be deleted does not renew (SP-33). As in step 03, and its paid plan is cancelled.
create or replace function public.request_workspace_deletion(p_workspace_id uuid)
returns public.workspaces
language plpgsql
security definer
set search_path = ''
as $$
declare
  workspace public.workspaces;
begin
  if not private.is_owner(p_workspace_id) then
    raise exception 'Only the workspace Owner can delete it' using errcode = '42501', hint = 'not_owner';
  end if;

  perform 1 from public.workspaces w where w.id = p_workspace_id for update;
  perform private.end_subscription(p_workspace_id, 'The workspace is being deleted');

  update public.workspaces w
  set status = 'deletion_scheduled',
      deletion_requested_at = now(),
      deletion_scheduled_for = now() + interval '30 days'
  where w.id = p_workspace_id and w.status = 'active'
  returning * into workspace;

  if not found then
    raise exception 'Deletion is already scheduled' using hint = 'deletion_already_scheduled';
  end if;

  perform private.audit(workspace.id, 'workspace.deletion_requested', 'workspace', workspace.id::text,
    jsonb_build_object('scheduled_for', workspace.deletion_scheduled_for));

  return workspace;
end;
$$;

-- The ledger is kept -------------------------------------------------------------------------------

create function private.keep_payment()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  -- What the provider tells us later, and what was given back.
  v_open text[] := array['fee_currency', 'fee_minor', 'fee_tax_minor', 'refunded_minor'];
begin
  if tg_op = 'UPDATE' and to_jsonb(new) - v_open = to_jsonb(old) - v_open then
    return new;
  end if;
  raise exception 'A payment stays as it was made' using errcode = '42501', hint = 'ledger_kept';
end;
$$;

create trigger payments_kept
  before update or delete on public.payments
  for each row execute function private.keep_payment();

create trigger payments_no_truncate
  before truncate on public.payments
  for each statement execute function private.keep_payment();

-- Privileges ---------------------------------------------------------------------------------------

revoke all on function
  private.plan_price(text, public.billing_currency, public.billing_interval, boolean),
  private.financial_year(date),
  private.subscription_ends(public.subscriptions),
  private.payments_open(text),
  private.hold_founding_place(uuid, timestamptz),
  private.plan_on_sale(public.workspaces, text),
  private.end_subscription(uuid, text),
  private.keep_payment()
from public, anon, authenticated;

revoke all on function
  public.founding_places_left(),
  public.save_billing_details(uuid, text, text, text, text),
  public.billing_offer(uuid),
  public.request_checkout(uuid, public.checkout_kind, text, public.billing_interval),
  public.change_plan_at_renewal(uuid, text, public.billing_interval),
  public.cancel_subscription(uuid, text),
  public.keep_subscription(uuid)
from public, anon, authenticated;

grant execute on function
  public.save_billing_details(uuid, text, text, text, text),
  public.billing_offer(uuid),
  public.request_checkout(uuid, public.checkout_kind, text, public.billing_interval),
  public.change_plan_at_renewal(uuid, text, public.billing_interval),
  public.cancel_subscription(uuid, text),
  public.keep_subscription(uuid)
to authenticated;
-- /pricing says how many founding places are left, to anyone.
grant execute on function public.founding_places_left() to anon, authenticated;

revoke all on table
  public.billing_details, public.seller_details, public.seller_luts, public.founding_places,
  public.checkouts, public.provider_prices, public.webhook_events, public.payments
from anon, authenticated;

-- Billing is the Owner's (FD-15). Nobody reads the provider's ids, or what the provider kept of a payment.
grant select (next_price_minor) on table public.subscriptions to authenticated;
grant select (
  workspace_id, legal_name, address, state, gstin, gstin_status, updated_at
) on table public.billing_details to authenticated;
grant select (
  id, workspace_id, kind, plan_id, interval, founding, currency, requested_at, state, problem, price_minor,
  collection, net_minor, tax_minor, total_minor, renews_minor, period_start, period_end, description, url,
  expires_at, opened_at, settled_at
) on table public.checkouts to authenticated;
grant select (
  id, workspace_id, applied, kind, plan_id, interval, founding, description, period_start, period_end,
  currency, tax_treatment, net_minor, cgst_minor, sgst_minor, igst_minor, total_minor, method_label,
  refunded_minor, paid_at
) on table public.payments to authenticated;
-- Our own details are on every invoice.
grant select (legal_name, address, state, gstin, sac, email) on table public.seller_details to authenticated;
grant select (financial_year, arn) on table public.seller_luts to authenticated;

alter table public.billing_details enable row level security;
alter table public.seller_details enable row level security;
alter table public.seller_luts enable row level security;
alter table public.founding_places enable row level security;
alter table public.checkouts enable row level security;
alter table public.provider_prices enable row level security;
alter table public.webhook_events enable row level security;
alter table public.payments enable row level security;

create policy "the Owner reads the billing details" on public.billing_details
  for select to authenticated using (private.is_owner(workspace_id));
create policy "signed-in people read who sells" on public.seller_details
  for select to authenticated using (true);
create policy "signed-in people read our Letters of Undertaking" on public.seller_luts
  for select to authenticated using (true);
create policy "the Owner reads the checkouts" on public.checkouts
  for select to authenticated using (private.is_owner(workspace_id));
create policy "the Owner reads the payments" on public.payments
  for select to authenticated using (private.is_owner(workspace_id));
