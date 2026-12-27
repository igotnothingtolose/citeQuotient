# Seed data, the fixture import, the metric commands, the alert replay and the RLS suite

Step 03's demo data (`pnpm seed`, section 4.8), step 04's import of the stored DataForSEO answers into it (`pnpm import:fixtures`, section 4.11), step 06's metric commands (`pnpm metrics:recompute` and `pnpm noise:estimate`, section 8), step 14's false-alarm replay (`pnpm alerts:replay`, section 8), the acceptance fixtures of steps 08, 11, 12, 13 and 15 (`pnpm seed:spec`, section 8 of each) and the suite that proves workspaces are isolated (`pnpm test:rls`, section 8). All of them run against the **local** Supabase only.

## Before the first run

1. Start the local Supabase: `pnpm db:start` (Docker must be running).
2. `pnpm db:status` prints the local keys. Put `ANON_KEY` into `SUPABASE_ANON_KEY` and `SERVICE_ROLE_KEY` into `SUPABASE_SERVICE_ROLE_KEY` in `.env.local` at the repository root. These are the CLI's public local defaults, not secrets; never put a staging or production key there.

## `pnpm seed`

Creates, in the local database:

| Workspace          | Type   | People                                                                                             | Projects                                                                                                                                            |
| ------------------ | ------ | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Northlight Digital | agency | Priya Nair (Owner), Arjun Mehta (Admin), Sana Qureshi and Rohan Iyer (Members); Kabir Shah invited | Corvana CRM, Halvora Skincare, Brindle Pet Foods and Quillmark Legal, with the prototype's rivals, domains, facts and tracked questions             |
| Real-data demo     | agency | Priya Nair (Owner)                                                                                 | Agencies in Noida (client EZ Rankings), CRM software in India (LeadSquared) and skincare in India (Minimalist), from `prompts.csv` and `brands.csv` |
| Brindle Pet Foods  | brand  | Tom Hargreaves (Owner), Lucy Okafor (Member); one invite pending                                   | Brindle Pet Foods, its only project                                                                                                                 |

Northlight also has its own branding and one published audit, the requirements' Corvana example (step 10 section 5): the command ends by printing the address a prospect would open, `http://localhost:3000/a/…`, a new one each time. No engine was asked for it, so it has a report but no stored answers.

Sign in at http://localhost:3000 as `priya@northlight.example` (agency Owner), `arjun@northlight.example` (Admin), `sana@northlight.example` (Member) or `tom@brindle.example` (brand Owner). Every seeded account's password is `northlight-demo`. The addresses are on `.example`, so no email can reach anyone.

Run it again at any time: it replaces the workspaces the seeded Owners own, with everything in them, and leaves the audit log's old entries. It refuses to run when `DATABASE_URL` or `SUPABASE_URL` points anywhere but this machine, or when `APP_ENV` is staging or production (decision S03-09). The content, and why these clients, is decision S03-10.

## `pnpm import:fixtures`

Needs `pnpm seed` first. Loads the 360 stored answers in `fixtures/dataforseo-2026-12-04/` into the three real-data projects: every raw file goes through the same adapter and the same pipeline steps as an answer the worker collects, so each one becomes a collected task, an answer with its model label, a link to the project's check, and one answer of usage. One check per prompt, scheduled and posted when the stored run was (4 December 2026, 17:53 UTC), with 4 engines × 3 runs; the raw files are written where the local worker keeps them, `.data/raw/dataforseo/...`, under the same keys as in R2. It ends by counting the answers in the database per engine: 90 each.

```
fixtures/dataforseo-2026-12-04: 360 raw files; 360 answers stored, 0 already there; 30 checks. In the database: chatgpt 90, gemini 90, ai_overview 90, ai_mode 90.
```

