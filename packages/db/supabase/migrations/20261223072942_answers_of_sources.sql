-- Step 12: the answers behind a cited site or page (F5-01, F2-17).
--
-- A count on the Sources screen is made of single answers, not of whole checks: of a check's twelve
-- answers three may cite the page. Its row keeps which ones (`link_ids`), and the list behind the
-- number and its CSV take them as one more filter. Everything else in both functions is step 09's,
-- word for word; they are dropped and made again because a parameter cannot be added in place.

drop function public.answers_behind(uuid, uuid[], public.engine, uuid, text, integer, integer, smallint, text);

create function public.answers_behind(
  p_project_id uuid,
  p_check_ids uuid[],
  p_engine public.engine default null,
  p_brand_id uuid default null,
  p_phrase text default null,
  p_limit integer default 25,
  p_offset integer default 0,
  p_run smallint default null,
  p_flag text default null,
  p_link_ids uuid[] default null
)
returns table (
  link_id uuid,
  check_id uuid,
  prompt_version_id uuid,
  engine public.engine,
  run_index smallint,
  answer_id uuid,
  answered_at timestamptz,
  status public.answer_status,
  model_label text,
  captured_at timestamptz,
  markdown text,
  extraction_status public.extraction_status,
  brands jsonb,
  citations jsonb,
  no_sources boolean,
  cited_not_named boolean,
  named_not_cited boolean,
  total bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  with picked as (
    select l.id as link_id, l.check_id, l.prompt_version_id, l.engine, l.run_index, l.answer_id,
           l.answered_at, a.status, a.model_label, a.captured_at, a.markdown,
           e.status as extraction_status, e.brands, e.citations, e.no_sources, e.cited_not_named,
           e.named_not_cited
    from public.answer_links l
    left join public.answers a on a.id = l.answer_id
    left join public.extractions e on e.answer_id = l.answer_id and e.project_id = l.project_id
    where l.project_id = p_project_id
      and l.check_id = any(p_check_ids)
      and (p_link_ids is null or l.id = any(p_link_ids))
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
                -- Phrases count together whatever their capitals and spacing, as the metric layer counts them.
                where lower(regexp_replace(btrim(phrase), '\s+', ' ', 'g'))
                      = lower(regexp_replace(btrim(p_phrase), '\s+', ' ', 'g'))
              )
            )
        )
      )
  )
  select p.link_id, p.check_id, p.prompt_version_id, p.engine, p.run_index, p.answer_id, p.answered_at,
         p.status, p.model_label, p.captured_at, p.markdown, p.extraction_status, p.brands, p.citations,
         p.no_sources, p.cited_not_named, p.named_not_cited, count(*) over () as total
  from picked p
  order by p.answered_at desc nulls last, p.check_id, p.engine, p.run_index
  limit least(greatest(coalesce(p_limit, 25), 1), 100)
  offset greatest(coalesce(p_offset, 0), 0);
$$;

drop function public.answers_export(uuid, uuid[], public.engine, uuid, text, smallint, text, integer, integer);

create function public.answers_export(
  p_project_id uuid,
  p_check_ids uuid[],
  p_engine public.engine default null,
  p_brand_id uuid default null,
  p_phrase text default null,
  p_run smallint default null,
  p_flag text default null,
  p_limit integer default 1000,
  p_offset integer default 0,
  p_link_ids uuid[] default null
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
    and (p_link_ids is null or l.id = any(p_link_ids))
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
  public.answers_behind(
    uuid, uuid[], public.engine, uuid, text, integer, integer, smallint, text, uuid[]
  ),
  public.answers_export(
    uuid, uuid[], public.engine, uuid, text, smallint, text, integer, integer, uuid[]
  )
from public, anon, authenticated;
grant execute on function
  public.answers_behind(
    uuid, uuid[], public.engine, uuid, text, integer, integer, smallint, text, uuid[]
  ),
  public.answers_export(
    uuid, uuid[], public.engine, uuid, text, smallint, text, integer, integer, uuid[]
  )
to authenticated;
