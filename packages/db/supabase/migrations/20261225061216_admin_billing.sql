-- Step 15: what the founders enter and switch on /admin before anybody can pay: our own details, which every
-- invoice names (F8-09, F8-17), each financial year's Letter of Undertaking, without which nothing is sold
-- abroad (F8-10), and payment itself. Each function checks that the caller is a founder (SP-31).

create function public.set_payments_open(p_on boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.is_platform_admin() then
    raise exception 'Only the founders can open or close payment' using errcode = '42501', hint = 'not_founder';
  end if;
  if not p_on then
    delete from public.ops_flags f where f.key = 'payments_open';
    return;
  end if;
  if not exists (select 1 from public.seller_details) then
    raise exception 'Our own details come first: every invoice names them' using hint = 'seller_missing';
  end if;
  insert into public.ops_flags (key, value)
  values ('payments_open', jsonb_build_object('since', now()))
  on conflict (key) do nothing;
end;
$$;

create function public.save_seller_details(
  p_legal_name text,
  p_address text,
  p_gstin text,
  p_sac text,
  p_email text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_gstin text := upper(regexp_replace(coalesce(p_gstin, ''), '[\s-]', '', 'g'));
begin
  if not private.is_platform_admin() then
    raise exception 'Only the founders can change our own details' using errcode = '42501', hint = 'not_founder';
  end if;
  insert into public.seller_details as d (legal_name, address, state, gstin, sac, email, updated_by)
  values (btrim(p_legal_name), btrim(p_address), left(v_gstin, 2), v_gstin, btrim(p_sac), btrim(p_email),
    (select auth.uid()))
  on conflict (only_one) do update
  set legal_name = excluded.legal_name, address = excluded.address, state = excluded.state,
      gstin = excluded.gstin, sac = excluded.sac, email = excluded.email,
      updated_by = excluded.updated_by, updated_at = now();
exception
  when check_violation or not_null_violation then
    raise exception 'Our details are not complete' using errcode = '22023', hint = 'seller_invalid';
end;
$$;

create function public.save_seller_lut(p_financial_year text, p_arn text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.is_platform_admin() then
    raise exception 'Only the founders can enter a Letter of Undertaking' using errcode = '42501',
      hint = 'not_founder';
  end if;
  insert into public.seller_luts (financial_year, arn, saved_by)
  values (btrim(p_financial_year), upper(btrim(p_arn)), (select auth.uid()))
  on conflict (financial_year) do update
  set arn = excluded.arn, saved_by = excluded.saved_by, saved_at = now();
exception
  when check_violation or not_null_violation then
    raise exception 'That is not a Letter of Undertaking''s number' using errcode = '22023', hint = 'lut_invalid';
end;
$$;

revoke all on function
  public.set_payments_open(boolean),
  public.save_seller_details(text, text, text, text, text),
  public.save_seller_lut(text, text)
from public, anon, authenticated;
grant execute on function
  public.set_payments_open(boolean),
  public.save_seller_details(text, text, text, text, text),
  public.save_seller_lut(text, text)
to authenticated;
