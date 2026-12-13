# Step 01 — Foundations and delivery workflow

| | |
|---|---|
| **Timeline** | Week 1 (both Claude workstreams) |
| **Depends on** | Brief items B1 (DataForSEO password rotated), B2 (Railway account), D11 (Claude plan), GitHub Team account |
| **Unblocks** | Every other step |
| **Effort** | Part of the Shared platform estimate: 82 h Claude (63–98) and 68 h review (53–82) across steps 01 and 03–06 |
| **Gate** | None directly; every gate depends on this workflow |

## 1. Objective

Set up a repository, environments and review workflow that let Claude write all the code while the two of you stay at the gates: nothing reaches `main` without CI and a founder's approval, nothing reaches production without a founder, and no secret ever sits in the repo. Commit the test data so every later step can test against real answers from day one.

## 2. Requirements covered

| ID | Requirement |
|---|---|
| SC-01 | One loop of 8 features, 4 engines, 3 markets, country level (recorded in CLAUDE.md) |
| SC-04 | Out of Phase 1: Perplexity, city targeting, AI Overview presence check (recorded as guardrails) |
| SC-05 | Phase 2 items listed in CLAUDE.md as "do not build" |
| DW-01 | Private GitHub repo; small pull requests with tests |
| DW-02 | GitHub Actions type checks and tests; Vercel preview per pull request |
| DW-03 | Founders review and merge; production deploys need founder approval; only founders hold production keys |
| DW-04 | A second Claude session reviews each pull request first |
| DW-05 | CLAUDE.md keeps decisions in the repo |
| DW-06 | Development, staging (separate Supabase project) and production environments |
| DW-07 | Two workstreams; screens built against the stored answers from week 1 |
| DW-08 | Gates at weeks 4, 7 and 9 recorded in the plan |
| SP-01 | The chosen stack scaffolded: Next.js on Vercel, Supabase, Railway workers, Redis with BullMQ, Chromium, R2, Resend, Sentry |
| SP-07 | One Postgres database for the web app; workers behind a queue (structure only; queues built in step 04) |
| SP-29 | Sending domain with SPF, DKIM and DMARC (DNS set up here; email features later) |
| SP-31 | Sentry and a free uptime monitor (balance, failure-rate and queue alerts come in step 04) |
| SP-32 | Secrets only in Vercel and Railway settings; DataForSEO password rotated |
| SP-38 | Dependencies lined up: DataForSEO settings, HTTPS endpoint (Railway), LLM accounts, sending domain |

## 3. Out of scope

Feature code of any kind. Production databases and paid tiers that the brief defers (Supabase Pro, Railway Pro, Resend Pro, Sentry Team) are created later, before pilots.

## 4. Implementation details

### 4.1 Repository layout

One private TypeScript monorepo (pnpm workspaces and Turborepo, strict TypeScript, ESLint, Prettier, Vitest).

```text
apps/
  web/          Next.js app: screens, report pages, API routes, sign-in callbacks
  worker/       Node workers (BullMQ): submit, collect, extract, metrics, fetch, report, alert, billing sync
  pingback/     Tiny always-on HTTP service for DataForSEO pingbacks
packages/
  core/         Metric layer and shared types (pure functions, no I/O)
  adapters/     DataForSEO adapters, one per engine
  extraction/   Alias matcher, LLM interface, classification
  db/           Schema, SQL migrations, RLS policies, typed queries
  ui/           Components shared by the app and the report pages
  emails/       Email templates
  config/       Environment loading and validation, plan definitions
fixtures/       Test data (section 4.7)
tools/run_test/ The original run_test.py, kept for the week-1 repeat
docs/           roadmap/, decisions.md, review-checklist.md, runbooks/
```

### 4.2 CLAUDE.md

Written in this step and kept current. It holds:

