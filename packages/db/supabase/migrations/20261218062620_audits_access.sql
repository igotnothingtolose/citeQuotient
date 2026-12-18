-- Step 10: who may start, run, read, share and delete an instant audit (F1-01, F1-02, F1-08, F1-13,
-- F1-17, F1-18; SP-05, SP-32; step 10 sections 4.1, 4.5, 4.6 and 4.9).
--
-- A member asks for an audit with create_audit; the worker (service role) takes it from state to
-- state and publishes the report; the prospect opens it with shared_audit and nothing but the link.
-- The tables themselves are read-only to people, apart from a workspace's branding.
--
-- An audit's questions, brands, facts, answers' links and extractions live in a project of their
-- own, of kind `audit`, so they use the same tables and rules as a client's. That project is
-- archived from the start: the plan limits, the scheduler, the evidence card and every list already
-- leave archived projects out.

-- The hidden project of an audit ------------------------------------------------------------------

-- A brand workspace still tracks exactly one project (SP-03); its audits' projects do not count.
create or replace function private.enforce_one_project_per_brand_workspace()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_type public.workspace_type;
begin
  if new.kind = 'audit' then
    return new;
  end if;
  if (select auth.uid()) is not null and not private.is_member(new.workspace_id) then
    return new;
  end if;

  select w.type into v_type from public.workspaces w where w.id = new.workspace_id for update;

  if v_type = 'brand' and exists (
    select 1 from public.projects p
    where p.workspace_id = new.workspace_id and p.id <> new.id and p.kind = 'tracking'
  ) then
    raise exception 'A brand workspace holds exactly one project' using hint = 'brand_workspace_has_project';
  end if;

  return new;
end;
$$;

-- An audit's report is frozen, and the worker re-reads its answers itself when it adds the rivals it
-- found, so a change to an audit's brands files no recompute (F3-14 is for tracked projects).
create or replace function private.request_extraction_recompute()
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
    and p.kind = 'tracking'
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

-- Files to remove from storage --------------------------------------------------------------------
-- The database cannot reach R2, so a deleted audit leaves the keys of its files here, and the worker
-- removes them within seconds (section 4.6). Whatever deletes an audit (its own button, or the whole
-- workspace going), its PDF goes too.

create table private.files_to_delete (
  key text primary key check (char_length(key) between 1 and 500),
  requested_at timestamptz not null default now(),
  attempts smallint not null default 0 check (attempts >= 0)
);

alter table private.files_to_delete enable row level security;
revoke all on table private.files_to_delete from public, anon, authenticated;
grant select, update, delete on table private.files_to_delete to service_role;

create function private.queue_audit_files()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into private.files_to_delete (key) values (old.pdf_key) on conflict (key) do nothing;
  return null;
end;
$$;

create trigger audits_queue_files
  after delete on public.audits
  for each row when (old.pdf_key is not null)
  execute function private.queue_audit_files();

-- What an audit costs the plan --------------------------------------------------------------------

-- Refuses without an audit left in the plan's period (step 07 section 4.4); returns the plan's kind.
-- Split from claim_audit, because an audit whose questions were edited first is claimed when it is
-- asked for and counted when it runs.
create function private.require_audit_left(p_workspace_id uuid)
returns public.plan_kind
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_plan record;
  v_period record;
  v_used integer;
begin
  select * into v_plan from private.plan_limits(p_workspace_id);
  perform private.require_current_plan(v_plan.plan_id, v_plan.ended, v_plan.plan_name);

  if v_plan.audits is not null then
    select * into v_period from private.plan_period(p_workspace_id);
    v_used := private.audits_used(p_workspace_id, v_period.period_start, v_period.period_end);
    if v_used >= v_plan.audits then
      raise exception 'Audit limit reached on %', v_plan.plan_name
        using hint = 'limit_audits',
              detail = jsonb_build_object('limit', v_plan.audits, 'used', v_used, 'plan', v_plan.plan_name,
                                          'period_end', v_period.period_end)::text;
    end if;
  end if;
  return v_plan.kind;
end;
$$;