**Extraction (step 05).** The import ends by extracting every imported answer for its demo project, as the local worker would but without a model: the alias stage, the citation classes and the source flags, each answer labelled "LLM unavailable" (ChatGPT answers that name no tracked brand are skipped by the skip rule, as the worker skips them). No LLM is called, whatever keys `.env.local` holds, and no LLM cost is recorded. Answers already extracted are left as they are. With the local worker running (`pnpm dev`), edit a demo project's rivals or aliases and the worker's recompute job updates these extractions within a minute or two, with no LLM call (step 05 testing instruction 3).

**Nothing is sent to DataForSEO**: the command builds no DataForSEO client and every task it writes is already collected, so a local worker never posts one. Every raw file must be listed in the run folder's `tasks.json` with the same task id, or nothing is imported. Run it again at any time: answers already stored are linked, never stored twice, and their raw files are written again if `.data/` was cleared. After `pnpm seed` replaces the demo workspace, run it again to link the new projects. Its local-only guard is the seed's (decision S03-09).

**`--names-to-review`** gives the CRM demo project (LeadSquared) something to decide in its new-brand queue (step 11 section 5). Every one of its ChatGPT answers names a brand it tracks, so only the model could report unknown ones (S11-29), and without one the queue is empty. The flag takes the names run_test.py left for review in `summary.csv`, keeps them with each answer that holds them word for word, and leaves the answers labelled "LLM unavailable". They are brands the project does not track (AiSensy, Antoc, Kommo) and the noise a person clears ("Large sales team", "टीम में कितने लोग"). As a model's would, they count as named until someone ignores them, so positions and shares of voice in this project move; that is why the flag is off unless you ask. Then put them in the week with `pnpm metrics:recompute --project demo-crm-india`. To go back, run `pnpm seed` and import without the flag. Decision S11-14.

**A week of the 4-week repeat** (`tools/week1`, section 4.2 of step 02) is imported the same way from its run folder. If the folder is only in R2, copy it down first with the read command of `tools/week1/README.md` ("Uploading a week to R2"), the other way round:

```bash
aws s3 sync s3://citequotient-staging/repeat/week-1/ tools/week1/runs/repeat-week-1/ --endpoint-url https://<account-id>.r2.cloudflarestorage.com --region auto
```

```bash
pnpm import:fixtures --run tools/week1/runs/repeat-week-1
```

