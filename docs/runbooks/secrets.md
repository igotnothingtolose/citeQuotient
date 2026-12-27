# Secrets and environment variables

Rule (SP-32): secrets live only in Vercel, Railway and GitHub Actions settings. Never in the repo, a log, a screenshot or a chat. Only the founders hold production keys.

`.env.example` lists every variable with what it is for, who reads it today and which step adds the rest. `packages/config` validates them when a service starts: a service refuses to boot when a variable it uses is missing or malformed, or, in staging and production, when it holds a secret it must never have.

## Who needs what

Least privilege: a service is given a variable only from the step that builds what uses it. Until then the variable is not entered on that service's platform at all, even if it will be needed later. The step that starts using a variable adds it to `needs` in `packages/config/src/env.ts`, to `.env.example` and to the table below, in the same pull request.

`always` = every environment, local included; `deployed` = staging and production, optional locally; `optional` = never required; **never** = in staging and production the service refuses to boot if it is set; — = not read.

### Today (step 15)

| Variable                                                                 | web (Vercel)           | worker (Railway)                  | pingback (Railway)          | renderer (Railway)          |
| ------------------------------------------------------------------------ | ---------------------- | --------------------------------- | --------------------------- | --------------------------- |
| `APP_ENV`                                                                | always in deployments  | always in deployments             | always in deployments       | always in deployments       |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`                                      | deployed               | —                                 | —                           | —                           |
| `DATABASE_URL`                                                           | **never**              | always                            | —                           | **never**                   |
| `REDIS_URL`                                                              | —                      | always                            | deployed                    | —                           |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | optional (read-only)   | deployed                          | —                           | —                           |
| `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD`                                | **never**              | deployed                          | **never**                   | **never**                   |
| `PINGBACK_SECRET`                                                        | **never**              | deployed                          | deployed                    | —                           |
| `PINGBACK_URL`                                                           | —                      | deployed                          | —                           | —                           |
| `RENDERER_URL`                                                           | —                      | optional (step 10)                | —                           | —                           |
| `RENDERER_TOKEN`                                                         | **never**              | optional (step 10)                | **never**                   | deployed                    |
| `VERCEL_AUTOMATION_BYPASS_SECRET`                                        | set by Vercel itself   | —                                 | —                           | optional (staging)          |
| `DAILY_SPEND_BUDGET_USD`, `BALANCE_ALERT_USD`                            | —                      | optional (5 and 10)               | —                           | —                           |
| `EXTRACTION_MODEL`                                                       | —                      | optional (`haiku-5.5`)            | —                           | —                           |
| `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`                                    | **never**              | optional (step 05)                | **never**                   | **never**                   |
| `SENTRY_DSN`                                                             | deployed (web project) | deployed (worker project)         | deployed (pingback project) | deployed (renderer project) |
| `APP_URL`                                                                | optional (invites)     | deployed (bot page, report links) | —                           | deployed                    |
| `RESEND_API_KEY`, `EMAIL_FROM`                                           | optional (invites)     | optional (steps 13 to 15)         | —                           | —                           |
| `RESEND_WEBHOOK_SECRET`                                                  | **never**              | —                                 | optional (step 13)          | **never**                   |
| `SLACK_CLIENT_ID`                                                        | optional (step 14)     | —                                 | —                           | —                           |
| `SLACK_CLIENT_SECRET`                                                    | optional (step 14)     | **never**                         | **never**                   | **never**                   |
| `SLACK_SIGNING_SECRET`                                                   | **never**              | **never**                         | optional (step 14)          | **never**                   |
| `TOKEN_ENCRYPTION_KEY`                                                   | optional (step 14)     | optional (step 14)                | **never**                   | **never**                   |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`                                 | **never**              | optional (step 15)                | **never**                   | **never**                   |
| `RAZORPAY_WEBHOOK_SECRET`                                                | **never**              | **never**                         | optional (step 15)          | **never**                   |
| `TEST_ROUTES_TOKEN`                                                      | optional               | —                                 | optional                    | optional                    |
| `PORT`                                                                   | —                      | —                                 | optional (Railway sets it)  | 8090                        |
| `SUPABASE_SERVICE_ROLE_KEY`                                              | **never**              | —                                 | —                           | **never**                   |