-- Step 07's check before an audit, unchanged: a verified address, an audit left, and the free plans'
-- limits per account and per audited domain (F8-17, S07-06).
create or replace function private.claim_audit(p_workspace_id uuid, p_domain text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  v_domain text := lower(btrim(coalesce(p_domain, '')));
  v_confirmed timestamptz;
  v_kind public.plan_kind;
  v_rates record;
begin
  if uid is null then
    raise exception 'Sign in to start an audit' using errcode = '42501', hint = 'not_signed_in';
  end if;
  if not private.is_member(p_workspace_id) then
    raise exception 'Workspace not found' using errcode = '42501', hint = 'not_member';
  end if;
  if v_domain = '' then
    raise exception 'An audit needs a domain' using errcode = '22023', hint = 'audit_domain';
  end if;

  select u.email_confirmed_at into v_confirmed from auth.users u where u.id = uid;
  if v_confirmed is null then
    raise exception 'Confirm your email address before your first audit' using hint = 'email_not_verified';
  end if;

  perform 1 from public.workspaces w where w.id = p_workspace_id for update;
  v_kind := private.require_audit_left(p_workspace_id);

  if v_kind in ('free', 'trial') then
    select * into v_rates from private.free_audit_limits();
    if (select count(*) from private.free_audits a
        where a.user_id = uid and a.started_at > now() - make_interval(hours => v_rates.window_hours))
        >= v_rates.per_account then
      raise exception 'Too many free audits from this account today' using hint = 'free_audit_rate_account';
    end if;
    if (select count(*) from private.free_audits a
        where a.domain = v_domain and a.started_at > now() - make_interval(hours => v_rates.window_hours))
        >= v_rates.per_domain then
      raise exception 'Too many free audits of this domain today' using hint = 'free_audit_rate_domain';
    end if;
    insert into private.free_audits (workspace_id, user_id, domain) values (p_workspace_id, uid, v_domain);
  end if;
end;
$$;

-- One audit on the meter. The event names no project, so it outlives the audit: deleting a report
-- does not give the audit back. The worker removes it when an audit fails on our side.
create function private.count_audit(p_workspace_id uuid, p_audit_id uuid)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.usage_events (workspace_id, kind, quantity, source)
  values (p_workspace_id, 'audit', 1, 'audit:' || p_audit_id::text)
  on conflict (source) do nothing;
$$;

-- The questions -----------------------------------------------------------------------------------

-- What makes two lists of questions one list, whatever their order: with the settings, the key of
-- the 24-hour reuse (section 4.6).
create function private.audit_questions_key(p_settings_key text, p_questions jsonb)
returns text
language sql
stable
set search_path = ''
as $$
  select encode(sha256(convert_to(p_settings_key || coalesce(jsonb_agg(
    jsonb_build_array(q.value->>'intent', lower(btrim(regexp_replace(q.value->>'text', '\s+', ' ', 'g'))))
    order by lower(btrim(regexp_replace(q.value->>'text', '\s+', ' ', 'g')))
  ), '[]'::jsonb)::text, 'UTF8')), 'hex')
  from jsonb_array_elements(p_questions) as q(value);
$$;

-- Writes the questions an audit asks as its project's prompts. They are paused, so no plan limit and
-- no schedule ever counts them. Doing it again replaces them, unless answers already hang on them.
create function private.set_audit_questions(p_audit_id uuid, p_questions jsonb)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_audit public.audits;
  v_item record;
  v_prompt uuid;
  v_out jsonb := '[]'::jsonb;
begin
  select * into v_audit from public.audits a where a.id = p_audit_id for update;
  if not found then
    raise exception 'Audit not found' using errcode = 'P0002', hint = 'audit_not_found';
  end if;
  if exists (select 1 from public.answer_links l where l.audit_id = p_audit_id) then
    raise exception 'This audit has already been asked' using errcode = '22023', hint = 'audit_state';
  end if;
  delete from public.prompts p where p.project_id = v_audit.project_id;

  for v_item in
    select
      btrim(regexp_replace(coalesce(q.value->>'text', ''), '\s+', ' ', 'g')) as body,
      (q.value->>'intent')::public.prompt_intent as intent,
      coalesce((q.value->>'branded')::boolean, false) as branded
    from jsonb_array_elements(p_questions) with ordinality as q(value, n)
    order by q.n
  loop
    insert into public.prompts (workspace_id, project_id, text, intent, language, country, status, is_branded)
    values (v_audit.workspace_id, v_audit.project_id, v_item.body, v_item.intent, v_audit.language,
            v_audit.market, 'paused', v_item.branded)
    returning id into v_prompt;
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'text', v_item.body, 'intent', v_item.intent, 'branded', v_item.branded, 'prompt_id', v_prompt));
  end loop;

  update public.audits a
  set questions = v_out,
      question_count = jsonb_array_length(v_out),
      questions_key = private.audit_questions_key(a.settings_key, v_out)
  where a.id = p_audit_id;
