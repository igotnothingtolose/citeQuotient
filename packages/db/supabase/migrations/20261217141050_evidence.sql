-- Step 09 (F3): the evidence card and the answer lists that open it (sections 4.1, 4.4 and 4.5).
--
-- An answer's permalink is its answer link's id: `/w/{workspace}/projects/{project}/answers/{link}`.
-- The link is the run of a check (or of an audit) that received the answer; it never changes once
-- written, so a link in a report or an alert opens the same answer after any deploy (F3-10).
--
-- Both functions are security invoker: they run with the caller's own rights, so row-level
-- security shows only the caller's workspaces' links, answers and extractions, and the column
-- grants keep the raw file, cache key and costs out (SP-05, SP-33). Someone outside the workspace
-- gets nothing back, which the app shows as "not found".

-- The answers behind a number, again (F2-17, step 09 section 4.5): each row now carries its
-- permalink, the extraction's flags and classified citations (the run comparison's domains), and
-- the list filters by run and by flag. A flag counts only extractions the metric layer reads: an
-- answer waiting for its LLM batch is in no metric yet (step 06), so it is in no flag's list.
drop function public.answers_behind(uuid, uuid[], public.engine, uuid, text, integer, integer);

create function public.answers_behind(
  p_project_id uuid,
  p_check_ids uuid[],
  p_engine public.engine default null,
  p_brand_id uuid default null,
  p_phrase text default null,
  p_limit integer default 25,
  p_offset integer default 0,
  p_run smallint default null,
  p_flag text default null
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

revoke all on function
  public.answers_behind(uuid, uuid[], public.engine, uuid, text, integer, integer, smallint, text)
  from public, anon, authenticated;
grant execute on function
  public.answers_behind(uuid, uuid[], public.engine, uuid, text, integer, integer, smallint, text)
  to authenticated;

-- One answer as the evidence card shows it (section 4.1): the run, the prompt version and the check
-- it answered, the project and its client, the answer as stored and the project's extraction of
-- it. Null when the caller cannot read the link. Everything the card shows comes from here, from
-- our stored copy: the card never fetches anything live (F3-15).
create function public.evidence_answer(p_project_id uuid, p_link_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'link', jsonb_build_object(
      'id', l.id,
      'workspace_id', l.workspace_id,
      'project_id', l.project_id,
      'prompt_version_id', l.prompt_version_id,
      'check_id', l.check_id,
      'audit_id', l.audit_id,
      'engine', l.engine,
      'run_index', l.run_index,
      'answer_id', l.answer_id,
      'answered_at', l.answered_at
    ),
    'prompt', jsonb_build_object(
      'id', p.id,
      'text', p.text,
      'intent', p.intent,
      'language', p.language,
      'country', p.country,
      'schedule', p.schedule,
      'is_branded', p.is_branded
    ),
    'check', case when c.id is null then null else jsonb_build_object(
      'id', c.id,
      'scheduled_for', c.scheduled_for,
      'status', c.status,
      'is_branded', c.is_branded
    ) end,
    'project', jsonb_build_object('id', j.id, 'name', j.brand_name, 'market', j.market),
    'client', (
      select jsonb_build_object('id', b.id, 'name', b.name)
      from public.brands b
      where b.project_id = l.project_id and b.role = 'client' and b.parent_brand_id is null
      order by b.created_at
      limit 1
    ),
    'answer', case when a.id is null then null else jsonb_build_object(
      'status', a.status,
      'model_label', a.model_label,
      'captured_at', a.captured_at,
      'markdown', a.markdown,
      'fanout_queries', to_jsonb(a.fanout_queries)
    ) end,
    'extraction', case when e.id is null then null else jsonb_build_object(
      'status', e.status,
      'brands', e.brands,
      'new_brands', e.new_brands,
      'citations', e.citations,
      'no_sources', e.no_sources,
      'cited_not_named', e.cited_not_named,
      'named_not_cited', e.named_not_cited,
      'extracted_at', e.extracted_at
    ) end
  )
  from public.answer_links l
  join public.prompts p on p.id = l.prompt_version_id
  join public.projects j on j.id = l.project_id
  left join public.checks c on c.id = l.check_id
  left join public.answers a on a.id = l.answer_id
  left join public.extractions e on e.answer_id = l.answer_id and e.project_id = l.project_id
  where l.id = p_link_id and l.project_id = p_project_id;
$$;

revoke all on function public.evidence_answer(uuid, uuid) from public, anon, authenticated;
grant execute on function public.evidence_answer(uuid, uuid) to authenticated;
