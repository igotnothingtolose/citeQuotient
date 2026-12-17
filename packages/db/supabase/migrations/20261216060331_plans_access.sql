-- Step 07: the plans, the limits they set and the free-plan controls (F8-08, F8-17, F8-20, G2;
-- step 07 sections 4.3 to 4.5 and 4.8).
--
-- Plans are rows, so prices and limits change with an update rather than a release (R-23, FD-02).
-- Every limit is enforced here, by triggers that bind everyone, the service role and the seed
-- included, as a brand workspace's single project is (S03-08): adding a project or a prompt,
-- bringing one back, or moving a prompt to the daily schedule checks the workspace's plan. The
-- checks look only at what is being added, so nothing that already runs ever stops because a limit
-- was reached (F8-08). Starting an audit is checked by private.claim_audit, which step 10 calls.

-- The plans (section 4.3) -------------------------------------------------------------------------
-- From the strategy plan table, as the founders agreed for now (FD-02, decision S07-01). Prices are
-- monthly, in paise and cents, before GST; GBP prices wait for the founders (gap G3). A null limit
-- is not limited: Agency Scale's limits are set per deal on the workspace. The trial's prompts are
-- the Brand plan's 25, as the prototype shows; the pilot has Agency Starter's limits (FD-10).
-- Until step 10 builds audits, the Free plan is listed but not self-serve, and the trial's words
-- promise no audit (decision S07-03): step 10 changes these rows when its audits arrive.

insert into public.plans (
  id, name, kind, audience, sort, is_public, self_serve, price_inr_minor, price_usd_minor,
  price_gbp_minor, projects_limit, prompts_limit, daily_prompts_limit, audits_limit, tracking,
  white_label, days, blurb, features
)
values
  ('free', 'Free', 'free', 'brand', 10, true, false, 0, 0, null, 0, 0, 0, 3, false, false, null,
   'Three audits a month in our branding. No tracking.',
   array['3 audits a month', 'Audit link and PDF in our branding', 'No tracking']),
  ('brand', 'Brand', 'paid', 'brand', 20, true, true, 299900, 3900, null, 1, 25, 0, 0, true, false, null,
   'One brand, tracked weekly on four engines.',
   array['1 project', '25 weekly prompts', 'Evidence, gaps, fix list and alerts', 'Reports for your own team']),
  ('starter', 'Agency Starter', 'paid', 'agency', 30, true, true, 999900, 11900, null, 5, 100, 0, 10, true,
   true, null,
   'For agencies with a few clients.',
   array['5 client projects', '100 weekly prompts', '10 white-label audits a month',
         'White-label reports and client view links', 'Unlimited seats']),
  ('growth', 'Agency Growth', 'paid', 'agency', 40, true, true, 2499900, 29900, null, 15, 300, 30, 15, true,
   true, null,
   'More clients, plus daily runs for priority prompts.',
   array['15 client projects', '300 prompts, 30 of them daily', '15 white-label audits a month',
         'Everything in Starter']),
  ('scale', 'Agency Scale', 'custom', 'agency', 50, true, false, null, null, null, 40, null, null, null, true,
   true, null,
   'For agencies with 40 or more clients, on terms we agree together.',
   array['40+ client projects', 'Prompts, daily runs and audits to match', 'Everything in Growth']),
  ('trial', '14-day trial', 'trial', 'any', 60, true, true, 0, 0, null, 1, 25, 0, 1, true, false, 14,
   'No card. One project, tracked weekly on four engines.',
   array['1 project', '25 weekly prompts']),
  ('pilot', 'Pilot', 'pilot', 'agency', 70, false, false, 0, 0, null, 3, 100, 0, 10, true, true, 30,
   'A 30-day pilot for an agency, set up by our team.',
   array['3 client projects', '100 weekly prompts', '10 white-label audits a month', 'White-label reports']);

-- Free-plan controls (section 4.5) ----------------------------------------------------------------
-- One free workspace (the trial or the Free plan) per email domain, and per verified address at
-- the public email providers below, where one per domain would stop everyone after the first
-- sign-up (decision S07-05, a reading the founders confirm). Claims are kept as SHA-256 hashes,
-- never as addresses, and outlive the workspace and the account, so deleting and starting again
-- does not give a second free workspace.

create table private.public_email_domains (
  domain text primary key check (domain = lower(btrim(domain)) and domain ~ '^[a-z0-9.-]+\.[a-z]+$')
);

