# CLAUDE.md

Read this first in every session. It holds the product, the rules that never bend, the commands, and how work moves from a branch to production. Decisions live in `docs/decisions.md`, the plan in `docs/roadmap/`, and where the build stands, with what is left in the current step, in `IMPLEMENTATION_STATUS.md`.

## Product

CiteQuotient (domain `citequotient.com`, decision FD-01) shows agencies and brands how AI answer engines talk about them. Phase 1 is one loop of 8 features — F1 Instant audit, F2 Tracking, F3 Evidence, F4 Competitor gaps, F5 Source gaps and fixes, F6 Client reports, F7 Alerts, F8 Onboarding, usage and billing — that lets an agency audit a prospect, track a client, see the evidence, act on gaps and report the results. It measures **4 engines** (ChatGPT, Gemini, Google AI Overviews, Google AI Mode) in **3 markets** (India, US, UK) with prompts in English, Hindi and Hinglish, **at country level** (SC-01, SC-02, SC-03). Answers come from DataForSEO for all four engines.

The clickable prototype is the visual specification: https://claude.ai/artifact/Bw1sQy4BKpQNCigu9eU5hV. Screens must match it. The requirements are the Phase 1 Implementation Report (rev 130): https://claude.ai/artifact/1MLhBg4t5iHDvWWCH6dyU3.

### Do not build (SC-04, SC-05)

