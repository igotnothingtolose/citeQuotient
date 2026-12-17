-- Step 08: the tracking schedule's slots belong to the scheduler alone (section 4.1; F2-07, SP-16).
--
-- schedule_slots holds the hour of the week every tracked question runs in, across all workspaces,
-- so who else tracks a prompt could be read from it. The Data API sees no rows: only the workers
-- (service role) read and write it. Members see their own checks' times in `checks`, as before.

revoke all on table public.schedule_slots from anon, authenticated;

alter table public.schedule_slots enable row level security;
