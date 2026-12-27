-- Step 15: refunds, which a person decides (section 4.10). The founders see on /admin what was paid, and give
-- back all or a part of a payment, with or without the plan it paid for. The worker does the rest: it asks
-- the provider and writes the credit note. Each function checks that the caller is a founder (SP-31).

-- What was paid in the last 6 months, newest first: the provider gives nothing back of an older payment.
-- A workspace that is gone is named by its invoice.
create function public.admin_payments()
returns table (
  id uuid,
  workspace_id uuid,
  workspace_name text,
  paid_at timestamptz,
  description text,
  applied boolean,
  currency public.billing_currency,
  total_minor bigint,
  refunded_minor bigint,
  method_label text,
  invoice_number text,
  plan_runs boolean,
  refunds jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_platform_admin() then
    raise exception 'Only the founders can see every payment' using errcode = '42501', hint = 'not_founder';
  end if;

  return query
    select
      p.id, p.workspace_id, coalesce(w.name, i.buyer_name), p.paid_at, p.description, p.applied, p.currency,
      p.total_minor, p.refunded_minor, p.method_label, i.number,
      exists (
        select 1 from public.subscriptions s
        where s.workspace_id = p.workspace_id and s.price_minor is not null
          and s.status in ('active', 'past_due')),
      coalesce(
        (select jsonb_agg(
           jsonb_build_object('id', r.id, 'amount_minor', r.amount_minor, 'reason', r.reason, 'state', r.state,
             'ends_plan', r.ends_plan, 'requested_at', r.requested_at, 'error', r.error,
             'credit_note', n.number)
           order by r.requested_at, r.id)
         from public.refunds r
         left join public.credit_notes n on n.refund_id = r.id
         where r.payment_id = p.id),
        '[]'::jsonb)
    from public.payments p
    left join public.workspaces w on w.id = p.workspace_id
    left join public.invoices i on i.payment_id = p.id
    where p.paid_at > now() - interval '6 months'
    order by p.paid_at desc, p.id
    limit 500;
end;
$$;

create function public.admin_refund_payment(
  p_payment_id uuid,
  p_amount_minor bigint,
  p_reason text,
  p_end_plan boolean
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason text := btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g'));
  v_payment public.payments;
  v_id uuid;
begin
  if not private.is_platform_admin() then
    raise exception 'Only the founders can give money back' using errcode = '42501', hint = 'not_founder';
  end if;
  if char_length(v_reason) not between 1 and 200 then
    raise exception 'The credit note needs a reason' using errcode = '22023', hint = 'refund_reason';
  end if;

  -- Held, so what is left of it does not change meanwhile.
  select * into v_payment from public.payments p where p.id = p_payment_id for update;
  if not found then
    raise exception 'No such payment' using errcode = '22023', hint = 'payment_unknown';
  end if;
  if v_payment.paid_at <= now() - interval '6 months' then
    raise exception 'The provider gives nothing back after 6 months' using hint = 'refund_too_late';
  end if;
  if exists (
    select 1 from public.refunds r where r.payment_id = p_payment_id and r.state = 'requested'
  ) then
    raise exception 'A refund of this payment is on its way' using hint = 'refund_under_way';
  end if;
  -- The provider gives back no less than one rupee, dollar or pound.
  if p_amount_minor is null or p_amount_minor < 100
     or p_amount_minor > v_payment.total_minor - v_payment.refunded_minor then
    raise exception 'That is not an amount that can go back' using errcode = '22023', hint = 'refund_amount';
  end if;

  insert into public.refunds (workspace_id, payment_id, amount_minor, reason, ends_plan, requested_by)
  values (v_payment.workspace_id, v_payment.id, p_amount_minor, v_reason, coalesce(p_end_plan, false),
    (select auth.uid()))
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function
  public.admin_payments(),
  public.admin_refund_payment(uuid, bigint, text, boolean)
from public, anon, authenticated;
grant execute on function
  public.admin_payments(),
  public.admin_refund_payment(uuid, bigint, text, boolean)
to authenticated;
