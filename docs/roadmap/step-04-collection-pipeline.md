# Step 04 — Collection pipeline

| | |
|---|---|
| **Timeline** | Weeks 1–2 ("adapters" in the build plan) |
| **Depends on** | Step 01; step 03's schema for projects and prompts; step 02's pingback findings |
| **Unblocks** | Step 05 (answers to extract), step 07 (domain checks use the fetcher), steps 08, 10, 12 |
| **Effort** | Part of the Shared platform estimate |
| **Gate** | Gate 1 depends on it (tracked answers, audit speed) |

## 1. Objective

Get answers from all four engines into one common record, reliably and cheaply: submit to DataForSEO on the right queue, receive pingbacks, save every raw response to our own storage, normalise it through one adapter per engine, record its cost, and reuse an identical answer across customers. Build the page fetcher that F1, F5 and F8 share. Load the 360 stored answers through the same adapters so the screens have real data.

## 2. Requirements covered

| ID | Requirement |
|---|---|
| SC-02 | ChatGPT, Gemini, AI Overviews and AI Mode |
| SC-03 | India, US and UK at country level; English, Hindi and Hinglish prompts |
| SP-07 | Slow and external work runs in workers behind a queue |
| SP-08 | Queues per job type with concurrency limits, exponential backoff, a dead-letter queue with an admin view, repeatable jobs and a unique key per task |
| SP-09 | Always-on pingback receiver that answers within 10 seconds and queues the fetch |
| SP-10 | Up to 100 tasks a call with tags and the pingback URL; standard queue for tracking, priority for audits |
| SP-11 | Failed callbacks recovered from DataForSEO's errors endpoint |
| SP-12 | Raw JSON saved to R2 on arrival |
| SP-13 | One adapter per engine writes one common answer record |
| SP-14 | The cost field on every task feeds the usage meter and a daily spend check |
| SP-15 | Status codes handled as specified |
| SP-16 | Identical prompt, engine, location, language, device and hour fetched once and shared across customers; extraction per project; nobody sees who else tracks a prompt |
| SP-17 | A second provider later means one more adapter |
| SP-25 | Page fetcher: 10-second timeout, 2 MB cap, honest user agent, robots.txt respected and cached 24 hours, reader-mode text, JSON-LD, 30-day page cache, PDFs and videos labelled |
| SP-26 | Content Parsing fallback for blocked or script-only pages, with JavaScript when needed |
| SP-31 | Alerts on DataForSEO balance, failure rate per engine and queue delay; daily spend check |
| SP-36 | Model label stored on every answer |
| SP-37 | Shared identical prompts; page fetches cached for 30 days |
| WK-07 | run_test.py's DataForSEO calls turned into the common answer record |
| F2-08 | 40101 retried once; 40102 stored as "no answer"; a check still missing runs after 24 hours closes as partial with its run count |
| F3-01 | The answer record holds markdown, citations, model label, capture time and the raw-file link (brands and flags are added per project in step 05) |
| F8-21 | Usage events recorded for answers collected and page fetches |

## 3. Out of scope

Brand extraction, sentiment and source classification (step 05); scheduling of weekly and daily checks (step 08); the audit flow and straggler timing (step 10). This step provides the parts they call.

## 4. Implementation details

### 4.1 Engines and DataForSEO calls

| Engine | Submit | Fetch | Settings | Fields read |
|---|---|---|---|---|
| ChatGPT | `POST /v3/ai_optimization/chat_gpt/llm_scraper/task_post` | `task_get/advanced/{id}` | keyword, country `location_code` (2356 India, 2840 US, 2826 UK), `language_code`, `force_web_search: true`, `priority` (1 normal, 2 high), `tag`, `pingback_url` | markdown answer, sources (URL, domain, title), search results, fan-out queries, brand entities, typed items such as local businesses, model, check URL |
| Gemini | `POST /v3/ai_optimization/gemini/llm_scraper/task_post` | `task_get/advanced/{id}` | as ChatGPT, without `force_web_search` | markdown, sources, model |
| AI Overviews | `POST /v3/serp/google/organic/task_post` | `task_get/advanced/{id}` | keyword, country, language, `depth: 10`, `load_async_ai_overview: true` | the `ai_overview` item: markdown and references (source, domain, URL, title) |
| AI Mode | `POST /v3/serp/google/ai_mode/task_post` | `task_get/advanced/{id}` | keyword, country, language | the AI Overview-type item: markdown and references |

Each engine also has a Live call, used by step 10's straggler rule. Prices per answer: standard $0.0012, priority $0.0024, Live $0.004 (AI Overviews: Organic SERP's $0.0006 doubled by `load_async_ai_overview`, billed even when no AI Overview appears). The adapters are a TypeScript port of `run_test.py`'s `Api`, `answer_text`, `citations` and `searched_domains` logic (WK-07).

### 4.2 The common answer record

