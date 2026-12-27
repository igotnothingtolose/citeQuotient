-- Step 15: our tax invoices (section 4.3; F8-09, F8-10, F8-15; SP-05, FD-15).
--
-- The worker writes one for each payment that paid for something, with the next number of the financial year.
-- The Owner reads them. Nobody changes one: a mistake is put right by a credit note, as the law wants it.

-- Numbers without a gap -----------------------------------------------------------------------------

-- The last number of each series in each financial year. Whoever takes the next one holds this row until its
-- document is written, so two never share a number, and one that is not written after all leaves no gap.
create table private.document_counters (
  series text not null check (series in ('invoice', 'credit_note')),
  financial_year text not null check (financial_year ~ '^20[0-9]{2}-[0-9]{2}$'),
  last integer not null check (last between 1 and 9999),
  primary key (series, financial_year)
);

alter table private.document_counters enable row level security;
revoke all on table private.document_counters from public, anon, authenticated;
grant select, insert, update on table private.document_counters to service_role;

-- A document stays as it was issued -----------------------------------------------------------------

-- For the tables of the books: a row may only change in the columns its trigger names, and never goes.
create function private.keep_record()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and to_jsonb(new) - tg_argv[0]::text[] = to_jsonb(old) - tg_argv[0]::text[] then
    return new;
  end if;
  raise exception 'A record of the books stays as it was made' using errcode = '42501', hint = 'ledger_kept';
end;
$$;

create trigger invoices_kept
  before update or delete on public.invoices
  for each row execute function private.keep_record('{printed_at,print_token,print_claimed_at,print_attempts}');

create trigger invoices_no_truncate
  before truncate on public.invoices
  for each statement execute function private.keep_record();

-- What the PDF service prints -----------------------------------------------------------------------

-- An invoice for the page that is printed (S10-26). The PDF service opens it without an account, so the
-- worker gives it a token for each print, which opens nothing once the PDF is stored or five minutes on.
create function public.printable_invoice(p_token text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select to_jsonb(d)
  from (
    select i.number, i.issued_on, i.seller_name, i.seller_address, i.seller_state, i.seller_gstin,
           i.seller_email, i.sac, i.buyer_name, i.buyer_address, i.buyer_country, i.buyer_state, i.buyer_gstin,
           i.lut_arn, i.description, i.currency, i.tax_treatment, i.net_minor, i.cgst_minor, i.sgst_minor,
           i.igst_minor, i.total_minor, i.method_label, i.paid_on
    from public.invoices i
    where i.printed_at is null and i.print_token = p_token
      and i.print_claimed_at > now() - interval '5 minutes'
  ) d;
$$;

-- Privileges ----------------------------------------------------------------------------------------

revoke all on function private.keep_record() from public, anon, authenticated;
revoke all on function public.printable_invoice(text) from public;
grant execute on function public.printable_invoice(text) to anon, authenticated;

revoke all on table public.invoices from anon, authenticated;
grant select (
  id, workspace_id, payment_id, number, issued_on, seller_name, seller_address, seller_state, seller_gstin,
  seller_email, sac, buyer_name, buyer_address, buyer_country, buyer_state, buyer_gstin, lut_arn, description,
  period_start, period_end, currency, tax_treatment, net_minor, cgst_minor, sgst_minor, igst_minor,
  total_minor, method_label, paid_on, printed_at
) on table public.invoices to authenticated;

alter table public.invoices enable row level security;

create policy "the Owner reads the invoices" on public.invoices
  for select to authenticated using (private.is_owner(workspace_id));
