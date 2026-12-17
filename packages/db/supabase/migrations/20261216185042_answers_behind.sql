-- Step 08 (F2-17): the answers behind a number. Every number on the tracking screens links to the
-- answers it counts; the answers screen lists them a page at a time. The screen works out which
-- checks a number reads with the metric layer (`rollupChecks` in packages/core) and passes their
-- ids; this function only lists those checks' answers, filtered by engine and by a brand named (and
-- a phrase used about it), newest first, with the total.
--
-- Security invoker: it runs with the caller's own rights, so row-level security shows only the
-- caller's workspaces' links, answers and extractions, and the column grants keep the raw file,
-- cache key and costs out (SP-05, SP-33). Ids are passed in the body of the call, so a week of a
-- large project fits.

create function public.answers_behind(
  p_project_id uuid,
  p_check_ids uuid[],
  p_engine public.engine default null,
  p_brand_id uuid default null,
  p_phrase text default null,
  p_limit integer default 25,
  p_offset integer default 0
)
returns table (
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
  total bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  with picked as (
    select l.check_id, l.prompt_version_id, l.engine, l.run_index, l.answer_id, l.answered_at,
           a.status, a.model_label, a.captured_at, a.markdown, e.status as extraction_status, e.brands
    from public.answer_links l
    left join public.answers a on a.id = l.answer_id
    left join public.extractions e on e.answer_id = l.answer_id and e.project_id = l.project_id
    where l.project_id = p_project_id
      and l.check_id = any(p_check_ids)
      and (p_engine is null or l.engine = p_engine)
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
  select p.check_id, p.prompt_version_id, p.engine, p.run_index, p.answer_id, p.answered_at, p.status,
         p.model_label, p.captured_at, p.markdown, p.extraction_status, p.brands, count(*) over () as total
  from picked p
  order by p.answered_at desc nulls last, p.check_id, p.engine, p.run_index
  limit least(greatest(coalesce(p_limit, 25), 1), 100)
  offset greatest(coalesce(p_offset, 0), 0);
$$;

revoke all on function public.answers_behind(uuid, uuid[], public.engine, uuid, text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.answers_behind(uuid, uuid[], public.engine, uuid, text, integer, integer)
  to authenticated;