```text
answers        id, provider ('dataforseo'), engine, model_label, location_code, language_code,
               device, captured_at, prompt_text, cache_key, run_index,
               status (ok | no_answer | no_ai_overview | error), markdown,
               citations[] {url, domain, title, kind: website | business_profile, position},
               fanout_queries[] (ChatGPT only), provider_brand_entities[] (ChatGPT only),
               raw_object_key, raw_bytes, cost_usd
tasks          id, unique_key, provider_task_id, engine, queue (standard | priority | live),
               run_index, cache_key, posted_at, pingback_at, fetched_at, status_code,
               attempts, cost_usd
answer_links   answer_id, project_id, prompt_version_id, check_id | audit_id, run_index
checks         id, prompt_version_id, scheduled_for, closed_at, status (open | complete | partial),
               runs_expected, runs_returned
usage_events   workspace_id, project_id, kind (answer | page_fetch | llm_call | audit),
               quantity, cost_usd, occurred_at
```

Google Business Profile references (a google.com link with a business name) are marked `business_profile` here; matching them to a brand happens per project in step 05. Brand positions are written per project in step 05, because the alias match depends on the client (SP-16); the answer record keeps ChatGPT's own brand entities.

### 4.3 Submit, tags and the unique key

- Up to 100 tasks per POST. Each task has a unique key (cache key + run index + a time bucket) so a retry never posts twice (SP-08).
- **Tags** (up to 255 characters) carry our task id, engine and run. Because one shared task can serve several projects, the project and prompt behind it are looked up in `answer_links` rather than packed into the tag; this keeps SP-10's purpose (identify every returning task) while allowing SP-16's sharing.
- Queue choice: `priority: 1` for tracking checks (standard), `priority: 2` for audits, Live calls only for audit stragglers.

### 4.4 Pingbacks, fetching and recovery

- `apps/pingback` (Railway, always on) receives DataForSEO's GET with the task id and tag, checks the secret, answers 200 within 10 seconds and enqueues a `collect` job; duplicates are ignored by provider task id.
- The collector fetches `task_get/advanced/{id}`, **writes the raw JSON to R2 first** (`raw/dataforseo/{engine}/{yyyy}/{mm}/{dd}/{task_id}.json`), then parses it with the engine's adapter, writes `answers`, links it to every waiting project, records cost, and enqueues extraction per linked project.
- Recovery: a job reads DataForSEO's errors endpoint for failed callbacks and fetches those tasks; a sweeper fetches tasks with no pingback after a set time by id (not the Tasks Ready list, which allows only 20 calls a minute).

### 4.5 Status codes

| Code | Meaning | Action |
|---|---|---|
| 20000, 20100 | OK, task created | Continue |
| 40601, 40602 | Still queued | Wait |
| 40101 | Search engine error | Retry once |
| 40102 | No results (may still be billed) | Store as "no answer"; never retry |
| 40205 | Hourly duplicate-task limit | Back off and reschedule; share identical prompts; the cap is ours to set (off by default, kept as a spending guard) |
| 40200, 40210 | Balance too low | Pause all submissions, block new audits, alert us |
| 40207 | IP not on the allow-list | Alert us; fix the allow-list |

### 4.6 Shared answers across customers

- **Cache key** = engine + exact prompt text (leading and trailing spaces trimmed) + location + language + device + UTC hour. The shared unit is cache key + run index, so each project still gets its 3 runs.
- When a project needs a run whose shared unit is already posted or answered in that hour, it is linked instead of posted; step 08's scheduler places a prompt that another project already runs into that hour (F2-07).
- Only the fetched answer is shared. Each project's extraction, metrics and reports are its own, and no screen, export or API reveals other links to an answer.
- A project's 3 runs are spread within the hour, and the duplicate-task cap sits comfortably above 3 identical tasks an hour, pending DataForSEO's answer on what counts (step 02, question 2).

### 4.7 Queues and the admin view

BullMQ queues: `submit`, `collect`, `extract`, `metrics`, `fetch`, `report`, `alert`, `billing-sync`, each with a concurrency limit for the service it calls; retries back off exponentially with jitter; jobs that keep failing go to a dead-letter queue. A founders-only `/admin` area shows queue depths and oldest-job age, the dead-letter queue (inspect, retry, discard), DataForSEO balance, daily spend and failure rate per engine. Repeatable-job schedules are registered by steps 08 (checks) and 13 (reports).

### 4.8 Cost, balance and failure monitoring

- Every task's cost goes to `tasks.cost_usd`; `usage_events` records answers per linked project for the usage meter (step 15). For the admin cost view, a shared answer's cost is split evenly across its linked projects (proposal).
- Daily spend check across DataForSEO and the LLM against a configured budget; DataForSEO balance read from its account endpoint (`run_test.py` already reads it); failure rate per engine over a rolling window; queue delay. Each alert goes to us, never to customers.

### 4.9 Closing checks

A check is complete when every run on every engine has returned or ended in a handled status. A check still missing runs 24 hours after posting closes as **partial** with its run count, and no change verdicts or alerts come from it (F2-20, F7-09).