`--run` can be given more than once. Prompts that no demo project asks (the repeat's US and UK prompts, D01 to G10) are named and skipped. Runs listed in `tasks.json` without a raw file (refused when posted, or never returned) are named and not imported: their check stays open, and the local worker closes it as partial with its run count, as it would a live one (F2-20). Decision S04-23.

## `pnpm metrics:recompute --project <name or id>`

Needs `pnpm seed` and `pnpm import:fixtures` first. Computes every week of a project that has a closed check with the metric layer in `packages/core`, and stores the rows in `metric_values` exactly as the worker's metrics job does (step 06 section 4.6): per prompt, engine and check (the client's mention rate, share of voice, average position and citation rate, the coverage, and the F4 cell with every brand's runs), and the roll-ups by engine, intent, language and week, with the branded panel and any model-label split. Give a project id, or one of the real-data demo projects: `demo-agency-noida`, `demo-crm-india` or `demo-skincare-india`.

It then reads back the week of the stored answers (30 November 2026) as the app reads it, and sets it beside run_test.py's counts in `fixtures/dataforseo-2026-12-04/summary.csv` (step 06 testing instruction 2): the client's headline mention rate with its runs, coverage and range; for each prompt and engine, the runs naming the client out of the valid runs, stored and in summary.csv; and how many prompt-engine cells agree for every brand, naming each brand that differs. For `demo-crm-india` all 40 cells have the same valid runs and the client's counts all agree. Five cells differ where run_test.py counted a brand named only in a link or an image, which extraction leaves out (F3-13); step 05's `packages/extraction/test/matcher.test.ts` lists each such answer. For `demo-agency-noida` it also says that Gemini answered with two model labels that week (11 answers from "3.5 Flash-Lite", 19 from "4 Hydrogen"), so Gemini's numbers are also kept per label (SP-36). CI checks both projects this way (`test/metrics.int.test.ts`).

To browse the stored rows, open Studio at http://127.0.0.1:24323, go to the Table Editor, open `metric_values` and filter on the project id the command prints. On staging and production nobody runs this: the worker computes a week a minute after its checks close.

## `pnpm noise:estimate [--store]`

Estimates ρ per engine and σ per engine and metric (step 06 section 4.4) from the tracked weekly checks in the local database: the stored answers, and the weeks of the 4-week repeat once they are imported with `pnpm import:fixtures --run <folder>`. It reads the 12 weeks up to the latest week with a closed check, and prints ρ with its design effect and the clusters behind it, and σ (rates in percentage points, position in places) with the week-to-week changes behind it.

With fewer than 4 weeks it says so and stores nothing: verdicts and alerts keep the design effect of 2.2 and the learning state. At the end of week 4 of the repeat, review ρ and σ per engine with Raghav (step 06 testing instruction 3), then run it again with `--store` to keep them in the local `noise_params`, as source "repeat"; weeks computed from then on use them. Only the repeat's India prompts (A01 to C10) belong to a demo project, so its US and UK prompts (D01 to G10) are not part of a local estimate. In every environment, the worker re-estimates the parameters on the 1st of each month from the tracked weekly checks, once they span 4 weeks (decision S06-15).

## `pnpm alerts:replay --weeks repeat`

Step 14's testing instruction 3: how many alerts the rules would have sent over the four weeks of the 4-week repeat. Nothing is known to have changed over those weeks, so an alert then counts as a false alarm. Both founders read this before alerts are switched on for everybody in `/admin`, on the card “Client alerts” (decision S14-20).

It needs `pnpm seed`, `pnpm import:fixtures` and all four weeks, each imported with `pnpm import:fixtures --run tools/week1/runs/repeat-week-N`; until then it says which weeks it has and judges nothing. The repeat has not been run yet (decision S02-01). It prints two things (decision S14-40):

1. **In the order the weeks came**, what the worker would have made of every check, with the messages it would have sent, word for word. The share-of-voice rule needs 4 checks before the one it judges, so with the stored answers of 4 December before them only the fourth week is judged, provided the repeat began within 5 weeks of those. New brands and wrong facts are “not checked”, because the import reads the answers without a model. Engines that changed their model are listed, because that holds their alerts (F7-09).
2. **By chance**: every week judged as if it had come last, against the other three and one like their mean, with every tracked brand in turn as the client. Per series it gives the judgements, how many fired and what that makes in a month, then the sum for one project and every alert that fired, with its numbers. Brands under 3 points are left out and counted apart: they can never raise this alert.

The swing of each engine (σ) is measured from the same four weeks, not read from `noise_params`. Everything is computed in one transaction that is rolled back, so nothing is stored.

For comparison: by the arithmetic of step 14 (section 4.2) a 2σ threshold alone gives about 0.49 false alarms per project and month. By trial, the rule as built gives about 0.12 for weekly prompts and 0.02 for daily ones, for a client whose share of voice moves by chance alone (`packages/core/test/metrics/alerts.test.ts`).

## `pnpm seed:spec`

Needs `pnpm seed` first. Writes the acceptance fixtures of steps 08, 11, 12, 13 and 15 (section 5 of each) so the tracking, Competitors, Sources, Fix list, Reports and Usage and billing screens can be checked number by number, signed in as `priya@northlight.example`:

- **Northlight Digital's four clients**, two weeks each (23 and 30 November 2026): a check per prompt in the project's weekly slot, each with every engine × 3 runs stored as a collected task, an answer with its model label, its link to the check and the project's extraction, then both weeks computed with the metric layer as the metrics job computes them. The week of 30 November shows section 5's numbers: Corvana's overview (mention rate 38.1%, 35.7% to 39.8%, 294 of 300 valid, "+7.3 points, within normal swing"; citation rate 25.6%, "+12.7 points, real change"), its prompt table ("best CRM for small business in India": 2, 0, 3 and 1 of 3), its brand descriptions (PipeLoop 27.9%, 64/32/4%, "simple pipeline" 41) and its branded panel (34 of 35, 97.1%, 71% positive), and the all-clients screen with Halvora first ("down 11.9 points: real change"). `test/spec.test.ts` checks every value of section 5 this way.
- **Corvana's Competitors page** for the week of 30 November, step 11's section 5: 100 non-branded cells (missing 42, weak 34, strong 13, open 11); PipeLoop 23 gap cells across 14 prompts, ahead in 17 of 24, behind its wins review sites 46%, own site 28% and YouTube 11%; Briskly 15 across 9, ahead in 12 of 21; Salesmint 9 across 6, Corvana ahead in 11 of 18; the winners of the four questions the requirements list; and a new-brand queue of Ledgerly (16 answers, 5.4%, 6 prompts), PipeLoop CRM (12, 4) and SaaSReviewHub (9, 7). The eight other brands its answers name are on the project's ignore list as real brands the agency does not track. Decision S11-13.
- **Lanternfish Digital**, an agency with one client, for step 12's Sources and Fix list screens: Corvana CRM again, with the same brands and facts, over the twelve weeks from 14 September to 30 November 2026. Its 30 days are those to 5 December. Sources shows saasreviewhub.com with 58 answers and 0% (Missing), reddit.com 47 and 0% (Missing), crmratings.in 36 and 47% (Shared) and startupstack.in 21 and 100% (Unique); the three gaps of section 5 first, with 9, 6 and 5 answers; 11 of 48 checked pages naming Corvana, 22.9%; and Corvana's own pages at 64, 41 and 6 answers, up 22 and 9 and down 3. The fix list has section 5's four fixes, the pitch to “Top 10 CRM tools for Indian SMEs” with its brief, a listing on startupstack.in whose questions went from 17 of 288 answers (5.9%) to 49 of 288 (17.0%), so “Won” is suggested, and a page to refresh that the check of 1 December added by itself. `test/spec-sources.test.ts` checks every value of section 5 this way. Decision S12-44.
- **Northlight Digital (November report)**, a second workspace of Northlight's for step 13's client report: Corvana CRM once more, over the eleven weeks from 14 September to 29 November 2026, each checked on its Thursday. Its Reports page shows the report for November, filed by the schedule for 1 December and waiting for approval, with section 5's numbers: share of voice 14.0% against 11.0% (13.2% to 14.8% across the runs, a real change), mention rate 34.8% against 28.0% on 1,176 of 1,200 answers, ChatGPT 14.8% against 8.5%, five questions won and two lost, the four brands with their phrases, 136 of 140 answers that name Corvana when asked about it, the old ₹499 price gone since 19 November, and a listing whose questions went from 17 of 288 runs to 49 of 288. Its live view has a link too. `test/spec-report.test.ts` checks every value of section 5 this way, and that the report is the sample (`packages/reports/src/sample.ts`) that the pages, the emails and the PDF are tested with. Decision S13-43.
- **Northlight Digital (day 18)**, a third workspace of Northlight's for step 15's usage meter: an agency that pays for Agency Starter by the month and is on day 18 of its month today, with the same four clients. Its Usage and billing page shows section 5's numbers: 4 of 5 projects and 86 of 100 prompts, both marked because they are at 80% or more, no daily prompts, 7 of 10 audits, which run out around day 26, and 4,380 answers. At this pace those come to about 7,300 in a month of 30 days, as in the requirements, and to 7,500 in one of 31. The audits and the answers are usage records alone: no audit and no answer is behind them. `test/spec.int.test.ts` checks every row, and what the meter says at its limits. Decision S15-72.
- **Fernhill Growth Partners**, an Agency Growth workspace with one Growth-sized project (Ledgerline: 270 weekly and 30 daily prompts), for the cost check: the internal console's planned volume shows it at 17,629 answers and $29.97 a month, and 24,829 answers and $42.21 at 3 daily runs, as the requirements size it.

The answers, brands and sites are fictional, like the rest of the seed; `src/spec.ts` says which answers name which brand, where, how and with which sources, the project's own extractor reads them, and the metric layer does the counting. So a recompute after you add a rival, merge a name or ignore one works as it does on real answers, with the local worker running (`pnpm dev`): allow two to four minutes, since the worker waits for a minute of quiet before it reads the answers again and for another before it computes the week, and looks once a minute. The fixture brings its own σ (`SPEC_SIGMA`) for the verdicts instead of storing noise parameters, which are shared by every project: without σ a significant move reads "baseline" (decision S06-05), and so do the verdicts of a week the local worker has recomputed. Run it again at any time to put them back: it replaces the fixture weeks and the Growth workspace and leaves everything else, a name you ignored or a rival you added included; `pnpm seed` starts afresh and removes the fixtures, so run it after each seed. Nothing is sent to DataForSEO or an LLM. The fixture's prompts are tracked like the seed's others: a local worker without a DataForSEO login, as `.env.example` sets it up, posts nothing, and if it has computed a later week, choose the week of 30 November on the screens. Its local-only guard is the seed's (decision S03-09).

Lanternfish Digital is replaced whole on every run. Its pages and Corvana's site are invented too, and stand in `src/spec-sources.ts` as their sites would serve them: the worker's own code reads them from memory, checks the site, writes the briefs and measures the fixes, so the screens show what it finds. No page is fetched and no model is asked, so the briefs are in our plain wording and the site's facts are “not checked”. Its client is paused, which keeps its numbers: a local worker leaves the 30 days, the pages and the site of a paused client as they are (decision S12-43). What people ask for is still done, and an invented page checked again is “not checked”, because it does not exist. Run the command again to put everything back.

The November report's workspace is replaced whole on every run too. The worker's own code files the report, reads the stored answers and makes it, as of 7:00 on 1 December in India. No model is asked for its summary: the sentences are given, and have to pass the checks a model's do. With `pnpm dev` running, “Approve and send” prints the PDF and puts one email for each of its two readers into the test mailbox; the report stays as it was made, whatever is checked or computed later. The client is not paused, because a paused client gets no report, so the local worker may compute its weeks again: the live view then reads “Baseline” where the fixture had a verdict.

That workspace pays for its plan like the one on day 18, so step 15's testing instruction 5 can be done on it, with `pnpm dev` running: on its Usage and billing page press “Cancel plan”, export the data and open the ZIP file. It has eleven weeks of metrics, the prompts, the fix list and the report, and no raw answer. No payment, invoice or saved method is behind either plan, because those come from Razorpay alone, so the page lists none. Both plans grow older like any other: run the command again to put them back.

## `pnpm test:rls`

Needs `pnpm seed` first. Signs in Priya and Tom and, in both directions, tries every read and write on every table across the workspace boundary: through the Data API with each one's real access token, and directly in SQL with that token's claims. It also tries the workspace functions and every table with no session, and finally checks that the other workspace's rows are exactly as they were (decision S03-11). The SQL attempts are rolled back; the Data API attempts must all fail, so they change nothing.

CI runs the seed, the import and the suite on every pull request, after the integration tests: the seed and the import twice each, then the suite, with the imported answers in Priya's real-data workspace, then `pnpm seed:spec` twice. The second import adds the names to review. The import's own test (`test/import.int.test.ts`), the recompute's (`test/metrics.int.test.ts`), the replay's (`test/replay.int.test.ts`) and the spec fixtures' (`test/spec.int.test.ts`) run with the integration tests, in transactions they roll back.

## Files

| File                           | What it holds                                                                    |
| ------------------------------ | -------------------------------------------------------------------------------- |
| `src/data.ts`                  | The fictional data, the real-data client choices and the stored prompts' intents |
| `src/real-data.ts`             | Builds the three real-data projects from `brands.csv` and `prompts.csv`          |
| `src/auth.ts`                  | Creates or updates the seeded accounts through Auth's admin API                  |
| `src/seed.ts`                  | Writes the workspaces in one transaction                                         |
| `src/env.ts`                   | The local-only guard                                                             |
| `src/import.ts`                | Reads a run folder and imports its answers through the adapters and the pipeline |
| `src/import-cli.ts`            | `pnpm import:fixtures`                                                           |
| `src/metrics.ts`               | Finds a project, recomputes its weeks, and reads summary.csv to compare          |
| `src/metrics-cli.ts`           | `pnpm metrics:recompute`                                                         |
| `src/noise-cli.ts`             | `pnpm noise:estimate`                                                            |
| `src/replay.ts`                | The repeat's weeks through the alert rules, in order and by chance               |
| `src/replay-words.ts`          | What the replay prints                                                           |
| `src/replay-cli.ts`            | `pnpm alerts:replay`                                                             |
| `src/names-to-review.ts`       | `--names-to-review`: summary.csv's names for the CRM project's new-brand queue   |
| `src/spec.ts`                  | The acceptance fixtures and the generator that builds their answers              |
| `src/spec-seed.ts`             | Writes the four clients' fixtures; the Growth-sized workspace                    |
| `src/spec-store.ts`            | How a fixture's checks are stored, and its weeks computed                        |
| `src/spec-sources.ts`          | Step 12's fixture: questions, citations, invented pages and site, the fix list   |
| `src/spec-sources-seed.ts`     | Writes it with the worker's own checks, reading the pages from memory            |
| `src/spec-report.ts`           | Step 13's fixture: who is named in which run, how, with which sources, the fixes |
| `src/spec-report-seed.ts`      | Writes it, and has the worker's own code file and make its November report       |
| `src/spec-billing-seed.ts`     | Step 15's fixture: an agency on day 18 of a plan that is paid for                |
| `src/spec-cli.ts`              | `pnpm seed:spec`                                                                 |
| `test/seed.test.ts`            | Unit tests: the data, the real-data builder and the guard                        |
| `test/import.test.ts`          | Unit tests: reading run folders                                                  |
| `test/import.int.test.ts`      | The import against the local database: 360 answers, 90 per engine, run twice     |
| `test/metrics.test.ts`         | Unit tests: summary.csv, the comparison and what the commands print              |
| `test/metrics.int.test.ts`     | The recompute on the CRM and agency projects' stored answers                     |
| `test/replay.test.ts`          | Unit tests: how the replay counts false alarms, and its words                    |
| `test/replay.int.test.ts`      | The replay on five stored weeks, and that it leaves nothing behind               |
| `test/names-to-review.test.ts` | Unit tests: the queue those names make of the 120 stored CRM answers             |
| `test/spec.test.ts`            | Unit tests: section 5's numbers from the fixtures, through the metric layer      |
| `test/spec-sources.test.ts`    | Unit tests: step 12's section 5, through the metric layer and the page check     |
| `test/spec-report.test.ts`     | Unit tests: step 13's section 5, through the metric layer and the report         |
| `test/spec-billing.test.ts`    | Unit tests: the month that is on day 18, and what that agency tracks             |
| `test/spec.int.test.ts`        | `pnpm seed:spec` against the local database, and the client's link after it      |
| `test/boundaries.ts`           | The RLS suite's map of every table and how each could be attacked                |
| `test/rls.int.test.ts`         | The RLS suite                                                                    |