insert into private.public_email_domains (domain)
values
  ('gmail.com'), ('googlemail.com'), ('yahoo.com'), ('yahoo.co.in'), ('yahoo.in'), ('yahoo.co.uk'),
  ('ymail.com'), ('rocketmail.com'), ('outlook.com'), ('outlook.in'), ('hotmail.com'), ('hotmail.co.uk'),
  ('live.com'), ('live.in'), ('live.co.uk'), ('msn.com'), ('icloud.com'), ('me.com'), ('mac.com'),
  ('aol.com'), ('proton.me'), ('protonmail.com'), ('pm.me'), ('gmx.com'), ('gmx.net'), ('mail.com'),
  ('zoho.com'), ('zohomail.com'), ('zohomail.in'), ('yandex.com'), ('rediffmail.com'), ('tutanota.com'),
  ('tuta.io'), ('fastmail.com'), ('hey.com'), ('btinternet.com'), ('sky.com'), ('virginmedia.com'),
  ('talktalk.net'), ('qq.com'), ('163.com');

create table private.free_workspace_claims (
  claim_key text primary key check (claim_key ~ '^(domain|address):[0-9a-f]{64}$'),
  workspace_id uuid references public.workspaces (id) on delete set null,
  user_id uuid references auth.users (id) on delete set null,
  claimed_at timestamptz not null default now()
);

create index free_workspace_claims_workspace_id_idx on private.free_workspace_claims (workspace_id);

-- Free audits started, for the rate limits per account and per audited domain (F8-17, F1-17).
create table private.free_audits (
  id bigint generated always as identity primary key,
  workspace_id uuid references public.workspaces (id) on delete set null,
  user_id uuid references auth.users (id) on delete set null,
  domain text not null check (domain = lower(btrim(domain)) and char_length(domain) between 1 and 253),
  started_at timestamptz not null default now()
);

create index free_audits_user_started_idx on private.free_audits (user_id, started_at);
create index free_audits_domain_started_idx on private.free_audits (domain, started_at);

-- No policies: only the functions below, running as the tables' owner, read or write them.
alter table private.public_email_domains enable row level security;
alter table private.free_workspace_claims enable row level security;
alter table private.free_audits enable row level security;
revoke all on table private.public_email_domains, private.free_workspace_claims, private.free_audits
  from public, anon, authenticated;

