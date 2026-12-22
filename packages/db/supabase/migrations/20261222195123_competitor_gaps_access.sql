-- Step 11: the new-brand queue's decisions (F4-07, F4-08, F4-09, F4-12; step 11 sections 4.3 to 4.6).
--
-- Members decide about each name in their project's queue: a rival (add_rival), another name of a
-- brand they track (an alias, or a product kept apart: rows they could already write), or a name to
-- ignore. The founders keep one more ignore list for every project. Each decision files a recompute,
-- so it reaches past answers (step 05), and a change of rivals is dated for the screens.

-- Recomputes --------------------------------------------------------------------------------------

create trigger ignored_names_request_recompute
  after insert or delete or update on public.ignored_names
  for each row execute function private.request_extraction_recompute();

-- A change to the global list touches every tracked project: one request each, once a statement.
create function private.request_recompute_everywhere()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.extraction_recomputes as r (workspace_id, project_id, needs_llm, reasons)
  select p.workspace_id, p.id, false, array[tg_table_name::text]
  from public.projects p
  where p.kind = 'tracking'
    and exists (select 1 from public.extractions e where e.project_id = p.id)
  on conflict (project_id) where started_at is null
  do update set
    reasons = case
        when excluded.reasons[1] = any(r.reasons) then r.reasons
        else r.reasons || excluded.reasons
      end,
    requested_at = now();
  return null;
end;
$$;

create trigger global_ignored_names_request_recompute
  after insert or delete or update on public.global_ignored_names
  for each statement execute function private.request_recompute_everywhere();

-- The day a project's rivals changed --------------------------------------------------------------
-- Written once the project has answers, so guided setup leaves nothing; deleting a project leaves
-- nothing either, because its row is gone by the time its brands are.

create function private.record_rival_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_was boolean := false;
  v_is boolean := false;
  v_project uuid;
  v_name text;
begin
  if tg_op <> 'INSERT' then
    v_was := old.role = 'rival' and old.parent_brand_id is null;
    v_project := old.project_id;
    v_name := old.name;
  end if;
  if tg_op <> 'DELETE' then
    v_is := new.role = 'rival' and new.parent_brand_id is null;
    v_project := new.project_id;
    v_name := new.name;
  end if;
  if v_was = v_is then
    return null;
  end if;

  insert into public.rival_changes (workspace_id, project_id, name, change)
  select p.workspace_id, p.id, v_name, case when v_is then 'added' else 'removed' end::public.rival_change_kind
  from public.projects p
  where p.id = v_project
    and p.kind = 'tracking'
    and exists (select 1 from public.extractions e where e.project_id = p.id);
  return null;
end;
$$;

create trigger brands_record_rival_change
  after insert or delete or update of role, parent_brand_id on public.brands
  for each row execute function private.record_rival_change();

-- Up to 5 rivals a project ------------------------------------------------------------------------
-- Guided setup holds to it already (F8-03); from now on so does every way a person adds one. The
-- demo projects' imported rivals (decision S03-10) are not counted, and the seeds and workers, which
-- act for nobody, are not held to it. The project's row is locked so two people cannot both add the
-- fifth. A caller outside the workspace is left to row-level security.
create function private.enforce_rival_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.role <> 'rival' or new.parent_brand_id is not null then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.role = 'rival' and old.parent_brand_id is null then
    return new;
  end if;
  if (select auth.uid()) is null or not private.is_member(new.workspace_id) then
    return new;
  end if;

  perform 1 from public.projects p
  where p.id = new.project_id and p.workspace_id = new.workspace_id and p.kind = 'tracking'
  for no key update;

  if found and (
    select count(*) from public.brands b
    where b.project_id = new.project_id
      and b.role = 'rival'
      and b.parent_brand_id is null
      and b.source <> 'import'
      and b.id <> new.id
  ) >= 5 then
    raise exception 'A project tracks up to 5 rivals' using hint = 'rival_limit';
  end if;
  return new;
end;
$$;

create trigger brands_rival_limit
  before insert or update of role, parent_brand_id on public.brands
  for each row execute function private.enforce_rival_limit();

-- Adding a rival ----------------------------------------------------------------------------------

-- Saves a rival's website from its accepted check (F8-03; S07-09), never from the browser.
create function private.save_rival_site(
  p_workspace_id uuid,
  p_project_id uuid,
  p_brand_id uuid,
  p_request_id text
)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_check jsonb := private.accepted_site_check(p_workspace_id, p_request_id, 'rival');
  v_host text := v_check->>'host';