So a step 04 deployment holds: web `APP_ENV`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SENTRY_DSN`, and `RESEND_API_KEY` with `EMAIL_FROM` and `APP_URL` once the sending domain is verified (decision S03-19; until then the Team page says invite emails are not set up); worker `APP_ENV`, `DATABASE_URL`, `REDIS_URL`, the four `R2_*` variables, `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD`, `PINGBACK_SECRET` (the same value as pingback's), `PINGBACK_URL`, `APP_URL` and `SENTRY_DSN`, with `DAILY_SPEND_BUDGET_USD` and `BALANCE_ALERT_USD` when the defaults do not suit; pingback `APP_ENV`, `REDIS_URL`, `PINGBACK_SECRET`, `SENTRY_DSN`; plus `TEST_ROUTES_TOKEN` on web and pingback while proving Sentry works or running the step 02 timing test (remove it afterwards to turn the test routes off).

The worker's `DATABASE_URL` is the Supabase project's connection string from Supabase → Connect (the session pooler, port 5432, user `postgres.<project-ref>`): it bypasses row-level security, so it is entered for the worker only. `PINGBACK_URL` is the pingback service's public Railway address, such as `https://pingback-production.up.railway.app`; the worker adds `/dataforseo/pingback?token=…` itself. `APP_URL` on the worker is the app's public address, named in the page fetcher's user agent (`CiteQuotientBot/1.0 (+<APP_URL>/bot)`). Locally the worker needs only `DATABASE_URL` and `REDIS_URL`: without DataForSEO credentials it posts nothing, and without R2 it writes raw answers under `.data/raw/`.

The step 02 DataForSEO runs (`pnpm week1`, `tools/week1/README.md`) are not a service: a founder runs them on their own machine, with `DATAFORSEO_LOGIN` and `DATAFORSEO_PASSWORD` typed into that shell with `read -rs` for the session only, never saved in a file. The audit timing test also needs the pingback service's `PINGBACK_SECRET` and `TEST_ROUTES_TOKEN` in that shell, the same way. The tools never print these values and save them only as `REDACTED`. `pnpm pipeline:smoke` (step 04) needs only the staging `DATABASE_URL` in that shell: it asks for runs, and the staging worker posts them. `pnpm fetcher:try` needs no secret; with the DataForSEO login read into the shell the same way, it also tries Content Parsing, which is paid.

`PINGBACK_SECRET` travels inside the pingback URL that each task sends to DataForSEO, so DataForSEO's task records hold it too. The step 02 tools and the step 04 worker replace it with `REDACTED` in every raw file they save. Rotate it (on the worker and pingback together) after a test if it was ever printed or shared.

From step 09 the web app shows the screenshots members ask for on the evidence card, which the worker keeps in the R2 bucket. It reads them with the four `R2_*` variables of its own: the same account and bucket, but an R2 API token of its own with **Object Read only** permission on that bucket, created in Cloudflare → R2 → Manage API tokens and entered in Vercel for Preview (staging) and Production. The worker keeps its read-and-write token. Without them the web app still runs, and a taken screenshot's place on the card says it cannot be shown (the image route answers 503); locally the web app reads the worker's `.data/` folder instead.

From step 05 the worker reads `EXTRACTION_MODEL` and the key of that model's provider: `ANTHROPIC_API_KEY` for `haiku-5.5` (the default), `GEMINI_API_KEY` for `gemini-2.5-flash-lite`. Both stay optional: without the key, extraction keeps the alias stage, the citation classes and the source flags, labels each answer "LLM unavailable" and makes no call, so a deployment without them works and costs nothing. The founders choose the model from the step 05 eval (decision D7), create the key in the account they choose, and enter it in Railway's worker settings only. The worker builds each client with that key alone, so it never falls back to a sign-in saved on the machine. Leave the other provider's key in place for a day after switching models, so a batch already sent is still read.

From step 10 an instant audit also drafts its questions and words its fixes with Claude Sonnet, so for audits the worker needs `ANTHROPIC_API_KEY` even where `EXTRACTION_MODEL` is `gemini-2.5-flash-lite`. Without it an audit still finishes: its questions come from the templates and its fixes keep the code's words. From step 13 Claude Sonnet also writes the summary of each client report, about $0.01 a report; without the key the report keeps the summary the code writes from its numbers.

From step 10 the PDF service (`apps/renderer`) prints audit reports, and from step 13 monthly client reports. It opens pages in a browser, so it holds no secret but its own: `RENDERER_TOKEN`, which the worker sends with every request and both hold, and, on staging, `VERCEL_AUTOMATION_BYPASS_SECRET`, the secret Vercel makes for "Protection Bypass for Automation", with which it passes the protection of preview deployments. It sends that secret to `APP_URL` only, and opens nothing else. It has no public address: the worker reaches it at `RENDERER_URL` on Railway's private network. Without `RENDERER_URL` and `RENDERER_TOKEN` the worker still runs, and publishes audit reports and sends client reports without a PDF. The web app serves the PDFs with the read-only R2 key it already has for screenshots.