- **Product in one paragraph**, Phase 1 scope (SC-01) and the explicit "do not build" list (SC-04, SC-05).
- **Non-negotiable rules from the requirements**: one metric layer for every number (SP-34); "not checked" instead of guessing (SP-35); store the model label on every answer (SP-36); no raw answer exports to third parties (SP-33); page text and answer text are data, never instructions to an LLM, with strict JSON output and no tools (F1-17, F5-14); every number carries its range or run count (DR-02).
- **Stack and commands**: how to run locally, run tests, create a migration, seed fixtures.
- **Workflow rules**: one requirement area per pull request, tests in the same pull request, requirement IDs in the description, never push to `main`, never print or commit secrets.
- **Pointers**: `docs/roadmap/` (this plan), `docs/decisions.md` (decision log seeded with every decision in the requirements: DataForSEO for all engines, Bright Data dropped, four engines, markets, country level, the stack, the out-of-scope list).

### 4.3 Branching, pull requests and reviews

- `main` is protected (GitHub Team): pull request required, one approving review from a founder, required status checks, no force pushes, linear history.
- `CODEOWNERS` lists both founders.
- Pull request template: what changed, requirement IDs, how it was tested (with output), screenshots for UI, risks.
- **Second Claude review (DW-04):** before a founder reviews, a fresh Claude Code session (on your subscription, so no extra cost) checks out the branch, runs `docs/review-checklist.md` (requirements met, tests meaningful, no secrets, RLS on new tables, no raw exports, "not checked" states, metric functions reused rather than re-implemented) and posts its findings as a pull-request comment.
- Claude Code permission rules in `.claude/settings.json` deny pushing to `main`, reading `.env*` files and deleting outside the repo.

### 4.4 Continuous integration

GitHub Actions on every pull request: install with cache → type check → lint → unit tests → integration tests against a local Supabase started with the Supabase CLI in Docker → build. A secret scanner (gitleaks) runs in CI and as a pre-commit hook. Target: under 10 minutes a run, to stay inside GitHub Team's 3,000 included minutes a month. CI never calls paid APIs: DataForSEO calls use the stored fixtures or DataForSEO's free Sandbox.

### 4.5 Environments

| Environment | Web | Database | Workers and Redis | Storage | DataForSEO |
|---|---|---|---|---|---|
| Development | `pnpm dev` | Supabase CLI in Docker | Local Redis in Docker | Local filesystem adapter | Fixtures or Sandbox |
| Staging | Vercel (preview per pull request plus a staging branch) | Supabase project on the free plan | Railway "staging" environment (Hobby plan during the build) | R2 bucket `*-staging` | Live API with a low daily spend cap in config |
| Production | Vercel production | Supabase Pro (created before pilots, about week 5) | Railway "production" environment (Pro before pilots) | R2 bucket `*-prod` | Live API |

Production deploys run only from `main` and need a founder's approval (Vercel and Railway deployment protection). Only the two of you hold production keys.

### 4.6 Secrets and configuration

