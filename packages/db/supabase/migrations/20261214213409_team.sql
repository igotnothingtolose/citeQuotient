-- Step 03: the Team page (SP-04, SP-06; step 03 sections 4.3 and 4.5; decision S03-18).
--
-- People's names and email addresses live in auth.users, which the Data API does not serve. Owners
-- and Admins, who manage the team, read them for their own workspace through this function; a
-- Member, or anyone outside the workspace, gets the same refusal, which says nothing about the
-- workspace (decision S03-03: Members do not see the team).

create function public.list_workspace_members(p_workspace_id uuid)
returns table (
  user_id uuid,
  email text,
  full_name text,
  role public.member_role,
  status public.member_status,
  joined_at timestamptz,
  last_sign_in_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_admin(p_workspace_id) then
    raise exception 'Only Owners and Admins can see the team' using errcode = '42501', hint = 'not_admin';
  end if;

  return query
    select
      m.user_id,
      lower(u.email)::text,
      nullif(btrim(coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name')), ''),
      m.role,
      m.status,
      m.created_at,
      u.last_sign_in_at
    from public.members m
    join auth.users u on u.id = m.user_id
    where m.workspace_id = p_workspace_id
    order by m.role = 'owner' desc, m.created_at, m.user_id;
end;
$$;

-- Supabase lets every API role execute new functions in `public` by default; only signed-in people
-- may call this one.
revoke all on function public.list_workspace_members(uuid) from public, anon, authenticated;
grant execute on function public.list_workspace_members(uuid) to authenticated, service_role;
