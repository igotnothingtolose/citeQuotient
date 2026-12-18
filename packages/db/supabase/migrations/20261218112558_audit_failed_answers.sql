-- Step 10: an answer that failed twice is not one that came back (F1-08, F1-15, DR-02).
--
-- DataForSEO's search errors are retried once; the second one is stored as an answer with the status
-- "error" so the task is settled (step 04). The audit's counts took it for an answer, so the running
-- page and the list could say 238 of 240 where the report, whose coverage comes from the metric
-- layer, says 236. Here it counts as failed, as the report counts it.

create or replace function private.audit_counts(p_audit_id uuid)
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
    (count(*) filter (where n.status <> 'error'))::integer,
    (count(*) filter (where n.status = 'error' or (n.id is null and t.state = 'failed')))::integer,
    (count(*) filter (where n.status = 'no_ai_overview'))::integer,
    (count(*) filter (where t.live_at is not null))::integer,
    (count(*) filter (
      where n.status in ('no_answer', 'no_ai_overview')
        or (n.status = 'ok' and x.status in ('complete', 'llm_failed', 'llm_unavailable'))
    ))::integer
  from public.answer_links l
  join public.tasks t on t.id = l.task_id
  left join public.answers n on n.id = l.answer_id
  left join public.extractions x on x.answer_id = l.answer_id and x.project_id = l.project_id
  where l.audit_id = p_audit_id
  group by l.engine;
$$;
