-- Step 12: source gaps and the fix list (F5-02 to F5-12, SP-05).
--
-- Members read their project's sources, site checks and fixes. The worker counts the answers, reads
-- the pages and writes the briefs; a person's changes go through the functions below, which hold to
-- the rules of the fix list: a fix is watched from the day it is marked done, "Won" needs evidence of
-- a rise beyond normal swing or a person's note (F5-11), and each brief and page a person asks for
-- costs money, so an hour takes only so many.

-- The owner of a fix is a member of its workspace. When the member leaves, the role stays and the link
-- goes: Drizzle cannot name the one column to clear, so the reference is written here.
alter table public.fixes
  add constraint fixes_owner_fk foreign key (workspace_id, owner_id)
  references public.members (workspace_id, user_id) on delete set null (owner_id);

-- The rules, in one place -------------------------------------------------------------------------

-- The workspace of a tracked project the caller may work in. Everyone else is refused, the same way
-- whether the project exists or not.
create function private.sources_workspace(p_project_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_workspace uuid;
  v_open boolean;
begin
  if (select auth.uid()) is null then
    raise exception 'Not signed in' using errcode = '42501', hint = 'not_signed_in';
  end if;
  select p.workspace_id, p.status <> 'archived' and w.status = 'active'
  into v_workspace, v_open
  from public.projects p
  join public.workspaces w on w.id = p.workspace_id
  where p.id = p_project_id and p.kind = 'tracking';
  if v_workspace is null or not private.is_member(v_workspace) then
    raise exception 'Not a member of this project''s workspace' using errcode = '42501', hint = 'not_member';
  end if;
  if not v_open then
    raise exception 'This project is archived, or its workspace is scheduled for deletion'
      using hint = 'project_closed';
  end if;
  return v_workspace;
end;
$$;

-- What people of one workspace may ask for in an hour: plenty for work by hand, and a bound on what a
-- script left running could spend (a brief costs about $0.018, a site check about $0.006).
create function private.source_request_limit(p_kind public.source_request_kind)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case p_kind when 'page_check' then 60 when 'site_check' then 10 else 60 end;
$$;

-- Files a person's request, or joins the open one for the same page, site or brief. Each costs money, so
-- a workspace without a plan, or whose trial or pilot has ended, is refused as it is for a new project.
create function private.file_source_request(
  p_workspace_id uuid,
  p_project_id uuid,
  p_kind public.source_request_kind,
  p_page_id uuid,
  p_fix_id uuid,
  p_fresh boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_limit integer := private.source_request_limit(p_kind);
  v_plan record;
begin
  select l.plan_id, l.plan_name, l.ended into v_plan from private.plan_limits(p_workspace_id) l;
  perform private.require_current_plan(v_plan.plan_id, v_plan.ended, v_plan.plan_name);
  -- A workspace's requests are counted one at a time, so two at once cannot both take the last place.
  perform pg_advisory_xact_lock(hashtextextended('source_requests:' || p_workspace_id::text, 0));
  if (
    select count(*) from public.source_requests r
    where r.workspace_id = p_workspace_id
      and r.kind = p_kind
      and r.requested_by is not null
      and r.created_at > now() - interval '1 hour'
  ) >= v_limit then
    raise exception 'Too many requests in the last hour' using
      errcode = '22023',
      hint = 'source_rate',
      detail = json_build_object('kind', p_kind, 'limit', v_limit)::text;
  end if;
  insert into public.source_requests (workspace_id, project_id, kind, page_id, fix_id, fresh, requested_by)
  values (p_workspace_id, p_project_id, p_kind, p_page_id, p_fix_id, p_fresh, (select auth.uid()))
  on conflict do nothing;
  -- The schedule's request was waiting already: a person who wants it read again now gets that.
  if not found and p_fresh then
    update public.source_requests r
    set fresh = true
    where r.project_id = p_project_id
      and r.kind = p_kind
      and r.page_id is not distinct from p_page_id
      and r.state = 'pending';
  end if;
end;
$$;

-- Sets the questions of a fix, each a current question of its project. Every engine, or none named, is
-- kept as null: "all engines" stays true when an engine is added.
create function private.set_fix_targets(p_fix public.fixes, p_targets jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if jsonb_typeof(p_targets) is distinct from 'array' or jsonb_array_length(p_targets) > 200 then
    raise exception 'The target questions must be a list' using errcode = '22023', hint = 'fix_targets';
  end if;
  delete from public.fix_targets t where t.fix_id = p_fix.id;
  begin
    insert into public.fix_targets (fix_id, prompt_id, project_id, workspace_id, engines)
    select p_fix.id, q.id, p_fix.project_id, p_fix.workspace_id,
      case
        when cardinality(t.engines) between 1 and cardinality(enum_range(null::public.engine)) - 1
          then t.engines
      end
    from jsonb_to_recordset(p_targets) as t(prompt_id uuid, engines public.engine[])
    join public.prompts q
      on q.id = t.prompt_id and q.project_id = p_fix.project_id and q.superseded_at is null;
    get diagnostics v_count = row_count;
  exception when invalid_text_representation or unique_violation then
    v_count := -1;
  end;
  if v_count <> jsonb_array_length(p_targets) then
    raise exception 'A target question is not a current question of this project'
      using errcode = '22023', hint = 'fix_targets';
  end if;
end;
$$;

-- A fix's title and page as a person types them; refuses what the table would refuse, with a reason.
create function private.fix_title(p_title text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_title text := btrim(regexp_replace(coalesce(p_title, ''), '\s+', ' ', 'g'));
begin
  if char_length(v_title) not between 1 and 200 then
    raise exception 'A fix needs a title of 1 to 200 characters' using errcode = '22023', hint = 'fix_title';
  end if;
  return v_title;
end;
$$;

create function private.fix_page_url(p_url text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_url text := nullif(btrim(coalesce(p_url, '')), '');
begin
  if char_length(v_url) > 2000 or v_url !~ '^https?://[^[:space:]]+$' then
    raise exception 'A fix''s page is a web address' using errcode = '22023', hint = 'fix_page';
  end if;
  return v_url;
end;
$$;

-- The caller's fix, locked for the change that follows.
create function private.fix_to_change(p_fix_id uuid)
returns public.fixes
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_fix public.fixes;
begin
  select f.* into v_fix from public.fixes f where f.id = p_fix_id;
  perform private.sources_workspace(v_fix.project_id);
  select f.* into v_fix from public.fixes f where f.id = p_fix_id for update;
  return v_fix;
end;
$$;

-- The fix list ------------------------------------------------------------------------------------

-- Adds a fix and asks for its brief (F5-09, F5-10): from a cited page that lists rivals, or a
-- person's own. Returns the fix.
create function public.create_fix(
  p_project_id uuid,
  p_type text,
  p_title text,
  p_targets jsonb default '[]'::jsonb,
  p_page_id uuid default null,
  p_page_url text default null,
  p_owner_role text default null,
  p_owner_id uuid default null,
  p_due_on date default null,
  p_notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace uuid := private.sources_workspace(p_project_id);
  v_title text := private.fix_title(p_title);
  v_url text := private.fix_page_url(p_page_url);
  v_role text := nullif(btrim(coalesce(p_owner_role, '')), '');
  v_fix public.fixes;
begin
  if p_type is null or p_type <> all (enum_range(null::public.fix_type)::text[]) then
    raise exception 'Unknown type of fix' using errcode = '22023', hint = 'fix_type';
  end if;
  if char_length(v_role) > 60 or (
    p_owner_id is not null and not exists (
      select 1 from public.members m
      where m.workspace_id = v_workspace and m.user_id = p_owner_id and m.status = 'active'
    )
  ) then
    raise exception 'The owner is a role in a few words, or a member of the workspace'
      using errcode = '22023', hint = 'fix_owner';
  end if;
  if char_length(p_notes) > 4000 then
    raise exception 'Notes take up to 4,000 characters' using errcode = '22023', hint = 'fix_notes';
  end if;
  if p_page_id is not null then
    select s.url into v_url from public.source_pages s
    where s.id = p_page_id and s.project_id = p_project_id and s.class in ('third_party', 'community');
    if not found then
      raise exception 'That page is not one this project''s answers cite'
        using errcode = '22023', hint = 'fix_page';
    end if;
    if exists (select 1 from public.fixes f where f.source_page_id = p_page_id and f.status <> 'won') then
      raise exception 'A fix for that page is in the list already' using errcode = '22023', hint = 'fix_exists';
    end if;
  end if;

  insert into public.fixes (
    workspace_id, project_id, type, title, page_url, source_page_id,
    owner_role, owner_id, due_on, notes, created_by
  )
  values (
    v_workspace, p_project_id, p_type::public.fix_type, v_title, v_url, p_page_id,
    v_role, p_owner_id, p_due_on, coalesce(p_notes, ''), (select auth.uid())
  )
  returning * into v_fix;
  perform private.set_fix_targets(v_fix, p_targets);
  perform private.file_source_request(v_workspace, p_project_id, 'brief', null, v_fix.id, false);
  perform private.audit(v_workspace, 'fix.created', 'fix', v_fix.id::text,
    jsonb_build_object('title', v_title, 'type', p_type));
  return v_fix.id;
exception
  -- Two people adding the same page at the same moment.
  when unique_violation then
    raise exception 'A fix for that page is in the list already' using errcode = '22023', hint = 'fix_exists';
end;
$$;

-- Changes what a fix says. Its questions are settled once it is done: choosing them after the numbers
-- are in would choose the result (F5-12).
create function public.update_fix(
  p_fix_id uuid,
  p_title text,
  p_page_url text,
  p_due_on date,
  p_notes text,
  p_targets jsonb default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_fix public.fixes := private.fix_to_change(p_fix_id);
begin
  if char_length(p_notes) > 4000 then
    raise exception 'Notes take up to 4,000 characters' using errcode = '22023', hint = 'fix_notes';
  end if;
  if p_targets is not null then
    if v_fix.done_at is not null then
      raise exception 'The questions of a fix are settled once it is done'
        using errcode = '22023', hint = 'fix_targets_settled';
    end if;
    perform private.set_fix_targets(v_fix, p_targets);
  end if;
  update public.fixes f
  set title = private.fix_title(p_title),
    -- The page of a fix that came from a cited page is that page.
    page_url = case when f.source_page_id is null then private.fix_page_url(p_page_url) else f.page_url end,
    due_on = p_due_on,
    notes = coalesce(p_notes, '')
  where f.id = v_fix.id;
end;
$$;

-- Moves a fix (F5-09, F5-11). Marked done, its questions are watched from now. "Won" is a person's to
-- say: with the evidence behind it, or with a note that says why without. Taken back to work, it is
-- watched again from the next time it is done.
create function public.set_fix_status(p_fix_id uuid, p_status text, p_note text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_fix public.fixes := private.fix_to_change(p_fix_id);
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if p_status is null or p_status <> all (enum_range(null::public.fix_status)::text[]) then
    raise exception 'Unknown status' using errcode = '22023', hint = 'fix_status';
  end if;
  if p_status = v_fix.status::text then
    return;
  end if;
  if char_length(v_note) > 1000 then
    raise exception 'The note takes up to 1,000 characters' using errcode = '22023', hint = 'fix_note';
  end if;
  if p_status = 'won' and v_note is null and not v_fix.won_supported then
    raise exception '"Won" needs evidence of a rise beyond normal swing, or a note'
      using errcode = '22023', hint = 'note_needed';
  end if;

  if p_status in ('todo', 'in_progress') then
    update public.fixes f
    set status = p_status::public.fix_status,
      done_at = null, won_at = null, won_by = null, won_note = null,
      evidence = null, evidence_at = null, won_supported = false, dismissed_weeks = null
    where f.id = v_fix.id;
  elsif p_status = 'done' then
    -- Back from "Won", the fix was done when it was done.
    update public.fixes f
    set status = 'done', done_at = coalesce(f.done_at, now()), won_at = null, won_by = null, won_note = null
    where f.id = v_fix.id;
  else
    update public.fixes f
    set status = 'won', done_at = coalesce(f.done_at, now()),
      won_at = now(), won_by = (select auth.uid()), won_note = v_note
    where f.id = v_fix.id;
  end if;
  perform private.audit(v_fix.workspace_id, 'fix.status_changed', 'fix', v_fix.id::text,
    jsonb_strip_nulls(jsonb_build_object(
      'title', v_fix.title,
      'from', v_fix.status,
      'to', p_status,
      'evidence', case when p_status = 'won' then v_fix.won_supported end,
      'note', case when p_status = 'won' then v_note end
    )));
exception
  -- A newer fix for the same page or finding is under way.
  when unique_violation then
    raise exception 'A newer fix for the same page is in the list' using errcode = '22023', hint = 'fix_exists';
end;
$$;

-- "Not yet": the suggestion goes until another week of answers is in.
create function public.dismiss_fix_suggestion(p_fix_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_fix public.fixes := private.fix_to_change(p_fix_id);
begin
  update public.fixes f
  set dismissed_weeks = coalesce((f.evidence #>> '{after,weeks}')::smallint, 0)
  where f.id = v_fix.id and f.status = 'done';
end;
$$;

create function public.request_fix_brief(p_fix_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_fix public.fixes := private.fix_to_change(p_fix_id);
begin
  perform private.file_source_request(v_fix.workspace_id, v_fix.project_id, 'brief', null, v_fix.id, false);
end;
$$;

-- An edited question's new version takes the old one's place in the fixes that target it.
create function private.move_fix_targets()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.fix_targets t set prompt_id = new.id where t.prompt_id = new.supersedes_id;
  return null;
end;
$$;

create trigger prompts_move_fix_targets
  after insert on public.prompts
  for each row when (new.supersedes_id is not null)
  execute function private.move_fix_targets();

-- Pages -------------------------------------------------------------------------------------------

-- A person's word that a page names the client, under another spelling or only in a logo (F5-05), or
-- that word taken back, after which the page is read again.
create function public.mark_page_names_us(p_page_id uuid, p_names boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_page public.source_pages;
  v_workspace uuid;
begin
  select s.* into v_page from public.source_pages s where s.id = p_page_id;
  v_workspace := private.sources_workspace(v_page.project_id);
  if v_page.class not in ('third_party', 'community') then
    raise exception 'Only a page of somebody else''s can be marked' using errcode = '22023', hint = 'page_class';
  end if;

  if coalesce(p_names, false) then
    update public.source_pages s
    set verdict = 'names_you', decided_by = 'person', checked_at = now(), recheck_at = null,
      reason = null, snippet = null, payment_note = null,
      resolved_at = case when s.gap_since is not null then now() end,
      names_us_at = now(), names_us_by = (select auth.uid())
    where s.id = p_page_id and s.names_us_at is null;
  else
    update public.source_pages s
    set verdict = null, decided_by = null, checked_at = null, recheck_at = null, brands_key = null,
      reason = null, snippet = null, payment_note = null, resolved_at = null,
      names_us_at = null, names_us_by = null
    where s.id = p_page_id and s.names_us_at is not null;
  end if;
  if not found then
    return;
  end if;
  if not coalesce(p_names, false) then
    perform private.file_source_request(v_workspace, v_page.project_id, 'page_check', p_page_id, null, false);
  end if;
  perform private.audit(v_workspace,
    case when p_names then 'page.marked_names_client' else 'page.mark_removed' end,
    'page', p_page_id::text, jsonb_build_object('url', v_page.url));
end;
$$;

-- Reads a page again now (F5-04). A page a person marked is not read while the mark stands.
create function public.request_page_check(p_page_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_page public.source_pages;
  v_workspace uuid;
begin
  select s.* into v_page from public.source_pages s where s.id = p_page_id;
  v_workspace := private.sources_workspace(v_page.project_id);
  if v_page.class not in ('third_party', 'community') or v_page.names_us_at is not null then
    raise exception 'This page is not checked' using errcode = '22023', hint = 'page_class';
  end if;
  perform private.file_source_request(v_workspace, v_page.project_id, 'page_check', p_page_id, null, true);
end;
$$;

-- Checks the client's own site now (F5-07).
create function public.request_site_check(p_project_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace uuid := private.sources_workspace(p_project_id);
begin
  perform private.file_source_request(v_workspace, p_project_id, 'site_check', null, null, true);
end;
$$;

-- Function privileges -----------------------------------------------------------------------------

revoke all on function
  private.sources_workspace(uuid),
  private.source_request_limit(public.source_request_kind),
  private.file_source_request(uuid, uuid, public.source_request_kind, uuid, uuid, boolean),
  private.set_fix_targets(public.fixes, jsonb),
  private.fix_title(text),
  private.fix_page_url(text),
  private.fix_to_change(uuid),
  private.move_fix_targets(),
  public.create_fix(uuid, text, text, jsonb, uuid, text, text, uuid, date, text),
  public.update_fix(uuid, text, text, date, text, jsonb),
  public.set_fix_status(uuid, text, text),
  public.dismiss_fix_suggestion(uuid),
  public.request_fix_brief(uuid),
  public.mark_page_names_us(uuid, boolean),
  public.request_page_check(uuid),
  public.request_site_check(uuid)
from public, anon, authenticated;
grant execute on function
  public.create_fix(uuid, text, text, jsonb, uuid, text, text, uuid, date, text),
  public.update_fix(uuid, text, text, date, text, jsonb),
  public.set_fix_status(uuid, text, text),
  public.dismiss_fix_suggestion(uuid),
  public.request_fix_brief(uuid),
  public.mark_page_names_us(uuid, boolean),
  public.request_page_check(uuid),
  public.request_site_check(uuid)
to authenticated;

-- Table privileges and row-level security -----------------------------------------------------------
-- The one plain change is a fix's owner, picked in the list.

revoke all on table
  public.source_snapshots, public.cited_sites, public.source_pages, public.site_checks,
  public.fixes, public.fix_targets, public.source_requests
from anon, authenticated;
grant select on table
  public.source_snapshots, public.cited_sites, public.source_pages, public.site_checks,
  public.fixes, public.fix_targets, public.source_requests
to authenticated;
grant update (owner_role, owner_id) on table public.fixes to authenticated;

alter table public.source_snapshots enable row level security;
alter table public.cited_sites enable row level security;
alter table public.source_pages enable row level security;
alter table public.site_checks enable row level security;
alter table public.fixes enable row level security;
alter table public.fix_targets enable row level security;
alter table public.source_requests enable row level security;

create policy "members read their source counts" on public.source_snapshots
  for select to authenticated using (private.is_member(workspace_id));
create policy "members read cited sites" on public.cited_sites
  for select to authenticated using (private.is_member(workspace_id));
create policy "members read cited pages" on public.source_pages
  for select to authenticated using (private.is_member(workspace_id));
create policy "members read site checks" on public.site_checks
  for select to authenticated using (private.is_member(workspace_id));
create policy "members read fixes" on public.fixes
  for select to authenticated using (private.is_member(workspace_id));
create policy "members set a fix's owner" on public.fixes
  for update to authenticated
  using (private.is_member(workspace_id)) with check (private.is_member(workspace_id));
create policy "members read target questions" on public.fix_targets
  for select to authenticated using (private.is_member(workspace_id));
create policy "members read source requests" on public.source_requests
  for select to authenticated using (private.is_member(workspace_id));
