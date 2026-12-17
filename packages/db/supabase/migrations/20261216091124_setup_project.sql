-- Step 07: saving guided project setup (section 4.2; F8-02 to F8-06, F8-17; SP-05).
--
-- create_project_setup writes a project as the person confirmed it, in one transaction: its own
-- domains and its rivals as the worker checked them, the aliases they ticked and no others, the
-- facts sheet with each fact's source, and the prompts with their schedules. Site checks are read
-- from the workspace's setup requests, never taken from the browser: a domain or rival is saved
-- only when its check was accepted (live, or accepted with a warning). The plan's limits apply as
-- they do to any project and prompt (S07-02), so a setup over a limit is refused whole.
--
-- The function runs as its owner so it can record each domain's check result, which people cannot
-- write themselves; it checks membership as row-level security would, and the triggers on each
-- table (plan limits, one project per brand workspace) run as for any insert. The two helpers are
-- private and run only inside it.

-- A website fact keeps the page it was read from.
grant insert (source_url), update (source_url) on table public.facts to authenticated;

-- A domain or rival check that may be saved: done, in this workspace, of this kind, and accepted.
create function private.accepted_site_check(
  p_workspace_id uuid,
  p_request_id text,
  p_kind public.setup_request_kind
)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if coalesce(p_request_id, '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select r.result into v_result
    from public.setup_requests r
    where r.id = p_request_id::uuid
      and r.workspace_id = p_workspace_id
      and r.kind = p_kind
      and r.state = 'done';
  end if;
  if v_result is null
     or coalesce(v_result->>'verdict', '') not in ('ok', 'warn')
     or coalesce(v_result->>'host', '') !~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' then
    raise exception 'A site in this setup has no accepted check' using
      errcode = '22023',
      hint = 'setup_unchecked',
      detail = json_build_object('kind', p_kind, 'request', p_request_id)::text;
  end if;
  return v_result;
end;
$$;

-- A brand's confirmed aliases, each once; the script is read from the alias itself.
create function private.add_setup_aliases(p_workspace_id uuid, p_brand_id uuid, p_aliases jsonb)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_alias jsonb;
  v_text text;
begin
  if p_aliases is null or p_aliases = 'null'::jsonb then
    return;
  end if;
  if jsonb_typeof(p_aliases) <> 'array' or jsonb_array_length(p_aliases) > 40 then
    raise exception 'Too many aliases, or not a list' using errcode = '22023', hint = 'setup_invalid';
  end if;
  for v_alias in select value from jsonb_array_elements(p_aliases) loop
    v_text := btrim(regexp_replace(coalesce(v_alias->>'alias', ''), '\s+', ' ', 'g'));
    insert into public.brand_aliases (workspace_id, brand_id, alias, script, match_case, context_words)
    values (
      p_workspace_id,
      p_brand_id,
      v_text,
      case when v_text ~ '[\u0900-\u097F]' then 'devanagari' else 'latin' end::public.alias_script,
      coalesce((v_alias->>'match_case')::boolean, false),
      -- Lower case, each once, in the order given, at most ten.
      coalesce(
        array(
          select lower(btrim(w.value))
          from jsonb_array_elements_text(coalesce(v_alias->'context_words', '[]'::jsonb))
            with ordinality as w(value, n)
          where btrim(w.value) <> '' and char_length(btrim(w.value)) <= 60
          group by lower(btrim(w.value))
          order by min(w.n)
          limit 10
        ),
        '{}'::text[]
      )
    )
    on conflict (brand_id, alias) do nothing;
  end loop;
end;
$$;

create function public.create_project_setup(p_workspace_id uuid, p_setup jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_project uuid;
  v_brand uuid;
  v_market public.market;
  v_language public.language;
  v_item jsonb;
  v_check jsonb;
  v_primary boolean := true;
begin
  if (select auth.uid()) is null then
    raise exception 'Not signed in' using errcode = '42501', hint = 'not_signed_in';
  end if;
  if not private.is_member(p_workspace_id) then
    raise exception 'Not a member of this workspace' using errcode = '42501', hint = 'not_member';
  end if;
  if jsonb_typeof(p_setup) is distinct from 'object'
     or coalesce(p_setup->>'market', '') not in ('IN', 'US', 'UK')
     or coalesce(p_setup->>'language', '') not in ('en', 'hi', 'hinglish')
     or jsonb_typeof(p_setup->'domains') is distinct from 'array'
     or jsonb_array_length(p_setup->'domains') not between 1 and 5
     or jsonb_typeof(coalesce(p_setup->'rivals', '[]'::jsonb)) <> 'array'
     or jsonb_array_length(coalesce(p_setup->'rivals', '[]'::jsonb)) > 5
     or jsonb_typeof(coalesce(p_setup->'facts', '[]'::jsonb)) <> 'array'
     or jsonb_array_length(coalesce(p_setup->'facts', '[]'::jsonb)) > 50
     or jsonb_typeof(coalesce(p_setup->'prompts', '[]'::jsonb)) <> 'array'
     or jsonb_array_length(coalesce(p_setup->'prompts', '[]'::jsonb)) > 300 then
    raise exception 'Guided setup is incomplete' using errcode = '22023', hint = 'setup_invalid';
  end if;
  v_market := (p_setup->>'market')::public.market;
  v_language := (p_setup->>'language')::public.language;

  insert into public.projects (workspace_id, brand_name, market, language, status)
  values (p_workspace_id, btrim(p_setup->>'brand_name'), v_market, v_language, 'active')
  returning id into v_project;

  -- The client's own domains as checked (F8-02): the first is the primary one. A site behind
  -- robots.txt was not read, so it is "not checked" (SP-35).
  for v_item in select value from jsonb_array_elements(p_setup->'domains') loop
    v_check := private.accepted_site_check(p_workspace_id, v_item->>'request_id', 'domain');
    insert into public.project_domains
      (workspace_id, project_id, domain, is_primary, final_domain, check_status, checked_at)
    values (
      p_workspace_id,
      v_project,
      v_check->>'host',
      v_primary,
      case
        when coalesce(v_check->>'finalHost', '') ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
        then v_check->>'finalHost'
      end,
      case v_check->>'status'
        when 'live' then 'live'
        when 'bot_protected' then 'bot_protected'
        else 'not_checked'
      end::public.domain_check_status,
      (v_check->>'checkedAt')::timestamptz
    )
    on conflict (project_id, domain) do nothing;
    v_primary := false;
  end loop;

  -- The client, and the names it goes by as the person confirmed them (F8-04).
  insert into public.brands (workspace_id, project_id, name, role, source)
  values (p_workspace_id, v_project, btrim(p_setup->>'brand_name'), 'client', 'user')
  returning id into v_brand;
  perform private.add_setup_aliases(p_workspace_id, v_brand, p_setup->'aliases');

  -- Each rival as checked (F8-03): its host, its product page, its confirmed aliases.
  for v_item in select value from jsonb_array_elements(coalesce(p_setup->'rivals', '[]'::jsonb)) loop
    v_check := private.accepted_site_check(p_workspace_id, v_item->>'request_id', 'rival');
    insert into public.brands (workspace_id, project_id, name, role, source)
    values (p_workspace_id, v_project, btrim(v_item->>'name'), 'rival', 'user')
    returning id into v_brand;
    insert into public.rival_domains (workspace_id, brand_id, domain, product_path)
    values (p_workspace_id, v_brand, v_check->>'host', nullif(v_check->>'path', ''));
    perform private.add_setup_aliases(p_workspace_id, v_brand, v_item->'aliases');
  end loop;

  -- The facts sheet as confirmed (F8-05): a fact read from the site keeps its page; an edited or
  -- added one is the person's own.
  for v_item in select value from jsonb_array_elements(coalesce(p_setup->'facts', '[]'::jsonb)) loop
    insert into public.facts (workspace_id, project_id, field, value, source, source_url, confirmed_at)
    values (
      p_workspace_id,
      v_project,
      (v_item->>'field')::public.fact_field,
      btrim(v_item->>'value'),
      case when v_item->>'source' = 'website' then 'website' else 'user' end::public.fact_source,
      case when v_item->>'source' = 'website' then nullif(v_item->>'source_url', '') end,
      now()
    );
  end loop;

  -- The prompts (F8-06), in the project's market; each is checked against the plan's limits.
  for v_item in select value from jsonb_array_elements(coalesce(p_setup->'prompts', '[]'::jsonb)) loop
    insert into public.prompts
      (workspace_id, project_id, text, intent, language, country, schedule, status, is_branded)
    values (
      p_workspace_id,
      v_project,
      btrim(regexp_replace(coalesce(v_item->>'text', ''), '\s+', ' ', 'g')),
      (v_item->>'intent')::public.prompt_intent,
      (v_item->>'language')::public.language,
      v_market,
      coalesce(v_item->>'schedule', 'weekly')::public.prompt_schedule,
      'active',
      coalesce((v_item->>'is_branded')::boolean, false)
    );
  end loop;

  return v_project;
end;
$$;

revoke all on function private.accepted_site_check(uuid, text, public.setup_request_kind)
  from public, anon, authenticated;
revoke all on function private.add_setup_aliases(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.create_project_setup(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.create_project_setup(uuid, jsonb) to authenticated, service_role;
