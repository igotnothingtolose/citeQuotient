-- Step 03: what sign-in needs from the database (SP-02, SP-32, SP-33; step 03 sections 4.1, 4.6).
--
-- The consent a person gives on the sign-up form, stored the moment Supabase Auth creates their
-- account (decision S03-15), and the app-level rate limits on sign-in and email-link requests, per
-- IP address and per email address (decision S03-14).

-- Consent given at sign-up -------------------------------------------------------------------------
-- The sign-up form sends the versions of the terms and the privacy policy the person agreed to as
-- user metadata: {"consent": {"terms": "2026-12-14", "privacy": "2026-12-14"}}. Auth's own database
-- role creates the account, so the function runs as its owner. Anything malformed is skipped, never
-- refused: a sign-up must not fail here, and the app's consent page asks again for any current
-- version that is missing (Google sign-ups, and accounts made by a magic link from the sign-in page).

create function private.record_signup_consent()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  given jsonb := new.raw_user_meta_data -> 'consent';
  doc public.consent_document;
  ver text;
begin
  if jsonb_typeof(given) is distinct from 'object' then
    return new;
  end if;
  foreach doc in array enum_range(null::public.consent_document) loop
    ver := given ->> doc::text;
    -- Versions are the dates the documents took effect.
    if ver ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      insert into public.consents (user_id, document, version)
      values (new.id, doc, ver)
      on conflict do nothing;
    end if;
  end loop;
  return new;
end;
$$;

revoke all on function private.record_signup_consent() from public;

create trigger record_signup_consent
  after insert on auth.users
  for each row execute function private.record_signup_consent();

-- App-level rate limits on sign-in -----------------------------------------------------------------
-- Supabase Auth limits requests per IP address, but the web app calls Auth from its server, so Auth
-- sees the server's address rather than the person's. The app counts attempts itself, per IP address
-- and per email address, through record_auth_attempt. Keys arrive as SHA-256 hashes, never as
-- addresses, and a row lasts only until its window ends.

create table private.auth_attempts (
  bucket text primary key,
  hits integer not null check (hits > 0),
  resets_at timestamptz not null
);

create index auth_attempts_resets_at_idx on private.auth_attempts (resets_at);

-- No policies: only the function below, running as the table's owner, reads or writes it.
alter table private.auth_attempts enable row level security;
revoke all on table private.auth_attempts from public, anon, authenticated;

-- Counts one attempt in a bucket ("<action>:ip:<sha256>" or "<action>:email:<sha256>") and returns
-- the attempts so far in the bucket's current window and when that window ends. A window starts at
-- a bucket's first attempt and lasts p_window_seconds; the app decides how many attempts it allows.
create function public.record_auth_attempt(p_bucket text, p_window_seconds integer)
returns table (attempts integer, window_ends_at timestamptz)
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_bucket is null or p_bucket !~ '^[a-z]+(-[a-z]+)*:(ip|email):[0-9a-f]{64}$' then
    raise exception 'not a rate-limit bucket' using errcode = '22023', hint = 'bad_bucket';
  end if;
  if p_window_seconds is null or p_window_seconds not between 60 and 86400 then
    raise exception 'a window lasts 60 to 86400 seconds' using errcode = '22023', hint = 'bad_window';
  end if;

  -- Forget a few finished windows on every call, so the table holds little beyond the running ones.
  delete from private.auth_attempts
  where bucket in (
    select done.bucket
    from private.auth_attempts done
    where done.resets_at <= now()
    order by done.resets_at
    limit 20
  );

  return query
    insert into private.auth_attempts as a (bucket, hits, resets_at)
    values (p_bucket, 1, now() + make_interval(secs => p_window_seconds))
    on conflict (bucket) do update
      set hits = case when a.resets_at <= now() then 1 else a.hits + 1 end,
          resets_at = case when a.resets_at <= now() then excluded.resets_at else a.resets_at end
    returning a.hits, a.resets_at;
end;
$$;

-- Sign-in happens before there is a session, so the anonymous key may call it. The browser never
-- holds a Supabase key (decision S03-13); the web app's server is the caller.
revoke all on function public.record_auth_attempt(text, integer) from public, anon, authenticated;
grant execute on function public.record_auth_attempt(text, integer) to anon, authenticated, service_role;
