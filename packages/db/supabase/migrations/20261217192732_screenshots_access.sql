-- Step 09: screenshots on request (section 4.3; F3-12, SP-05).
--
-- The evidence card renders from our stored copy (F3-15); a member may also ask for a picture of
-- the Google results page an answer came from. DataForSEO draws it from the SERP task, which it
-- holds for 7 days after the task was posted, at $0.004 a request. So only Google's engines (AI
-- Overview and AI Mode) are offered, and only within that window, which the offer leaves an hour
-- early so that a request filed at the last minute is still taken in time. ChatGPT and Gemini
-- answers come from DataForSEO's LLM scraper, which offers no screenshot.
--
-- A member files a request with their own session, naming the answer link alone; the rest is the
-- database's to set. The worker's screenshot job (service role) takes it within seconds, copies the
-- image to our own storage (DataForSEO's link to it lasts a day) and records what it cost, in the
-- row and in usage_events. A workspace takes at most 50 a calendar month (UTC); failed requests do
-- not count. Members read their workspace's requests but not their cost, as with usage (step 04).

-- The rules, in one place -------------------------------------------------------------------------

create function private.screenshot_cap()
returns integer
language sql
immutable
set search_path = ''
as $$
  select 50;
$$;

-- What DataForSEO charges for one, in millionths of a dollar.
create function private.screenshot_price_micros()
returns bigint
language sql
immutable
set search_path = ''
as $$
  select 4000::bigint;
$$;

-- When the offer for one answer ends, or null when there is nothing to take: an engine without
-- screenshots, a run without an answer, or a task never posted.
create function private.screenshot_offer_ends(p_link_id uuid)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select t.posted_at + interval '7 days' - interval '1 hour'
  from public.answer_links l
  join public.answers a on a.id = l.answer_id
  join public.tasks t on t.id = a.task_id
  where l.id = p_link_id
    and l.engine in ('ai_overview', 'ai_mode')
    and a.status in ('ok', 'no_ai_overview')
    and t.provider_task_id is not null
    and t.posted_at is not null;
$$;

-- The workspace's screenshots this calendar month (UTC), failed ones apart.
create function private.screenshots_this_month(p_workspace_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer
  from public.screenshots s
  where s.workspace_id = p_workspace_id
    and s.state <> 'failed'
    and s.requested_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc';
$$;

revoke all on function
  private.screenshot_cap(),
  private.screenshot_price_micros(),
  private.screenshot_offer_ends(uuid),
  private.screenshots_this_month(uuid)
from public, anon, authenticated;

-- Filing a request --------------------------------------------------------------------------------

create function private.check_screenshot_request()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  ends timestamptz;
begin
  -- The worker and the founders' tools are not checked; a non-member is refused by row-level
  -- security right after this, without learning anything here.
  if (select auth.uid()) is null or not private.is_member(new.workspace_id) then
    return new;
  end if;
  if exists (select 1 from public.workspaces w where w.id = new.workspace_id and w.status <> 'active') then
    raise exception 'This workspace is scheduled for deletion' using hint = 'workspace_unavailable';
  end if;
  if not exists (
    select 1
    from public.answer_links l
    join public.projects p on p.id = l.project_id and p.workspace_id = l.workspace_id
    where l.id = new.link_id
      and l.workspace_id = new.workspace_id
      and l.project_id = new.project_id
      and p.status <> 'archived'
  ) then
    raise exception 'This answer is not in this project' using errcode = '22023', hint = 'screenshot_not_offered';
  end if;

  ends := private.screenshot_offer_ends(new.link_id);
  if ends is null then
    raise exception 'Screenshots are taken of Google AI Overview and AI Mode answers only'
      using errcode = '22023', hint = 'screenshot_not_offered';
  end if;
  if ends <= now() then
    raise exception 'DataForSEO no longer keeps this results page' using
      errcode = '22023',
      hint = 'screenshot_window',
      detail = json_build_object('ended', ends)::text;
  end if;

  -- A workspace's requests are counted one at a time, so two at once cannot both take the last place
  -- or ask twice for one answer.
  perform pg_advisory_xact_lock(hashtextextended('screenshots:' || new.workspace_id::text, 0));
  if exists (select 1 from public.screenshots s where s.link_id = new.link_id and s.state <> 'failed') then
    raise exception 'A screenshot of this answer is already taken or on its way'
      using errcode = '22023', hint = 'screenshot_requested';
  end if;
  if private.screenshots_this_month(new.workspace_id) >= private.screenshot_cap() then
    raise exception 'This workspace has taken its screenshots for the month' using
      errcode = '22023',
      hint = 'screenshot_cap',
      detail = json_build_object('limit', private.screenshot_cap())::text;
  end if;
  return new;
end;
$$;

revoke all on function private.check_screenshot_request() from public, anon, authenticated;

create trigger screenshots_check_request
  before insert on public.screenshots
  for each row execute function private.check_screenshot_request();

-- What the evidence card shows ----------------------------------------------------------------------
-- Whether this answer's results page can be taken and until when, the workspace's count for the
-- month and the latest request. Null for anyone outside the workspace and for an archived project.

create function public.answer_screenshot(p_link_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'offer_ends', o.ends,
    'open', coalesce(o.ends > now(), false),
    'used', private.screenshots_this_month(l.workspace_id),
    'cap', private.screenshot_cap(),
    'price_micros', private.screenshot_price_micros(),
    'currency', 'USD',
    'latest', (
      select jsonb_build_object(
        'id', s.id,
        'state', s.state,
        'requested_at', s.requested_at,
        'finished_at', s.finished_at,
        'image_type', s.image_type,
        'failure', s.failure
      )
      from public.screenshots s
      where s.link_id = l.id
      order by s.requested_at desc, s.id desc
      limit 1
    )
  )
  from public.answer_links l
  join public.projects p on p.id = l.project_id and p.workspace_id = l.workspace_id
  cross join lateral (select private.screenshot_offer_ends(l.id) as ends) o
  where l.id = p_link_id and p.status <> 'archived' and private.is_member(l.workspace_id);
$$;

revoke all on function public.answer_screenshot(uuid) from public, anon;
grant execute on function public.answer_screenshot(uuid) to authenticated;

-- Table privileges --------------------------------------------------------------------------------
-- People name the answer; who asked, its state, image and cost are not theirs to set, and the cost
-- is not theirs to read.

revoke all on table public.screenshots from anon, authenticated;
grant select (
  id, workspace_id, project_id, link_id, state, requested_by, requested_at, started_at, finished_at,
  image_key, image_type, image_bytes, failure
) on table public.screenshots to authenticated;
grant insert (workspace_id, project_id, link_id) on table public.screenshots to authenticated;

-- Row-level security ------------------------------------------------------------------------------

alter table public.screenshots enable row level security;

create policy "members read their screenshots" on public.screenshots
  for select to authenticated using (private.is_member(workspace_id));

create policy "members request screenshots" on public.screenshots
  for insert to authenticated
  with check (private.is_member(workspace_id) and requested_by = (select auth.uid()));
