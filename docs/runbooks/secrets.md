# Secrets and environment variables

Rule (SP-32): secrets live only in Vercel, Railway and GitHub Actions settings. Never in the repo, a log, a screenshot or a chat. Only the founders hold production keys.

`.env.example` lists every variable with what it is for, who reads it today and which step adds the rest. `packages/config` validates them when a service starts: a service refuses to boot when a variable it uses is missing or malformed, or, in staging and production, when it holds a secret it must never have.

## Who needs what

Least privilege: a service is given a variable only from the step that builds what uses it. Until then the variable is not entered on that service's platform at all, even if it will be needed later. The step that starts using a variable adds it to `needs` in `packages/config/src/env.ts`, to `.env.example` and to the table below, in the same pull request.

`always` = every environment, local included; `deployed` = staging and production, optional locally; `optional` = never required; **never** = in staging and production the service refuses to boot if it is set; — = not read.

### Today (step 03)

| Variable                                  | web (Vercel)           | worker (Railway)          | pingback (Railway)          |
| ----------------------------------------- | ---------------------- | ------------------------- | --------------------------- |
| `APP_ENV`                                 | always in deployments  | always in deployments     | always in deployments       |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`       | deployed               | —                         | —                           |
| `REDIS_URL`                               | —                      | always                    | deployed                    |
| `PINGBACK_SECRET`                         | **never**              | —                         | deployed                    |
| `SENTRY_DSN`                              | deployed (web project) | deployed (worker project) | deployed (pingback project) |
| `RESEND_API_KEY`, `EMAIL_FROM`, `APP_URL` | optional (invites)     | —                         | —                           |
| `TEST_ROUTES_TOKEN`                       | optional               | —                         | optional                    |
| `PORT`                                    | —                      | —                         | optional (Railway sets it)  |
| `DATABASE_URL`                            | **never**              | —                         | —                           |
| `SUPABASE_SERVICE_ROLE_KEY`               | **never**              | —                         | —                           |
| `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD` | **never**              | —                         | **never**                   |

So a step 03 deployment holds only: web `APP_ENV`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SENTRY_DSN`, and `RESEND_API_KEY` with `EMAIL_FROM` and `APP_URL` once the sending domain is verified (decision S03-19; until then the Team page says invite emails are not set up); worker `APP_ENV`, `REDIS_URL`, `SENTRY_DSN`; pingback `APP_ENV`, `REDIS_URL`, `PINGBACK_SECRET`, `SENTRY_DSN`; plus `TEST_ROUTES_TOKEN` on web and pingback while proving Sentry works or running the step 02 timing test (remove it afterwards to turn the test routes off).

The step 02 DataForSEO runs (`pnpm week1`, `tools/week1/README.md`) are not a service: a founder runs them on their own machine, with `DATAFORSEO_LOGIN` and `DATAFORSEO_PASSWORD` typed into that shell with `read -rs` for the session only, never saved in a file. The audit timing test also needs the pingback service's `PINGBACK_SECRET` and `TEST_ROUTES_TOKEN` in that shell, the same way. The tools never print these values and save them only as `REDACTED`.

`PINGBACK_SECRET` travels inside the pingback URL that each priority task sends to DataForSEO, so DataForSEO's task records hold it too. The step 02 tools redact it from every task file they save. Rotate it after a test if it was ever printed or shared.

### Planned

| Variable                                                                 | Planned use                                            |
| ------------------------------------------------------------------------ | ------------------------------------------------------ |
| `DATABASE_URL`, `SUPABASE_URL`                                           | worker from step 04; `DATABASE_URL` never web (S03-01) |
| `SUPABASE_SERVICE_ROLE_KEY`                                              | worker from step 04; never web                         |
| `REDIS_URL`                                                              | web once it enqueues jobs                              |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | worker from step 04; web for PDFs and logos            |
| `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD`                                | worker from step 04; never web or pingback             |
| `PINGBACK_SECRET`                                                        | worker from step 04; never web                         |
| `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`                                    | worker from step 05                                    |
| `RESEND_API_KEY`, `EMAIL_FROM`                                           | worker once it sends reports and alerts                |
| `TOKEN_ENCRYPTION_KEY`                                                   | web and worker from step 14                            |

`APP_ENV` is `staging` for Vercel previews, the staging branch and Railway's staging environment, and `production` for production. A build running with `NODE_ENV=production` and no `APP_ENV` refuses to start rather than fall back to development's lenient rules.

The web app uses `SUPABASE_URL` and `SUPABASE_ANON_KEY` only on its server: sign-in, sessions and every query run there, as the signed-in person, and the browser never receives a Supabase key (decision S03-13). They are the staging or production project's Project URL and anon (publishable) key from Supabase → Project Settings → API, entered in Vercel for Preview (staging) and Production. The anon key is not a secret, but it still goes in Vercel's settings, not in the repo.

Locally every service reads the one `.env.local` at the repository root, so it may hold variables for all of them; there a secret a service must never hold is ignored rather than refused.

## Generating values

- `PINGBACK_SECRET`, `TEST_ROUTES_TOKEN`: `openssl rand -hex 32` (64 characters; at least 32 are required).
- `TOKEN_ENCRYPTION_KEY`: `openssl rand -base64 32` (exactly 32 bytes). Changing it makes stored encrypted tokens unreadable, so rotate it only with a re-encryption step.
- Each environment gets its own values. Staging and production never share a secret.

## Where each secret is entered

| Platform       | Where                                                                                 | Who                                                                                                                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vercel         | Project → Settings → Environment Variables, scoped to Preview (staging) or Production | Founders; Claude may set staging values only if the founders hand it a scoped token                                                                                                                  |
| Railway        | Each service → Variables, per environment (staging, production)                       | Same                                                                                                                                                                                                 |
| GitHub Actions | Repository → Settings → Secrets and variables → Actions                               | Founders. CI needs none, because it never calls paid APIs. The "Database migrations" workflow needs `STAGING_DATABASE_URL`: the staging project's session pooler connection string (decision S01-21) |

## Rotation

- **DataForSEO password (brief B1):** rotate in the DataForSEO dashboard before entering it anywhere, then update the worker's variable in Railway and redeploy.
- **Any secret that may have leaked** (pasted in a chat, shown in a screenshot, committed): rotate it at the provider first, then update every platform that holds it, then check the provider's logs for use you do not recognise. If it was committed, removing the commit is not enough: rotation is.
- gitleaks runs on every commit (pre-commit hook) and on every pull request (CI). A finding stops the commit or fails CI.
