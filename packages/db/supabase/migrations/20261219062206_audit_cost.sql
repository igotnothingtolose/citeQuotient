-- Step 10: an audit's cost counts every request it was charged for (F1-18, section 4.8).
--
-- DataForSEO charges for a request when it is posted, but a request only reached an audit's cost with
-- its answer. The requests of an engine that stayed silent, and the first try of a question that was
-- asked again after a search error, were paid for and left out, while DataForSEO's dashboard shows
-- them. One function now says what an audit cost; publishing, stopping and deleting one all use it.

create function private.audit_cost(p_audit_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select (
    -- Its answers, its pages and its model calls.
    coalesce((
      select sum(u.cost_micros)
      from public.usage_events u
      where u.project_id = (select a.project_id from public.audits a where a.id = p_audit_id)
    ), 0)
    -- Its requests that brought no answer, and the tries before a retry. One that several audits or
    -- checks wait for is split between them, as an answer is.
    + coalesce((
      select sum(
        (case when l.answer_id is null then t.cost_micros else 0 end + coalesce(f.cost_micros, 0))
        / (select count(*) from public.answer_links o where o.task_id = t.id)
      )
      from public.answer_links l
      join public.tasks t on t.id = l.task_id
      left join public.tasks f on f.id = t.retry_of
      where l.audit_id = p_audit_id
    ), 0)
  )::bigint;
$$;

-- Deleting an audit: as before, but what moves to the usage event that stays is the whole cost.
create or replace function public.delete_audit(p_audit_id uuid)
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

  v_cost := private.audit_cost(p_audit_id);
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

-- The founders' list says what the models cost, so that the rest can be held against DataForSEO's
-- dashboard (section 8). A function's columns cannot change, so it is made again.
drop function public.admin_audits();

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
  model_micros bigint,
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
           a.answers_returned::integer, a.cost_micros,
           coalesce((
             select sum(u.cost_micros) from public.usage_events u
             where u.project_id = a.project_id and u.kind = 'llm_call'
           ), 0)::bigint,
           a.currency, a.pdf_bytes
    from public.audits a
    join public.workspaces w on w.id = a.workspace_id
    order by a.created_at desc, a.id
    limit 100;
end;
$$;

revoke all on function private.audit_cost(uuid), public.admin_audits() from public, anon, authenticated;
grant execute on function private.audit_cost(uuid) to service_role;
grant execute on function public.admin_audits() to authenticated, service_role;