end;
$$;

-- Asking for an audit (section 4.1, stage 1) -------------------------------------------------------
-- The intake: {domains: [{request_id}], brand_name, category, market, language, rivals: [name],
-- questions: 15 to 25, run_at_once}. Each domain is one of the workspace's checks by step 07's setup
-- job, accepted; every one counts as the prospect's own (F1-17). Returns {audit_id, reused}.

create function public.create_audit(p_workspace_id uuid, p_intake jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  v_brand text := btrim(regexp_replace(coalesce(p_intake->>'brand_name', ''), '\s+', ' ', 'g'));
  v_category text := btrim(regexp_replace(coalesce(p_intake->>'category', ''), '\s+', ' ', 'g'));
  v_market public.market;
  v_language public.language;
  v_count integer;
  v_at_once boolean;
  v_rivals text[];
  v_item jsonb;
  v_check jsonb;
  v_checks jsonb[] := '{}';
  v_hosts text[] := '{}';
  v_key text;
  v_found uuid;
  v_questions jsonb := '[]'::jsonb;
  v_project uuid;
  v_audit uuid;
  v_primary boolean := true;
begin
  if uid is null then
    raise exception 'Sign in to start an audit' using errcode = '42501', hint = 'not_signed_in';
  end if;
  if not private.is_member(p_workspace_id) then
    raise exception 'Workspace not found' using errcode = '42501', hint = 'not_member';
  end if;
  if jsonb_typeof(p_intake) is distinct from 'object'
     or coalesce(p_intake->>'market', '') not in ('IN', 'US', 'UK')
     or coalesce(p_intake->>'language', '') not in ('en', 'hi', 'hinglish')
     or jsonb_typeof(p_intake->'domains') is distinct from 'array'
     or jsonb_array_length(p_intake->'domains') not between 1 and 5
     or jsonb_typeof(coalesce(p_intake->'rivals', '[]'::jsonb)) <> 'array'
     or jsonb_array_length(coalesce(p_intake->'rivals', '[]'::jsonb)) > 5
     or char_length(v_brand) not between 1 and 120
     or char_length(v_category) not between 1 and 120
     or coalesce(p_intake->>'questions', '20') !~ '^(1[5-9]|2[0-5])$'
     or jsonb_typeof(coalesce(p_intake->'run_at_once', 'true'::jsonb)) <> 'boolean' then
    raise exception 'This audit''s details are incomplete' using errcode = '22023', hint = 'audit_invalid';
  end if;
  v_market := (p_intake->>'market')::public.market;
  v_language := (p_intake->>'language')::public.language;
  v_count := coalesce(p_intake->>'questions', '20')::integer;
  v_at_once := coalesce((p_intake->>'run_at_once')::boolean, true);

  -- The rivals typed, each once, in the order given, without the prospect itself.
  select coalesce(array_agg(r.name order by r.n), '{}'::text[]) into v_rivals
  from (
    select distinct on (lower(x.name)) x.name, x.n
    from (
      select btrim(regexp_replace(e.value, '\s+', ' ', 'g')) as name, e.n
      from jsonb_array_elements_text(coalesce(p_intake->'rivals', '[]'::jsonb)) with ordinality as e(value, n)
    ) x
    where x.name <> '' and char_length(x.name) <= 120 and lower(x.name) <> lower(v_brand)
    order by lower(x.name), x.n
  ) r;

  -- Each domain as the worker checked it, never as the browser says it is.
  for v_item in select value from jsonb_array_elements(p_intake->'domains') loop
    v_check := private.accepted_site_check(p_workspace_id, v_item->>'request_id', 'domain');
    if not (v_check->>'host' = any (v_hosts)) then
      v_hosts := array_append(v_hosts, v_check->>'host');
      v_checks := array_append(v_checks, v_check);
    end if;
  end loop;

  v_key := encode(sha256(convert_to(jsonb_build_array(
    'audit:1',
    regexp_replace(v_hosts[1], '^www\.', ''),
    (select coalesce(array_agg(regexp_replace(h.host, '^www\.', '') order by regexp_replace(h.host, '^www\.', '')),
                     '{}'::text[])
     from unnest(v_hosts) as h(host)),
    lower(v_brand),
    lower(v_category),
    v_market,
    v_language,
    (select coalesce(array_agg(lower(r.name) order by lower(r.name)), '{}'::text[]) from unnest(v_rivals) as r(name)),
    v_count
  )::text, 'UTF8')), 'hex');

  -- Locked, so two people asking at once get one audit, and cannot both take the last one.
  perform 1 from public.workspaces w where w.id = p_workspace_id and w.status = 'active' for update;
  if not found then
    raise exception 'This workspace is scheduled for deletion' using hint = 'workspace_closing';
  end if;

  -- The same domain with the same settings within 24 hours shows the earlier results (section 4.6):
  -- the audit that ran or is running, or, for someone who edits the questions first, the draft that
  -- still waits for them.
  select a.id into v_found
  from public.audits a
  where a.workspace_id = p_workspace_id and a.settings_key = v_key and a.state <> 'failed'
    and (a.started_at is not null) = v_at_once
    and coalesce(a.started_at, a.created_at) > now() - interval '24 hours'
  order by coalesce(a.started_at, a.created_at) desc
  limit 1;
  if found then
    return jsonb_build_object('audit_id', v_found, 'reused', true);
  end if;

  -- 40200 and 40210 block new audits until the founders lift the pause (section 4.7).
  if public.collection_paused() then
    raise exception 'New audits are paused' using hint = 'audits_paused';
  end if;

  if not v_at_once then
    if (select count(*) from public.audits a
        where a.workspace_id = p_workspace_id and a.started_at is null and a.state in ('drafting', 'review')
          and a.created_at > now() - interval '24 hours') >= 10 then
      raise exception 'Too many audits wait for their questions' using
        hint = 'audit_drafts',
        detail = jsonb_build_object('limit', 10)::text;
    end if;
    -- Editing starts from the questions of today's earlier audit: run as they are, they show its
    -- results again (run_audit).
    select (
      select jsonb_agg(q.value - 'prompt_id' order by q.n)
      from jsonb_array_elements(a.questions) with ordinality as q(value, n)
    ) into v_questions
    from public.audits a
    where a.workspace_id = p_workspace_id and a.settings_key = v_key and a.state <> 'failed'
      and a.started_at > now() - interval '24 hours'
    order by a.started_at desc
    limit 1;
    v_questions := coalesce(v_questions, '[]'::jsonb);
  end if;

  perform private.claim_audit(p_workspace_id, regexp_replace(v_hosts[1], '^www\.', ''));

  insert into public.projects (workspace_id, brand_name, market, language, status, kind)
  values (p_workspace_id, v_brand, v_market, v_language, 'archived', 'audit')
  returning id into v_project;

  foreach v_check in array v_checks loop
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
    );
    v_primary := false;
  end loop;

  insert into public.brands (workspace_id, project_id, name, role, source)
  values (p_workspace_id, v_project, v_brand, 'client', 'user');
  insert into public.brands (workspace_id, project_id, name, role, source)
  select p_workspace_id, v_project, r.name, 'rival', 'user'
  from unnest(v_rivals) as r(name)
  on conflict do nothing;

  insert into public.audits
    (workspace_id, project_id, created_by, domain, brand_name, category, market, language, rivals,
     question_count, run_at_once, settings_key, questions, started_at)
  values
    (p_workspace_id, v_project, uid, v_hosts[1], v_brand, v_category, v_market, v_language, v_rivals,
     v_count, v_at_once, v_key, v_questions, case when v_at_once then now() end)
  returning id into v_audit;

  if v_at_once then
    perform private.count_audit(p_workspace_id, v_audit);
  end if;
  return jsonb_build_object('audit_id', v_audit, 'reused', false);