### 4.10 Page fetcher

- Plain HTTP GET with a 10-second timeout, a 2 MB cap and up to 5 redirects; user agent `<Product>Bot/1.0 (+https://<domain>/bot)` with a contact page.
- robots.txt fetched, cached for 24 hours and obeyed; a disallowed page is "not checked", never routed around; nothing behind a login is fetched.
- Main text extracted in reader mode; JSON-LD blocks parsed for schema checks; PDFs and videos detected by content type and labelled, not parsed.
- Pages cached for 30 days by normalised URL.
- Fallback: on a 403, a bot challenge or a page that renders only with scripts, DataForSEO Content Parsing fetches it ($0.00015 a page; $0.0015 with JavaScript, after confirming that option on the endpoint). Still blocked: "not checked".
- Each fetch records method (own, Content Parsing, Content Parsing with JavaScript), status, time and cost.

### 4.11 Fixture importer

`pnpm import:fixtures` parses every file in `fixtures/dataforseo-2026-12-04/raw/` (name pattern `{prompt}_{engine}_r{run}.json`) and the 4-week repeat files in R2 through the same adapters, and links them to the three real-data demo projects from step 03. Nothing is posted to DataForSEO.

## 5. Sample data used

- The 360 real answers: golden tests for every adapter (section 7) and the data behind every later screen.
- `tasks.json` and `surface_overview.csv`: expected counts and timings.
- DataForSEO Sandbox responses in `fixtures/dataforseo-sandbox/`: contract tests that run in CI for free.
- The 4-week repeat from step 02: imported as it arrives.

## 6. Dependencies

- **Needs:** step 01 (Railway, R2, secrets), step 03 (projects, prompts), the DataForSEO key.
- **Provides:** answers, tasks, checks, usage events and the page fetcher for steps 05, 07, 08, 10, 12 and 15.

## 7. Acceptance criteria

- [ ] The importer loads all 360 fixture answers: 90 per engine, every raw file referenced, none posted to DataForSEO.
- [ ] Golden tests match the readiness review's field profile: answers with sources ChatGPT 82, Gemini 68, AI Overviews 88, AI Mode 89 (of 90 each); fan-out queries and check URL on all 90 ChatGPT answers; brand entities on 88; local businesses on 28; an AI Overview in all 90 AI Overview answers; business profiles about 18% of AI Overview and 38% of AI Mode references; one ChatGPT model label (gpt-6) and two Gemini labels (79 and 11 answers). Any difference is explained in the test.
- [ ] A live staging run of 2 prompts × 4 engines × 3 runs completes through pingbacks, with raw files in R2 before the answer rows exist.
- [ ] Killing the pingback service mid-run loses nothing: the sweeper and errors-endpoint recovery fetch every task.
- [ ] Re-sending a job never posts a duplicate task (unique key test).
- [ ] Status-code tests: 40101 retried once; 40102 stored as "no answer" with no retry; 40200 pauses submissions and alerts; 40205 backs off.
- [ ] Two projects in different workspaces tracking the same prompt in the same hour produce one set of DataForSEO tasks and two independent sets of links; neither project's API reveals the other.
- [ ] A check missing runs for 24 hours closes as partial with its run count.
- [ ] Page fetcher tests: robots disallow gives "not checked"; a 3 MB page is cut at 2 MB; a 403 falls back to Content Parsing; a PDF is labelled; a second fetch inside 30 days uses the cache.
- [ ] `/admin` shows queues, dead letters, balance, daily spend and failure rate per engine; each alert fires in a forced test.
- [ ] Contract tests against the DataForSEO Sandbox pass in CI for all four engines.

## 8. Testing instructions

1. `pnpm import:fixtures && pnpm test:adapters` to run the golden tests.
2. On staging, run `pnpm pipeline:smoke` (2 prompts, all engines, standard queue, about $0.03); watch the admin view until the check is complete; open two raw files in R2.
3. Stop the pingback service during a smoke run, restart it 10 minutes later, and confirm every task is still collected.
4. Seed two workspaces with the same prompt and trigger both checks in one hour; confirm one set of tasks in DataForSEO's log.
5. Point the fetcher at a test page that disallows our user agent, a page larger than 2 MB, a PDF and a script-only page.
6. Set a tiny daily budget in staging config and confirm the spend alert arrives.

## 9. Expected outcomes

Every answer from every engine lands in one shape, with its raw copy kept, its cost recorded and its model label stored; identical prompts cost once; nothing is lost when a callback fails; the fetcher is ready for audits, source gaps and onboarding; the stored 360 answers are in the database for every screen.

## 10. Risks and open questions

- **Tags versus sharing:** tags carry our task id rather than a single project, because one task can serve several projects (4.3). This keeps both requirements; flag it if you see it differently.
- **Duplicate-task cap value** waits on DataForSEO's reply.
- **IP allow-list:** turn it on only if Railway gives fixed outbound addresses (SP-32); until then, the rotated key and spend alerts are the guard.