begin
  if exists (
    select 1 from public.project_domains d
    where d.project_id = p_project_id and v_host in (d.domain, d.final_domain)
  ) then
    raise exception 'That is the client''s own domain' using hint = 'rival_site_own';
  end if;
  if exists (
    select 1 from public.rival_domains r
    join public.brands b on b.id = r.brand_id
    where b.project_id = p_project_id and r.domain = v_host
  ) then
    raise exception 'A rival of this project already has that domain' using hint = 'rival_site_taken';
  end if;
  insert into public.rival_domains (workspace_id, brand_id, domain, product_path)
  values (p_workspace_id, p_brand_id, v_host, nullif(v_check->>'path', ''));
end;
$$;

-- Adds a rival to a tracked project: a name from the new-brand queue, whose website nobody has
-- checked, or a website checked as guided setup checks one. A name another brand already goes by is
-- refused, because a name two brands share counts for neither (S05-08). Returns the rival.
create function public.add_rival(
  p_project_id uuid,
  p_name text,
  p_request_id text default null,
  p_aliases jsonb default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  v_workspace uuid;
  v_owner text;
  v_brand uuid;
begin
  if (select auth.uid()) is null then
    raise exception 'Not signed in' using errcode = '42501', hint = 'not_signed_in';
  end if;
  select p.workspace_id into v_workspace
  from public.projects p where p.id = p_project_id and p.kind = 'tracking';
  if v_workspace is null or not private.is_member(v_workspace) then
    raise exception 'Not a member of this project''s workspace' using errcode = '42501', hint = 'not_member';
  end if;
  if char_length(v_name) not between 1 and 120 then
    raise exception 'A rival needs a name of 1 to 120 characters' using errcode = '22023', hint = 'brand_name';
  end if;
  select b.name into v_owner
  from public.brands b
  left join public.brand_aliases a on a.brand_id = b.id
  where b.project_id = p_project_id and lower(v_name) in (lower(b.name), lower(a.alias))
  limit 1;
  if v_owner is not null then
    raise exception 'A brand of this project already goes by that name' using
      hint = 'brand_name_taken',
      detail = json_build_object('brand', v_owner)::text;
  end if;

  insert into public.brands (workspace_id, project_id, name, role, source)
  values (
    v_workspace,
    p_project_id,
    v_name,
    'rival',
    case when p_request_id is null then 'answers' else 'user' end::public.brand_source
  )
  returning id into v_brand;
  if p_request_id is not null then
    perform private.save_rival_site(v_workspace, p_project_id, v_brand, p_request_id);
  end if;
  perform private.add_setup_aliases(v_workspace, v_brand, p_aliases);
  -- Tracked now, so no longer ignored.
  delete from public.ignored_names n where n.project_id = p_project_id and lower(n.name) = lower(v_name);
  return v_brand;
end;
$$;

-- The website of a rival added from the queue, once somebody has it checked.
create function public.add_rival_site(p_brand_id uuid, p_request_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_brand public.brands;
begin
  if (select auth.uid()) is null then
    raise exception 'Not signed in' using errcode = '42501', hint = 'not_signed_in';
  end if;
  select b.* into v_brand
  from public.brands b
  join public.projects p on p.id = b.project_id and p.kind = 'tracking'
  where b.id = p_brand_id and b.role = 'rival';
  if v_brand.id is null or not private.is_member(v_brand.workspace_id) then
    raise exception 'Not a member of this rival''s workspace' using errcode = '42501', hint = 'not_member';
  end if;
  perform private.save_rival_site(v_brand.workspace_id, v_brand.project_id, v_brand.id, p_request_id);
end;
$$;

revoke all on function
  private.request_recompute_everywhere(),
  private.record_rival_change(),
  private.enforce_rival_limit(),
  private.save_rival_site(uuid, uuid, uuid, text),
  public.add_rival(uuid, text, text, jsonb),
  public.add_rival_site(uuid, text)
from public, anon, authenticated;
grant execute on function
  public.add_rival(uuid, text, text, jsonb),
  public.add_rival_site(uuid, text)
to authenticated, service_role;

-- Table privileges and row-level security -----------------------------------------------------------

revoke all on table public.ignored_names, public.global_ignored_names, public.rival_changes
from anon, authenticated;

grant select, delete on table public.ignored_names to authenticated;
grant insert (workspace_id, project_id, name, reason) on table public.ignored_names to authenticated;
grant select on table public.rival_changes to authenticated;
grant select, delete on table public.global_ignored_names to authenticated;
grant insert (name, kind) on table public.global_ignored_names to authenticated;

alter table public.ignored_names enable row level security;
alter table public.global_ignored_names enable row level security;
alter table public.rival_changes enable row level security;

create policy "members read ignored names" on public.ignored_names
  for select to authenticated using (private.is_member(workspace_id));
create policy "members ignore names" on public.ignored_names
  for insert to authenticated with check (private.is_member(workspace_id));
create policy "members put ignored names back" on public.ignored_names
  for delete to authenticated using (private.is_member(workspace_id));

create policy "members read rival changes" on public.rival_changes
  for select to authenticated using (private.is_member(workspace_id));

create policy "founders read the global ignore list" on public.global_ignored_names
  for select to authenticated using (private.is_platform_admin());
create policy "founders add to the global ignore list" on public.global_ignored_names
  for insert to authenticated with check (private.is_platform_admin());
create policy "founders remove from the global ignore list" on public.global_ignored_names
  for delete to authenticated using (private.is_platform_admin());

-- The list's first entries ------------------------------------------------------------------------
-- The names of the review sites, news sites, directories, marketplaces and communities that step 05's
-- fixed source lists know, and the generic words answers use most, among them the ones the 360 stored
-- answers mark in bold. Everyday words that are also sites (Wired, Target) and retailers known for
-- their own label (Boots, Sephora) are left out. The founders change it on /admin.

insert into public.global_ignored_names (kind, name)
select 'publisher'::public.ignored_kind, unnest(array[
  'G2', 'G2 Crowd', 'Capterra', 'GetApp', 'Software Advice', 'SoftwareSuggest', 'SoftwareWorld',
  'Techjockey', 'Techimply', 'TrustRadius', 'Trustpilot', 'MouthShut', 'GoodFirms', 'Clutch',
  'Clutch.co', 'DesignRush', 'Sortlist', 'The Manifest', 'Gartner', 'Gartner Peer Insights',
  'Glassdoor', 'AmbitionBox', 'SourceForge', 'Product Hunt', 'Crunchbase', 'Tracxn', 'Tofler',
  'Zauba Corp', 'Yelp', 'Yellow Pages', 'Better Business Bureau', 'Justdial', 'Sulekha',
  'The Times of India', 'Times of India', 'The Economic Times', 'Economic Times', 'Livemint',
  'Business Standard', 'The Hindu', 'The Hindu BusinessLine', 'Hindustan Times',
  'The Indian Express', 'Indian Express', 'Financial Express', 'Moneycontrol', 'NDTV', 'News18',
  'India Today', 'Business Today', 'YourStory', 'Inc42', 'Entrackr', 'Forbes', 'Forbes India',
  'Forbes Advisor', 'TechCrunch', 'The Verge', 'TechRadar', 'PCMag', 'CNET', 'ZDNET', 'Reuters',
  'Bloomberg', 'CNBC', 'CNN', 'Business Insider', 'The New York Times', 'New York Times',
  'The Wall Street Journal', 'Wall Street Journal', 'The Washington Post', 'The Guardian', 'BBC',
  'The Independent', 'The Telegraph', 'Financial Times', 'Vogue India', 'Elle India', 'Femina',
  'Cosmopolitan India', 'Grazia India', 'Healthline', 'Wikipedia', 'Reddit', 'Quora', 'YouTube',
  'Stack Overflow', 'LinkedIn', 'Facebook', 'Instagram', 'Twitter', 'Pinterest'
]);

insert into public.global_ignored_names (kind, name)
select 'marketplace'::public.ignored_kind, unnest(array[
  'Amazon', 'Amazon India', 'Amazon.in', 'Flipkart', 'Nykaa', 'Myntra', 'Purplle', 'Tira Beauty',
  'AJIO', 'Meesho', 'Snapdeal', 'JioMart', 'BigBasket', 'Blinkit', 'Zepto', 'Tata CLiQ', '1mg',
  'Tata 1mg', 'Netmeds', 'PharmEasy', 'Apollo Pharmacy', 'IndiaMART', 'TradeIndia', 'Walmart',
  'eBay', 'Etsy', 'Google Play', 'Google Play Store', 'App Store', 'Apple App Store', 'AppSumo'
]);

insert into public.global_ignored_names (kind, name)
select 'generic'::public.ignored_kind, unnest(array[
  'CRM', 'CRM software', 'CRM tool', 'CRM tools', 'CRM system', 'CRM platform', 'CRM सॉफ्टवेयर',
  'सीआरएम', 'Customer relationship management', 'Customer relationship management software', 'ERP',
  'ERP software', 'SaaS', 'Software', 'Platform', 'Service', 'Website', 'SEO', 'SEO agency',
  'SEO company', 'SEO services', 'PPC', 'Digital marketing', 'Digital marketing agency',
  'Digital marketing company', 'Marketing agency', 'Social media marketing', 'Agency name',
  'एजेंसी का नाम', 'Brand name', 'Product name', 'Skincare', 'Skincare brand',
  'Indian skincare brand', 'Serum', 'Sunscreen', 'Moisturiser', 'Moisturizer', 'Cleanser',
  'Face wash', 'Toner', 'Niacinamide', 'Salicylic acid', 'Hyaluronic acid', 'Vitamin C',
  'Benzoyl peroxide', 'Alpha arbutin', 'Ceramides', 'Retinol'
]);
