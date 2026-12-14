# Seed data and the RLS suite

Step 03's demo data (`pnpm seed`, section 4.8) and the suite that proves workspaces are isolated (`pnpm test:rls`, section 8). Both run against the **local** Supabase only.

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

Sign in at http://127.0.0.1:3000 as `priya@northlight.example` (agency Owner), `arjun@northlight.example` (Admin), `sana@northlight.example` (Member) or `tom@brindle.example` (brand Owner). Every seeded account's password is `northlight-demo`, or `SEED_PASSWORD` if you set one. The addresses are on `.example`, so no email can reach anyone.

Run it again at any time: it replaces the workspaces the seeded Owners own, with everything in them, and leaves the audit log's old entries. It refuses to run when `DATABASE_URL` or `SUPABASE_URL` points anywhere but this machine, or when `APP_ENV` is staging or production (decision S03-09). The content, and why these clients, is decision S03-10.

## `pnpm test:rls`

Needs `pnpm seed` first. Signs in Priya and Tom and, in both directions, tries every read and write on every table across the workspace boundary: through the Data API with each one's real access token, and directly in SQL with that token's claims. It also tries the workspace functions and every table with no session, and finally checks that the other workspace's rows are exactly as they were (decision S03-11). The SQL attempts are rolled back; the Data API attempts must all fail, so they change nothing.

CI runs both on every pull request, after the integration tests.

## Files

| File                   | What it holds                                                                    |
| ---------------------- | -------------------------------------------------------------------------------- |
| `src/data.ts`          | The fictional data, the real-data client choices and the stored prompts' intents |
| `src/real-data.ts`     | Builds the three real-data projects from `brands.csv` and `prompts.csv`          |
| `src/auth.ts`          | Creates or updates the seeded accounts through Auth's admin API                  |
| `src/seed.ts`          | Writes the workspaces in one transaction                                         |
| `src/env.ts`           | The local-only guard                                                             |
| `test/seed.test.ts`    | Unit tests: the data, the real-data builder and the guard                        |
| `test/boundaries.ts`   | The RLS suite's map of every table and how each could be attacked                |
| `test/rls.int.test.ts` | The RLS suite                                                                    |
