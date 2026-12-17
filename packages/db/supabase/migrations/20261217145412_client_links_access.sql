-- Step 09: who may read client links, and the read-only evidence route's only way in (section 4.4;
-- F3-10, SP-05, SP-33).
--
-- A client link lets someone without an account open a project's answers, one at a time, under an
-- unguessable token: 32 random bytes, of which only the SHA-256 is stored (S03-04). Members read
-- their workspace's links, never the hashes; reports and the live client view (step 13) create and
-- revoke them. The evidence route reads through shared_evidence, which looks the token up by its
-- hash, says when the link has stopped (revoked, the project archived, the workspace being deleted),
-- and otherwise returns one answer of the link's project as the evidence card shows it (never the
-- raw file, cache key or costs), with the agency's name for its branding.

revoke all on table public.client_links from anon, authenticated;

grant select (id, workspace_id, project_id, created_by, created_at, revoked_at)
  on table public.client_links to authenticated;

alter table public.client_links enable row level security;

create policy "members read their client links" on public.client_links
  for select to authenticated using (private.is_member(workspace_id));

create function public.shared_evidence(p_token text, p_link_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_link public.client_links;
  v_agency jsonb;
  v_stopped boolean;
  v_card jsonb;
begin
  -- Tokens are 32 random bytes in base64url; anything else is not one.
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{43}$' then
    return null;
  end if;
  select * into v_link
  from public.client_links
  where token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  if not found then
    return null;
  end if;

  select jsonb_build_object('name', w.name),
         v_link.revoked_at is not null or w.status <> 'active' or p.status = 'archived'
    into v_agency, v_stopped
  from public.workspaces w
  join public.projects p on p.id = v_link.project_id and p.workspace_id = w.id
  where w.id = v_link.workspace_id;
  if v_stopped then
    return jsonb_build_object('state', 'stopped', 'agency', v_agency);
  end if;

  -- One answer of the link's project: evidence_answer reads it as the owner, past row-level
  -- security, and returns nothing for an answer of another project.
  v_card := case when p_link_id is null then null else public.evidence_answer(v_link.project_id, p_link_id) end;
  if v_card is null then
    return jsonb_build_object('state', 'missing', 'agency', v_agency);
  end if;
  return jsonb_build_object('state', 'answer', 'agency', v_agency, 'card', v_card);
end;
$$;

revoke all on function public.shared_evidence(text, uuid) from public, anon, authenticated;
grant execute on function public.shared_evidence(text, uuid) to anon, authenticated;
