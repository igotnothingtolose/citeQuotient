-- The live view's numbers (step 13; F6-12, F6-15). A client opens them with the link alone, so this gives
-- what the agency chose to show and nothing else: whoever reads the reply itself, past the page, finds no
-- more than the page has. They are the metric layer's stored rows as they stand after the latest check
-- (SP-34), without the branded questions (F2-04), and no answer opens from them (S13-12).

create function public.shared_view(p_token text, p_pass text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_link public.client_links := private.client_link(p_token);
  v_shows text[] := v_link.sections::text[];
  v_tiles constant public.metric_name[] := array[
    'mention_rate', 'share_of_voice', 'average_position', 'citation_rate'
  ];
  v_said constant public.metric_name[] := array[
    'share_of_voice', 'sentiment_positive', 'sentiment_neutral', 'sentiment_negative', 'phrases'
  ];
  v_marks constant public.metric_name[] := array[
    'model_label_changed', 'model_two_labels', 'branded_remarked', 'brands_moved'
  ];
  v_head jsonb;
  v_project public.projects;
  v_client public.brands;
  v_week date;
  v_questions jsonb := '[]';
begin
  if v_link.id is null or v_link.kind <> 'view' then
    return null;
  end if;
  v_head := jsonb_build_object('path', v_link.agency_path, 'agency', private.agency_card(v_link.workspace_id));
  if private.link_stopped(v_link) then
    return v_head || jsonb_build_object('state', 'stopped');
  end if;
  -- Until the passcode is given, not even whose numbers these are.
  if not private.view_open(v_link, p_pass) then
    return v_head || jsonb_build_object('state', 'locked');
  end if;

  select p.* into v_project from public.projects p where p.id = v_link.project_id;
  select b.* into v_client
  from public.brands b
  where b.project_id = v_link.project_id and b.role = 'client' and b.parent_brand_id is null;
  -- Every week that has been computed has the client's mention rate: a number, or why there is none.
  select max(m.week) into v_week
  from public.metric_values m
  where m.project_id = v_link.project_id and m.grain = 'week' and m.metric = 'mention_rate'
    and m.brand_id = v_client.id and not m.branded
    and m.engine is null and m.intent is null and m.language is null and m.model_label is null;

  if v_shows && array['prompts', 'matrix'] then
    -- The questions as they are asked now, an edited one in the place it has always had.
    with recursive versions as (
      select q.id as head, q.supersedes_id, q.created_at
      from public.prompts q
      where q.project_id = v_link.project_id and q.superseded_at is null
        and q.status = 'active' and not q.is_branded
      union all
      select v.head, q.supersedes_id, q.created_at
      from versions v join public.prompts q on q.id = v.supersedes_id
    )
    select coalesce(
      jsonb_agg(jsonb_build_object('id', q.id, 'text', q.text, 'language', q.language, 'intent', q.intent)
        order by v.created_at, q.id),
      '[]'
    ) into v_questions
    from versions v join public.prompts q on q.id = v.head
    where v.supersedes_id is null;
  end if;

  return v_head || jsonb_build_object(
    'state', 'open',
    'sections', to_jsonb(v_shows),
    'name', v_project.brand_name,
    'market', v_project.market,
    'client', case when v_client.id is not null then
      jsonb_build_object('id', v_client.id, 'name', v_client.name)
    end,
    'week', v_week,
    'checked_on', (
      select max(c.scheduled_for at time zone 'UTC')::date
      from public.checks c
      where c.project_id = v_link.project_id and c.status <> 'open'
        and c.scheduled_for >= v_week::timestamp at time zone 'UTC'
        and c.scheduled_for < (v_week + 7)::timestamp at time zone 'UTC'
    ),
    'questions', v_questions,
    'brands', case when 'perception' = any (v_shows) then (
      select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'role', b.role)
        order by b.role, b.name), '[]')
      from public.brands b
      where b.project_id = v_link.project_id and b.parent_brand_id is null
    ) else '[]' end,
    -- What is under way first, then what is to do, then what is done, the latest first.
    'fixes', case when 'fixes' = any (v_shows) then (
      select coalesce(jsonb_agg(jsonb_build_object('title', f.title, 'status', f.status)
        order by array_position(array['in_progress', 'todo', 'done', 'won'], f.status::text),
          coalesce(f.won_at, f.done_at) desc nulls last, f.created_at desc, f.id), '[]')
      from public.fixes f
      where f.project_id = v_link.project_id
    ) else '[]' end,
    'rows', (
      select coalesce(jsonb_agg(
        to_jsonb(m) - array['id', 'workspace_id', 'project_id', 'computed_at', 'noise_band', 'detail']
          || jsonb_build_object('noise_band', null, 'detail', case
            when m.metric = 'cell' then
              jsonb_build_object('runs', m.detail -> 'runs', 'brands', m.detail -> 'brands')
            when m.metric <> all (v_tiles) then m.detail
          end)
        order by m.id), '[]')
      from public.metric_values m
      where m.project_id = v_link.project_id and m.model_label is null and not m.branded
        and m.week > v_week - 84 and m.week <= v_week
        and case m.grain
          when 'week' then m.intent is null and m.language is null and (
            ('tiles' = any (v_shows) and m.metric = any (v_tiles) and m.week >= v_week - 7
              and m.engine is null and m.brand_id = v_client.id)
            or ('trend' = any (v_shows) and m.metric = 'share_of_voice'
              and m.engine is null and m.brand_id = v_client.id)
            or ('trend' = any (v_shows) and m.metric = any (v_marks))
            or ('perception' = any (v_shows) and m.metric = any (v_said) and m.week = v_week
              and m.engine is null and exists (
                select 1 from public.brands b where b.id = m.brand_id and b.parent_brand_id is null
              ))
          )
          else m.week = v_week and m.engine is not null and (
            ('prompts' = any (v_shows) and m.metric = 'mention_rate' and m.brand_id = v_client.id)
            or ('matrix' = any (v_shows) and m.metric = 'cell')
          )
        end
    )
  );
end;
$$;

revoke all on function public.shared_view(text, text) from public, anon, authenticated;
grant execute on function public.shared_view(text, text) to anon, authenticated;
