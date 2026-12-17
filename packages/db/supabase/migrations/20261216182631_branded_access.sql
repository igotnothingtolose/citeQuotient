-- Step 08: branded prompts over time (F2-03, F2-04).
--
-- A prompt is branded when its text names the client. Aliases change, so a prompt can be re-marked:
-- the web app re-marks a project's prompts when its aliases change, and the scheduler applies the
-- same rule to each prompt again before opening its check. Each check keeps whether its prompt was
-- branded when it was opened, so a re-marked prompt moves out of (or into) the headline numbers at
-- its next check and earlier weeks keep the numbers they had; the metrics job marks the week where
-- the headline's prompts changed, and gives it no verdict.

-- Checks already stored take their prompt's mark.
update public.checks c
set is_branded = p.is_branded
from public.prompts p
where p.id = c.prompt_version_id and c.is_branded is distinct from p.is_branded;

-- A check takes its prompt's mark when it is opened, whoever opens it.
create function private.check_takes_branded_mark()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  select p.is_branded into new.is_branded from public.prompts p where p.id = new.prompt_version_id;
  new.is_branded := coalesce(new.is_branded, false);
  return new;
end;
$$;

revoke all on function private.check_takes_branded_mark() from public, anon, authenticated;

create trigger checks_take_branded_mark
  before insert on public.checks
  for each row execute function private.check_takes_branded_mark();

-- The mark never changes on a check that exists.
create function private.check_keeps_branded_mark()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.is_branded is distinct from old.is_branded then
    raise exception 'A check keeps the mark its prompt had when it was opened' using hint = 'check_mark_kept';
  end if;
  return new;
end;
$$;

revoke all on function private.check_keeps_branded_mark() from public, anon, authenticated;

create trigger checks_keep_branded_mark
  before update of is_branded on public.checks
  for each row execute function private.check_keeps_branded_mark();

-- Every re-marking is written to the workspace's audit log: by the person whose change re-marked
-- the prompt, or by the scheduler (no actor).
create function private.audit_prompt_mark()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.audit(
    new.workspace_id,
    case when new.is_branded then 'prompt.marked_branded' else 'prompt.marked_not_branded' end,
    'prompt',
    new.id::text,
    jsonb_build_object('project_id', new.project_id, 'version', new.version, 'text', new.text)
  );
  return null;
end;
$$;

revoke all on function private.audit_prompt_mark() from public, anon, authenticated;

create trigger prompts_audit_mark
  after update of is_branded on public.prompts
  for each row when (old.is_branded is distinct from new.is_branded)
  execute function private.audit_prompt_mark();
