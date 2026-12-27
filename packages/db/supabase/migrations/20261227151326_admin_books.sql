-- Step 15: the books of each month, for our accountant (section 4.3; F8-15). The worker makes them and the
-- founders download them (SP-31). Months run as they do in India, where every document is dated.

alter table public.monthly_books enable row level security;
revoke all on table public.monthly_books from anon, authenticated;

-- Every month with a document or money in it, when it ends in India, and how many of its documents wait for
-- their PDF.
create function private.book_months()
returns table (month text, ends_at timestamptz, invoices integer, credit_notes integer, unprinted integer)
language sql
stable
security definer
set search_path = ''
as $$
  select to_char(e.on_day, 'YYYY-MM'),
    private.start_of_billing_day((min(date_trunc('month', e.on_day::timestamp)) + interval '1 month')::date),
    (count(*) filter (where e.kind = 'invoice'))::integer,
    (count(*) filter (where e.kind = 'credit_note'))::integer, (count(*) filter (where e.unprinted))::integer
  from (
    select i.issued_on as on_day, 'invoice' as kind, i.printed_at is null as unprinted from public.invoices i
    union all
    select n.issued_on, 'credit_note', n.printed_at is null from public.credit_notes n
    union all
    select private.billing_day(p.paid_at), 'money', false from public.payments p
    union all
    select private.billing_day(r.sent_at), 'money', false from public.refunds r where r.sent_at is not null
  ) e
  group by 1;
$$;

-- The last two years of months, the latest first, with the file of each that is made.
create function public.admin_books()
returns table (
  month text,
  invoices integer,
  credit_notes integer,
  unprinted integer,
  made_at timestamptz,
  bytes bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_platform_admin() then
    raise exception 'Only the founders can see the books' using errcode = '42501', hint = 'not_founder';
  end if;

  return query
    select m.month, m.invoices, m.credit_notes, m.unprinted, b.made_at, b.bytes
    from private.book_months() m
    left join public.monthly_books b on b.month = m.month
    order by m.month desc
    limit 24;
end;
$$;

revoke all on function private.book_months(), public.admin_books() from public, anon, authenticated;
grant execute on function private.book_months() to service_role;
grant execute on function public.admin_books() to authenticated;
