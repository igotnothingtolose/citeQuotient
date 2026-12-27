-- Step 15: what one of us looks up or decides about how a workspace pays. Whether its GSTIN is still
-- registered only the GST portal knows (F8-17, gap G9), and it can be let pay in another currency than its
-- country's (section 4.10). Each function checks that the caller is a founder (SP-31).

-- How each workspace pays: GSTINs to look up first, then the exceptions, then the newest (at most 500).
create function public.admin_billing_accounts()
returns table (
  workspace_id uuid,
  workspace_name text,
  billing_country text,
  legal_name text,
  gstin text,
  gstin_status public.gstin_status,
  currency public.billing_currency,
  usual_currency public.billing_currency,
  priced boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_platform_admin() then
    raise exception 'Only the founders can see how every workspace pays' using errcode = '42501',
      hint = 'not_founder';
  end if;

  return query
    select w.id, w.name, w.billing_country, d.legal_name, d.gstin, d.gstin_status, s.currency, u.currency,
      coalesce(s.price_minor is not null, false)
    from public.workspaces w
    cross join lateral (select private.currency_for(w.billing_country) as currency) u
    left join public.subscriptions s on s.workspace_id = w.id
    left join public.billing_details d on d.workspace_id = w.id
    order by coalesce(d.gstin_status = 'unchecked', false) desc, coalesce(s.currency <> u.currency, false) desc,
      w.created_at desc, w.id
    limit 500;
end;
$$;

-- What the GST portal says of a workspace's GSTIN. One that is not active is left off the next invoices,
-- which makes them business-to-consumer. The number that was looked up comes with it, in case its Owner has
-- entered another meanwhile.
create function public.admin_set_gstin_status(
  p_workspace_id uuid,
  p_gstin text,
  p_status public.gstin_status
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status public.gstin_status;
begin
  if not private.is_platform_admin() then
    raise exception 'Only the founders can say what the GST portal lists' using errcode = '42501',
      hint = 'not_founder';
  end if;
  select d.gstin_status into v_status
  from public.billing_details d
  where d.workspace_id = p_workspace_id and d.gstin = p_gstin
  for update;
  if not found then
    raise exception 'The workspace has another GSTIN now' using hint = 'gstin_changed';
  end if;
  if v_status = p_status then
    return;
  end if;
  update public.billing_details d set gstin_status = p_status where d.workspace_id = p_workspace_id;
  perform private.audit(p_workspace_id, 'billing_details.gstin_checked', 'workspace', p_workspace_id::text,
    jsonb_build_object('status', p_status));
end;
$$;

-- An exception from the currency of the billing country, or its end. It is made before a plan is paid for:
-- a price that was agreed is in its currency. A payment page in the old one is closed, by the worker if the
-- provider has it.
create function public.admin_set_currency(p_workspace_id uuid, p_currency public.billing_currency)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sub public.subscriptions;
begin
  if not private.is_platform_admin() then
    raise exception 'Only the founders can change a currency' using errcode = '42501', hint = 'not_founder';
  end if;
  perform 1 from public.workspaces w where w.id = p_workspace_id for update;
  if not found then
    raise exception 'No such workspace' using errcode = '22023', hint = 'workspace_not_found';
  end if;
  select * into v_sub from public.subscriptions s where s.workspace_id = p_workspace_id for update;
  if not found then
    raise exception 'The workspace has no plan yet' using hint = 'currency_without_plan';
  end if;
  if v_sub.price_minor is not null then
    raise exception 'The workspace has a price in its currency' using hint = 'currency_in_use';
  end if;
  if not exists (
    select 1 from public.plans p
    where p.kind = 'paid' and private.plan_price(p.id, p_currency, 'month', false) is not null
  ) then
    raise exception 'There are no prices in that currency' using errcode = '22023', hint = 'currency_unpriced';
  end if;
  if v_sub.currency = p_currency then
    return;
  end if;

  update public.subscriptions s set currency = p_currency, updated_at = now()
  where s.workspace_id = p_workspace_id;
  update public.checkouts c set state = 'cancelled', settled_at = now()
  where c.workspace_id = p_workspace_id and c.state = 'requested';
  update public.checkouts c set expires_at = now()
  where c.workspace_id = p_workspace_id and c.state = 'open' and c.expires_at > now();
  perform private.audit(p_workspace_id, 'subscription.currency_set', 'workspace', p_workspace_id::text,
    jsonb_build_object('currency', p_currency));
end;
$$;

revoke all on function
  public.admin_billing_accounts(),
  public.admin_set_gstin_status(uuid, text, public.gstin_status),
  public.admin_set_currency(uuid, public.billing_currency)
from public, anon, authenticated;
grant execute on function
  public.admin_billing_accounts(),
  public.admin_set_gstin_status(uuid, text, public.gstin_status),
  public.admin_set_currency(uuid, public.billing_currency)
to authenticated;