From step 13 the worker emails client reports through Resend. It reads `RESEND_API_KEY`, an API key of its own with sending access to the sending domain only, so that it can be rotated apart from the web app's and Supabase's (`docs/runbooks/auth.md`), and `EMAIL_FROM`, the same sender as the web app's: reports go out from `reports@` at that domain, under the agency's name and with its reply-to. The links in them start with `APP_URL`. Without the two, a deployment still makes reports and opens their links, but sends none, and the Reports page says so. The pingback service reads `RESEND_WEBHOOK_SECRET`, the signing secret of the Resend webhook that calls `https://<pingback address>/resend/events` when an email is delivered, opened, sent back or marked as spam; without it that route answers 404, and nothing is known of an email once it was sent. `docs/runbooks/deployment.md` sets both up ("Client report emails"). The PDF service prints the monthly report as it prints audits, with the variables it has.

From step 14 an agency can have its alerts posted in its Slack, through a Slack app of ours. The web app reads `SLACK_CLIENT_ID` and `SLACK_CLIENT_SECRET` to connect a workspace, and encrypts the token Slack gives it with `TOKEN_ENCRYPTION_KEY` before it stores it; the worker holds the same key, opens the token when an alert is due, and posts, or gives it up in Slack when the workspace is deleted (step 15). No other service may hold the two secrets, and no signed-in person can read a token, encrypted as it is. The pingback service reads `SLACK_SIGNING_SECRET`, with which Slack signs what it tells `https://<pingback address>/slack/events`: that a workspace removed the app or took its token back. Without the web app's three, the Alerts page says that Slack is not set up and alerts go by email; without the key on the worker they go by email too; without the signing secret the route answers 404, and the worker finds out when it next posts. `docs/runbooks/deployment.md` sets the app up ("Slack for alerts"). Alerts by email go out through Resend with the two variables above, from `alerts@` at the same domain.

From step 15 customers pay through Razorpay (FD-09). The worker alone holds `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`, because they can take and refund money: the web app files what somebody wants to pay for, and the worker opens Razorpay's page for it. The pingback service reads `RAZORPAY_WEBHOOK_SECRET`, with which Razorpay signs what it tells `https://<pingback address>/razorpay/events`; only ids go on from there, and the worker reads the rest from Razorpay itself. The key's id says which mode it is for: the worker does not start with a live key outside production, or with a test key in it. Without the two keys the billing page says that payment is not open; without the webhook's secret the route answers 404, and the worker finds out about a payment by asking. `docs/runbooks/deployment.md` sets them up ("Payments"). The emails about a plan go out through Resend with the two variables of step 13, from `billing@` at the same domain.

### Planned

| Variable                                    | Planned use                                                                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | worker when a later step needs the Supabase API; the service-role key never web (step 04 uses `DATABASE_URL`) |
| `REDIS_URL`                                 | web once it enqueues jobs                                                                                     |

`APP_ENV` is `staging` for Vercel previews, the staging branch and Railway's staging environment, and `production` for production. A build running with `NODE_ENV=production` and no `APP_ENV` refuses to start rather than fall back to development's lenient rules.

The web app uses `SUPABASE_URL` and `SUPABASE_ANON_KEY` only on its server: sign-in, sessions and every query run there, as the signed-in person, and the browser never receives a Supabase key (decision S03-13). They are the staging or production project's Project URL and anon (publishable) key from Supabase → Project Settings → API, entered in Vercel for Preview (staging) and Production. The anon key is not a secret, but it still goes in Vercel's settings, not in the repo.

Locally every service reads the one `.env.local` at the repository root, so it may hold variables for all of them; there a secret a service must never hold is ignored rather than refused.

## Generating values

- `PINGBACK_SECRET`, `RENDERER_TOKEN`, `TEST_ROUTES_TOKEN`: `openssl rand -hex 32` (64 characters; at least 32 are required).
- `VERCEL_AUTOMATION_BYPASS_SECRET`: Vercel makes it (Project → Settings → Deployment Protection → Protection Bypass for Automation).
- `RESEND_WEBHOOK_SECRET`: Resend makes it (Webhooks → the webhook → Signing Secret).
- `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, `SLACK_SIGNING_SECRET`: Slack makes them (api.slack.com/apps → the app → Basic Information → App Credentials).
- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`: Razorpay makes them (Dashboard → Account & Settings → API Keys), one pair in Test Mode and one in Live Mode. The secret is shown once.
- `RAZORPAY_WEBHOOK_SECRET`: `openssl rand -hex 32`, entered in Razorpay's webhook and on the pingback service.
- `TOKEN_ENCRYPTION_KEY`: `openssl rand -base64 32` (exactly 32 bytes), the same value on the web app and the worker. Changing it makes the stored Slack tokens unreadable: every workspace falls back to email, is told so, and connects its Slack again.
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
