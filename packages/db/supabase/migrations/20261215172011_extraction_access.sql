-- Step 05: who may read and write the extraction tables, and the triggers that file recomputes
-- (SP-05, F3-14, F4-07; step 05 section 4.4).
--
-- Extractions belong to a workspace: its members read them, without the LLM record (the stored
-- model output, the calls and why they failed), the facts hash, the batch or the cost. Only the
-- workers write them. A project's domain labels are edited by its members, like its rival domains.
-- The domain cache and the batches are for the workers alone (service role).

-- Recomputes --------------------------------------------------------------------------------------
-- A change to what a project tracks files one open request per project (a burst of edits joins
-- it); the extract worker re-runs the alias stage and classification on the project's past
-- extractions and re-maps their stored LLM output. Only a facts change can need new LLM calls.
-- Nothing is filed for a project with no extractions yet (a new project, or the seed), or for a
-- project being deleted.

create function private.request_extraction_recompute()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row record;
  v_project uuid;
begin
  if tg_op = 'DELETE' then
    v_row := old;
  else
    v_row := new;
  end if;
  if tg_table_name in ('brand_aliases', 'rival_domains') then
    select b.project_id into v_project from public.brands b where b.id = v_row.brand_id;
  else
    v_project := v_row.project_id;
  end if;
  if v_project is null then
    return null;
  end if;

  insert into public.extraction_recomputes as r (workspace_id, project_id, needs_llm, reasons)
  select p.workspace_id, p.id, tg_table_name = 'facts', array[tg_table_name::text]
  from public.projects p
  where p.id = v_project
    and exists (select 1 from public.extractions e where e.project_id = p.id)
  on conflict (project_id) where started_at is null
  do update set
    needs_llm = r.needs_llm or excluded.needs_llm,
    reasons = case
        when excluded.reasons[1] = any(r.reasons) then r.reasons
        else r.reasons || excluded.reasons
      end,
    requested_at = now();
  return null;
end;
$$;

revoke all on function private.request_extraction_recompute() from public, anon, authenticated;

create trigger brands_request_recompute
  after insert or delete or update of name, role, parent_brand_id on public.brands
  for each row execute function private.request_extraction_recompute();

create trigger brand_aliases_request_recompute
  after insert or delete or update on public.brand_aliases
  for each row execute function private.request_extraction_recompute();

create trigger rival_domains_request_recompute
  after insert or delete or update on public.rival_domains
  for each row execute function private.request_extraction_recompute();

-- Step 07's domain check fills in the final domain, which counts as the client's own too.
create trigger project_domains_request_recompute
  after insert or delete or update of domain, final_domain on public.project_domains
  for each row execute function private.request_extraction_recompute();

create trigger facts_request_recompute
  after insert or delete or update of field, value, source, confirmed_at on public.facts
  for each row execute function private.request_extraction_recompute();

create trigger project_domain_labels_request_recompute
  after insert or delete or update on public.project_domain_labels
  for each row execute function private.request_extraction_recompute();

-- Table privileges --------------------------------------------------------------------------------

revoke all on table
  public.extractions, public.project_domain_labels, public.extraction_recomputes,
  public.domain_classes, public.llm_batches
from anon, authenticated;

-- The extraction as the evidence view and step 06 show it: no LLM record, facts hash, batch or cost.
grant select (
  id, workspace_id, project_id, answer_id, extractor_version, status, llm_model, llm_timing, brands,
  review, new_brands, claims, citations, domains, no_sources, cited_not_named, named_not_cited,
  llm_queued, extracted_at, created_at
) on table public.extractions to authenticated;

grant select, delete on table public.project_domain_labels to authenticated;
grant insert (workspace_id, project_id, domain, class, brand_id, subtype)
  on table public.project_domain_labels to authenticated;
grant update (domain, class, brand_id, subtype) on table public.project_domain_labels to authenticated;

-- Whether past answers are being updated, for the screens; not the workers' error text.
grant select (
  id, workspace_id, project_id, needs_llm, reasons, requested_at, started_at, finished_at,
  extractions_updated
) on table public.extraction_recomputes to authenticated;

-- Row-level security ------------------------------------------------------------------------------
-- domain_classes and llm_batches have no policy for `authenticated`: the Data API sees no rows.

alter table public.extractions enable row level security;
alter table public.project_domain_labels enable row level security;
alter table public.extraction_recomputes enable row level security;
alter table public.domain_classes enable row level security;
alter table public.llm_batches enable row level security;

create policy "members read their extractions" on public.extractions
  for select to authenticated using (private.is_member(workspace_id));

create policy "members read domain labels" on public.project_domain_labels
  for select to authenticated using (private.is_member(workspace_id));
create policy "members add domain labels" on public.project_domain_labels
  for insert to authenticated with check (private.is_member(workspace_id));
create policy "members edit domain labels" on public.project_domain_labels
  for update to authenticated
  using (private.is_member(workspace_id))
  with check (private.is_member(workspace_id));
create policy "members remove domain labels" on public.project_domain_labels
  for delete to authenticated using (private.is_member(workspace_id));

create policy "members read their recomputes" on public.extraction_recomputes
  for select to authenticated using (private.is_member(workspace_id));
