-- Step 13: client reports and the live client view (F6-01, F6-02, F6-06, F6-10 to F6-12, F6-14, SP-05).
--
-- Members read their projects' schedules, recipients, reports, emails and links, and change them
-- through the functions below; the worker makes the reports, sends them and records what came back.
-- Nobody changes a number: once made, a report's content is written by no function here, only the
-- agency's comments beside it (F6-14). People without an account come in by a link's token alone, and
-- see one report, or the parts of one project's live view its agency chose.

-- bcrypt for passcodes, and an HMAC for the pass a right one earns. Supabase keeps it in `extensions`.
create extension if not exists pgcrypto with schema extensions;

-- Links -------------------------------------------------------------------------------------------

-- 32 random bytes in base64url, as every link's token is.
create function private.new_token()
returns text
language sql
volatile
security definer
set search_path = ''
as $$
  select rtrim(translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/', '-_'), '=');
$$;

-- The link a token opens, found by its hash; a row of nulls for anything else.
create function private.client_link(p_token text)
returns public.client_links
language sql
stable
security definer
set search_path = ''
as $$
  select l.*
  from public.client_links l
  where p_token ~ '^[A-Za-z0-9_-]{43}$'
    and l.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
$$;

-- Whether a link opens nothing any more (F6-12): it was revoked, its project archived, or the agency
-- is leaving. Every public page asks here, so step 15's cancellation has one place to add itself.
create function private.link_stopped(p_link public.client_links)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_link.revoked_at is not null or not exists (
    select 1
    from public.workspaces w
    join public.projects p on p.workspace_id = w.id
    where w.id = p_link.workspace_id and w.status = 'active'
      and p.id = p_link.project_id and p.status <> 'archived'
  );
$$;

-- The Owner's address: where a client's answer goes until the agency sets its own reply-to.
create function private.owner_email(p_workspace_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select u.email::text
  from public.members m
  join auth.users u on u.id = m.user_id
  where m.workspace_id = p_workspace_id and m.role = 'owner'
  limit 1;
$$;

-- What a public page needs to look like the agency's own and say how to reach it (F6-12, F6-15). A
-- plan without white-label carries our branding instead, which the page decides. The Owner's address
-- stands in until a reply-to is set, as it does in the emails, so there is always somebody to ask.
create function private.agency_card(p_workspace_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'name', w.name,
    'white_label', coalesce(l.white_label, false),
    'branding', case when b.workspace_id is null then null else jsonb_build_object(
      'display_name', b.display_name,
      'accent', b.accent,
      'logo', b.logo,
      'footer', b.footer,
      'cta_label', b.cta_label,
      'cta_url', b.cta_url
    ) end,
    'contact', coalesce(b.reply_to, private.owner_email(w.id))
  )
  from public.workspaces w
  left join public.workspace_branding b on b.workspace_id = w.id
  left join lateral private.plan_limits(w.id) l on true
  where w.id = p_workspace_id;
$$;

-- Adds a link and gives it back. The worker adds one for each report; a member, a project's live view.
create function private.add_client_link(
  p_workspace_id uuid,
  p_project_id uuid,
  p_kind public.client_link_kind,
  p_agency_path text,
  p_report_id uuid default null,
  p_sections public.view_section[] default null,
  p_passcode_hash text default null
)
returns public.client_links
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token text := private.new_token();
  v_link public.client_links;
begin
  insert into public.client_links (
    workspace_id, project_id, kind, report_id, token, token_hash, agency_path, sections, passcode_hash
  )
  values (
    p_workspace_id, p_project_id, p_kind, p_report_id, v_token,
    encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), p_agency_path, p_sections, p_passcode_hash
  )
  returning * into v_link;
  return v_link;
end;
$$;

-- What a link opens ---------------------------------------------------------------------------------

-- A released report by its link (F6-10): its frozen content and branding, the agency's comments, and
-- when it went out. A draft opens for the workspace's own people alone, who may be looking it over; to
-- anyone else it does not exist yet.
create function public.shared_report(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_link public.client_links := private.client_link(p_token);
  v_report public.client_reports;
begin
  if v_link.id is null or v_link.kind <> 'report' then
    return null;
  end if;
  select r.* into v_report from public.client_reports r where r.id = v_link.report_id;
  if v_report.state <> 'released'
     and not (v_report.state = 'held' and private.is_member(v_link.workspace_id)) then
    return null;
  end if;
  if private.link_stopped(v_link) then
    return jsonb_build_object(
      'state', 'stopped', 'path', v_link.agency_path, 'agency', private.agency_card(v_link.workspace_id)
    );
  end if;
  return jsonb_build_object(
    'state', 'live',
    'path', v_link.agency_path,
    'draft', v_report.state = 'held',
    'send_on', v_report.send_on,
    'released_at', v_report.released_at,
    'report', v_report.report,
    'branding', v_report.branding,
    'comments', v_report.comments,
    'pdf', v_report.pdf_state
  );
end;
$$;

-- Counts a person opening a report or a live view (F6-11), the workspace's own left out.
create function public.count_link_view(p_token text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_link public.client_links := private.client_link(p_token);
begin
  if v_link.id is null or private.link_stopped(v_link) or private.is_member(v_link.workspace_id) then
    return;
  end if;
  if v_link.kind = 'report' and not exists (
    select 1 from public.client_reports r where r.id = v_link.report_id and r.state = 'released'
  ) then
    return;
  end if;
  update public.client_links l
  set views = l.views + 1, last_viewed_at = now()
  where l.id = v_link.id;
end;
$$;

-- One answer behind a report (step 09 section 4.4), now narrowed to the answers that report cites
-- (S09-13) and dressed in the report's own branding. A live view cites none.
create or replace function public.shared_evidence(p_token text, p_link_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_link public.client_links := private.client_link(p_token);
  v_report public.client_reports;
  v_agency jsonb;
  v_card jsonb;
begin
  if v_link.id is null then
    return null;
  end if;
  select r.* into v_report from public.client_reports r where r.id = v_link.report_id;
  if v_link.kind = 'report' and v_report.state <> 'released'
     and not (v_report.state = 'held' and private.is_member(v_link.workspace_id)) then
    return null;
  end if;

  v_agency := private.agency_card(v_link.workspace_id);
  if private.link_stopped(v_link) then
    return jsonb_build_object('state', 'stopped', 'agency', v_agency);
  end if;
  -- evidence_answer reads it as the owner, past row-level security, and only in the link's project.
  if p_link_id is not null and (v_report.report -> 'evidence') ? p_link_id::text then
    v_card := public.evidence_answer(v_link.project_id, p_link_id);
  end if;
  if v_card is null then
    return jsonb_build_object('state', 'missing', 'agency', v_agency);
  end if;
  return jsonb_build_object(
    'state', 'answer', 'agency', v_agency, 'branding', v_report.branding, 'card', v_card
  );
end;
$$;

-- The live view's passcode (F6-12) ------------------------------------------------------------------

-- What a right passcode earns: a pass the browser keeps, good for seven days and for this link and
-- this passcode alone, since the passcode's own hash signs it. Changing the passcode ends every pass.
create function private.view_pass(p_link public.client_links, p_until bigint)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select p_until::text || '.' || encode(
    extensions.hmac(p_link.token_hash || '.' || p_until::text, p_link.passcode_hash, 'sha256'), 'hex'
  );
$$;

-- Whether a live view is open to the holder of this pass: always, when it has no passcode.
create function private.view_open(p_link public.client_links, p_pass text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p_link.passcode_hash is null then true
    when p_pass ~ '^[0-9]{1,12}[.][0-9a-f]{64}$' then
      split_part(p_pass, '.', 1)::bigint > extract(epoch from now())
      and p_pass = private.view_pass(p_link, split_part(p_pass, '.', 1)::bigint)
    else false
  end;
$$;

-- Tries a passcode. Ten wrong ones in a row close the door for 15 minutes, whoever tries: a passcode
-- can be four digits long, and this is what keeps somebody from trying them all.
create function public.unlock_view(p_token text, p_passcode text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_link public.client_links := private.client_link(p_token);
  v_tries smallint;
  v_until bigint;
begin
  if v_link.id is null or v_link.kind <> 'view' or private.link_stopped(v_link)
     or v_link.passcode_hash is null then
    return jsonb_build_object('state', 'closed');
  end if;
  -- One try at a time, so that many at once cannot slip past the count.
  select l.* into v_link from public.client_links l where l.id = v_link.id for update;
  if v_link.passcode_locked_until > now() then
    return jsonb_build_object('state', 'wait', 'until', v_link.passcode_locked_until);
  end if;
  if char_length(p_passcode) between 1 and 64
     and extensions.crypt(p_passcode, v_link.passcode_hash) = v_link.passcode_hash then
    update public.client_links l
    set passcode_tries = 0, passcode_locked_until = null
    where l.id = v_link.id and (l.passcode_tries > 0 or l.passcode_locked_until is not null);
    v_until := extract(epoch from now() + interval '7 days')::bigint;
    return jsonb_build_object(
      'state', 'open', 'pass', private.view_pass(v_link, v_until), 'until', to_timestamp(v_until)
    );
  end if;
  v_tries := v_link.passcode_tries + 1;
  update public.client_links l
  set passcode_tries = case when v_tries >= 10 then 0 else v_tries end,
    passcode_locked_until = case when v_tries >= 10 then now() + interval '15 minutes' end
  where l.id = v_link.id
  returning l.* into v_link;
  if v_link.passcode_locked_until is not null then
    return jsonb_build_object('state', 'wait', 'until', v_link.passcode_locked_until);
  end if;
  return jsonb_build_object('state', 'wrong');
end;
$$;

-- The rules, in one place -------------------------------------------------------------------------

-- Reports are made while a plan tracks: writing one costs money, and a trial or pilot that has ended
-- spends none (S07-04).
create function private.require_reports(p_workspace_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_plan record;
begin
  select l.plan_id, l.plan_name, l.ended, l.tracking into v_plan from private.plan_limits(p_workspace_id) l;
  perform private.require_current_plan(v_plan.plan_id, v_plan.ended, v_plan.plan_name);
  if not v_plan.tracking then
    raise exception 'The % plan tracks nothing to report on', v_plan.plan_name using hint = 'no_reports';
  end if;
end;
$$;

-- The caller's report, locked for the change that follows.
create function private.report_to_change(p_report_id uuid)
returns public.client_reports
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_report public.client_reports;
begin
  select r.* into v_report from public.client_reports r where r.id = p_report_id;
  perform private.sources_workspace(v_report.project_id);
  select r.* into v_report from public.client_reports r where r.id = p_report_id for update;
  return v_report;
end;
$$;

-- The caller's recipient, locked for the change that follows.
create function private.recipient_to_change(p_recipient_id uuid)
returns public.report_recipients
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_recipient public.report_recipients;
begin
  select r.* into v_recipient from public.report_recipients r where r.id = p_recipient_id;
  perform private.sources_workspace(v_recipient.project_id);
  select r.* into v_recipient
  from public.report_recipients r
  where r.id = p_recipient_id and r.removed_at is null
  for update;
  if v_recipient.id is null then
    raise exception 'That address is no longer on the list' using errcode = '22023', hint = 'recipient_gone';
  end if;
  return v_recipient;
end;
$$;

-- A region's own time zone, as browsers name them. Abbreviations and fixed offsets are refused, because
-- they do not follow the clocks when those change.
create function private.region_time_zone(p_zone text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_zone is null
     or p_zone !~ '^(UTC|(Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific)/.+)$'
     or not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = p_zone) then
    raise exception 'Unknown time zone' using errcode = '22023', hint = 'time_zone';
  end if;
  return p_zone;
end;
$$;

-- A name or a note as a person types it, or null.
create function private.report_words(p_words text, p_most integer, p_hint text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_words text := nullif(btrim(regexp_replace(coalesce(p_words, ''), '[[:space:][:cntrl:]]+', ' ', 'g')), '');
begin
  if char_length(v_words) > p_most then
    raise exception 'That takes up to % characters', p_most using
      errcode = '22023', hint = p_hint, detail = jsonb_build_object('limit', p_most)::text;
  end if;
  return v_words;
end;
$$;

-- The schedule (F6-06) ------------------------------------------------------------------------------

create function public.set_report_schedule(
  p_project_id uuid,
  p_kind text,
  p_enabled boolean,
  p_send_on text,
  p_hold boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace uuid := private.sources_workspace(p_project_id);
begin
  if p_kind is null or p_kind <> all (enum_range(null::public.report_kind)::text[])
     or p_send_on is null or p_send_on <> all (enum_range(null::public.report_send_day)::text[])
     or (p_kind = 'monthly') <> (p_send_on in ('first_of_month', 'second_working_day'))
     or p_enabled is null or p_hold is null then
    raise exception 'Unknown report or day' using errcode = '22023', hint = 'report_schedule';
  end if;
  if p_enabled then
    perform private.require_reports(v_workspace);
  end if;
  insert into public.report_schedules as s (project_id, workspace_id, kind, enabled, send_on, hold, updated_by)
  values (
    p_project_id, v_workspace, p_kind::public.report_kind, p_enabled, p_send_on::public.report_send_day,
    p_hold, (select auth.uid())
  )
  on conflict (project_id, kind) do update
  set since = case
        when excluded.enabled and (not s.enabled or s.send_on <> excluded.send_on) then now()
        else s.since
      end,
    enabled = excluded.enabled,
    send_on = excluded.send_on,
    hold = excluded.hold,
    updated_by = excluded.updated_by,
    updated_at = now();
  perform private.audit(v_workspace, 'report.schedule_changed', 'project', p_project_id::text,
    jsonb_build_object('kind', p_kind, 'enabled', p_enabled, 'send_on', p_send_on, 'hold', p_hold));
end;
$$;

-- Who gets them (F6-06, F6-14) ----------------------------------------------------------------------

-- Adds an address. One that bounced or called a report spam anywhere in the workspace comes in paused,
-- and so does one that unsubscribed from this project's reports, however often it is added.
create function public.add_report_recipient(
  p_project_id uuid,
  p_email text,
  p_name text default null,
  p_note text default null,
  p_time_zone text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace uuid := private.sources_workspace(p_project_id);
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_name text := private.report_words(p_name, 80, 'recipient_name');
  v_note text := private.report_words(p_note, 120, 'recipient_note');
  v_zone text := private.region_time_zone(p_time_zone);
  v_paused public.report_recipients;
  v_id uuid;
begin
  if char_length(v_email) > 254 or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'Not an email address' using errcode = '22023', hint = 'recipient_email';
  end if;
  -- A project's list is changed one person at a time, so two at once cannot both take the last place.
  perform pg_advisory_xact_lock(hashtextextended('report_recipients:' || p_project_id::text, 0));
  if exists (
    select 1 from public.report_recipients r
    where r.project_id = p_project_id and r.email = v_email and r.removed_at is null
  ) then
    raise exception 'That address is on the list already' using errcode = '22023', hint = 'recipient_exists';
  end if;
  if (
    select count(*) from public.report_recipients r
    where r.project_id = p_project_id and r.removed_at is null
  ) >= 20 then
    raise exception 'A project''s reports go to 20 addresses at most' using
      errcode = '22023', hint = 'recipients_full', detail = '{"limit": 20}';
  end if;

  -- Back on the list, with its pause.
  update public.report_recipients r
  set removed_at = null, name = v_name, note = v_note, time_zone = v_zone
  where r.project_id = p_project_id and r.email = v_email
  returning r.id into v_id;
  if v_id is null then
    select r.* into v_paused
    from public.report_recipients r
    where r.workspace_id = v_workspace and r.email = v_email and r.paused in ('bounced', 'complained')
    order by r.paused_at desc
    limit 1;
    insert into public.report_recipients (
      workspace_id, project_id, email, name, note, time_zone, unsubscribe_token, created_by,
      paused, paused_at, paused_note, told_at
    )
    values (
      v_workspace, p_project_id, v_email, v_name, v_note, v_zone, private.new_token(), (select auth.uid()),
      v_paused.paused, v_paused.paused_at, v_paused.paused_note, v_paused.told_at
    )
    returning id into v_id;
  end if;
  perform private.audit(v_workspace, 'report.recipient_added', 'project', p_project_id::text,
    jsonb_build_object('email', v_email));
  return v_id;
end;
$$;

create function public.update_report_recipient(
  p_recipient_id uuid,
  p_name text,
  p_note text,
  p_time_zone text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_recipient public.report_recipients := private.recipient_to_change(p_recipient_id);
begin
  update public.report_recipients r
  set name = private.report_words(p_name, 80, 'recipient_name'),
    note = private.report_words(p_note, 120, 'recipient_note'),
    time_zone = private.region_time_zone(p_time_zone)
  where r.id = v_recipient.id;
end;
$$;

-- Takes an address off the list; what was still to go to it does not go. A paused one keeps its row,
-- out of sight, so that its pause outlives the list (F6-14).
create function public.remove_report_recipient(p_recipient_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_recipient public.report_recipients := private.recipient_to_change(p_recipient_id);
begin
  update public.report_deliveries d
  set state = 'cancelled'
  where d.recipient_id = v_recipient.id and d.state = 'due';
  if v_recipient.paused is null then
    delete from public.report_recipients r where r.id = v_recipient.id;
  else
    update public.report_recipients r set removed_at = now() where r.id = v_recipient.id;
  end if;
  perform private.audit(v_recipient.workspace_id, 'report.recipient_removed', 'project',
    v_recipient.project_id::text, jsonb_build_object('email', v_recipient.email));
end;
$$;

-- Tries an address again after a bounce, in every project of the workspace: a full mailbox empties, and a
-- new one gets made. Nobody but the person themselves undoes a complaint or an unsubscription.
create function public.resume_report_recipient(p_recipient_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_recipient public.report_recipients := private.recipient_to_change(p_recipient_id);
begin
  if v_recipient.paused is distinct from 'bounced' then
    raise exception 'Only an address that bounced can be tried again'
      using errcode = '22023', hint = 'recipient_paused';
  end if;
  update public.report_recipients r
  set paused = null, paused_at = null, paused_note = null, told_at = null, removed_at = null
  where r.workspace_id = v_recipient.workspace_id and r.email = v_recipient.email and r.paused = 'bounced'
    and r.removed_at is null;
  perform private.audit(v_recipient.workspace_id, 'report.recipient_resumed', 'project',
    v_recipient.project_id::text, jsonb_build_object('email', v_recipient.email));
end;
$$;

-- What the unsubscribe page says, by the token in an email (F6-14). It works for as long as the row is
-- there, whatever became of the project.
create function public.report_emails(p_token text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'on', r.paused is null and r.removed_at is null,
    'can_resume', r.paused = 'unsubscribed' and r.removed_at is null,
    'project', p.brand_name,
    'agency', private.agency_card(r.workspace_id)
  )
  from public.report_recipients r
  join public.projects p on p.id = r.project_id
  where p_token ~ '^[A-Za-z0-9_-]{43}$' and r.unsubscribe_token = p_token;
$$;

-- Stops a person's emails, or starts them again: theirs to say, and nobody's at the agency.
create function public.set_report_emails(p_token text, p_on boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_recipient public.report_recipients;
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{43}$' then
    return;
  end if;
  select r.* into v_recipient
  from public.report_recipients r
  where r.unsubscribe_token = p_token
  for update;
  if v_recipient.id is null then
    return;
  end if;
  if coalesce(p_on, false) then
    update public.report_recipients r
    set paused = null, paused_at = null, paused_note = null, told_at = null
    where r.id = v_recipient.id and r.paused = 'unsubscribed' and r.removed_at is null;
  else
    update public.report_recipients r
    set paused = 'unsubscribed', paused_at = now(), paused_note = null
    where r.id = v_recipient.id and r.paused is null;
    if found then
      update public.report_deliveries d
      set state = 'cancelled'
      where d.recipient_id = v_recipient.id and d.state = 'due';
    end if;
  end if;
end;
$$;

-- Reports -------------------------------------------------------------------------------------------

-- Queues a report's emails, one for each address on the list that is not paused. A scheduled report is
-- due at 9:00 on each reader's own clock on its day (F6-06), or at once when that has passed; one a
-- person asked for, or sends again, goes at once.
create function private.queue_report_emails(p_report public.client_reports, p_now boolean)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  insert into public.report_deliveries (
    workspace_id, project_id, report_id, recipient_id, email, name, round, due_at
  )
  select r.workspace_id, r.project_id, p_report.id, r.id, r.email, r.name,
    1 + coalesce((select max(d.round) from public.report_deliveries d where d.report_id = p_report.id), 0),
    case
      when p_now or p_report.send_on is null then now()
      else greatest(now(), (p_report.send_on + time '09:00') at time zone r.time_zone)
    end
  from public.report_recipients r
  where r.project_id = p_report.project_id and r.paused is null and r.removed_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Lets a finished report out: its link opens, a monthly report's PDF is printed, its emails queue.
create function private.release_report(p_report_id uuid, p_by uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_report public.client_reports;
begin
  update public.client_reports r
  set state = 'released', released_at = now(), released_by = p_by,
    pdf_state = case when r.kind = 'monthly' then 'pending' else 'none' end::public.audit_pdf_state,
    pdf_attempts = 0, pdf_claimed_at = null
  where r.id = p_report_id and r.state = 'held'
  returning r.* into v_report;
  if v_report.id is not null then
    perform private.queue_report_emails(v_report, false);
  end if;
end;
$$;

-- "Generate now": asks for a period's report, which then waits for approval whatever the schedule says. A
-- draft of the same period is made afresh. Each costs a model call, so an hour takes only so many.
create function public.request_report(p_project_id uuid, p_kind text, p_from date)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace uuid := private.sources_workspace(p_project_id);
  v_today date := (now() at time zone 'utc')::date;
  v_id uuid;
begin
  if p_kind is null or p_kind <> all (enum_range(null::public.report_kind)::text[])
     or p_from is null or p_from > v_today or p_from < v_today - 400
     or (p_kind = 'monthly' and extract(day from p_from) <> 1)
     or (p_kind = 'weekly' and extract(isodow from p_from) <> 1) then
    raise exception 'A report covers a month or a week that has begun'
      using errcode = '22023', hint = 'report_period';
  end if;
  perform private.require_reports(v_workspace);
  if exists (select 1 from public.projects p where p.id = p_project_id and p.status = 'paused') then
    raise exception 'This project is paused' using hint = 'project_paused';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('report_requests:' || v_workspace::text, 0));
  if (
    select count(*) from public.audit_log a
    where a.workspace_id = v_workspace and a.action = 'report.requested'
      and a.created_at > now() - interval '1 hour'
  ) >= 30 then
    raise exception 'Too many reports in the last hour' using
      errcode = '22023', hint = 'report_rate', detail = '{"limit": 30}';
  end if;

  insert into public.client_reports as r (
    workspace_id, project_id, kind, period_from, period_to, trigger, requested_by, hold
  )
  values (
    v_workspace, p_project_id, p_kind::public.report_kind, p_from,
    case when p_kind = 'monthly' then (p_from + interval '1 month')::date else p_from + 7 end,
    'person', (select auth.uid()), true
  )
  on conflict (project_id, kind, period_from) where state in ('preparing', 'held', 'failed')
  do update set state = 'preparing', attempts = 0, claimed_at = null, made_at = null, failure = null,
    report = null, branding = null, requested_by = excluded.requested_by, hold = true
  returning r.id into v_id;
  perform private.audit(v_workspace, 'report.requested', 'report', v_id::text,
    jsonb_build_object('kind', p_kind, 'from', p_from));
  return v_id;
end;
$$;

-- "Approve and send" (F6-06). Approved twice at the same moment, it goes out once.
create function public.approve_report(p_report_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_report public.client_reports := private.report_to_change(p_report_id);
begin
  if v_report.state = 'released' then
    return;
  end if;
  if v_report.state <> 'held' then
    raise exception 'Only a report that is ready can be approved'
      using errcode = '22023', hint = 'report_not_ready';
  end if;
  perform private.release_report(v_report.id, (select auth.uid()));
  perform private.audit(v_report.workspace_id, 'report.approved', 'report', v_report.id::text,
    jsonb_build_object('kind', v_report.kind, 'from', v_report.period_from));
end;
$$;

-- Decides against sending a draft. A report that went out stays in the archive.
create function public.discard_report(p_report_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_report public.client_reports := private.report_to_change(p_report_id);
begin
  if v_report.state = 'discarded' then
    return;
  end if;
  if v_report.state = 'released' then
    raise exception 'This report has gone out' using errcode = '22023', hint = 'report_sent';
  end if;
  update public.client_reports r
  set state = 'discarded', failure = null, claimed_at = null
  where r.id = v_report.id;
  perform private.audit(v_report.workspace_id, 'report.discarded', 'report', v_report.id::text,
    jsonb_build_object('kind', v_report.kind, 'from', v_report.period_from));
end;
$$;

-- Puts the agency's own words beside a number, or takes them away (F6-14): the one thing about a report
-- that can change. Its PDF is printed again, so that the page and the PDF say the same (DR-01).
create function public.comment_report(p_report_id uuid, p_place text, p_comment text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_report public.client_reports := private.report_to_change(p_report_id);
  v_comment text := private.report_words(p_comment, 400, 'report_comment');
begin
  if p_place is null or p_place not in (
    'report', 'share_of_voice', 'mention_rate', 'average_position', 'citation_rate'
  ) then
    raise exception 'A comment stands beside the report or one of its numbers'
      using errcode = '22023', hint = 'report_place';
  end if;
  if v_report.state not in ('held', 'released') then
    raise exception 'Only a finished report takes a comment'
      using errcode = '22023', hint = 'report_not_ready';
  end if;
  if v_report.comments ->> p_place is not distinct from v_comment then
    return;
  end if;
  update public.client_reports r
  set comments = case
        when v_comment is null then r.comments - p_place
        else r.comments || jsonb_build_object(p_place, v_comment)
      end,
    pdf_state = case when r.pdf_state = 'none' then 'none' else 'pending' end::public.audit_pdf_state,
    pdf_attempts = 0, pdf_claimed_at = null
  where r.id = v_report.id;
  perform private.audit(v_report.workspace_id, 'report.commented', 'report', v_report.id::text,
    jsonb_strip_nulls(jsonb_build_object(
      'kind', v_report.kind, 'from', v_report.period_from, 'place', p_place, 'comment', v_comment
    )));
end;
$$;

-- Sends a report again (F6-11), to everyone on the list as it is now. Five times a day at most: the
-- sending domain's good name is every agency's.
create function public.resend_report(p_report_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_report public.client_reports := private.report_to_change(p_report_id);
  v_count integer;
begin
  if v_report.state <> 'released' then
    raise exception 'Only a report that has gone out can be sent again'
      using errcode = '22023', hint = 'report_not_ready';
  end if;
  if (
    select count(distinct d.round) from public.report_deliveries d
    where d.report_id = v_report.id and d.round > 1 and d.created_at > now() - interval '1 day'
  ) >= 5 then
    raise exception 'Sent again five times today already' using
      errcode = '22023', hint = 'report_resend_rate', detail = '{"limit": 5}';
  end if;
  v_count := private.queue_report_emails(v_report, true);
  if v_count = 0 then
    raise exception 'Nobody on the list can be sent to' using errcode = '22023', hint = 'no_recipients';
  end if;
  perform private.audit(v_report.workspace_id, 'report.sent_again', 'report', v_report.id::text,
    jsonb_build_object('kind', v_report.kind, 'from', v_report.period_from, 'recipients', v_count));
  return v_count;
end;
$$;

-- Prints a report's PDF again after it failed.
create function public.request_report_pdf(p_report_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_report public.client_reports := private.report_to_change(p_report_id);
begin
  update public.client_reports r
  set pdf_state = 'pending', pdf_attempts = 0, pdf_claimed_at = null
  where r.id = v_report.id and r.state = 'released' and r.pdf_state = 'failed';
end;
$$;

-- The live client view (F6-12) ------------------------------------------------------------------------

-- Issues a project's live link. One that is there already stops at once, and the new one shows the same
-- sections and asks for the same passcode.
create function public.issue_view_link(p_project_id uuid, p_agency_path text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace uuid := private.sources_workspace(p_project_id);
  v_old public.client_links;
  v_link public.client_links;
begin
  if p_agency_path is null or char_length(p_agency_path) > 40
     or p_agency_path !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then
    raise exception 'Not a path' using errcode = '22023', hint = 'agency_path';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('view_link:' || p_project_id::text, 0));
  update public.client_links l
  set revoked_at = now()
  where l.project_id = p_project_id and l.kind = 'view' and l.revoked_at is null
  returning l.* into v_old;
  v_link := private.add_client_link(
    v_workspace, p_project_id, 'view', p_agency_path, null,
    coalesce(v_old.sections, array['tiles', 'trend', 'prompts']::public.view_section[]), v_old.passcode_hash
  );
  perform private.audit(v_workspace,
    case when v_old.id is null then 'view.link_issued' else 'view.link_reissued' end,
    'project', p_project_id::text);
  return v_link.id;
end;
$$;

-- The caller's live link, locked for the change that follows.
create function private.view_to_change(p_link_id uuid)
returns public.client_links
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_link public.client_links;
begin
  select l.* into v_link from public.client_links l where l.id = p_link_id;
  perform private.sources_workspace(v_link.project_id);
  select l.* into v_link
  from public.client_links l
  where l.id = p_link_id and l.kind = 'view' and l.revoked_at is null
  for update;
  if v_link.id is null then
    raise exception 'That link has been revoked' using errcode = '22023', hint = 'view_revoked';
  end if;
  return v_link;
end;
$$;

-- Chooses what the client sees; it applies at once.
create function public.set_view_sections(p_link_id uuid, p_sections text[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_link public.client_links := private.view_to_change(p_link_id);
  v_sections public.view_section[];
begin
  if p_sections is null or not p_sections <@ enum_range(null::public.view_section)::text[] then
    raise exception 'Unknown section' using errcode = '22023', hint = 'view_sections';
  end if;
  -- In the order they are shown, each once.
  select array_agg(s order by s) into v_sections
  from unnest(enum_range(null::public.view_section)) s
  where s::text = any (p_sections);
  if v_sections is null then
    raise exception 'The client has to see something' using errcode = '22023', hint = 'view_sections';
  end if;
  update public.client_links l set sections = v_sections where l.id = v_link.id;
  perform private.audit(v_link.workspace_id, 'view.sections_changed', 'project', v_link.project_id::text,
    jsonb_build_object('sections', v_sections));
end;
$$;

-- Sets the passcode, or takes it off when none is given. Kept as bcrypt makes it, never as typed.
create function public.set_view_passcode(p_link_id uuid, p_passcode text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_link public.client_links := private.view_to_change(p_link_id);
begin
  if p_passcode is not null and char_length(p_passcode) not between 4 and 64 then
    raise exception 'A passcode has 4 to 64 characters' using errcode = '22023', hint = 'view_passcode';
  end if;
  update public.client_links l
  set passcode_hash = case
        when p_passcode is not null then extensions.crypt(p_passcode, extensions.gen_salt('bf', 10))
      end,
    passcode_tries = 0, passcode_locked_until = null
  where l.id = v_link.id;
  perform private.audit(v_link.workspace_id,
    case when p_passcode is null then 'view.passcode_removed' else 'view.passcode_set' end,
    'project', v_link.project_id::text);
end;
$$;

-- Branding (F6-01) ------------------------------------------------------------------------------------

create or replace function private.tidy_workspace_branding()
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
  new.sender_name := nullif(btrim(regexp_replace(new.sender_name, '\s+', ' ', 'g')), '');
  new.reply_to := nullif(lower(btrim(new.reply_to)), '');
  new.updated_by := (select auth.uid());
  new.updated_at := now();
  return new;
end;
$$;

-- Files -----------------------------------------------------------------------------------------------

-- A deleted report's PDF goes too, as an audit's does.
create trigger client_reports_queue_files
  after delete on public.client_reports
  for each row when (old.pdf_key is not null)
  execute function private.queue_audit_files();

-- Function privileges -----------------------------------------------------------------------------------

revoke all on function
  private.new_token(),
  private.client_link(text),
  private.link_stopped(public.client_links),
  private.owner_email(uuid),
  private.agency_card(uuid),
  private.add_client_link(uuid, uuid, public.client_link_kind, text, uuid, public.view_section[], text),
  private.view_pass(public.client_links, bigint),
  private.view_open(public.client_links, text),
  private.require_reports(uuid),
  private.report_to_change(uuid),
  private.recipient_to_change(uuid),
  private.region_time_zone(text),
  private.report_words(text, integer, text),
  private.queue_report_emails(public.client_reports, boolean),
  private.release_report(uuid, uuid),
  private.view_to_change(uuid)
from public, anon, authenticated;

-- The worker's own.
grant execute on function
  private.add_client_link(uuid, uuid, public.client_link_kind, text, uuid, public.view_section[], text),
  private.release_report(uuid, uuid),
  private.owner_email(uuid)
to service_role;

revoke all on function
  public.shared_report(text),
  public.count_link_view(text),
  public.unlock_view(text, text),
  public.report_emails(text),
  public.set_report_emails(text, boolean),
  public.set_report_schedule(uuid, text, boolean, text, boolean),
  public.add_report_recipient(uuid, text, text, text, text),
  public.update_report_recipient(uuid, text, text, text),
  public.remove_report_recipient(uuid),
  public.resume_report_recipient(uuid),
  public.request_report(uuid, text, date),
  public.approve_report(uuid),
  public.discard_report(uuid),
  public.comment_report(uuid, text, text),
  public.resend_report(uuid),
  public.request_report_pdf(uuid),
  public.issue_view_link(uuid, text),
  public.set_view_sections(uuid, text[]),
  public.set_view_passcode(uuid, text)
from public, anon, authenticated;

-- What a client reaches with a token, signed in or not.
grant execute on function
  public.shared_report(text),
  public.count_link_view(text),
  public.unlock_view(text, text),
  public.report_emails(text),
  public.set_report_emails(text, boolean)
to anon, authenticated;

grant execute on function
  public.set_report_schedule(uuid, text, boolean, text, boolean),
  public.add_report_recipient(uuid, text, text, text, text),
  public.update_report_recipient(uuid, text, text, text),
  public.remove_report_recipient(uuid),
  public.resume_report_recipient(uuid),
  public.request_report(uuid, text, date),
  public.approve_report(uuid),
  public.discard_report(uuid),
  public.comment_report(uuid, text, text),
  public.resend_report(uuid),
  public.request_report_pdf(uuid),
  public.issue_view_link(uuid, text),
  public.set_view_sections(uuid, text[]),
  public.set_view_passcode(uuid, text)
to authenticated;

-- Table privileges and row-level security ---------------------------------------------------------------

revoke all on table
  public.report_schedules, public.report_recipients, public.client_reports, public.report_deliveries
from anon, authenticated;

grant select on table public.report_schedules to authenticated;
-- Never the unsubscribe token: whoever holds it can stop a client's emails.
grant select (
  id, workspace_id, project_id, email, name, note, time_zone, paused, paused_at, paused_note, removed_at,
  created_by, created_at
) on table public.report_recipients to authenticated;
-- Nothing of the worker's bookkeeping.
grant select (
  id, workspace_id, project_id, kind, period_from, period_to, trigger, requested_by, created_at, send_on, hold,
  state, made_at, failure, released_at, released_by, report, branding, baseline, comments, pdf_state, pdf_bytes
) on table public.client_reports to authenticated;
grant select (
  id, workspace_id, project_id, report_id, recipient_id, email, name, round, due_at, state, sent_at, with_pdf,
  failure, delivered_at, bounced_at, complained_at, opens, last_opened_at, created_at
) on table public.report_deliveries to authenticated;
-- The token, so that a member can copy the link, but neither hash.
grant select (
  kind, report_id, token, agency_path, sections, has_passcode, views, last_viewed_at
) on table public.client_links to authenticated;

grant insert (sender_name, reply_to) on table public.workspace_branding to authenticated;
grant update (sender_name, reply_to) on table public.workspace_branding to authenticated;

alter table public.report_schedules enable row level security;
alter table public.report_recipients enable row level security;
alter table public.client_reports enable row level security;
alter table public.report_deliveries enable row level security;

create policy "members read report schedules" on public.report_schedules
  for select to authenticated using (private.is_member(workspace_id));
create policy "members read report recipients" on public.report_recipients
  for select to authenticated using (private.is_member(workspace_id));
create policy "members read client reports" on public.client_reports
  for select to authenticated using (private.is_member(workspace_id));
create policy "members read report emails" on public.report_deliveries
  for select to authenticated using (private.is_member(workspace_id));