-- The claim key of an email address: its domain, or the address itself at a public provider, with
-- "+tags" dropped there (and Gmail's dots), so name+1@gmail.com is name@gmail.com.
create function private.free_email_key(p_email text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_address text := lower(btrim(coalesce(p_email, '')));
  v_local text := split_part(v_address, '@', 1);
  v_domain text := split_part(v_address, '@', 2);
begin
  if v_local = '' or v_domain = '' or v_address !~ '^[^@]+@[^@]+$' then
    return null;
  end if;
  if v_domain = 'googlemail.com' then
    v_domain := 'gmail.com';
  end if;
  if exists (select 1 from private.public_email_domains d where d.domain = v_domain) then
    v_local := split_part(v_local, '+', 1);
    if v_domain = 'gmail.com' then
      v_local := replace(v_local, '.', '');
    end if;
    return 'address:' || encode(sha256(convert_to(v_local || '@' || v_domain, 'UTF8')), 'hex');
  end if;
  return 'domain:' || encode(sha256(convert_to(v_domain, 'UTF8')), 'hex');
end;
$$;

-- Takes the free place of the person's email domain (or address) for this workspace, or refuses
-- when another workspace holds it. The same workspace may claim again (the trial, then Free).
create function private.claim_free_workspace(p_workspace_id uuid, p_user_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_email text;
  v_confirmed timestamptz;
  v_key text;
  v_rows integer;
  v_holder uuid;
begin
  select u.email, u.email_confirmed_at into v_email, v_confirmed from auth.users u where u.id = p_user_id;
  if v_email is null then
    raise exception 'Sign in with an email address to start a free plan' using errcode = '42501',
      hint = 'not_signed_in';
  end if;
  if v_confirmed is null then
    raise exception 'Confirm your email address first' using hint = 'email_not_verified';
  end if;

  v_key := private.free_email_key(v_email);
  if v_key is null then
    raise exception 'This email address cannot start a free plan' using hint = 'email_invalid';
  end if;

  insert into private.free_workspace_claims (claim_key, workspace_id, user_id)
  values (v_key, p_workspace_id, p_user_id)
  on conflict (claim_key) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 1 then
    return;
  end if;

  select c.workspace_id into v_holder from private.free_workspace_claims c where c.claim_key = v_key;
  if v_holder is distinct from p_workspace_id then
    raise exception 'This email domain already has a free workspace' using hint = 'free_workspace_taken';
  end if;
end;
$$;

-- What a workspace's plan allows ------------------------------------------------------------------

-- The plan and the limits that apply: the founders' custom limits for the workspace over the
-- plan's. `ended` is true once a trial or pilot has passed its end (section 4.8). A workspace
-- without a plan gets a row of nulls.
create function private.plan_limits(p_workspace_id uuid)
returns table (
  plan_id text,
  plan_name text,
  kind public.plan_kind,
  tracking boolean,
  white_label boolean,
  started_at timestamptz,
  ends_at timestamptz,
  ended boolean,
  projects integer,
  prompts integer,
  daily_prompts integer,
  audits integer
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    p.id,
    p.name,
    p.kind,
    p.tracking,
    p.white_label,
    case when w.plan_id is null then null else coalesce(w.plan_started_at, w.created_at) end,
    w.plan_ends_at,
    coalesce(w.plan_ends_at <= now(), false),
    case when w.custom_limits ? 'projects' then (w.custom_limits ->> 'projects')::integer else p.projects_limit end,
    case when w.custom_limits ? 'prompts' then (w.custom_limits ->> 'prompts')::integer else p.prompts_limit end,
    case when w.custom_limits ? 'daily_prompts' then (w.custom_limits ->> 'daily_prompts')::integer
      else p.daily_prompts_limit end,
    case when w.custom_limits ? 'audits' then (w.custom_limits ->> 'audits')::integer else p.audits_limit end
  from public.workspaces w
  left join public.plans p on p.id = w.plan_id
  where w.id = p_workspace_id;
$$;

-- The audit allowance's period: the whole trial or pilot, or else month by month from the day the
-- plan started (step 15's billing periods replace these for paid plans).
create function private.plan_period(p_workspace_id uuid, p_at timestamptz default now())
returns table (period_start timestamptz, period_end timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_plan_id text;
  v_start timestamptz;
  v_ends timestamptz;
  v_age interval;
  v_months integer;
begin
  select w.plan_id, coalesce(w.plan_started_at, w.created_at), w.plan_ends_at into v_plan_id, v_start, v_ends
  from public.workspaces w
  where w.id = p_workspace_id;

  -- No plan, no period.
  if v_plan_id is null then
    return;
  end if;
  if v_ends is not null then
    period_start := v_start;
    period_end := v_ends;
    return next;
    return;
  end if;

  v_age := age(greatest(p_at, v_start), v_start);
  v_months := (extract(year from v_age) * 12 + extract(month from v_age))::integer;
  period_start := v_start + make_interval(months => v_months);
  period_end := v_start + make_interval(months => v_months + 1);
  -- A plan started on the 31st renews on the last day of shorter months: step on until `p_at` falls
  -- inside the period.
  while period_end <= p_at loop
    v_months := v_months + 1;
    period_start := period_end;
    period_end := v_start + make_interval(months => v_months + 1);
  end loop;
  while period_start > p_at and v_months > 0 loop
    v_months := v_months - 1;
    period_end := period_start;
    period_start := v_start + make_interval(months => v_months);
  end loop;
  return next;
end;
$$;

-- What counts towards the limits: projects not archived; the current versions of active prompts in
-- them; of those, the daily ones.
create function private.plan_counts(p_workspace_id uuid)
returns table (projects integer, prompts integer, daily_prompts integer)
language sql
stable
security definer
set search_path = ''
as $$
  select
    (select count(*)::integer
     from public.projects p
     where p.workspace_id = p_workspace_id and p.status <> 'archived'),
    (select count(*)::integer
     from public.prompts q
     join public.projects p on p.id = q.project_id
     where q.workspace_id = p_workspace_id and q.status = 'active' and q.superseded_at is null
       and p.status <> 'archived'),
    (select count(*)::integer
     from public.prompts q
     join public.projects p on p.id = q.project_id
     where q.workspace_id = p_workspace_id and q.status = 'active' and q.superseded_at is null
       and q.schedule = 'daily' and p.status <> 'archived');
$$;

-- Audits started in a period: the `audit` usage events, as the meter counts them (step 15).
create function private.audits_used(p_workspace_id uuid, p_from timestamptz, p_to timestamptz)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(u.quantity), 0)::integer
  from public.usage_events u
  where u.workspace_id = p_workspace_id and u.kind = 'audit' and u.occurred_at >= p_from
    and u.occurred_at < p_to;
$$;

-- Refuses anything new without a plan, or once a trial or pilot has ended (section 4.8).
create function private.require_current_plan(p_plan_id text, p_ended boolean, p_plan_name text)
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if p_plan_id is null then
    raise exception 'Choose a plan first' using hint = 'no_plan';
  end if;
  if p_ended then
    raise exception '% has ended', p_plan_name using hint = 'plan_ended';
  end if;
end;
$$;

-- Whether the scheduler (step 08) should run this workspace's checks: its plan tracks, and a trial
-- or pilot has not ended. When one ends, tracking pauses and the data is kept (section 4.8, FD-10).
create function private.plan_allows_tracking(p_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(bool_and(l.tracking and not l.ended), false)
  from private.plan_limits(p_workspace_id) l;
$$;

-- Limits on projects and prompts (section 4.4) ----------------------------------------------------
-- The refusal's hint names the limit (limit_projects, limit_prompts, limit_daily_prompts, and
-- limit_audits below) and its detail carries the numbers as JSON: the limit, how many are used, the
-- plan's name, and how many a returning project brings back. The screens word it from those, as
-- "You've reached 5 client projects".

create function private.enforce_project_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan record;
  v_used integer;
  v_returning boolean := false;
  v_own integer;
  v_own_daily integer;
begin
  -- Only a project that starts counting: a new one, one brought back from the archive, or one moved
  -- to another workspace (the workers only; people cannot move projects).
  if new.status = 'archived' then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if old.status <> 'archived' and old.workspace_id = new.workspace_id then
      return new;
    end if;
    v_returning := true;
  end if;
  -- A caller outside the workspace is left to row-level security, which reveals nothing.
  if (select auth.uid()) is not null and not private.is_member(new.workspace_id) then
    return new;
  end if;

  -- Locked, so two projects added at once cannot both take the last place.
  perform 1 from public.workspaces w where w.id = new.workspace_id for update;
  select * into v_plan from private.plan_limits(new.workspace_id);
  perform private.require_current_plan(v_plan.plan_id, v_plan.ended, v_plan.plan_name);

  if v_plan.projects is not null then
    select count(*) into v_used
    from public.projects p
    where p.workspace_id = new.workspace_id and p.status <> 'archived' and p.id <> new.id;
    if v_used >= v_plan.projects then
      raise exception 'Project limit reached on %', v_plan.plan_name
        using hint = 'limit_projects',
              detail = jsonb_build_object('limit', v_plan.projects, 'used', v_used, 'plan', v_plan.plan_name)::text;
    end if;
  end if;

  -- A project coming back brings its active prompts back into the count.
  if v_returning then
    select count(*), count(*) filter (where q.schedule = 'daily') into v_own, v_own_daily
    from public.prompts q
    where q.project_id = new.id and q.status = 'active' and q.superseded_at is null;

    if v_own > 0 and v_plan.prompts is not null then
      select count(*) into v_used
      from public.prompts q
      join public.projects p on p.id = q.project_id
      where q.workspace_id = new.workspace_id and q.status = 'active' and q.superseded_at is null
        and p.status <> 'archived' and p.id <> new.id;
      if v_used + v_own > v_plan.prompts then
        raise exception 'Prompt limit reached on %', v_plan.plan_name
          using hint = 'limit_prompts',
                detail = jsonb_build_object('limit', v_plan.prompts, 'used', v_used, 'adding', v_own,
                                            'plan', v_plan.plan_name)::text;
      end if;
    end if;

    if v_own_daily > 0 and v_plan.daily_prompts is not null then
      select count(*) into v_used
      from public.prompts q
      join public.projects p on p.id = q.project_id
      where q.workspace_id = new.workspace_id and q.status = 'active' and q.superseded_at is null
        and q.schedule = 'daily' and p.status <> 'archived' and p.id <> new.id;
      if v_used + v_own_daily > v_plan.daily_prompts then
        raise exception 'Daily prompt limit reached on %', v_plan.plan_name
          using hint = 'limit_daily_prompts',
                detail = jsonb_build_object('limit', v_plan.daily_prompts, 'used', v_used, 'adding', v_own_daily,
                                            'plan', v_plan.plan_name)::text;
      end if;
    end if;
  end if;
  return new;
end;
$$;

create trigger projects_plan_limit
  before insert or update of status, workspace_id on public.projects
  for each row execute function private.enforce_project_limit();

create function private.enforce_prompt_limits()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan record;
  v_counts boolean;
  v_daily boolean;
  v_used integer;
  v_old_status public.prompt_status;
  v_old_schedule public.prompt_schedule;
begin
  if new.status <> 'active' or new.superseded_at is not null then
    return new;
  end if;
  if tg_op = 'INSERT' then
    v_counts := true;
    v_daily := new.schedule = 'daily';
    -- A new version of a prompt (edit_prompt_text) takes the place of the one it supersedes, which
    -- was retired a moment before: only what the old version did not already count is new.
    if new.supersedes_id is not null then
      select o.status, o.schedule into v_old_status, v_old_schedule
      from public.prompts o
      where o.id = new.supersedes_id and o.project_id = new.project_id and o.superseded_at is not null
        and not exists (select 1 from public.prompts n where n.supersedes_id = o.id);
      if found then
        v_counts := v_old_status <> 'active';
        v_daily := v_daily and (v_old_status <> 'active' or v_old_schedule <> 'daily');
      end if;
    end if;
  else
    v_counts := old.status <> 'active';
    v_daily := new.schedule = 'daily' and (old.schedule <> 'daily' or old.status <> 'active');
  end if;
  if not v_counts and not v_daily then
    return new;
  end if;
  if (select auth.uid()) is not null and not private.is_member(new.workspace_id) then
    return new;
  end if;

  perform 1 from public.workspaces w where w.id = new.workspace_id for update;
  select * into v_plan from private.plan_limits(new.workspace_id);
  perform private.require_current_plan(v_plan.plan_id, v_plan.ended, v_plan.plan_name);

  if v_counts and v_plan.prompts is not null then
    select count(*) into v_used
    from public.prompts q
    join public.projects p on p.id = q.project_id
    where q.workspace_id = new.workspace_id and q.status = 'active' and q.superseded_at is null
      and p.status <> 'archived' and q.id <> new.id;
    if v_used >= v_plan.prompts then
      raise exception 'Prompt limit reached on %', v_plan.plan_name
        using hint = 'limit_prompts',
              detail = jsonb_build_object('limit', v_plan.prompts, 'used', v_used, 'plan', v_plan.plan_name)::text;
    end if;
  end if;

  if v_daily and v_plan.daily_prompts is not null then
    select count(*) into v_used
    from public.prompts q
    join public.projects p on p.id = q.project_id
    where q.workspace_id = new.workspace_id and q.status = 'active' and q.superseded_at is null
      and q.schedule = 'daily' and p.status <> 'archived' and q.id <> new.id;
    if v_used >= v_plan.daily_prompts then
      raise exception 'Daily prompt limit reached on %', v_plan.plan_name
        using hint = 'limit_daily_prompts',
              detail = jsonb_build_object('limit', v_plan.daily_prompts, 'used', v_used, 'plan', v_plan.plan_name)::text;
    end if;
  end if;
  return new;
end;
$$;

create trigger prompts_plan_limits
  before insert or update of status, schedule on public.prompts
  for each row execute function private.enforce_prompt_limits();

-- Audits (sections 4.4 and 4.5) -------------------------------------------------------------------
-- Step 10 calls private.claim_audit in the transaction that starts an audit, and then records the
-- audit's usage event: the person's email must be verified, the plan must have an audit left this
-- period, and an audit on a free plan (Free or the trial) must pass the rate limits per account and
-- per audited domain (decision S07-06).

create function private.free_audit_limits()
returns table (per_account integer, per_domain integer, window_hours integer)
language sql
immutable
set search_path = ''
as $$
  select 3, 3, 24;
$$;

create function private.claim_audit(p_workspace_id uuid, p_domain text)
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
  v_plan record;
  v_period record;
  v_rates record;
  v_used integer;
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

  if v_plan.kind in ('free', 'trial') then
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

-- Choosing a plan at sign-up (section 4.1) --------------------------------------------------------
-- The Owner chooses once, after creating the workspace: the 14-day trial or the Free plan. Paid
-- plans start with payment, which step 15 adds; plan changes after that are step 15's and the
-- founders' (/admin).

create function public.choose_plan(p_workspace_id uuid, p_plan_id text)
returns public.workspaces
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  v_workspace public.workspaces;
  v_plan public.plans;
begin
  if uid is null then
    raise exception 'Sign in to choose a plan' using errcode = '42501', hint = 'not_signed_in';
  end if;
  if not private.is_owner(p_workspace_id) then
    raise exception 'Only the workspace Owner can choose its plan' using errcode = '42501', hint = 'not_owner';
  end if;

  select * into v_workspace from public.workspaces w where w.id = p_workspace_id for update;
  if v_workspace.status <> 'active' then
    raise exception 'This workspace is scheduled for deletion' using hint = 'workspace_unavailable';
  end if;
  if v_workspace.plan_id is not null then
    raise exception 'This workspace already has a plan' using hint = 'plan_already_chosen';
  end if;

  select * into v_plan from public.plans p where p.id = p_plan_id;
  if not found or not v_plan.self_serve
     or (v_plan.audience <> 'any' and v_plan.audience::text <> v_workspace.type::text) then
    raise exception 'That plan is not available for this workspace' using errcode = '22023',
      hint = 'plan_unavailable';
  end if;
  if v_plan.kind not in ('free', 'trial') then
    raise exception 'Paid plans start once payment is set up' using hint = 'payment_required';
  end if;

  perform private.claim_free_workspace(p_workspace_id, uid);

  update public.workspaces w
  set plan_id = v_plan.id,
      plan_started_at = now(),
      plan_ends_at = case when v_plan.days is null then null else now() + make_interval(days => v_plan.days) end
  where w.id = p_workspace_id
  returning * into v_workspace;

  perform private.audit(p_workspace_id, 'plan.chosen', 'workspace', p_workspace_id::text,
    jsonb_build_object('plan', v_plan.id, 'plan_name', v_plan.name, 'ends_at', v_workspace.plan_ends_at));

  return v_workspace;
end;
$$;

-- A workspace's plan, its limits and what counts against them, for the screens: "4 of 5 projects
-- used on Agency Starter", the trial banner, and the upgrade prompt (sections 4.4 and 4.8). Step
-- 15's usage meter reads the same numbers.
create function public.plan_usage(p_workspace_id uuid)
returns table (
  plan_id text,
  plan_name text,
  kind public.plan_kind,
  tracking boolean,
  white_label boolean,
  started_at timestamptz,
  ends_at timestamptz,
  ended boolean,
  projects_limit integer,
  prompts_limit integer,
  daily_prompts_limit integer,
  audits_limit integer,
  projects_used integer,
  prompts_used integer,
  daily_prompts_used integer,
  audits_used integer,
  period_start timestamptz,
  period_end timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_member(p_workspace_id) then
    raise exception 'Workspace not found' using errcode = '42501', hint = 'not_member';
  end if;

  return query
    select
      l.plan_id, l.plan_name, l.kind, l.tracking, l.white_label, l.started_at, l.ends_at, l.ended,
      l.projects, l.prompts, l.daily_prompts, l.audits,
      c.projects, c.prompts, c.daily_prompts,
      coalesce(private.audits_used(p_workspace_id, per.period_start, per.period_end), 0),
      per.period_start, per.period_end
    from private.plan_limits(p_workspace_id) l
    cross join private.plan_counts(p_workspace_id) c
    left join private.plan_period(p_workspace_id) per on true;
end;
$$;

-- Function privileges -----------------------------------------------------------------------------

revoke all on function
  private.free_email_key(text),
  private.claim_free_workspace(uuid, uuid),
  private.plan_limits(uuid),
  private.plan_period(uuid, timestamptz),
  private.plan_counts(uuid),
  private.audits_used(uuid, timestamptz, timestamptz),
  private.require_current_plan(text, boolean, text),
  private.plan_allows_tracking(uuid),
  private.free_audit_limits(),
  private.claim_audit(uuid, text)
from public, anon, authenticated;

-- The workers' scheduler (step 08) asks whether a workspace tracks.
grant execute on function private.plan_allows_tracking(uuid) to service_role;

revoke all on function public.choose_plan(uuid, text), public.plan_usage(uuid) from public, anon, authenticated;
grant execute on function public.choose_plan(uuid, text), public.plan_usage(uuid) to authenticated, service_role;

-- The plans table ---------------------------------------------------------------------------------
-- Anyone may read the public plans, the trial included, so /pricing renders from the table without
-- a session; signed-in people read every plan, the pilot included. Only migrations and the
-- founders' functions change plans.

revoke all on table public.plans from anon, authenticated;
grant select on table public.plans to anon, authenticated;

alter table public.plans enable row level security;

create policy "anyone reads the public plans" on public.plans
  for select to anon using (is_public);
create policy "signed-in people read every plan" on public.plans
  for select to authenticated using (true);
