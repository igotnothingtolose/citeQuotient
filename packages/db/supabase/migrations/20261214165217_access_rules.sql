-- Step 03: who may see and change what (SP-05, SP-32, SP-33, F2-20; step 03 sections 4.3 to 4.6).
--
-- Row-level security on every table, keyed on workspace membership through the helpers below;
-- the functions that change several rows at once (create a workspace, accept an invite, edit a
-- prompt's text, ask for deletion); prompt history; and the append-only audit log.
--
-- Roles (section 4.3, a proposal the founders confirm): the Owner holds billing and deletion;
-- Owners and Admins manage people; everyone manages projects and what they track.
--
-- Privileges: the Data API roles get only what these policies need. `anon` gets nothing; the web
-- app reaches every table with the signed-in user's session (`authenticated`).

-- Membership helpers ------------------------------------------------------------------------------
-- SECURITY DEFINER so a policy on `members` can ask about `members` without recursing into itself.
-- `private` is not served by the Data API, so nobody can call these over HTTP.

create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;

create function private.is_member(ws uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.members m
    where m.workspace_id = ws and m.user_id = (select auth.uid()) and m.status = 'active'
  );
$$;

create function private.is_admin(ws uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.members m
    where m.workspace_id = ws
      and m.user_id = (select auth.uid())
      and m.status = 'active'
      and m.role in ('owner', 'admin')
  );
$$;

create function private.is_owner(ws uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.members m
    where m.workspace_id = ws
      and m.user_id = (select auth.uid())
      and m.status = 'active'
      and m.role = 'owner'
  );
$$;

revoke all on function private.is_member(uuid), private.is_admin(uuid), private.is_owner(uuid) from public;
grant execute on function private.is_member(uuid), private.is_admin(uuid), private.is_owner(uuid)
  to authenticated, service_role;

-- Audit log (SP-32) -------------------------------------------------------------------------------
-- Written only by the functions and triggers in this file; nobody, not even the service role,
-- can change or remove an entry.

create function private.audit(
  p_workspace_id uuid,
  p_action text,
  p_entity text,
  p_entity_id text,
  p_details jsonb default '{}'::jsonb
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.audit_log (workspace_id, actor_id, action, entity, entity_id, details)
  values (p_workspace_id, (select auth.uid()), p_action, p_entity, p_entity_id, coalesce(p_details, '{}'::jsonb));
$$;

revoke all on function private.audit(uuid, text, text, text, jsonb) from public;

create function private.refuse_audit_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'The audit log is append-only' using errcode = '42501', hint = 'audit_log_append_only';
end;
$$;

create trigger audit_log_append_only
  before update or delete on public.audit_log
  for each row execute function private.refuse_audit_change();

create trigger audit_log_no_truncate
  before truncate on public.audit_log
  for each statement execute function private.refuse_audit_change();

-- Member changes go to the audit log. A member removed because their workspace is being deleted
-- is not logged again: the workspace's own deletion is.
create function private.log_member_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform private.audit(new.workspace_id, 'member.added', 'member', new.user_id::text,
      jsonb_build_object('role', new.role, 'invited_by', new.invited_by));
  elsif tg_op = 'UPDATE' then
    if new.role is distinct from old.role then
      perform private.audit(new.workspace_id, 'member.role_changed', 'member', new.user_id::text,
        jsonb_build_object('from', old.role, 'to', new.role));
    end if;
    if new.status is distinct from old.status then
      perform private.audit(new.workspace_id, 'member.status_changed', 'member', new.user_id::text,
        jsonb_build_object('from', old.status, 'to', new.status));
    end if;
  elsif exists (select 1 from public.workspaces w where w.id = old.workspace_id) then
    perform private.audit(old.workspace_id, 'member.removed', 'member', old.user_id::text,
      jsonb_build_object('role', old.role));
  end if;
  return null;
end;
$$;

create trigger members_audit
  after insert or update or delete on public.members
  for each row execute function private.log_member_change();

-- Invites (SP-06; section 4.5) --------------------------------------------------------------------
-- Sending a new link (a new token) restarts the seven days. Accepting goes through accept_invite.

create function private.restart_invite_clock()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.token_hash is distinct from old.token_hash and old.accepted_at is null then
    new.expires_at := now() + interval '7 days';
  end if;
  return new;
end;
$$;

create trigger invites_restart_clock
  before update on public.invites
  for each row execute function private.restart_invite_clock();

create function private.log_invite_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform private.audit(new.workspace_id, 'invite.sent', 'invite', new.id::text,
      jsonb_build_object('email', new.email, 'role', new.role, 'expires_at', new.expires_at));
  elsif tg_op = 'UPDATE' then
    if new.accepted_at is not null and old.accepted_at is null then
      perform private.audit(new.workspace_id, 'invite.accepted', 'invite', new.id::text,
        jsonb_build_object('email', new.email, 'role', new.role, 'accepted_by', new.accepted_by));
    elsif new.token_hash is distinct from old.token_hash then
      perform private.audit(new.workspace_id, 'invite.resent', 'invite', new.id::text,
        jsonb_build_object('email', new.email, 'expires_at', new.expires_at));
    end if;
  elsif old.accepted_at is null and exists (select 1 from public.workspaces w where w.id = old.workspace_id) then
    perform private.audit(old.workspace_id, 'invite.cancelled', 'invite', old.id::text,
      jsonb_build_object('email', old.email, 'role', old.role));
  end if;
  return null;
end;
$$;

create trigger invites_audit
  after insert or update or delete on public.invites
  for each row execute function private.log_invite_change();

-- Accepting an invite: the token must match, be unused and unexpired, and the signed-in person's
-- email must be the one invited. Returns the workspace joined. Errors carry a hint the app maps to
-- a message.
create function public.accept_invite(p_token text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  invite public.invites;
  person_email text;
begin
  if uid is null then
    raise exception 'Sign in to accept the invite' using errcode = '42501', hint = 'not_signed_in';
  end if;

  select * into invite
  from public.invites i
  where i.token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
  for update;

  if not found then
    raise exception 'This invite link is not valid' using hint = 'invite_not_found';
  end if;
  if invite.accepted_at is not null then
    raise exception 'This invite has already been used' using hint = 'invite_used';
  end if;
  if invite.expires_at <= now() then
    raise exception 'This invite has expired' using hint = 'invite_expired';
  end if;

  select lower(u.email) into person_email from auth.users u where u.id = uid;
  if person_email is distinct from invite.email then
    raise exception 'This invite was sent to a different email address' using errcode = '42501', hint = 'invite_wrong_email';
  end if;

  if exists (select 1 from public.workspaces w where w.id = invite.workspace_id and w.status <> 'active') then
    raise exception 'This workspace is scheduled for deletion' using hint = 'workspace_unavailable';
  end if;

  -- Someone who is already a member keeps their role; the invite is still used up.
  insert into public.members (workspace_id, user_id, role, invited_by)
  values (invite.workspace_id, uid, invite.role, invite.invited_by)
  on conflict (workspace_id, user_id) do nothing;

  update public.invites set accepted_at = now(), accepted_by = uid where id = invite.id;

  return invite.workspace_id;
end;
$$;

-- Workspaces (SP-03, SP-33) -----------------------------------------------------------------------

-- Creating a workspace makes its creator the Owner, in one step.
create function public.create_workspace(p_type public.workspace_type, p_name text, p_billing_country text)
returns public.workspaces
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  workspace public.workspaces;
begin
  if uid is null then
    raise exception 'Sign in to create a workspace' using errcode = '42501', hint = 'not_signed_in';
  end if;

  insert into public.workspaces (type, name, billing_country)
  values (p_type, btrim(p_name), upper(btrim(p_billing_country)))
  returning * into workspace;

  insert into public.members (workspace_id, user_id, role) values (workspace.id, uid, 'owner');

  perform private.audit(workspace.id, 'workspace.created', 'workspace', workspace.id::text,
    jsonb_build_object('type', workspace.type, 'name', workspace.name));

  return workspace;
end;
$$;

-- "Delete my workspace" (SP-33; section 4.6): the Owner asks, deletion is scheduled after 30 days'
-- notice (a proposal the founders confirm), and the Owner can cancel until then. The job that
-- deletes the data runs in a later step.
create function public.request_workspace_deletion(p_workspace_id uuid)
returns public.workspaces
language plpgsql
security definer
set search_path = ''
as $$
declare
  workspace public.workspaces;
begin
  if not private.is_owner(p_workspace_id) then
    raise exception 'Only the workspace Owner can delete it' using errcode = '42501', hint = 'not_owner';
  end if;

  update public.workspaces w
  set status = 'deletion_scheduled',
      deletion_requested_at = now(),
      deletion_scheduled_for = now() + interval '30 days'
  where w.id = p_workspace_id and w.status = 'active'
  returning * into workspace;

  if not found then
    raise exception 'Deletion is already scheduled' using hint = 'deletion_already_scheduled';
  end if;

  perform private.audit(workspace.id, 'workspace.deletion_requested', 'workspace', workspace.id::text,
    jsonb_build_object('scheduled_for', workspace.deletion_scheduled_for));

  return workspace;
end;
$$;

create function public.cancel_workspace_deletion(p_workspace_id uuid)
returns public.workspaces
language plpgsql
security definer
set search_path = ''
as $$
declare
  workspace public.workspaces;
begin
  if not private.is_owner(p_workspace_id) then
    raise exception 'Only the workspace Owner can cancel its deletion' using errcode = '42501', hint = 'not_owner';
  end if;

  update public.workspaces w
  set status = 'active', deletion_requested_at = null, deletion_scheduled_for = null
  where w.id = p_workspace_id and w.status = 'deletion_scheduled'
  returning * into workspace;

  if not found then
    raise exception 'No deletion is scheduled' using hint = 'deletion_not_scheduled';
  end if;

  perform private.audit(workspace.id, 'workspace.deletion_cancelled', 'workspace', workspace.id::text);

  return workspace;
end;
$$;

-- Projects ----------------------------------------------------------------------------------------

-- A brand workspace holds exactly one project (SP-03). The workspace row is locked so two
-- concurrent inserts cannot both pass. A caller outside the workspace is left to row-level
-- security, so this message reveals nothing about other workspaces.
create function private.enforce_one_project_per_brand_workspace()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  kind public.workspace_type;
begin
  if (select auth.uid()) is not null and not private.is_member(new.workspace_id) then
    return new;
  end if;

  select w.type into kind from public.workspaces w where w.id = new.workspace_id for update;

  if kind = 'brand' and exists (
    select 1 from public.projects p where p.workspace_id = new.workspace_id and p.id <> new.id
  ) then
    raise exception 'A brand workspace holds exactly one project' using hint = 'brand_workspace_has_project';
  end if;

  return new;
end;
$$;

create trigger projects_one_per_brand_workspace
  before insert or update of workspace_id on public.projects
  for each row execute function private.enforce_one_project_per_brand_workspace();

-- Prompt history (F2-20) --------------------------------------------------------------------------
-- A prompt's text never changes in place: edit_prompt_text adds a new version that supersedes the
-- current one, and earlier versions are read-only.

create function private.guard_prompt_history()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.superseded_at is not null then
    raise exception 'Earlier versions of a prompt are read-only' using hint = 'prompt_superseded';
  end if;
  if new.text is distinct from old.text
    or new.version is distinct from old.version
    or new.supersedes_id is distinct from old.supersedes_id
    or new.project_id is distinct from old.project_id
    or new.workspace_id is distinct from old.workspace_id
    or new.created_at is distinct from old.created_at then
    raise exception 'Edit a prompt''s text with edit_prompt_text, which keeps the earlier version'
      using hint = 'prompt_text_immutable';
  end if;
  return new;
end;
$$;

create trigger prompts_guard_history
  before update on public.prompts
  for each row execute function private.guard_prompt_history();

-- Returns the new current version. Someone outside the prompt's workspace gets "not found", so
-- they learn nothing about it. `p_is_branded` is worked out by the caller from the client's aliases.
create function public.edit_prompt_text(p_prompt_id uuid, p_text text, p_is_branded boolean)
returns public.prompts
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_version public.prompts;
  next_version public.prompts;
begin
  select * into current_version from public.prompts p where p.id = p_prompt_id for update;

  if not found or not private.is_member(current_version.workspace_id) then
    raise exception 'Prompt not found' using hint = 'prompt_not_found';
  end if;
  if current_version.superseded_at is not null then
    raise exception 'Only the current version of a prompt can be edited' using hint = 'prompt_superseded';
  end if;
  if btrim(coalesce(p_text, '')) = current_version.text then
    return current_version;
  end if;

  update public.prompts p set superseded_at = now() where p.id = current_version.id;

  insert into public.prompts (
    workspace_id, project_id, text, intent, language, country, schedule, priority_rank, status,
    is_branded, version, supersedes_id
  )
  values (
    current_version.workspace_id, current_version.project_id, btrim(p_text), current_version.intent,
    current_version.language, current_version.country, current_version.schedule,
    current_version.priority_rank, current_version.status, coalesce(p_is_branded, false),
    current_version.version + 1, current_version.id
  )
  returning * into next_version;

  return next_version;
end;
$$;

-- Function privileges -----------------------------------------------------------------------------
-- Supabase lets every API role execute new functions in `public` by default; only signed-in people
-- may call these.

revoke all on function
  public.accept_invite(text),
  public.create_workspace(public.workspace_type, text, text),
  public.request_workspace_deletion(uuid),
  public.cancel_workspace_deletion(uuid),
  public.edit_prompt_text(uuid, text, boolean)
from public, anon, authenticated;

grant execute on function
  public.accept_invite(text),
  public.create_workspace(public.workspace_type, text, text),
  public.request_workspace_deletion(uuid),
  public.cancel_workspace_deletion(uuid),
  public.edit_prompt_text(uuid, text, boolean)
to authenticated, service_role;

-- Table privileges --------------------------------------------------------------------------------
-- Column lists keep the database in charge of ids, workspace links, history, check results and
-- expiry times.

revoke all on table
  public.workspaces, public.members, public.invites, public.projects, public.project_domains,
  public.brands, public.brand_aliases, public.rival_domains, public.facts, public.prompts,
  public.audit_log, public.consents
from anon, authenticated;

revoke update, delete, truncate on table public.audit_log from service_role;

grant select on table public.workspaces to authenticated;

grant select, delete on table public.members to authenticated;
grant update (role) on table public.members to authenticated;

grant select, delete on table public.invites to authenticated;
grant insert (workspace_id, email, role, token_hash) on table public.invites to authenticated;
grant update (token_hash) on table public.invites to authenticated;

grant select on table public.projects to authenticated;
grant insert (workspace_id, brand_name, market, language, status) on table public.projects to authenticated;
grant update (brand_name, market, language, status) on table public.projects to authenticated;

grant select, delete on table public.project_domains to authenticated;
grant insert (workspace_id, project_id, domain, is_primary) on table public.project_domains to authenticated;
grant update (domain, is_primary) on table public.project_domains to authenticated;

grant select, delete on table public.brands to authenticated;
grant insert (workspace_id, project_id, name, role, parent_brand_id) on table public.brands to authenticated;
grant update (name, role, parent_brand_id) on table public.brands to authenticated;

grant select, delete on table public.brand_aliases to authenticated;
grant insert (workspace_id, brand_id, alias, script, match_case, context_words, valid_from, valid_to)
  on table public.brand_aliases to authenticated;
grant update (alias, script, match_case, context_words, valid_from, valid_to)
  on table public.brand_aliases to authenticated;

grant select, delete on table public.rival_domains to authenticated;
grant insert (workspace_id, brand_id, domain, product_path) on table public.rival_domains to authenticated;
grant update (domain, product_path) on table public.rival_domains to authenticated;

grant select, delete on table public.facts to authenticated;
grant insert (workspace_id, project_id, field, value, source, confirmed_at) on table public.facts to authenticated;
grant update (field, value, source, confirmed_at) on table public.facts to authenticated;

-- Prompts are paused, never deleted, so their history and later answers stay linked.
grant select on table public.prompts to authenticated;
grant insert (workspace_id, project_id, text, intent, language, country, schedule, priority_rank, status, is_branded)
  on table public.prompts to authenticated;
grant update (intent, language, country, schedule, priority_rank, status, is_branded)
  on table public.prompts to authenticated;

grant select on table public.audit_log to authenticated;

grant select on table public.consents to authenticated;
grant insert (document, version) on table public.consents to authenticated;

-- Row-level security (SP-05) ----------------------------------------------------------------------

alter table public.workspaces enable row level security;
alter table public.members enable row level security;
alter table public.invites enable row level security;
alter table public.projects enable row level security;
alter table public.project_domains enable row level security;
alter table public.brands enable row level security;
alter table public.brand_aliases enable row level security;
alter table public.rival_domains enable row level security;
alter table public.facts enable row level security;
alter table public.prompts enable row level security;
alter table public.audit_log enable row level security;
alter table public.consents enable row level security;

-- Workspaces change only through the functions above.
create policy "members read their workspaces" on public.workspaces
  for select to authenticated using (private.is_member(id));

-- People see their own memberships; Owners and Admins see everyone in the workspace and manage
-- everyone but the Owner. Members join only through create_workspace and accept_invite.
create policy "people read their memberships; admins read the workspace's" on public.members
  for select to authenticated using (user_id = (select auth.uid()) or private.is_admin(workspace_id));
create policy "admins set roles below owner" on public.members
  for update to authenticated
  using (private.is_admin(workspace_id) and role <> 'owner')
  with check (private.is_admin(workspace_id) and role <> 'owner');
create policy "admins remove anyone but the owner" on public.members
  for delete to authenticated using (private.is_admin(workspace_id) and role <> 'owner');

create policy "admins read invites" on public.invites
  for select to authenticated using (private.is_admin(workspace_id));
create policy "admins send invites" on public.invites
  for insert to authenticated
  with check (private.is_admin(workspace_id) and invited_by = (select auth.uid()));
create policy "admins resend pending invites" on public.invites
  for update to authenticated
  using (private.is_admin(workspace_id) and accepted_at is null)
  with check (private.is_admin(workspace_id));
create policy "admins cancel pending invites" on public.invites
  for delete to authenticated using (private.is_admin(workspace_id) and accepted_at is null);

create policy "members read projects" on public.projects
  for select to authenticated using (private.is_member(workspace_id));
create policy "members add projects" on public.projects
  for insert to authenticated with check (private.is_member(workspace_id));
create policy "members edit projects" on public.projects
  for update to authenticated
  using (private.is_member(workspace_id))
  with check (private.is_member(workspace_id));

create policy "members read project domains" on public.project_domains
  for select to authenticated using (private.is_member(workspace_id));
create policy "members add project domains" on public.project_domains
  for insert to authenticated with check (private.is_member(workspace_id));
create policy "members edit project domains" on public.project_domains
  for update to authenticated
  using (private.is_member(workspace_id))
  with check (private.is_member(workspace_id));
create policy "members remove project domains" on public.project_domains
  for delete to authenticated using (private.is_member(workspace_id));

create policy "members read brands" on public.brands
  for select to authenticated using (private.is_member(workspace_id));
create policy "members add brands" on public.brands
  for insert to authenticated with check (private.is_member(workspace_id));
create policy "members edit brands" on public.brands
  for update to authenticated
  using (private.is_member(workspace_id))
  with check (private.is_member(workspace_id));
create policy "members remove brands" on public.brands
  for delete to authenticated using (private.is_member(workspace_id));

create policy "members read brand aliases" on public.brand_aliases
  for select to authenticated using (private.is_member(workspace_id));
create policy "members add brand aliases" on public.brand_aliases
  for insert to authenticated with check (private.is_member(workspace_id));
create policy "members edit brand aliases" on public.brand_aliases
  for update to authenticated
  using (private.is_member(workspace_id))
  with check (private.is_member(workspace_id));
create policy "members remove brand aliases" on public.brand_aliases
  for delete to authenticated using (private.is_member(workspace_id));

create policy "members read rival domains" on public.rival_domains
  for select to authenticated using (private.is_member(workspace_id));
create policy "members add rival domains" on public.rival_domains
  for insert to authenticated with check (private.is_member(workspace_id));
create policy "members edit rival domains" on public.rival_domains
  for update to authenticated
  using (private.is_member(workspace_id))
  with check (private.is_member(workspace_id));
create policy "members remove rival domains" on public.rival_domains
  for delete to authenticated using (private.is_member(workspace_id));

create policy "members read facts" on public.facts
  for select to authenticated using (private.is_member(workspace_id));
create policy "members add facts" on public.facts
  for insert to authenticated with check (private.is_member(workspace_id));
create policy "members edit facts" on public.facts
  for update to authenticated
  using (private.is_member(workspace_id))
  with check (private.is_member(workspace_id));
create policy "members remove facts" on public.facts
  for delete to authenticated using (private.is_member(workspace_id));

create policy "members read prompts" on public.prompts
  for select to authenticated using (private.is_member(workspace_id));
create policy "members add prompts" on public.prompts
  for insert to authenticated with check (private.is_member(workspace_id));
create policy "members edit prompts" on public.prompts
  for update to authenticated
  using (private.is_member(workspace_id))
  with check (private.is_member(workspace_id));

create policy "admins read the audit log" on public.audit_log
  for select to authenticated using (private.is_admin(workspace_id));

-- Consent belongs to the person, not to a workspace.
create policy "people read their consents" on public.consents
  for select to authenticated using (user_id = (select auth.uid()));
create policy "people record their consents" on public.consents
  for insert to authenticated with check (user_id = (select auth.uid()));
