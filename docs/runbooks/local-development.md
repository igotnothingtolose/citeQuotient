# Local development

## One-time setup

1. **Node 24.** With nvm: `nvm install 24 && nvm use` (the repo's `.nvmrc` says 24).
2. **pnpm through Corepack.** `corepack enable pnpm`. The version comes from `packageManager` in `package.json`.
3. **gitleaks** for the pre-commit secret scan: `brew install gitleaks` on macOS, or a release from https://github.com/gitleaks/gitleaks/releases.
4. **Supabase CLI 2.117.0**, the version CI uses (decision S01-19): `brew install supabase/tap/supabase`, then check with `supabase --version`.
5. **Docker** for Redis and Supabase. On this Mac: `colima start`; local Supabase needs about 1 GB of its memory.
6. **Install:** `pnpm install`. This also sets `core.hooksPath` to `.githooks/`, which turns on:
   - `pre-commit`: gitleaks scans the staged changes and stops the commit if it finds a secret.
   - `pre-push`: refuses any push to `main`. Changes reach `main` only through a merged pull request.

## Environment

Copy `.env.example` to `.env.local` at the repository root; every service reads that one file. `docs/runbooks/secrets.md` says which service needs what. Today only the worker's `REDIS_URL` is required locally, and `.env.example` already points it at the local Redis below; each later step adds the variables it starts using. `.env.example` already points `DATABASE_URL` and `SUPABASE_URL` at the local Supabase; after the first `pnpm db:start`, copy the `ANON_KEY` and `SERVICE_ROLE_KEY` that `pnpm db:status` prints into `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` (the seed and the RLS suite need them). Outside services (R2, DataForSEO, LLMs, Resend, Sentry) stay optional in development, where tests use `fixtures/`.

## Local services

| Command                                | What it does                                                                                                                                                                                                                    |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm redis:start` / `pnpm redis:stop` | Redis 8 in Docker (container `cq-redis`) on `127.0.0.1:6379`, for BullMQ                                                                                                                                                        |
| `pnpm db:start` / `pnpm db:stop`       | Local Supabase in Docker (project `citequotient`): Postgres on `127.0.0.1:24322`, API on http://127.0.0.1:24321, Studio on http://127.0.0.1:24323, test mailbox on http://127.0.0.1:24324. The first start downloads the images |
| `pnpm db:status`                       | Local URLs and keys. The local keys are the CLI's public defaults, not secrets                                                                                                                                                  |
| `pnpm db:reset`                        | Rebuild the local database from the migrations                                                                                                                                                                                  |

Docker must be running (on this Mac: `colima start`).

The Supabase ports are not the ones Supabase's own guides show: each is Supabase's default with 2 in place of its first 5, set in `packages/db/supabase/config.toml` and kept below 32768, under the range Linux hands out for outgoing connections (decision S01-26).

## Database migrations

The tables, their row-level security and policies are written in Drizzle in `packages/db/src/schema.ts`; the migrations are SQL files in `packages/db/supabase/migrations`, applied by the Supabase CLI (decision S01-20).

1. Change `src/schema.ts`, then run `pnpm db:generate`. Drizzle writes the SQL for the change as a new migration.
2. For SQL that Drizzle cannot express (functions, triggers), run `pnpm db:generate --custom --name=<what_it_does>` and write the SQL into the new, empty file.
3. Read the generated SQL, apply it locally with `pnpm db:reset`, and commit the migration together with its `meta/` files.

Never edit or delete a migration once it is merged: add a new one. CI fails when the schema changed without a migration, when a migration bypassed drizzle-kit, or when any table or view in the API schemas could be read without row-level security. Staging gets the migrations through the "Database migrations" workflow, after the founders approve (`docs/runbooks/deployment.md`).

## Demo data

`pnpm seed` fills the local database with step 03's demo data: Northlight Digital with its team and four fictional clients, a workspace with the three real-data projects from `fixtures/`, and the Brindle Pet Foods brand workspace. Sign in as `priya@northlight.example` (Owner) or `tom@brindle.example` (brand Owner) with the password `northlight-demo`. Running it again replaces what it wrote; it refuses to run against anything but the local Supabase. `tools/seed/README.md` lists every account.

`pnpm import:fixtures` then loads the 360 stored DataForSEO answers into the three real-data projects, through the same adapters and pipeline steps as the worker (step 04): 30 complete checks, 90 answers per engine, raw files in `.data/raw/dataforseo/`. Nothing is sent to DataForSEO. Run it again after every `pnpm seed`, which replaces those projects. With `--names-to-review` it also gives the CRM demo project names to decide in its new-brand queue (step 11).

`pnpm metrics:recompute --project demo-crm-india` computes and stores a demo project's metric values (step 06) and sets them beside the stored answers' `summary.csv`; `pnpm noise:estimate` measures ρ and σ from the weekly checks in the local database; `pnpm alerts:replay --weeks repeat` puts the weeks of the 4-week repeat through the alert rules (step 14). With `pnpm dev` running, the worker computes a project's week on its own a minute after its checks close or their extractions change. `tools/seed/README.md` describes the three commands.

`pnpm seed:spec` writes the acceptance fixtures of steps 08, 11, 12, 13 and 15: two weeks of checks for the seeded Northlight workspace's four clients that show the first two steps' section 5 numbers on the tracking screens and on Corvana's Competitors page; a workspace of its own, Lanternfish Digital, whose Sources and Fix list screens show step 12's; a second Northlight workspace whose Reports page holds step 13's November report, waiting for approval; a third one that is on day 18 of a plan it pays for, for step 15's usage meter; and a Growth-sized project whose planned volume the internal console shows at `/admin#volume`. Run it again after every `pnpm seed`. Nothing is fetched or emailed, and nothing is sent to DataForSEO or an LLM.

## Signing in locally

The web app signs people in through the local Supabase, so it needs `SUPABASE_URL` and `SUPABASE_ANON_KEY` in `.env.local` (above) and `pnpm db:start`. Without them its pages still open, signed out, and the sign-in forms fail with a message saying what to set.

- Open the app at http://localhost:3000, not 127.0.0.1: email links point at `localhost` (`site_url` in `packages/db/supabase/config.toml`), and the browser keeps the session for the address the link opens.
- Seeded people sign in with their password (`pnpm seed`, above). A new account can use a password, which must be confirmed first, or a magic link.
- Confirmation, magic-link and password-reset emails never leave the machine: they land in the test mailbox at http://127.0.0.1:24324. Their links last 15 minutes and work once, and Auth sends each address at most one such email a minute.
- Google sign-in is off locally (there is no OAuth client), so its button is hidden. `docs/runbooks/auth.md` sets it up on hosted projects.
- Invites from the Team page go to the same test mailbox, through Mailpit's send API, and link to the address the app was opened at. Leave `RESEND_API_KEY`, `EMAIL_FROM` and `APP_URL` unset locally, or invites, client reports, alerts and the emails about a plan would go out through Resend. Open the invite link in a private window to accept it as the invited person.
- `pnpm alerts:smoke --owner <email>` shows step 14's sample alerts locally too: with `pnpm dev` running they land in the test mailbox, and on the Alerts page of a workspace named "Alerts smoke". The account has to be in the local `platform_admins` (`docs/runbooks/deployment.md`, "Founders' access to `/admin`").
- Nobody can pay for a plan locally: Razorpay's keys are on staging and production alone (SP-32), and the Usage and billing page says that payment is not open. `pnpm billing:scenario` is for staging too (`docs/runbooks/deployment.md`, "Step 15's live checks"); `apps/worker/test/billing-scenario.int.test.ts` goes through the same runs with a stand-in for Razorpay.
- Slack cannot be connected locally, because it sends people back to `https` addresses only. Leave the three `SLACK_…` variables unset: the Alerts page then says that Slack is not set up here, and alerts go to the test mailbox. The tests play Slack with a function and never call it.

## Running the apps

| Command                                 | What it does                                                                                                                                                                                                                                                                                               |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`                              | Web on http://localhost:3000, pingback on http://localhost:8080, the PDF service on http://localhost:8090, and the worker, in watch mode                                                                                                                                                                   |
| `pnpm --filter @cq/web dev`             | The web app alone                                                                                                                                                                                                                                                                                          |
| `pnpm --filter @cq/worker dev`          | The worker alone; needs `pnpm redis:start`. Without DataForSEO credentials it posts nothing, and without R2 it keeps raw answers in `.data/` (ignored by git)                                                                                                                                              |
| `pnpm fetcher:try <url> ...`            | Runs the page fetcher on the pages given and shows what it stored. Content Parsing stays off unless the shell holds a DataForSEO login (founders only)                                                                                                                                                     |
| `pnpm --filter @cq/pingback dev`        | The pingback service alone. With `REDIS_URL` set, as `.env.example` sets it, it needs `pnpm redis:start`; without it, the DataForSEO pingback route answers 503                                                                                                                                            |
| `pnpm --filter @cq/renderer dev`        | The PDF service alone. It prints with Playwright's Chromium, or with the Chrome that is installed. For the PDFs of audits and client reports, set `RENDERER_URL=http://localhost:8090` and a `RENDERER_TOKEN` in `.env.local`; the worker keeps the PDFs in `.data/reports/`, where the web app reads them |
| `pnpm --filter @cq/renderer test:print` | After `pnpm --filter @cq/web build`: prints the report page of the built web app, as CI does, and checks the PDF. No database needed                                                                                                                                                                       |
| `pnpm --filter @cq/worker sentry:test`  | After `pnpm build`: sends one test error to the worker's Sentry project (needs `SENTRY_DSN`)                                                                                                                                                                                                               |

Each app reads the one `.env.local` at the repository root; a variable set in the shell wins over the file. The Railway images build with `docker build -f apps/worker/Dockerfile -t cq-worker .` (or `pingback`, or `renderer`) from the repository root, and `tools/build/smoke-test-image.sh worker` checks one.

## Everyday commands

| Command                             | What it does                                  |
| ----------------------------------- | --------------------------------------------- |
| `pnpm dev`                          | Every app in watch mode                       |
| `pnpm typecheck`                    | `tsc --noEmit` in every package               |
| `pnpm lint`                         | ESLint over the whole repo                    |
| `pnpm format` / `pnpm format:check` | Prettier write / check                        |
| `pnpm test`                         | Unit tests (`*.test.ts`); needs no services   |
| `pnpm build`                        | Build every app                               |
| `pnpm check`                        | Type check, lint, format check and unit tests |

Run one package's script with a filter, for example `pnpm --filter @cq/core test`.

## Tests

- Unit tests are named `*.test.ts` and run in CI on every pull request. They never call paid APIs.
- Integration tests are named `*.int.test.ts` and run against local services (`pnpm test:integration`; start them first with `pnpm redis:start` and `pnpm db:start`).
- The RLS suite (`pnpm test:rls`) signs in two seeded people from different workspaces and tries every read and write across the boundary, through the Data API and in SQL. Run `pnpm seed` first.
- The web app's sign-in tests (`apps/web/test/auth.int.test.ts`, part of `pnpm test:integration`) sign up, confirm, sign in and reset passwords against the local Supabase, reading each email back from the test mailbox. They create accounts on `.example` addresses and refuse to run against anything but this machine.
- After `pnpm build`, `pnpm --filter @cq/web check:bundle` fails if the Supabase service-role key could reach the web app (SP-05); CI runs it on every pull request.
- DataForSEO data in tests always comes from `fixtures/`. Never call the live API from a test, and never run `tools/run_test/run_test.py` from one: its `post` command spends DataForSEO credit.
- `fixtures/README.md` records where the data came from and its caveats. `pnpm fixtures:verify` checks every file against `fixtures/MANIFEST.sha256` (`pnpm test` includes this check). Captured files are never edited: new data goes into a new dated folder, followed by `pnpm fixtures:manifest`.