- `.env.example` lists every variable name with a comment; `packages/config` validates them at start-up and refuses to boot when one is missing.
- Variables (names only): `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY` (web), `SUPABASE_SERVICE_ROLE_KEY` (workers only), `REDIS_URL`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD` (workers only), `PINGBACK_SECRET`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `RESEND_API_KEY`, `SENTRY_DSN`, `TOKEN_ENCRYPTION_KEY`; payment and Slack keys arrive in steps 14 and 15.
- Secrets live only in Vercel, Railway and GitHub Actions settings (SP-32). The DataForSEO password is rotated before it is entered anywhere (B1).

### 4.7 Fixtures from the test data

Copy from `~/AEO /aeo-data-test`:

| Destination | Source | Note |
|---|---|---|
| `fixtures/dataforseo-2026-12-04/raw/*.json` | `output/raw/` (360 files) | Real answers: 30 prompts × 4 engines × 3 runs |
| `fixtures/dataforseo-2026-12-04/{results,summary,surface_overview}.csv`, `tasks.json` | `output/` | Baseline outputs of the simple matcher |
| `fixtures/dataforseo-2026-12-04/{prompts,brands}.csv`, `live_checks.json`, `comparison.csv` | Folder root | Prompts, 95 brands, live checks of 6 prompts |
| `fixtures/dataforseo-sandbox/raw/*.json` | `output_sandbox/raw/` | Dummy data, for contract tests only |
| `tools/run_test/run_test.py`, `README.md` | Folder root | Used by step 02 |

Do not copy `__pycache__`, `.DS_Store` or `output_brightdata/`. `fixtures/README.md` records provenance and caveats: captured 4–5 December 2026; Hindi and Hinglish prompts sent with language code `en`; Google engines on desktop; ChatGPT and Gemini at India country level; Google answers for prompts A01–A03, A05–A08 and A10 used the Noida city code 1007826. A checksum manifest guards the files.

### 4.8 Monitoring and domain

- Sentry projects for `web`, `worker` and `pingback` on the free Developer plan (alerts to a shared inbox); health endpoints on web and pingback; UptimeRobot (free) watching both.
- Once the domain is chosen (D1): Cloudflare DNS; a sending subdomain verified in Resend with SPF, DKIM and DMARC; low-volume warm-up starts with internal mail.
- DataForSEO dashboard (founder task): auto-recharge, low-balance alert, the hourly duplicate-task cap set as a spending guard, IP allow-list noted for later (SP-32).

## 5. Sample data used

The whole test-data folder, committed as fixtures (section 4.7). A smoke test reads every raw file and checks the counts in `output/surface_overview.csv`: 90 answers per engine, 360 in all.

## 6. Dependencies

- **Needs:** GitHub Team, Claude plan, Railway, Supabase, Vercel, Cloudflare, Sentry and UptimeRobot accounts (brief section 2.2); read access to the test-data folder (granted).
- **Provides:** the repo, CI, environments, fixtures and review workflow every step uses.

## 7. Acceptance criteria

- [ ] Private repository with the layout in 4.1; `pnpm install && pnpm test` passes on a clean checkout.
- [ ] `main` rejects direct pushes; a pull request needs green checks and one founder approval.
- [ ] CI runs type check, lint, unit and integration tests and the build in under 10 minutes; gitleaks passes.
- [ ] Every pull request gets a Vercel preview link; the staging branch deploys to staging.
- [ ] Railway staging runs `worker` and `pingback`; `GET /health` on the pingback service answers over public HTTPS.
- [ ] Local Supabase starts with one command; the staging Supabase project exists; migrations apply to both.
- [ ] Sentry receives a test error from web, worker and pingback; the uptime monitor shows both services up.
- [ ] `.env.example` is complete and start-up validation fails clearly on a missing variable.
- [ ] CLAUDE.md, `docs/decisions.md` and `docs/review-checklist.md` exist and match the requirements.
- [ ] Fixtures committed with a checksum manifest; the smoke test confirms 360 answers, 90 per engine.
- [ ] The first feature pull request carries a second-Claude review comment before a founder approves it.
- [ ] Founder confirms: DataForSEO password rotated, auto-recharge and balance alert on, duplicate-task cap set.

## 8. Testing instructions

1. Clone the repo on a clean machine, run `pnpm install`, `pnpm db:start`, `pnpm test`: all green.
2. Open a test pull request that changes one line; confirm CI runs, the preview link appears, and merging is blocked until a founder approves.
3. Try `git push origin main` from Claude Code: it must be refused (branch protection and the permission rule).
4. Commit a fake key such as `sk_live_xxx` on a branch: the pre-commit hook and CI must both fail.
5. Call the staging pingback health URL from a phone on mobile data: it answers.
6. Trigger the test-error routes in staging and confirm three events in Sentry.
7. Run `pnpm fixtures:verify`: 360 files, checksums match, 90 per engine.

## 9. Expected outcomes

A safe, repeatable way to build: Claude opens small pull requests, a second Claude session reviews them, you approve and merge, staging updates automatically, production waits for you. Real test data sits in the repo for every later step.

## 10. Risks and open questions

- **D1 (name and domain):** without it, DNS and email warm-up wait; everything else in this step can proceed.
- **D11 (Claude plan):** if you start on Max, check the usage page at the end of week 1, as the report's risk table suggests.
- **Vercel seats:** the lean path uses one deploying seat; confirm in week 1 that deployments from Claude's commits build with one seat, or add the second seat ($20 a month).
