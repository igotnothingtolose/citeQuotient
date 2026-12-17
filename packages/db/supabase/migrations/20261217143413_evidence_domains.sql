-- Step 09 (F3-14): the project's cited domains, for the Domain labels card of Project setup
-- (section 4.6).
--
-- Every website the project's answers cite, once per site (the registrable domain, as source mix
-- counts it, S06-08) and per classification: a site can be split, as a rival's product path is
-- (zoho.com/crm a rival, the rest of zoho.com third party). With the class, its rival or client,
-- the third-party sub-type, the rule that decided it, and how many answers and URLs cite it.
-- Business profiles have no domain and are not listed.
--
-- Security invoker: row-level security shows only the caller's workspaces' extractions (SP-05).
-- Relabelling writes `project_domain_labels`, whose trigger asks step 05's worker to classify
-- the project's past answers again; the changed extractions then ask step 06 for their weeks'
-- metrics (the triggers of steps 05 and 06).

create function public.cited_domains(p_project_id uuid)
returns table (
  site text,
  class public.citation_class,
  brand_id uuid,
  subtype public.source_subtype,
  classified_by text,
  answers bigint,
  urls bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  select c.value ->> 'site' as site,
         (c.value ->> 'class')::public.citation_class as class,
         (c.value ->> 'brand_id')::uuid as brand_id,
         (c.value ->> 'subtype')::public.source_subtype as subtype,
         c.value ->> 'by' as classified_by,
         count(distinct e.answer_id) as answers,
         count(*) as urls
  from public.extractions e
  cross join lateral jsonb_array_elements(coalesce(e.citations, '[]'::jsonb)) c
  where e.project_id = p_project_id
    and c.value ->> 'kind' = 'website'
    and c.value ->> 'site' is not null
  group by 1, 2, 3, 4, 5
  order by answers desc, urls desc, site
  limit 500;
$$;

revoke all on function public.cited_domains(uuid) from public, anon, authenticated;
grant execute on function public.cited_domains(uuid) to authenticated;
