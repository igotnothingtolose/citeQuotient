-- Step 14: alerts (F7-01 to F7-11, SP-05, SP-30).
--
-- The worker runs the rules, writes the alerts and sends the messages; members read them all. How a
-- project is watched is for the Owner and the Admins to say (step 03 section 4.3), except whether a
-- member gets its emails, and by which clock, which is theirs too. An alert is closed by doing what it
-- asks for, and the triggers here see that. The Slack token is kept encrypted, and no policy shows it.

-- The rules, in one place -------------------------------------------------------------------------

-- A project's settings, locked for the change that follows: an Owner's or an Admin's.
create function private.alerts_to_change(p_project_id uuid)
returns public.alert_settings
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace uuid := private.sources_workspace(p_project_id);
  v_settings public.alert_settings;
begin
  if not private.is_admin(v_workspace) then
    raise exception 'Only the Owner and Admins can change a project''s alerts'
      using errcode = '42501', hint = 'not_admin';
  end if;
  select s.* into v_settings from public.alert_settings s where s.project_id = p_project_id for update;
  return v_settings;
end;
$$;

-- Closes alerts for something a person did (F7-11). Nobody is written to about them any more, except by a
-- message that is on its way at this moment.
create function private.close_alerts(p_alerts uuid[], p_reason public.alert_closing)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.alerts a
  set closed_at = now(), closing = p_reason, closed_by = (select auth.uid())
  where a.id = any (p_alerts) and a.closed_at is null;
  update public.alert_notices n
  set state = 'cancelled'
  where n.alert_id = any (p_alerts) and n.state = 'due' and n.claimed_at is null;
end;
$$;

-- How a project is watched (F7-05, F7-07) -------------------------------------------------------------

