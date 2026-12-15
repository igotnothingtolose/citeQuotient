-- Step 04: who may read the collection pipeline's tables (SP-05, SP-16, SP-31; step 04 sections 4.6
-- to 4.8).
--
-- Answers are shared across customers, so they carry no workspace: a signed-in person reads an
-- answer only when one of their own workspaces links to it. Nothing they can read names another
-- workspace's links, the task behind an answer, its raw file or its cost (a cost split would reveal
-- sharing). Tasks, the page cache and robots.txt cache are for the workers alone (service role).
-- The operations tables are for the founders, listed in `platform_admins`.

-- Helpers -----------------------------------------------------------------------------------------

create function private.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.platform_admins a where a.user_id = (select auth.uid()));
$$;

-- True when one of the caller's active workspaces links to the answer.
create function private.can_read_answer(p_answer_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.answer_links l
    join public.members m on m.workspace_id = l.workspace_id
    where l.answer_id = p_answer_id and m.user_id = (select auth.uid()) and m.status = 'active'
  );
$$;

revoke all on function private.is_platform_admin(), private.can_read_answer(uuid) from public;
grant execute on function private.is_platform_admin(), private.can_read_answer(uuid) to authenticated, service_role;

-- Founders' actions from /admin -------------------------------------------------------------------
-- The web app cannot reach the workers' Redis, so a decision is written here and the monitor job
-- applies it to the queue (decision S04-08).

create function public.request_dead_letter_action(p_id uuid, p_action text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.is_platform_admin() then
    raise exception 'Only the founders can act on dead letters' using errcode = '42501';
  end if;
  if p_action is null or p_action not in ('retry', 'discard') then
    raise exception 'The action must be retry or discard' using errcode = '22023';
  end if;
  update public.dead_letters
  set state = case p_action
        when 'retry' then 'retry_requested'::public.dead_letter_state
        else 'discard_requested'::public.dead_letter_state
      end,
      requested_by = (select auth.uid()),
      requested_at = now()
  where id = p_id and state = 'dead';
  if not found then
    raise exception 'That dead letter is not waiting for a decision' using errcode = 'P0002';
  end if;
end;
$$;

-- Lifts the pause that a 40200 or 40210 put on every submission, once the balance is topped up.
create function public.resume_submissions()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.is_platform_admin() then
    raise exception 'Only the founders can resume submissions' using errcode = '42501';
  end if;
  delete from public.ops_flags where key = 'submissions_paused';
  update public.ops_alerts set resolved_at = now()
  where kind in ('payment_required', 'ip_not_allowed') and resolved_at is null;
end;
$$;

create function public.resolve_ops_alert(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.is_platform_admin() then
    raise exception 'Only the founders can resolve alerts' using errcode = '42501';
  end if;
  update public.ops_alerts set resolved_at = now() where id = p_id and resolved_at is null;
end;
$$;

-- Whether new submissions are paused, for step 10, which blocks new audits while they are. It
-- tells a caller nothing but yes or no.
create function public.collection_paused()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.ops_flags f where f.key = 'submissions_paused');
$$;

revoke all on function
  public.request_dead_letter_action(uuid, text),
  public.resume_submissions(),
  public.resolve_ops_alert(uuid),
  public.collection_paused()
from public, anon, authenticated;

grant execute on function
  public.request_dead_letter_action(uuid, text),
  public.resume_submissions(),
  public.resolve_ops_alert(uuid),
  public.collection_paused()
to authenticated, service_role;

-- Table privileges --------------------------------------------------------------------------------

revoke all on table
  public.tasks, public.answers, public.checks, public.answer_links, public.usage_events,
  public.pages, public.page_fetches, public.robots_cache, public.platform_admins, public.ops_flags,
  public.ops_alerts, public.ops_snapshots, public.dead_letters
from anon, authenticated;

-- The answer record as F3's evidence view shows it: no task, cache key, raw file or cost.
grant select (
  id, provider, engine, model_label, location_code, language_code, device, captured_at, prompt_text,
  run_index, status, markdown, citations, fanout_queries, provider_brand_entities, local_businesses,
  searched_domains, check_url, created_at
) on table public.answers to authenticated;

-- A workspace's own links: which answer each run of each check (or audit) received.
grant select (
  id, workspace_id, project_id, prompt_version_id, check_id, audit_id, engine, run_index, answer_id,
  answered_at, created_at
) on table public.answer_links to authenticated;

grant select on table public.checks to authenticated;

-- Usage for the meter: counts, never the cost split.
grant select (id, workspace_id, project_id, kind, quantity, occurred_at) on table public.usage_events to authenticated;

grant select on table public.platform_admins to authenticated;
grant select on table public.ops_flags, public.ops_alerts, public.ops_snapshots, public.dead_letters to authenticated;

-- Row-level security ------------------------------------------------------------------------------
-- Tables without a policy for `authenticated` (tasks, pages, page_fetches, robots_cache) refuse
-- every row to the Data API; the workers use the service connection.

alter table public.tasks enable row level security;
alter table public.answers enable row level security;
alter table public.checks enable row level security;
alter table public.answer_links enable row level security;
alter table public.usage_events enable row level security;
alter table public.pages enable row level security;
alter table public.page_fetches enable row level security;
alter table public.robots_cache enable row level security;
alter table public.platform_admins enable row level security;
alter table public.ops_flags enable row level security;
alter table public.ops_alerts enable row level security;
alter table public.ops_snapshots enable row level security;
alter table public.dead_letters enable row level security;

create policy "members read answers their workspaces link to" on public.answers
  for select to authenticated using (private.can_read_answer(id));

create policy "members read their answer links" on public.answer_links
  for select to authenticated using (private.is_member(workspace_id));

create policy "members read their checks" on public.checks
  for select to authenticated using (private.is_member(workspace_id));

create policy "members read their usage" on public.usage_events
  for select to authenticated using (private.is_member(workspace_id));

create policy "founders see that they are founders" on public.platform_admins
  for select to authenticated using (user_id = (select auth.uid()));

create policy "founders read switches" on public.ops_flags
  for select to authenticated using (private.is_platform_admin());
create policy "founders read alerts" on public.ops_alerts
  for select to authenticated using (private.is_platform_admin());
create policy "founders read snapshots" on public.ops_snapshots
  for select to authenticated using (private.is_platform_admin());
create policy "founders read dead letters" on public.dead_letters
  for select to authenticated using (private.is_platform_admin());
