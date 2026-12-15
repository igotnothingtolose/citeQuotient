# Seed data, the fixture import and the RLS suite

Step 03's demo data (`pnpm seed`, section 4.8), step 04's import of the stored DataForSEO answers into it (`pnpm import:fixtures`, section 4.11) and the suite that proves workspaces are isolated (`pnpm test:rls`, section 8). All three run against the **local** Supabase only.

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

Sign in at http://localhost:3000 as `priya@northlight.example` (agency Owner), `arjun@northlight.example` (Admin), `sana@northlight.example` (Member) or `tom@brindle.example` (brand Owner). Every seeded account's password is `northlight-demo`. The addresses are on `.example`, so no email can reach anyone.

Run it again at any time: it replaces the workspaces the seeded Owners own, with everything in them, and leaves the audit log's old entries. It refuses to run when `DATABASE_URL` or `SUPABASE_URL` points anywhere but this machine, or when `APP_ENV` is staging or production (decision S03-09). The content, and why these clients, is decision S03-10.

## `pnpm import:fixtures`

Needs `pnpm seed` first. Loads the 360 stored answers in `fixtures/dataforseo-2026-12-04/` into the three real-data projects: every raw file goes through the same adapter and the same pipeline steps as an answer the worker collects, so each one becomes a collected task, an answer with its model label, a link to the project's check, and one answer of usage. One check per prompt, scheduled and posted when the stored run was (4 December 2026, 17:53 UTC), with 4 engines × 3 runs; the raw files are written where the local worker keeps them, `.data/raw/dataforseo/...`, under the same keys as in R2. It ends by counting the answers in the database per engine: 90 each.

```
fixtures/dataforseo-2026-12-04: 360 raw files; 360 answers stored, 0 already there; 30 checks. In the database: chatgpt 90, gemini 90, ai_overview 90, ai_mode 90.
```

**Extraction (step 05).** The import ends by extracting every imported answer for its demo project, as the local worker would but without a model: the alias stage, the citation classes and the source flags, each answer labelled "LLM unavailable" (ChatGPT answers that name no tracked brand are skipped by the skip rule, as the worker skips them). No LLM is called, whatever keys `.env.local` holds, and no LLM cost is recorded. Answers already extracted are left as they are. With the local worker running (`pnpm dev`), edit a demo project's rivals or aliases and the worker's recompute job updates these extractions within a minute or two, with no LLM call (step 05 testing instruction 3).

**Nothing is sent to DataForSEO**: the command builds no DataForSEO client and every task it writes is already collected, so a local worker never posts one. Every raw file must be listed in the run folder's `tasks.json` with the same task id, or nothing is imported. Run it again at any time: answers already stored are linked, never stored twice, and their raw files are written again if `.data/` was cleared. After `pnpm seed` replaces the demo workspace, run it again to link the new projects. Its local-only guard is the seed's (decision S03-09).

**A week of the 4-week repeat** (`tools/week1`, section 4.2 of step 02) is imported the same way from its run folder. If the folder is only in R2, copy it down first with the read command of `tools/week1/README.md` ("Uploading a week to R2"), the other way round:

```bash
aws s3 sync s3://citequotient-staging/repeat/week-1/ tools/week1/runs/repeat-week-1/ --endpoint-url https://<account-id>.r2.cloudflarestorage.com --region auto
```

```bash
pnpm import:fixtures --run tools/week1/runs/repeat-week-1
```

`--run` can be given more than once. Prompts that no demo project asks (the repeat's US and UK prompts, D01 to G10) are named and skipped. Runs listed in `tasks.json` without a raw file (refused when posted, or never returned) are named and not imported: their check stays open, and the local worker closes it as partial with its run count, as it would a live one (F2-20). Decision S04-23.

## `pnpm test:rls`

Needs `pnpm seed` first. Signs in Priya and Tom and, in both directions, tries every read and write on every table across the workspace boundary: through the Data API with each one's real access token, and directly in SQL with that token's claims. It also tries the workspace functions and every table with no session, and finally checks that the other workspace's rows are exactly as they were (decision S03-11). The SQL attempts are rolled back; the Data API attempts must all fail, so they change nothing.

CI runs all three on every pull request, after the integration tests: the seed and the import twice each, then the suite, with the imported answers in Priya's real-data workspace. The import's own test (`test/import.int.test.ts`) runs with the integration tests, in a transaction it rolls back.

## Files

| File                      | What it holds                                                                    |
| ------------------------- | -------------------------------------------------------------------------------- |
| `src/data.ts`             | The fictional data, the real-data client choices and the stored prompts' intents |
| `src/real-data.ts`        | Builds the three real-data projects from `brands.csv` and `prompts.csv`          |
| `src/auth.ts`             | Creates or updates the seeded accounts through Auth's admin API                  |
| `src/seed.ts`             | Writes the workspaces in one transaction                                         |
| `src/env.ts`              | The local-only guard                                                             |
| `src/import.ts`           | Reads a run folder and imports its answers through the adapters and the pipeline |
| `src/import-cli.ts`       | `pnpm import:fixtures`                                                           |
| `test/seed.test.ts`       | Unit tests: the data, the real-data builder and the guard                        |
| `test/import.test.ts`     | Unit tests: reading run folders                                                  |
| `test/import.int.test.ts` | The import against the local database: 360 answers, 90 per engine, run twice     |
| `test/boundaries.ts`      | The RLS suite's map of every table and how each could be attacked                |
| `test/rls.int.test.ts`    | The RLS suite                                                                    |