end;
$$;

-- Runs an audit whose questions were edited: [{text, intent, branded}], 15 to 25 of them, at least
-- one that does not name the prospect. The same questions as an audit of the last 24 hours show that
-- one, and the draft goes. Pressing the button twice runs it once.
create function public.run_audit(p_audit_id uuid, p_questions jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace uuid;
  v_audit public.audits;
  v_key text;
  v_earlier uuid;
begin
  if (select auth.uid()) is null then
    raise exception 'Sign in to run an audit' using errcode = '42501', hint = 'not_signed_in';
  end if;
  select a.workspace_id into v_workspace from public.audits a where a.id = p_audit_id;
  if v_workspace is null or not private.is_member(v_workspace) then
    raise exception 'Audit not found' using errcode = '42501', hint = 'audit_not_found';
  end if;

  perform 1 from public.workspaces w where w.id = v_workspace and w.status = 'active' for update;
  if not found then
    raise exception 'This workspace is scheduled for deletion' using hint = 'workspace_closing';
  end if;
  select * into v_audit from public.audits a where a.id = p_audit_id for update;
  if not found then
    raise exception 'Audit not found' using errcode = '42501', hint = 'audit_not_found';
  end if;
  if v_audit.state in ('collecting', 'scoring', 'published') then
    return jsonb_build_object('audit_id', v_audit.id, 'reused', false);
  end if;
  if v_audit.state <> 'review' then
    raise exception 'This audit is not ready to run' using errcode = '22023', hint = 'audit_state';
  end if;

  if jsonb_typeof(p_questions) is distinct from 'array'
     or jsonb_array_length(p_questions) not between 15 and 25
     or exists (
       select 1 from jsonb_array_elements(p_questions) as q(value)
       where jsonb_typeof(q.value) <> 'object'
          or char_length(btrim(coalesce(q.value->>'text', ''))) not between 1 and 500
          or coalesce(q.value->>'intent', '') not in ('discovery', 'comparison', 'problem', 'price', 'brand')
          or jsonb_typeof(coalesce(q.value->'branded', 'false'::jsonb)) <> 'boolean'
     )
     or (select count(distinct lower(btrim(regexp_replace(q.value->>'text', '\s+', ' ', 'g'))))
         from jsonb_array_elements(p_questions) as q(value)) <> jsonb_array_length(p_questions)
     or not exists (
       select 1 from jsonb_array_elements(p_questions) as q(value)
       where not coalesce((q.value->>'branded')::boolean, false)
     ) then
    raise exception 'These questions cannot be run' using errcode = '22023', hint = 'audit_questions';
  end if;

  v_key := private.audit_questions_key(v_audit.settings_key, p_questions);
  select a.id into v_earlier
  from public.audits a
  where a.workspace_id = v_workspace and a.settings_key = v_audit.settings_key and a.questions_key = v_key
    and a.id <> v_audit.id and a.state in ('collecting', 'scoring', 'published')
    and a.started_at > now() - interval '24 hours'
  order by a.started_at desc
  limit 1;
  if found then
    delete from public.projects p where p.id = v_audit.project_id;
    return jsonb_build_object('audit_id', v_earlier, 'reused', true);
  end if;

  if public.collection_paused() then
    raise exception 'New audits are paused' using hint = 'audits_paused';
  end if;
  perform private.require_audit_left(v_workspace);
  perform private.set_audit_questions(p_audit_id, p_questions);
  update public.audits a
  set state = 'collecting', started_at = now(), stage_claimed_at = null, stage_attempts = 0
  where a.id = p_audit_id;
  perform private.count_audit(v_workspace, p_audit_id);
  return jsonb_build_object('audit_id', p_audit_id, 'reused', false);
end;
$$;

-- How far it is (F1-19) ---------------------------------------------------------------------------

-- Per engine: answers asked for, come back (whatever they say), ended without one, "no AI Overview"
-- among them, asked again in Live mode, and read. An answer that says nothing has nothing to read.
create function private.audit_counts(p_audit_id uuid)
returns table (
  engine public.engine,
  requested integer,
  answered integer,
  failed integer,
  no_overview integer,
  live integer,
  extracted integer
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    l.engine,
    count(*)::integer,
    count(l.answer_id)::integer,
    (count(*) filter (where l.answer_id is null and t.state = 'failed'))::integer,
    (count(*) filter (where n.status = 'no_ai_overview'))::integer,
    (count(*) filter (where t.live_at is not null))::integer,
    (count(*) filter (
      where n.status <> 'ok' or x.status in ('complete', 'llm_failed', 'llm_unavailable')
    ))::integer
  from public.answer_links l
  join public.tasks t on t.id = l.task_id
  left join public.answers n on n.id = l.answer_id
  left join public.extractions x on x.answer_id = l.answer_id and x.project_id = l.project_id
  where l.audit_id = p_audit_id
  group by l.engine;
$$;

-- What the running page shows, on the database's clock. Null for anyone outside the workspace.
create function public.audit_progress(p_audit_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'state', a.state,
    'questions', case
      when jsonb_array_length(a.questions) > 0 then jsonb_array_length(a.questions)
      else a.question_count
    end,
    'drafted', jsonb_array_length(a.questions) > 0,
    'started_at', a.started_at,
    'published_at', a.published_at,
    'failure', a.failure,
    'timing', a.timing,
    'pdf_state', a.pdf_state,
    'now', now(),
    'engines', coalesce((
      select jsonb_agg(jsonb_build_object(
        'engine', c.engine,
        'requested', c.requested,
        'answered', c.answered,
        'failed', c.failed,
        'no_overview', c.no_overview,
        'live', c.live,
        'extracted', c.extracted
      ) order by c.engine)
      from private.audit_counts(a.id) c
    ), '[]'::jsonb)
  )
  from public.audits a
  where a.id = p_audit_id and private.is_member(a.workspace_id);
$$;

-- The link (F1-13) --------------------------------------------------------------------------------

-- Ninety more days, from today for a link that has expired. Returns the new date.
create function public.extend_audit_link(p_audit_id uuid)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_until timestamptz;
begin
  update public.audits a
  set link_expires_at = greatest(a.link_expires_at, now()) + interval '90 days'
  where a.id = p_audit_id and a.state = 'published' and private.is_member(a.workspace_id)
  returning a.link_expires_at into v_until;
  if not found then
    raise exception 'Audit not found' using errcode = '42501', hint = 'audit_not_found';
  end if;
  return v_until;
end;
$$;

-- What the link opens, for anyone who has it: the frozen report and its branding, or that the link
-- has expired or stopped. Nothing about the workspace, the audit's id or its cost. Null for a link
-- that was never ours.
create function public.shared_audit(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_audit public.audits;
begin
  -- Tokens are 32 random bytes in base64url; anything else is not one.
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{43}$' then
    return null;
  end if;
  select * into v_audit
  from public.audits a
  where a.link_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex') and a.state = 'published';
  if not found then
    return null;
  end if;

  if not exists (select 1 from public.workspaces w where w.id = v_audit.workspace_id and w.status = 'active') then
    return jsonb_build_object('state', 'stopped', 'branding', v_audit.branding);
  end if;
  if v_audit.link_expires_at <= now() then
    return jsonb_build_object('state', 'expired', 'branding', v_audit.branding,
                              'expired_at', v_audit.link_expires_at);
  end if;
  return jsonb_build_object(
    'state', 'live',
    'report', v_audit.report,
    'branding', v_audit.branding,
    'published_at', v_audit.published_at,
    'expires_at', v_audit.link_expires_at,
    'pdf', v_audit.pdf_state
  );
end;
$$;

-- Counts one view. The page sends it once it is on a person's screen, so link previews and the PDF
-- printer are not counted, and neither are the workspace's own members.
create function public.count_audit_view(p_token text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{43}$' then
    return;
  end if;
  update public.audits a
  set link_views = a.link_views + 1, last_viewed_at = now()
  where a.link_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
    and a.state = 'published' and a.link_expires_at > now()
    and not private.is_member(a.workspace_id);
end;
$$;

-- Asks for the PDF again after printing it failed.
create function public.request_audit_pdf(p_audit_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.audits a
    where a.id = p_audit_id and a.state = 'published' and private.is_member(a.workspace_id)
  ) then
    raise exception 'Audit not found' using errcode = '42501', hint = 'audit_not_found';
  end if;
  update public.audits a
  set pdf_state = 'pending', pdf_attempts = 0, pdf_claimed_at = null
  where a.id = p_audit_id and a.pdf_state in ('none', 'failed');
end;
$$;

-- Becoming a client -------------------------------------------------------------------------------

-- Notes the client project that "Start tracking this brand" made from an audit.
create function public.track_audit(p_audit_id uuid, p_project_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.audits a
  set tracked_project_id = p_project_id
  where a.id = p_audit_id and a.state = 'published' and private.is_member(a.workspace_id)
    and exists (
      select 1 from public.projects p
      where p.id = p_project_id and p.workspace_id = a.workspace_id and p.kind = 'tracking'
    );
  if not found then
    raise exception 'Audit not found' using errcode = '42501', hint = 'audit_not_found';
  end if;
end;
$$;

-- Deleting an audit (sections 4.6 and 4.9) --------------------------------------------------------
-- For Owners and Admins, and the person who ran it: the report, its link and PDF, the questions, the
-- extractions and the links to the answers go at once, and so do the answers nobody else's project
-- uses, with their raw files. What it cost us moves to the audit's usage event, which stays, and the
-- deletion is written to the workspace's audit log (SP-32). An audit that is still running is
-- finished within ten minutes, so it is not deleted half-way.

create function public.delete_audit(p_audit_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_audit public.audits;
  v_answers uuid[];
  v_tasks uuid[];
  v_cost bigint;
begin
  select * into v_audit from public.audits a where a.id = p_audit_id for update;
  if not found or not private.is_member(v_audit.workspace_id) then
    raise exception 'Audit not found' using errcode = '42501', hint = 'audit_not_found';
  end if;
  if not private.is_admin(v_audit.workspace_id) and v_audit.created_by is distinct from (select auth.uid()) then
    raise exception 'Only Owners, Admins and the person who ran it can delete an audit'
      using errcode = '42501', hint = 'audit_not_yours';
  end if;
  if v_audit.started_at is not null and v_audit.state in ('drafting', 'collecting', 'scoring') then
    raise exception 'This audit is still running' using errcode = '22023', hint = 'audit_running';
  end if;

  select coalesce(array_agg(distinct l.answer_id) filter (where l.answer_id is not null), '{}'::uuid[]),
         coalesce(array_agg(distinct l.task_id), '{}'::uuid[])
    into v_answers, v_tasks
  from public.answer_links l
  where l.audit_id = p_audit_id;

  select coalesce(sum(u.cost_micros), 0) into v_cost
  from public.usage_events u
  where u.project_id = v_audit.project_id;
  update public.usage_events u
  set cost_micros = u.cost_micros + v_cost
  where u.source = 'audit:' || p_audit_id::text;

  perform private.audit(v_audit.workspace_id, 'audit.deleted', 'audit', p_audit_id::text,
    jsonb_build_object('brand', v_audit.brand_name, 'domain', v_audit.domain));

  -- The audit, its questions, brands, facts, links, extractions and usage go with its project.
  delete from public.projects p where p.id = v_audit.project_id;

  with gone as (
    delete from public.answers n
    where n.id = any (v_answers)
      and not exists (select 1 from public.answer_links l where l.answer_id = n.id)
      and not exists (select 1 from public.extractions x where x.answer_id = n.id)
      and not exists (select 1 from public.usage_events u where u.answer_id = n.id)
    returning n.raw_object_key
  )
  insert into private.files_to_delete (key)
  select distinct g.raw_object_key from gone g where g.raw_object_key is not null
  on conflict (key) do nothing;

  -- The requests hold the questions too. A retried request is named by its retry, so it goes with it,
  -- and stays with one that another project still needs.
  delete from public.tasks t
  where (t.id = any (v_tasks) or t.id in (select r.retry_of from public.tasks r where r.id = any (v_tasks)))
    and not exists (select 1 from public.answer_links l where l.task_id = t.id)
    and not exists (select 1 from public.answers n where n.task_id = t.id)
    and not exists (
      select 1 from public.tasks r
      where r.retry_of = t.id
        and (r.id <> all (v_tasks)
          or exists (select 1 from public.answer_links l where l.task_id = r.id)
          or exists (select 1 from public.answers n where n.task_id = r.id))
    );
end;
$$;

-- The founders' timing log (sections 4.1, 4.8 and 8; Gate 1) --------------------------------------

create function public.admin_audits()
returns table (
  id uuid,
  workspace_name text,
  domain text,
  brand_name text,
  market public.market,
  language public.language,
  questions integer,
  state public.audit_state,
  failure text,
  created_at timestamptz,
  started_at timestamptz,
  published_at timestamptz,
  timing jsonb,
  answers_requested integer,
  answers_returned integer,
  cost_micros bigint,
  currency text,
  pdf_bytes integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_platform_admin() then
    raise exception 'Only the founders can see every audit' using errcode = '42501', hint = 'not_founder';
  end if;
  return query
    select a.id, w.name, a.domain, a.brand_name, a.market, a.language, a.question_count::integer, a.state,
           a.failure, a.created_at, a.started_at, a.published_at, a.timing, a.answers_requested::integer,
           a.answers_returned::integer, a.cost_micros, a.currency, a.pdf_bytes
    from public.audits a
    join public.workspaces w on w.id = a.workspace_id
    order by a.created_at desc, a.id
    limit 100;
end;
$$;

-- A workspace's branding --------------------------------------------------------------------------

create function private.tidy_workspace_branding()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.display_name := nullif(btrim(regexp_replace(new.display_name, '\s+', ' ', 'g')), '');
  new.footer := nullif(btrim(regexp_replace(new.footer, '\s+', ' ', 'g')), '');
  new.cta_label := nullif(btrim(regexp_replace(new.cta_label, '\s+', ' ', 'g')), '');
  new.cta_url := nullif(btrim(new.cta_url), '');
  new.accent := nullif(lower(btrim(new.accent)), '');
  new.logo := nullif(btrim(new.logo), '');
  new.updated_by := (select auth.uid());
  new.updated_at := now();
  return new;
end;
$$;

create trigger workspace_branding_tidy
  before insert or update on public.workspace_branding
  for each row execute function private.tidy_workspace_branding();

-- Privileges --------------------------------------------------------------------------------------

revoke all on function
  private.queue_audit_files(),
  private.require_audit_left(uuid),
  private.count_audit(uuid, uuid),
  private.audit_questions_key(text, jsonb),
  private.set_audit_questions(uuid, jsonb),
  private.audit_counts(uuid),
  private.tidy_workspace_branding()
from public, anon, authenticated;

-- The worker writes a drafted audit's questions and reads how far each audit is.
grant execute on function private.set_audit_questions(uuid, jsonb), private.audit_counts(uuid) to service_role;

revoke all on function
  public.create_audit(uuid, jsonb),
  public.run_audit(uuid, jsonb),
  public.audit_progress(uuid),
  public.extend_audit_link(uuid),
  public.shared_audit(text),
  public.count_audit_view(text),
  public.request_audit_pdf(uuid),
  public.track_audit(uuid, uuid),
  public.delete_audit(uuid),
  public.admin_audits()
from public, anon, authenticated;

grant execute on function
  public.create_audit(uuid, jsonb),
  public.run_audit(uuid, jsonb),
  public.audit_progress(uuid),
  public.extend_audit_link(uuid),
  public.request_audit_pdf(uuid),
  public.track_audit(uuid, uuid),
  public.delete_audit(uuid),
  public.admin_audits()
to authenticated, service_role;

-- The two the public link uses.
grant execute on function public.shared_audit(text), public.count_audit_view(text) to anon, authenticated;

revoke all on table public.audits, public.workspace_branding from anon, authenticated;

-- An audit as its screens show it: no cost, no keys, nothing of the worker's bookkeeping. The link's
-- token is there, since any member may copy the link.
grant select (
  id, workspace_id, project_id, created_by, created_at, domain, brand_name, category, market, language,
  rivals, question_count, run_at_once, questions, state, started_at, closed_at, published_at, failed_at,
  failure, timing, answers_requested, answers_returned, report, branding, link_token, link_expires_at,
  link_views, last_viewed_at, pdf_state, pdf_bytes, tracked_project_id
) on table public.audits to authenticated;

grant select on table public.workspace_branding to authenticated;
grant insert (workspace_id, display_name, accent, logo, footer, cta_label, cta_url)
  on table public.workspace_branding to authenticated;
grant update (display_name, accent, logo, footer, cta_label, cta_url)
  on table public.workspace_branding to authenticated;

-- Row-level security ------------------------------------------------------------------------------

alter table public.audits enable row level security;
alter table public.workspace_branding enable row level security;

create policy "members read their audits" on public.audits
  for select to authenticated using (private.is_member(workspace_id));

create policy "members read their branding" on public.workspace_branding
  for select to authenticated using (private.is_member(workspace_id));
create policy "owners and admins add branding" on public.workspace_branding
  for insert to authenticated with check (private.is_admin(workspace_id));
create policy "owners and admins change branding" on public.workspace_branding
  for update to authenticated
  using (private.is_admin(workspace_id))
  with check (private.is_admin(workspace_id));
