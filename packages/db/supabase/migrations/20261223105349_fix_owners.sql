-- Step 12: who a fix can be given to (F5-09).
--
-- Every member works on fixes and picks their owners, but the team list, with its emails, roles and
-- sign-ins, is for Owners and Admins. So the fix list reads the names alone, of the people who are in
-- the workspace now: the name a person gave, else the part of their email before the @.

create function public.workspace_people(p_workspace_id uuid)
returns table (user_id uuid, name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_member(p_workspace_id) then
    raise exception 'Only its members can see who works in a workspace'
      using errcode = '42501', hint = 'not_member';
  end if;

  return query
    select
      m.user_id,
      coalesce(
        nullif(btrim(coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name')), ''),
        split_part(lower(u.email), '@', 1)
      )
    from public.members m
    join auth.users u on u.id = m.user_id
    where m.workspace_id = p_workspace_id and m.status = 'active'
    order by 2, 1;
end;
$$;

-- Supabase lets every API role execute new functions in `public` by default; only signed-in people
-- may call this one.
revoke all on function public.workspace_people(uuid) from public, anon, authenticated;
grant execute on function public.workspace_people(uuid) to authenticated, service_role;
