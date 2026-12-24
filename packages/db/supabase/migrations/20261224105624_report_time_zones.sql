-- Step 13: a reader's time zone is looked up by itself (F6-06).
--
-- `pg_timezone_names` reads every file of the server's time zone database each time it is asked, which
-- made adding one address take a tenth of a second. A name of letters under one of the world's regions is
-- either a zone Postgres can use or an error. A digit would let it be read as an offset of its own, as in
-- "Asia/Foo3", and no region has a name with one.

create or replace function private.region_time_zone(p_zone text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_zone is null
     or p_zone !~ '^(UTC|(Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific)/[A-Za-z_/-]+)$' then
    raise exception 'Unknown time zone' using errcode = '22023', hint = 'time_zone';
  end if;
  begin
    perform now() at time zone p_zone;
  exception
    when invalid_parameter_value then
      raise exception 'Unknown time zone' using errcode = '22023', hint = 'time_zone';
  end;
  return p_zone;
end;
$$;