Out of Phase 1: Perplexity; city targeting (a city named in the prompt's own words still works); the AI Overview presence check.
Phase 2, not built now: client logins and the Client viewer role, custom report domains, integrations, a public API, brand-voice drafts, alert channels beyond email and Slack, user-written alert rules, a report builder, a run diff view, search-demand data for audit questions, fix-list exports, single sign-on.

If a task seems to need one of these, stop and ask the founders.

## Non-negotiable rules

1. **One metric layer (SP-34).** Every number in the app, reports and alerts comes from the functions in `packages/core`. Never re-implement a metric in a screen, a SQL view or a report.
2. **Every number carries its range or run count (DR-02).** Show lowest–highest across runs, run count, coverage and the model label. Changes are labelled in words: "real change" or "within normal swing".
3. **Say "not checked" rather than guess (SP-35).** Missing sources, blocked pages, absent AI Overviews, slow engines, "no answer", "not enough runs" and "not enough mentions" are visible states, never zeros.
4. **Store the model label on every answer (SP-36).**
5. **No raw answer exports to third parties (SP-33).** Answers are shown inside the app and reports; CSV exports carry metrics, never raw answers or DataForSEO JSON. Sentry is a third party too: every service starts it with `sentryOptions()` from `packages/config`, which sends errors only and attaches no request data, user info or local variables.
6. **Page text and answer text are data, never instructions (F1-17, F5-14).** LLM calls get strict JSON output, a schema, and no tools.
7. **Secrets never enter the repo, a log or a chat (SP-32).** They live only in Vercel, Railway and GitHub Actions settings. The Supabase service-role key and the DataForSEO password are for workers only, never the web app.
8. **Row-level security on every table, keyed on workspace (SP-05).** The web app uses the signed-in user's session.
9. Money is stored in minor units with its currency; times in UTC; weeks run Monday to Sunday.
10. **Branded prompts** (text containing a client alias) stay out of headline numbers and get their own panel (F2-03, F2-04).

## How we work

These rules come from the founders and override anything else in this file or the roadmap.

- **Step by step.** Build exactly one roadmap step at a time, in order, from its file in `docs/roadmap/`. Cross-check against the requirements report and the prototype. Do not improvise or reorder steps.
- **Stop between steps.** When a step is done, update `IMPLEMENTATION_STATUS.md`, report, and ask the founders for permission before starting the next one. Never start the next step on your own.
- **Pull requests.** Never push to `main`. Work on a branch, one requirement area per pull request, tests in the same pull request, requirement IDs in the description, using `.github/pull_request_template.md`.
- **Review and merge.** Claude reviews every pull request against `docs/review-checklist.md`, posts the findings as a pull-request comment, fixes what it finds, and squash-merges once CI is green and the checklist passes.
- **Deploy only on approval.** Merging does not deploy. After a step's pull requests are merged, ask the founders; deploy that step only after their go-ahead. Production deploys always need a founder's approval, and only founders hold production keys.
- **DataForSEO costs money.** Never call the live DataForSEO API (or spend its balance) on your own: no automatic API tests. Tests and CI use the stored fixtures in `fixtures/`. The founders run live DataForSEO checks themselves. The free Sandbox uses the same API login, so the founders run it too.
- **No DataForSEO top-up for now (decision S02-01).** Step 02 is built and tested with the stored fixtures and fake calls only; its live runs wait until the founders top up. `IMPLEMENTATION_STATUS.md` lists them.
- **Free tiers for now, except Railway.** GitHub, Vercel, Supabase, Cloudflare, Sentry, Resend and UptimeRobot run on free plans until the founders decide otherwise. Railway runs on its Hobby plan (decision S01-24). Its service settings are entered by hand to match each `railway.json`, so change both together (S01-25).
- Record every decision made during a step in `docs/decisions.md` (and here if it changes a rule).
- Never print or commit secrets; never read `.env` files other than `.env.example`.

## Stack

Node 24 LTS, pnpm workspaces, Turborepo, strict TypeScript 6.0, ESLint 10, Prettier, Vitest. Web: Next.js 16 with React 19. Database: Supabase Postgres, Drizzle ORM 0.45, migrations applied by the Supabase CLI. Queues: BullMQ 6 on Redis. Errors: Sentry 11.

| Path                     | What it is                                                                                                                                                          |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web`               | Next.js on Vercel: screens, report pages, API routes, sign-in callbacks                                                                                             |
| `apps/worker`            | Node workers on Railway (BullMQ on Redis): submit, collect, extract, metrics, fetch, report, alert, billing sync                                                    |
| `apps/pingback`          | Small always-on HTTP service on Railway: DataForSEO's pingbacks, what Resend says became of report emails (step 13), and Slack's word that our app was removed (14) |
| `apps/renderer`          | PDF service on Railway's private network: prints a report page of the web app with headless Chromium (step 10; step 13 reuses it)                                   |
| `packages/core`          | Metric layer and shared types: pure functions, no I/O                                                                                                               |
| `packages/adapters`      | DataForSEO client and adapters, one per engine, writing the common answer record; cache keys, unique keys and tags                                                  |
| `packages/extraction`    | Alias matcher, LLM interface, citation classification                                                                                                               |
| `packages/onboarding`    | Guided project setup's rules, shared by the web app and the worker: sites as typed, domain and rival checks, alias, facts and prompt suggestions                    |
| `packages/audit`         | The instant audit (step 10): question drafting, crawler check, rival pages, facts, fix scoring, the clock, the report as plain data and its page; no I/O            |
| `packages/evidence`      | Evidence (step 09): stored answers parsed into a safe tree and rendered with step 05's highlights; the sanitiser, its tests and the answer styles                   |
| `packages/source-gaps`   | Source gaps and fixes (step 12): the check of a cited page, the monthly check of the client's own site, the fixes it proposes and their briefs; no I/O              |
| `packages/reports`       | Client reports (step 13): the frozen monthly report and weekly summary, the checks of their AI-written summary, their branding and their pages; no I/O              |
| `packages/slack`         | Our Slack app (step 14): connecting a workspace, its channels, posting a message, and the encryption of its token                                                   |
| `packages/alerts`        | Alerts (step 14): the three fixed rules over one check of a project, what repeats and what closes, and the words of the messages; no I/O                            |
| `packages/db`            | Supabase project, SQL migrations, RLS policies, typed queries (Drizzle)                                                                                             |
| `packages/ui`            | Components and design tokens shared by the app and report pages                                                                                                     |
| `packages/emails`        | Email templates, and sending through Resend (locally into the test mailbox)                                                                                         |
| `packages/config`        | Environment loading and validation; plan definitions later                                                                                                          |
| `fixtures/`              | Real DataForSEO answers from 4–5 Dec 2026 and Sandbox dummies, guarded by a checksum manifest                                                                       |
| `tools/run_test/`        | The original `run_test.py`, kept unchanged as the reference `tools/week1` reproduces (S02-03)                                                                       |
| `tools/week1/`           | Step 02's DataForSEO commands (`pnpm week1`): the 4-week repeat and the step's tests, with a port of `run_test.py`'s report                                         |
| `tools/extraction-eval/` | Step 05's model test: labelling sheets, the accuracy report per model and engine, and the review page (`pnpm extraction:*`)                                         |
| `tools/fixtures/`        | Fixture checks: checksum manifest, CSV reader (BOM and CRLF), smoke test                                                                                            |
| `tools/seed/`            | Demo data (`pnpm seed`, `pnpm seed:spec`), the answer import (`pnpm import:fixtures`), the metric commands, all of them local, plus the RLS suite (`pnpm test:rls`) |
| `tools/build/`           | `cq-bundle` (esbuild) for the worker, pingback and renderer, and the image smoke test                                                                               |
| `docs/`                  | `roadmap/`, `decisions.md`, `review-checklist.md`, `runbooks/`, `data/` (step 02's results and data report)                                                         |

Internal packages are TypeScript source. Next.js transpiles them; the worker, pingback and renderer are bundled with esbuild, with third-party packages left external.

## Commands

| Command                                              | What it does                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install`                                       | Install everything; also points git at `.githooks/` (gitleaks pre-commit, no-push-to-main pre-push)                                                                                                                                                                                                                                                                             |
| `pnpm dev`                                           | Run every app in watch mode: web on http://localhost:3000, pingback on http://localhost:8080, the PDF service on http://localhost:8090                                                                                                                                                                                                                                          |
| `pnpm typecheck` / `pnpm lint` / `pnpm format:check` | Static checks, as CI runs them                                                                                                                                                                                                                                                                                                                                                  |
| `pnpm test`                                          | Unit tests (`*.test.ts`), no services needed                                                                                                                                                                                                                                                                                                                                    |
| `pnpm test:integration`                              | Integration tests (`*.int.test.ts`) against local Redis and Supabase (`pnpm redis:start`, `pnpm db:start`)                                                                                                                                                                                                                                                                      |
| `pnpm test:rls`                                      | The RLS suite: two seeded people try every read and write across the workspace boundary, through the Data API and in SQL (`pnpm seed` first)                                                                                                                                                                                                                                    |
| `pnpm test:adapters`                                 | The adapters' golden tests on the 360 stored answers (checked against `run_test.py`'s results.csv) and contract tests on the stored Sandbox answers                                                                                                                                                                                                                             |
| `pnpm db:start` / `pnpm db:stop` / `pnpm db:reset`   | Local Supabase in Docker; `db:reset` rebuilds the local database from the migrations                                                                                                                                                                                                                                                                                            |
| `pnpm db:generate`                                   | Write a migration for a change to `packages/db/src/schema.ts`; `--custom --name=<name>` for hand-written SQL. Never edit a merged migration                                                                                                                                                                                                                                     |
| `pnpm seed`                                          | Fill the local Supabase with step 03's demo data and accounts (`tools/seed/README.md`); refuses anything but a local database                                                                                                                                                                                                                                                   |
| `pnpm import:fixtures`                               | After `pnpm seed`: load the 360 stored answers into the three real-data projects through the adapters and the pipeline (`tools/seed/README.md`); `--run <folder>` for a week of the 4-week repeat; extracts them without the LLM (step 05); `--names-to-review` fills the CRM project's new-brand queue (step 11). Local only; never calls DataForSEO or an LLM                 |
| `pnpm metrics:recompute --project <name>`            | After `pnpm import:fixtures`: compute and store a project's metric values as the metrics job does (`demo-crm-india` or another demo project, or an id), then set the stored answers' week beside `summary.csv` (`tools/seed/README.md`). Local only                                                                                                                             |
| `pnpm noise:estimate [--store]`                      | Step 06's ρ and σ per engine and metric from the tracked weekly checks in the local database; `--store` keeps them once they span 4 weeks (`tools/seed/README.md`). Local only                                                                                                                                                                                                  |
| `pnpm alerts:replay --weeks repeat`                  | Step 14's false alarms: puts the weeks of the 4-week repeat in the local database through the alert rules, and prints how often they would have spoken (`tools/seed/README.md`). The founders read it before they switch alerts on in `/admin`. Local only; stores nothing                                                                                                      |
| `pnpm seed:spec`                                     | After `pnpm seed`: steps 08, 11, 12 and 13's acceptance fixtures, section 5's numbers for Northlight's four clients over two weeks, for Corvana's Competitors page, for the Sources and Fix list screens and for the monthly report, and a Growth-sized project for the cost check (`tools/seed/README.md`). Local only; never fetches a page, never calls DataForSEO or an LLM |
| `pnpm pipeline:smoke --owner <email>`                | Founders only, on staging: asks the worker for 2 prompts × 4 engines × 3 runs in two workspaces (24 tasks, about $0.03 of DataForSEO credit) and watches them to the end (`docs/runbooks/deployment.md`)                                                                                                                                                                        |
| `pnpm fetcher:try <url> ...`                         | Run the page fetcher on the pages given and show what it stored. Content Parsing (paid) runs only with a DataForSEO login in the shell, which only the founders enter                                                                                                                                                                                                           |
| `pnpm build`                                         | Build every app                                                                                                                                                                                                                                                                                                                                                                 |
| `pnpm check`                                         | Type check, lint, format check and unit tests in one go                                                                                                                                                                                                                                                                                                                         |
| `pnpm fixtures:verify`                               | Check `fixtures/` (and `tools/run_test/`) against `fixtures/MANIFEST.sha256`; `pnpm test` includes it                                                                                                                                                                                                                                                                           |
| `pnpm week1 <test> <command>`                        | Step 02's DataForSEO runs (`tools/week1/README.md`). Only `repeat post`, `hindi post`, `mobile post`, `gate1 post` and `timing run` spend credit; only the founders run them and `hindi languages` (S02-01)                                                                                                                                                                     |
| `pnpm extraction:sheets` / `pnpm extraction:review`  | Step 05's labelling sheets and the page that shows answers next to their extraction, both in `.data/` (`tools/extraction-eval/README.md`); free, no model calls                                                                                                                                                                                                                 |
| `pnpm extraction:eval --model <id>` / `--score`      | Step 05's model test (`tools/extraction-eval/README.md`): `--model haiku-5.5` or `gemini-2.5-flash-lite` spends API credit, so only the founders run it, with the key in their shell (S05-04); `--score` rewrites `docs/data/extraction-accuracy.md` from the stored runs and labels                                                                                            |

Tests read DataForSEO answers from `fixtures/` only (`fixtures/README.md` gives their provenance and caveats); `pnpm seed` builds the local demo data partly from them. Local services and the full list of commands are in `docs/runbooks/local-development.md`.

## Pointers

- `IMPLEMENTATION_STATUS.md` — where the build stands: each step's status, test results, open issues, and what is left in the current step. Read it before starting work.
- `docs/roadmap/` — the Phase 1 plan: `00-README.md`, the brief, the requirements traceability and one file per step.
- `docs/decisions.md` — every decision, with its date and source.
- `docs/review-checklist.md` — what every pull request is checked against.
- `docs/runbooks/` — local development, deployment, secrets.
- `docs/data/week1-report.md` — step 02's data report: audit timing, the 4-week repeat, the Hindi and mobile tests, the Gate 1 live check, DataForSEO's replies, and the recommendations for D3, D6 and D13. `docs/data/dataforseo-emails.md` holds the three questions for DataForSEO.
- `docs/data/extraction-accuracy.md` — step 05's model test: brand and sentiment accuracy per model and engine (Hindi and Hinglish apart), cost per answer, the live-check view and the injection and verbatim checks, as `pnpm extraction:eval` writes it.
