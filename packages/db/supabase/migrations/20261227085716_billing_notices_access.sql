-- Step 15: the emails about a plan (sections 4.5 to 4.8; F8-11 to F8-14, SP-33; SP-05).
--
-- The worker files, sends and settles them. Nobody else reads the table: the billing page and the banner on
-- every page say the same from the plan itself.

revoke all on table public.billing_notices from anon, authenticated;
alter table public.billing_notices enable row level security;
