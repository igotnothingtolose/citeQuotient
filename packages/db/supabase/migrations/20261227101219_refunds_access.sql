-- Step 15: money that goes back, and its credit note (sections 4.2 and 4.10; F8-09, F8-17; SP-05, FD-15).
--
-- Both belong to the books, with the payment and the invoice they are about: they outlive the workspace, and
-- what was decided and what was written stays as it is. The Owner reads the credit notes. A refund on its way
-- is between us and the provider; the founders see it on /admin.

create trigger refunds_kept
  before update or delete on public.refunds
  for each row execute function private.keep_record(
    '{requested_by,state,asked_at,attempts,provider_refund_id,sent_at,settled_at,error}');

create trigger refunds_no_truncate
  before truncate on public.refunds
  for each statement execute function private.keep_record();

create trigger credit_notes_kept
  before update or delete on public.credit_notes
  for each row execute function private.keep_record('{printed_at,print_token,print_claimed_at,print_attempts}');

create trigger credit_notes_no_truncate
  before truncate on public.credit_notes
  for each statement execute function private.keep_record();

-- What the PDF service prints -----------------------------------------------------------------------

-- An invoice, or a credit note with the words of its invoice, by the token of its print (S10-26).
create or replace function public.printable_invoice(p_token text)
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
           i.igst_minor, i.total_minor, i.method_label, i.paid_on, null::jsonb as credits
    from public.invoices i
    where i.printed_at is null and i.print_token = p_token
      and i.print_claimed_at > now() - interval '5 minutes'
    union all
    select n.number, n.issued_on, i.seller_name, i.seller_address, i.seller_state, i.seller_gstin,
           i.seller_email, i.sac, i.buyer_name, i.buyer_address, i.buyer_country, i.buyer_state, i.buyer_gstin,
           i.lut_arn, i.description, i.currency, i.tax_treatment, n.net_minor, n.cgst_minor, n.sgst_minor,
           n.igst_minor, n.total_minor, i.method_label, n.refunded_on,
           jsonb_build_object('number', i.number, 'issued_on', i.issued_on, 'reason', n.reason)
    from public.credit_notes n
    join public.invoices i on i.id = n.invoice_id
    where n.printed_at is null and n.print_token = p_token
      and n.print_claimed_at > now() - interval '5 minutes'
  ) d;
$$;

-- Privileges ----------------------------------------------------------------------------------------

revoke all on table public.refunds, public.credit_notes from anon, authenticated;
grant select (
  id, workspace_id, invoice_id, number, issued_on, reason, refunded_on, net_minor, cgst_minor, sgst_minor,
  igst_minor, total_minor, printed_at
) on table public.credit_notes to authenticated;

alter table public.refunds enable row level security;
alter table public.credit_notes enable row level security;

create policy "the Owner reads the credit notes" on public.credit_notes
  for select to authenticated using (private.is_owner(workspace_id));
