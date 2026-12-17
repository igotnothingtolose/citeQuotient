-- Step 07: who may file and read guided setup's requests to the worker (section 4.2; F8-02,
-- F8-03, F8-17; SP-05).
--
-- The web app files what a person typed, a client's domain or a rival's, with their own session;
-- the worker's setup job (service role) takes pending requests within seconds and writes its
-- verdict. Members of the workspace read its requests and their results. A person files at most
-- 60 requests an hour across their workspaces, so the page fetcher cannot be turned into a scanner.
-- Requests are kept 7 days (the setup job forgets older ones).

-- Filing a request --------------------------------------------------------------------------------

create function private.limit_setup_requests()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  recent integer;
begin
  -- The worker and the founders' tools are not limited; a non-member is refused by row-level
  -- security right after this, without learning anything here.
  if (select auth.uid()) is null or not private.is_member(new.workspace_id) then
    return new;
  end if;
  -- One person's requests are counted one at a time, so two at once cannot both take the last place.
  perform pg_advisory_xact_lock(hashtextextended('setup_requests:' || new.requested_by::text, 0));
  select count(*) into recent
  from public.setup_requests r
  where r.requested_by = new.requested_by and r.created_at > now() - interval '1 hour';
  if recent >= 60 then
    raise exception 'Too many setup checks in an hour' using
      errcode = '22023',
      hint = 'setup_rate',
      detail = json_build_object('limit', 60, 'minutes', 60)::text;
  end if;
  return new;
end;
$$;

revoke all on function private.limit_setup_requests() from public, anon, authenticated;

create trigger setup_requests_limit
  before insert on public.setup_requests
  for each row execute function private.limit_setup_requests();

-- Table privileges --------------------------------------------------------------------------------
-- People file the kind and what they typed; who filed it, its state and its result are not theirs
-- to set.

revoke all on table public.setup_requests from anon, authenticated;
grant select on table public.setup_requests to authenticated;
grant insert (workspace_id, kind, input) on table public.setup_requests to authenticated;

-- Row-level security ------------------------------------------------------------------------------

alter table public.setup_requests enable row level security;

create policy "members read their setup requests" on public.setup_requests
  for select to authenticated using (private.is_member(workspace_id));

create policy "members file setup requests" on public.setup_requests
  for insert to authenticated
  with check (private.is_member(workspace_id) and requested_by = (select auth.uid()));
