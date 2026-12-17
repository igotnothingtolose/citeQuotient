-- Step 07: guided setup's alias and facts suggestions (section 4.2; F8-04, F8-05; SP-05).
--
-- Besides domain and rival checks, the web app files two more kinds of request for the worker,
-- whose LLM the web app cannot reach: `aliases`, the brand names whose Devanagari spellings and
-- everyday-word check it wants, and `facts`, the site whose home, about and pricing pages pre-fill
-- the facts sheet. What a request asks about goes in `params`, which the worker reads as data and
-- checks before use, as it does what people type. Its LLM calls are metered as `llm_call` usage
-- events (F8-21). The hourly limit on setup requests counts these too.
--
-- (`alter type ... add value` above is in its own migration: a new enum value cannot be used in the
-- transaction that adds it, so nothing here names the new kinds.)

grant insert (params) on table public.setup_requests to authenticated;
