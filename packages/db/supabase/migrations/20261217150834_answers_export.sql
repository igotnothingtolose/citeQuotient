-- Step 09: the processed CSV of the answers behind a number (section 4.7; SP-33, F3-13).
--
-- The same answers answers_behind lists (the same checks and filters, in the same order), but only
-- what their extraction derived: the run, the answer's status and model label, the brands in order
-- with their role and sentiment label, the sources with their type, and the flags. Nothing of the
-- answer's text leaves the database for an export: no markdown, no brand phrases or the offsets of
-- their spans, no titles of the cited pages (a business profile keeps its name, which is how the
-- card names that source) and no fan-out queries. Security invoker, so row-level security decides,
-- as for the list. Pages of up to 1,000 rows, the Data API's own cap.

create function public.answers_export(
  p_project_id uuid,
  p_check_ids uuid[],
  p_engine public.engine default null,
  p_brand_id uuid default null,
  p_phrase text default null,
  p_run smallint default null,
  p_flag text default null,
  p_limit integer default 1000,
  p_offset integer default 0
)
returns table (
  link_id uuid,
  check_id uuid,
  prompt_version_id uuid,
  engine public.engine,
  run_index smallint,
  answered_at timestamptz,
  status public.answer_status,
  model_label text,
  captured_at timestamptz,
  extraction_status public.extraction_status,
  brands jsonb,
  citations jsonb,
  no_sources boolean,
  cited_not_named boolean,
  named_not_cited boolean
)
language sql
stable
security invoker
set search_path = ''
as $$
  select l.id as link_id, l.check_id, l.prompt_version_id, l.engine, l.run_index, l.answered_at,
         a.status, a.model_label, a.captured_at, e.status as extraction_status,
         case when e.id is null then null else (
           select coalesce(jsonb_agg(b.value - 'phrases' - 'spans' order by b.ordinality), '[]'::jsonb)
           from jsonb_array_elements(coalesce(e.brands, '[]'::jsonb)) with ordinality b
         ) end as brands,
         case when e.id is null then null else (
           select coalesce(
                    jsonb_agg(
                      case when c.value ->> 'kind' = 'business_profile' then c.value else c.value - 'title' end
                      order by c.ordinality
                    ),
                    '[]'::jsonb
                  )
           from jsonb_array_elements(coalesce(e.citations, '[]'::jsonb)) with ordinality c
         ) end as citations,
         e.no_sources, e.cited_not_named, e.named_not_cited
  from public.answer_links l
  left join public.answers a on a.id = l.answer_id
  left join public.extractions e on e.answer_id = l.answer_id and e.project_id = l.project_id
  -- The filters are answers_behind's, word for word; the integration test holds them together.
  where l.project_id = p_project_id
    and l.check_id = any(p_check_ids)
    and (p_engine is null or l.engine = p_engine)
    and (p_run is null or l.run_index = p_run)
    and (
      p_flag is null
      or (
        a.status = 'ok'
        and e.status <> 'pending_llm'
        and case p_flag
              when 'cited_not_named' then e.cited_not_named
              when 'named_not_cited' then e.named_not_cited
              when 'no_sources' then e.no_sources
              else false
            end
      )
    )
    and (
      p_brand_id is null
      or exists (
        select 1
        from jsonb_array_elements(coalesce(e.brands, '[]'::jsonb)) b
        where b ->> 'brand_id' = p_brand_id::text
          and (
            p_phrase is null
            or exists (
              select 1
              from jsonb_array_elements_text(coalesce(b -> 'phrases', '[]'::jsonb)) phrase
              where lower(regexp_replace(btrim(phrase), '\s+', ' ', 'g'))
                    = lower(regexp_replace(btrim(p_phrase), '\s+', ' ', 'g'))
            )
          )
      )
    )
  order by l.answered_at desc nulls last, l.check_id, l.engine, l.run_index
  limit least(greatest(coalesce(p_limit, 1000), 1), 1000)
  offset greatest(coalesce(p_offset, 0), 0);
$$;

revoke all on function
  public.answers_export(uuid, uuid[], public.engine, uuid, text, smallint, text, integer, integer)
  from public, anon, authenticated;
grant execute on function
  public.answers_export(uuid, uuid[], public.engine, uuid, text, smallint, text, integer, integer)
  to authenticated;