-- Turns a rule on or off. Off closes the alerts it has open; on starts with the next check.
create function public.set_alert_rule(p_project_id uuid, p_rule text, p_on boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_settings public.alert_settings := private.alerts_to_change(p_project_id);
begin
  if p_on is null or p_rule is null or p_rule not in ('sov_drop', 'new_rival', 'wrong_fact') then
    raise exception 'Unknown rule' using errcode = '22023', hint = 'alert_rule';
  end if;
  update public.alert_settings s
  set sov_drop = case p_rule when 'sov_drop' then p_on else s.sov_drop end,
    new_rival = case p_rule when 'new_rival' then p_on else s.new_rival end,
    wrong_fact = case p_rule when 'wrong_fact' then p_on else s.wrong_fact end,
    updated_at = now()
  where s.project_id = p_project_id;
  if not p_on then
    perform private.close_alerts(
      array(
        select a.id from public.alerts a
        where a.project_id = p_project_id and a.rule = p_rule::public.alert_rule and a.closed_at is null
      ),
      'rule_off'
    );
  end if;
  perform private.audit(v_settings.workspace_id, 'alerts.rule_changed', 'project', p_project_id::text,
    jsonb_build_object('rule', p_rule, 'on', p_on));
end;
$$;

-- The hour quiet hours start, or none. They end at 9:00, and what waits already keeps its time.
create function public.set_alert_quiet_hours(p_project_id uuid, p_from integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_settings public.alert_settings := private.alerts_to_change(p_project_id);
begin
  if p_from not between 18 and 23 then
    raise exception 'Quiet hours start between 18:00 and 23:00' using errcode = '22023', hint = 'quiet_hours';
  end if;
  update public.alert_settings s
  set quiet_from = p_from, updated_at = now()
  where s.project_id = p_project_id;
  perform private.audit(v_settings.workspace_id, 'alerts.quiet_hours_changed', 'project', p_project_id::text,
    jsonb_build_object('from', p_from));
end;
$$;

-- Puts a member on a project's list or takes them off it. Everybody may do that for themself.
create function public.set_alert_recipient(p_project_id uuid, p_user_id uuid, p_on boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace uuid := private.sources_workspace(p_project_id);
begin
  if p_user_id is distinct from (select auth.uid()) and not private.is_admin(v_workspace) then
    raise exception 'Only the Owner and Admins can choose who else gets alerts'
      using errcode = '42501', hint = 'not_admin';
  end if;
  if p_on then
    if not exists (
      select 1 from public.members m
      where m.workspace_id = v_workspace and m.user_id = p_user_id and m.status = 'active'
    ) then
      raise exception 'Alerts go to members of the workspace' using errcode = '22023', hint = 'alert_recipient';
    end if;
    -- A list is changed one person at a time, so two at once cannot both take the last place.
    perform pg_advisory_xact_lock(hashtextextended('alert_recipients:' || p_project_id::text, 0));
    if exists (
      select 1 from public.alert_recipients r where r.project_id = p_project_id and r.user_id = p_user_id
    ) then
      return;
    end if;
    if (select count(*) from public.alert_recipients r where r.project_id = p_project_id) >= 50 then
      raise exception 'A project''s alerts go to 50 people at most' using
        errcode = '22023', hint = 'alert_recipients_full', detail = '{"limit": 50}';
    end if;
    insert into public.alert_recipients (project_id, user_id, workspace_id)
    values (p_project_id, p_user_id, v_workspace);
  else
    delete from public.alert_recipients r where r.project_id = p_project_id and r.user_id = p_user_id;
    if not found then
      return;
    end if;
    -- What was still to go to them does not go.
    update public.alert_notices n
    set state = 'cancelled'
    from public.alerts a
    where a.id = n.alert_id and a.project_id = p_project_id
      and n.user_id = p_user_id and n.state = 'due' and n.claimed_at is null;
  end if;
  perform private.audit(v_workspace,
    case when p_on then 'alerts.recipient_added' else 'alerts.recipient_removed' end,
    'project', p_project_id::text, jsonb_build_object('user_id', p_user_id));
end;
$$;

-- The Slack channel a project's alerts go to, as our app lists it, or null for email only. What waits for
-- the old channel goes to the new one.
create function public.set_alert_channel(p_project_id uuid, p_channel_id text, p_channel_name text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_settings public.alert_settings := private.alerts_to_change(p_project_id);
begin
  if p_channel_id is not null and (
    p_channel_id !~ '^[A-Z0-9]{2,32}$' or p_channel_name is null or char_length(p_channel_name) not between 1 and 80
  ) then
    raise exception 'Unknown channel' using errcode = '22023', hint = 'slack_channel';
  end if;
  if p_channel_id is not null and not exists (
    select 1 from public.slack_connections c
    where c.workspace_id = v_settings.workspace_id and c.token_box is not null
  ) then
    raise exception 'Slack is not connected' using errcode = '22023', hint = 'slack_not_connected';
  end if;
  update public.alert_settings s
  set slack_channel_id = p_channel_id,
    slack_channel_name = case when p_channel_id is not null then p_channel_name end,
    slack_failure = null,
    slack_failed_at = null,
    updated_at = now()
  where s.project_id = p_project_id;
  update public.alert_notices n
  set state = case when p_channel_id is null then 'cancelled'::public.alert_notice_state else n.state end,
    slack_channel_id = coalesce(p_channel_id, n.slack_channel_id),
    slack_channel_name = case when p_channel_id is null then n.slack_channel_name else p_channel_name end
  from public.alerts a
  where a.id = n.alert_id and a.project_id = p_project_id
    and n.channel = 'slack' and n.state = 'due' and n.claimed_at is null;
  perform private.audit(v_settings.workspace_id, 'alerts.channel_changed', 'project', p_project_id::text,
    jsonb_build_object('channel', case when p_channel_id is not null then p_channel_name end));
end;
$$;

-- Mutes a project for 7 days, or ends that. Its alerts stay in the inbox meanwhile, and so do the ones
-- that were still to go out: nobody was told of them, so those that stand afterwards are told then.
create function public.mute_alerts(p_project_id uuid, p_on boolean)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_settings public.alert_settings := private.alerts_to_change(p_project_id);
  v_until timestamptz := case when p_on then now() + interval '7 days' end;
begin
  update public.alert_settings s
  set muted_until = v_until, muted_by = case when p_on then (select auth.uid()) end, updated_at = now()
  where s.project_id = p_project_id;
  if p_on then
    update public.alert_notices n
    set state = 'cancelled'
    from public.alerts a
    where a.id = n.alert_id and a.project_id = p_project_id and n.state = 'due' and n.claimed_at is null;
  end if;
  perform private.audit(v_settings.workspace_id, case when p_on then 'alerts.muted' else 'alerts.unmuted' end,
    'project', p_project_id::text, jsonb_build_object('until', v_until));
  return v_until;
end;
$$;

-- The clock a member's own quiet hours go by, in every project of the workspace (F7-05).
create function public.set_alert_time_zone(p_workspace_id uuid, p_time_zone text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.is_member(p_workspace_id) then
    raise exception 'Not a member of this workspace' using errcode = '42501', hint = 'not_member';
  end if;
  update public.members m
  set time_zone = private.region_time_zone(p_time_zone)
  where m.workspace_id = p_workspace_id and m.user_id = (select auth.uid());
end;
$$;

-- Slack (F7-06, SP-30) ------------------------------------------------------------------------------

-- No channel of a workspace is posted in any more: they belonged to a Slack it has left.
create function private.leave_slack_channels(p_workspace_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.alert_settings s
  set slack_channel_id = null, slack_channel_name = null, slack_failure = null, slack_failed_at = null,
    updated_at = now()
  where s.workspace_id = p_workspace_id and s.slack_channel_id is not null;
$$;

-- Whether no workspace of ours is connected to a Slack any more. One bot serves all that are, and giving its
-- token up would silence every one of them.
create function private.slack_unused(p_team_id text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not exists (
    select 1 from public.slack_connections c where c.team_id = p_team_id and c.token_box is not null
  );
$$;

-- Keeps the connection somebody has just made in Slack, its token encrypted by the web app. When it
-- replaces one to another Slack that nobody else is connected to, that one's box comes back, for the web
-- app to give the token up.
create function public.save_slack_connection(
  p_workspace_id uuid,
  p_team_id text,
  p_team_name text,
  p_bot_user_id text,
  p_token_box text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before public.slack_connections;
begin
  if not private.is_admin(p_workspace_id) then
    raise exception 'Only the Owner and Admins can connect Slack' using errcode = '42501', hint = 'not_admin';
  end if;
  -- One change at a time, whoever makes it: two that leave the same Slack must not both think it in use.
  perform pg_advisory_xact_lock(hashtextextended('slack_connections', 0));
  select c.* into v_before from public.slack_connections c where c.workspace_id = p_workspace_id;
  insert into public.slack_connections (
    workspace_id, team_id, team_name, bot_user_id, token_box, connected_by, connected_at
  )
  values (
    p_workspace_id, p_team_id, btrim(p_team_name), p_bot_user_id, p_token_box, (select auth.uid()), now()
  )
  on conflict (workspace_id) do update
  set team_id = excluded.team_id,
    team_name = excluded.team_name,
    bot_user_id = excluded.bot_user_id,
    token_box = excluded.token_box,
    connected_by = excluded.connected_by,
    connected_at = excluded.connected_at,
    lost_at = null,
    lost_reason = null,
    told_at = null;
  if v_before.team_id = p_team_id then
    -- The same Slack again, so its channels are worth another try.
    update public.alert_settings s
    set slack_failure = null, slack_failed_at = null
    where s.workspace_id = p_workspace_id and s.slack_failure is not null;
  else
    perform private.leave_slack_channels(p_workspace_id);
  end if;
  perform private.audit(p_workspace_id, 'slack.connected', 'workspace', p_workspace_id::text,
    jsonb_build_object('team', btrim(p_team_name)));
  return case
    when v_before.team_id <> p_team_id and private.slack_unused(v_before.team_id) then v_before.token_box end;
end;
$$;

-- The encrypted token, for the web app to list the channels with; it opens with a key that only our servers
-- have. Null when Slack is not connected.
create function public.slack_token_box(p_workspace_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_admin(p_workspace_id) then
    raise exception 'Only the Owner and Admins can use the Slack connection'
      using errcode = '42501', hint = 'not_admin';
  end if;
  return (select c.token_box from public.slack_connections c where c.workspace_id = p_workspace_id);
end;
$$;

-- Forgets the connection, and what waited to be posted goes by email. The box of its token comes back for
-- the web app to give up, unless another workspace of ours is connected to the same Slack.
create function public.remove_slack_connection(p_workspace_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before public.slack_connections;
begin
  if not private.is_admin(p_workspace_id) then
    raise exception 'Only the Owner and Admins can disconnect Slack' using errcode = '42501', hint = 'not_admin';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('slack_connections', 0));
  delete from public.slack_connections c where c.workspace_id = p_workspace_id returning c.* into v_before;
  if v_before.workspace_id is null then
    return null;
  end if;
  perform private.leave_slack_channels(p_workspace_id);
  perform private.audit(p_workspace_id, 'slack.disconnected', 'workspace', p_workspace_id::text,
    jsonb_build_object('team', v_before.team_name));
  return case when private.slack_unused(v_before.team_id) then v_before.token_box end;
end;
$$;

-- The founders' switch (acceptance criterion 9) -------------------------------------------------------

-- Whether alerts are on for everybody. Until the founders have read the false-alarm replay they are off:
-- the rules run over every check, and nobody is told anything.
create function public.client_alerts_on()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.ops_flags f where f.key = 'client_alerts_on');
$$;

create function public.set_client_alerts(p_on boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.is_platform_admin() then
    raise exception 'Only the founders can switch alerts on or off' using errcode = '42501';
  end if;
  if p_on then
    insert into public.ops_flags (key, value)
    values ('client_alerts_on', jsonb_build_object('since', now()))
    on conflict (key) do nothing;
  else
    delete from public.ops_flags f where f.key = 'client_alerts_on';
    update public.alert_notices n set state = 'cancelled' where n.state = 'due' and n.claimed_at is null;
  end if;
end;
$$;

-- What closes an alert (F7-11) ----------------------------------------------------------------------

-- Closes the new-brand alerts about a name somebody has decided on, in one project or in all of them.
create function private.name_decided(p_project_id uuid, p_name text, p_reason public.alert_closing)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_alerts uuid[] := array(
    select a.id from public.alerts a
    where a.rule = 'new_rival' and a.closed_at is null
      and (p_project_id is null or a.project_id = p_project_id)
      and lower(regexp_replace(btrim(a.facts ->> 'name'), '\s+', ' ', 'g'))
        = lower(regexp_replace(btrim(p_name), '\s+', ' ', 'g'))
  );
begin
  if cardinality(v_alerts) > 0 then
    perform private.close_alerts(v_alerts, p_reason);
  end if;
end;
$$;

-- A brand is tracked: a rival of its own, or a product of one that was tracked already.
create function private.brand_closes_alerts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.name_decided(new.project_id, new.name,
    case when new.role = 'rival' and new.parent_brand_id is null
      then 'rival_added'::public.alert_closing else 'alias_added' end);
  return null;
end;
$$;

create trigger brands_close_alerts
  after insert or update of name on public.brands
  for each row execute function private.brand_closes_alerts();

-- A tracked brand goes by one more name. One that came with its brand says that the brand was added.
create function private.alias_closes_alerts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_brand public.brands;
begin
  select b.* into v_brand from public.brands b where b.id = new.brand_id;
  perform private.name_decided(v_brand.project_id, new.alias,
    case when v_brand.role = 'rival' and v_brand.parent_brand_id is null and v_brand.created_at = now()
      then 'rival_added'::public.alert_closing else 'alias_added' end);
  return null;
end;
$$;

create trigger brand_aliases_close_alerts
  after insert on public.brand_aliases
  for each row execute function private.alias_closes_alerts();

create function private.ignored_name_closes_alerts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.name_decided(new.project_id, new.name, 'name_ignored');
  return null;
end;
$$;

create trigger ignored_names_close_alerts
  after insert on public.ignored_names
  for each row execute function private.ignored_name_closes_alerts();

create function private.global_name_closes_alerts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.name_decided(null, new.name, 'name_ignored');
  return null;
end;
$$;

create trigger global_ignored_names_close_alerts
  after insert on public.global_ignored_names
  for each row execute function private.global_name_closes_alerts();

-- A line of the facts sheet changed or went: the wrong facts it was held against are judged afresh with
-- the next check (section 4.7).
create function private.fact_closes_alerts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_alerts uuid[] := array(
    select a.id from public.alerts a
    where a.project_id = old.project_id and a.rule = 'wrong_fact' and a.closed_at is null
      and a.facts -> 'sheet' @> jsonb_build_array(jsonb_build_object('id', old.id::text))
  );
begin
  if cardinality(v_alerts) > 0 then
    perform private.close_alerts(v_alerts, 'facts_updated');
  end if;
  return null;
end;
$$;

create trigger facts_close_alerts
  after delete on public.facts
  for each row execute function private.fact_closes_alerts();
create trigger facts_change_closes_alerts
  after update of field, value on public.facts
  for each row when (new.value is distinct from old.value or new.field is distinct from old.field)
  execute function private.fact_closes_alerts();

-- Every tracked project is watched from its first day (F7-07) -------------------------------------------

-- All three rules on, quiet hours from 21:00, and emails to whoever set the project up, or to the Owner.
create function private.watch_project()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.alert_settings (project_id, workspace_id) values (new.id, new.workspace_id);
  insert into public.alert_recipients (project_id, user_id, workspace_id)
  select new.id, m.user_id, new.workspace_id
  from public.members m
  where m.workspace_id = new.workspace_id and m.status = 'active'
    and (m.role = 'owner' or m.user_id = (select auth.uid()))
  order by (m.user_id = (select auth.uid())) is true desc
  limit 1;
  return null;
end;
$$;

create trigger projects_watch
  after insert on public.projects
  for each row when (new.kind = 'tracking')
  execute function private.watch_project();

insert into public.alert_settings (project_id, workspace_id)
select p.id, p.workspace_id from public.projects p where p.kind = 'tracking';

insert into public.alert_recipients (project_id, user_id, workspace_id)
select p.id, m.user_id, p.workspace_id
from public.projects p
join public.members m on m.workspace_id = p.workspace_id and m.role = 'owner' and m.status = 'active'
where p.kind = 'tracking';

-- Privileges on the functions -------------------------------------------------------------------------
-- Supabase lets every API role execute new functions by default, so each is taken away and given to the
-- people it is for.

revoke all on function
  private.alerts_to_change(uuid),
  private.close_alerts(uuid[], public.alert_closing),
  private.leave_slack_channels(uuid),
  private.slack_unused(text),
  private.name_decided(uuid, text, public.alert_closing),
  private.brand_closes_alerts(),
  private.alias_closes_alerts(),
  private.ignored_name_closes_alerts(),
  private.global_name_closes_alerts(),
  private.fact_closes_alerts(),
  private.watch_project()
from public, anon, authenticated;

revoke all on function
  public.set_alert_rule(uuid, text, boolean),
  public.set_alert_quiet_hours(uuid, integer),
  public.set_alert_recipient(uuid, uuid, boolean),
  public.set_alert_channel(uuid, text, text),
  public.mute_alerts(uuid, boolean),
  public.set_alert_time_zone(uuid, text),
  public.save_slack_connection(uuid, text, text, text, text),
  public.slack_token_box(uuid),
  public.remove_slack_connection(uuid),
  public.client_alerts_on(),
  public.set_client_alerts(boolean)
from public, anon, authenticated;

grant execute on function
  public.set_alert_rule(uuid, text, boolean),
  public.set_alert_quiet_hours(uuid, integer),
  public.set_alert_recipient(uuid, uuid, boolean),
  public.set_alert_channel(uuid, text, text),
  public.mute_alerts(uuid, boolean),
  public.set_alert_time_zone(uuid, text),
  public.save_slack_connection(uuid, text, text, text, text),
  public.slack_token_box(uuid),
  public.remove_slack_connection(uuid),
  public.client_alerts_on(),
  public.set_client_alerts(boolean)
to authenticated;

-- Table privileges and row-level security ---------------------------------------------------------------

revoke all on table
  public.alert_settings, public.alert_recipients, public.alerts, public.alert_checks, public.alert_notices,
  public.slack_connections
from anon, authenticated;

grant select on table
  public.alert_settings, public.alert_recipients, public.alerts, public.alert_checks
to authenticated;
-- Nothing of the worker's bookkeeping.
grant select (
  id, workspace_id, alert_id, told_on, told, channel, user_id, slack_channel_id, slack_channel_name, slack_failure,
  due_at, state, sent_at, failure, created_at
) on table public.alert_notices to authenticated;
-- Never the token, encrypted as it is: `slack_token_box` gives it to the Owner and the Admins alone.
grant select (
  workspace_id, team_id, team_name, connected_by, connected_at, lost_at, lost_reason
) on table public.slack_connections to authenticated;

alter table public.alert_settings enable row level security;
alter table public.alert_recipients enable row level security;
alter table public.alerts enable row level security;
alter table public.alert_checks enable row level security;
alter table public.alert_notices enable row level security;
alter table public.slack_connections enable row level security;

create policy "members read alert settings" on public.alert_settings
  for select to authenticated using (private.is_member(workspace_id));
create policy "members read alert recipients" on public.alert_recipients
  for select to authenticated using (private.is_member(workspace_id));
create policy "members read alerts" on public.alerts
  for select to authenticated using (private.is_member(workspace_id));
create policy "members read the checks of the rules" on public.alert_checks
  for select to authenticated using (private.is_member(workspace_id));
create policy "members read alert notices" on public.alert_notices
  for select to authenticated using (private.is_member(workspace_id));
create policy "members read their Slack connection" on public.slack_connections
  for select to authenticated using (private.is_member(workspace_id));
