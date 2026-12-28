# Deployment

**Merging does not deploy.** After a step's pull requests are merged, Claude asks the founders, and deploys that step only after their go-ahead. Production deploys always need a founder's approval, and only the founders hold production keys (DW-03).

Free plans for now, on the founders' instruction (decision S01-01).

## Environments (step 01 section 4.5)

| Environment | Web                                                                  | Database                            | Workers and Redis                | Storage                  | DataForSEO          |
| ----------- | -------------------------------------------------------------------- | ----------------------------------- | -------------------------------- | ------------------------ | ------------------- |
| Development | `pnpm dev`                                                           | Supabase CLI in Docker              | Local Redis in Docker            | Local filesystem adapter | Fixtures or Sandbox |
| Staging     | Vercel: a preview per pull request, and the `staging` branch's build | Supabase project, free plan         | Railway "staging" environment    | R2 bucket `*-staging`    | Live API, low cap   |
| Production  | Vercel production                                                    | Supabase Pro, created before pilots | Railway "production" environment | R2 bucket `*-prod`       | Live API            |

`APP_ENV` is `staging` for every Vercel preview (pull requests and the `staging` branch) and for Railway's staging environment, and `production` for production. What each service may hold is in `docs/runbooks/secrets.md`.

## Database on Supabase

The schema and its migrations live in `packages/db` (decision S01-20). Development runs the Supabase CLI in Docker (`pnpm db:start`), staging is a Supabase project on the free plan, and production (Supabase Pro) is created before pilots, by the founders, who alone hold its keys.

### One-time setup (staging)

A founder does this:

1. In the Supabase dashboard, create an organisation on the free plan and a project named `citequotient-staging`. Choose a region close to the users and the other services, for example South Asia (Mumbai); it cannot be changed later. Keep the database password in the founders' password manager.
2. Project → **Connect** → **Session pooler**: copy the connection string. It looks like `postgresql://postgres.<project-ref>:<password>@<pooler-host>:5432/postgres`, with the password percent-encoded. The session pooler answers over IPv4, which GitHub's runners need.
3. GitHub → repository → Settings → Secrets and variables → Actions → **New repository secret**: name `STAGING_DATABASE_URL`, value that connection string.

### Applying migrations (after the founders approve the step)

The "Database migrations" workflow (`.github/workflows/db-migrate.yml`) runs only from `main`, so only reviewed, merged migrations reach staging. First list what staging has not applied yet:

```bash
gh workflow run db-migrate.yml --ref main
```

Then apply them:

```bash
gh workflow run db-migrate.yml --ref main -f apply=true
```

The run's log names each migration it applied, and the project's Database → Migrations page lists every applied version. A free project pauses after a week without activity (decision S01-01): restore it from the dashboard before running the workflow.

### Founders' access to `/admin` (from step 04)

`/admin` and the operations tables open only to people listed in `public.platform_admins` (decision S04-07). Nothing in the app adds anyone to it. After signing up in the environment, a founder adds their own account in the Supabase dashboard's SQL editor:

```sql
insert into public.platform_admins (user_id, note)
select id, 'founder' from auth.users where email = '<the founder''s sign-in email>';
```

`delete from public.platform_admins where user_id = '<id>';` takes the access away again. Each environment (local, staging, production) has its own list; `pnpm seed` adds none.

## Web app on Vercel

### One-time setup

A founder does this, or Claude with a token the founders create for it and scope to this project.

1. Import the GitHub repository as a Vercel project. **Root Directory:** `apps/web`. The framework (Next.js) is detected; keep the default build and install commands. Vercel installs the pnpm workspace from the repository root.
2. Project → Settings → Environment Variables:

   | Variable                       | Preview (staging)               | Production           |
   | ------------------------------ | ------------------------------- | -------------------- |
   | `ENABLE_EXPERIMENTAL_COREPACK` | `1`                             | `1`                  |
   | `APP_ENV`                      | `staging`                       | `production`         |
   | `SENTRY_DSN`                   | DSN of the Sentry `web` project | Same project         |
   | `SUPABASE_URL`                 | Staging project's Project URL   | Production project's |
   | `SUPABASE_ANON_KEY`            | Staging project's anon key      | Production project's |
   | `RESEND_API_KEY`               | Once the sending domain exists  | Same                 |
   | `EMAIL_FROM`                   | Once the sending domain exists  | Same                 |
   | `APP_URL`                      | Staging's address               | Production's address |
   | `TEST_ROUTES_TOKEN`            | Only while proving Sentry works | Not set              |

   `ENABLE_EXPERIMENTAL_COREPACK=1` makes Vercel use the pnpm version pinned in `package.json`. The two Supabase values come from Supabase → Project Settings → API (step 03; `docs/runbooks/secrets.md`). `RESEND_API_KEY`, `EMAIL_FROM` and `APP_URL` send the Team page's invites (decision S03-19; `docs/runbooks/auth.md` section 7); until all three are set, the deployment sends no invites and the Team page says so. Nothing else is entered until a later step starts using it.

3. `apps/web/vercel.json` turns off automatic deployments of `main`, so a merge never reaches production. Pull requests and other branches still get preview deployments (DW-02).
4. Keep Vercel Authentication on for preview deployments, so only team members can open them.
5. Project → Settings → Functions → **Function Region:** Mumbai (`bom1`), where the database is (S15-74). It holds for deployments made after the change, so redeploy. A response's `x-vercel-id` names the region second: `bom1::bom1::…`.

### Deploying staging (after the founders approve the step)

Before the first deploy of step 03, set up the staging project's sign-in as `docs/runbooks/auth.md` describes: its Site URL is this branch's address.

The `staging` branch is staging. Move it to the approved commit on `main`:

```bash
git fetch origin && git push origin origin/main:refs/heads/staging
```

Vercel builds it as a preview with `APP_ENV=staging`. Its stable address is the branch URL Vercel shows for `staging`.

### Deploying production (founders' approval each time)

Production is not created in step 01. When it is: in the Vercel dashboard, redeploy the approved commit of `main` to Production, or run `vercel deploy --prod` from a clean checkout of that commit.

### Checks after a deploy

```bash
curl -s https://<staging-url>/api/health
```

The answer is `{"status":"ok","service":"web"}`. A configuration problem shows instead as HTTP 500, with the variable names in the deployment's function logs.

To prove error reporting, set `TEST_ROUTES_TOKEN` on Preview (`openssl rand -hex 32`), redeploy, then:

```bash
curl -s -X POST -H "x-test-token: <token>" https://<staging-url>/api/debug/sentry-test
```

The answer carries the Sentry event id, and the error appears in the `web` project with environment `staging`. Remove `TEST_ROUTES_TOKEN` afterwards and redeploy: the route then answers 404.

### Plan caveat (brief B13)

Vercel's free Hobby plan is for non-commercial personal use, and Vercel may use content on Hobby for AI training. The founders chose free plans for the build; move to Vercel Pro before any commercial use or pilot, as the brief budgets.

## Worker, pingback and the PDF service on Railway

The services are Docker images built from `apps/worker/Dockerfile`, `apps/pingback/Dockerfile` and `apps/renderer/Dockerfile` (decision S01-16), with the settings in each service's `railway.json`, entered by hand in Railway (decision S01-25). The worker runs the BullMQ queues on Railway's Redis; the pingback service is the public HTTPS endpoint DataForSEO calls from step 02 and Resend from step 13; the PDF service prints audit reports from step 10 and clients' monthly reports from step 13 (its own section below).

### One-time setup

A founder does this, or Claude with a Railway project token the founders create for it. Staging was set up on 14 Dec 2026 by Claude, in the Railway dashboard a founder had signed in to: project `citequotient`, Railway's default region (US West), pingback domain https://pingback-staging.up.railway.app, nothing deployed yet. The founders decided on 16 Dec 2026 to move it to Southeast Asia (Singapore), nearest to Supabase in Mumbai, before the first deploy (FD-20): set each service's region in its settings.

1. Create a Railway project and an environment named `staging`. The `production` environment stays empty until production is created, before pilots.
2. In `staging`, add a **Redis** database from Railway's templates.
3. Add two empty services, `worker` and `pingback`. Do **not** connect them to the GitHub repository: deployments then happen only when we run `railway up`, so merging never deploys (decision S01-17).
4. Enter each service's settings by hand, copying its `railway.json` (decision S01-25): Railway's Config as Code no longer accepts new services, so a config file path cannot be set.

   - **Build:** builder Dockerfile; Dockerfile path `/apps/worker/Dockerfile` or `/apps/pingback/Dockerfile`.
   - **Deploy:** restart policy On Failure with 10 retries; Teardown on, with 15 s draining (overlap left at 0).
   - **pingback only:** health check path `/health`, with a 60 s timeout.

   When a `railway.json` changes, make the same change in Railway before the next deploy.

5. Variables (staging):

   | Service  | Variable            | Value                                                                  |
   | -------- | ------------------- | ---------------------------------------------------------------------- |
   | worker   | `APP_ENV`           | `staging`                                                              |
   | worker   | `REDIS_URL`         | `${{Redis.REDIS_URL}}`: a reference to the Redis service's private URL |
   | worker   | `SENTRY_DSN`        | DSN of the Sentry `worker` project                                     |
   | pingback | `APP_ENV`           | `staging`                                                              |
   | pingback | `REDIS_URL`         | `${{Redis.REDIS_URL}}`, as on worker (from step 02)                    |
   | pingback | `PINGBACK_SECRET`   | `openssl rand -hex 32`; staging's own value (from step 02)             |
   | pingback | `SENTRY_DSN`        | DSN of the Sentry `pingback` project                                   |
   | pingback | `TEST_ROUTES_TOKEN` | Only while proving Sentry works or running the step 02 timing test     |

   Railway sets `PORT` itself. Nothing else is entered until a later step starts using it (`docs/runbooks/secrets.md`). From step 02, pingback refuses to start in staging without `REDIS_URL` and `PINGBACK_SECRET`.

   From step 04 the worker also needs these, entered before its step 04 deploy (it refuses to start in staging without them):

   | Service | Variable                                      | Value                                                                                                      |
   | ------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
   | worker  | `DATABASE_URL`                                | The staging Supabase connection string (Supabase → Connect → session pooler); it bypasses RLS: worker only |
   | worker  | `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`           | From the R2 token on `citequotient-staging` (below)                                                        |
   | worker  | `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`           | The token's secret; `citequotient-staging`                                                                 |
   | worker  | `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD`     | The founders' DataForSEO API login; rotate the password first (brief B1)                                   |
   | worker  | `PINGBACK_SECRET`                             | The same value as pingback's: the worker puts it in each task's pingback URL                               |
   | worker  | `PINGBACK_URL`                                | pingback's public address, `https://pingback-staging.up.railway.app`                                       |
   | worker  | `APP_URL`                                     | The web app's public address; the page fetcher's user agent names `<APP_URL>/bot`                          |
   | worker  | `DAILY_SPEND_BUDGET_USD`, `BALANCE_ALERT_USD` | Optional: the daily spend and the balance that alert the founders (5 and 10 when unset)                    |

   Leave DataForSEO's IP allow-list off: Railway's Hobby plan has no fixed outbound addresses (step 04, risks). The rotated key and the spend and balance alerts are the guard until then.

6. On `pingback`, Settings → Networking → **Generate Domain**, for a public `*.up.railway.app` HTTPS address.

### The PDF service (from step 10)

`apps/renderer` opens a published audit's page with headless Chromium and prints it (decisions S01-18 and S10-26). It needs about 1 GB of memory, which is why it is a service of its own. Before step 10's deploy, a founder does this in the `staging` environment, or Claude with a scoped token:

1. Add an empty service named `renderer`, not connected to GitHub, like the others. Its name is its private address: `renderer.railway.internal`.
2. Enter its settings from `apps/renderer/railway.json`: builder Dockerfile, path `/apps/renderer/Dockerfile`; health check path `/health` with a 60 s timeout; restart On Failure with 10 retries; Teardown on, 45 s draining. Under Resource limits, 1 GB of memory.
3. Do **not** generate a domain: only the worker calls it, over the private network.
4. In the Vercel project: Settings → Deployment Protection → **Protection Bypass for Automation**, add a secret. Staging is a protected preview, and the PDF service opens reports there with it. It works on every Vercel plan; production is not protected and needs none.
5. Variables:

   | Service  | Variable                          | Value                                                                                    |
   | -------- | --------------------------------- | ---------------------------------------------------------------------------------------- |
   | renderer | `APP_ENV`                         | `staging`                                                                                |
   | renderer | `PORT`                            | `8090`: the private network needs a port we know, and the health check uses the same one |
   | renderer | `APP_URL`                         | The web app's address, the same as the worker's                                          |
   | renderer | `RENDERER_TOKEN`                  | `openssl rand -hex 32`; staging's own value                                              |
   | renderer | `VERCEL_AUTOMATION_BYPASS_SECRET` | The secret from step 4                                                                   |
   | renderer | `SENTRY_DSN`                      | DSN of a Sentry project named `renderer`                                                 |
   | worker   | `RENDERER_URL`                    | `http://renderer.railway.internal:8090`                                                  |
   | worker   | `RENDERER_TOKEN`                  | The same value as the PDF service's                                                      |

The worker runs without the last two, and then publishes audit reports, and sends client reports, without a PDF. The browser is closed after 5 minutes without a print, so between audits the service holds little memory, which Railway bills.

### Client report emails (from step 13)

The worker emails reports through Resend, and Resend tells the pingback service what became of each. Before step 13's deploy, a founder does this in the Resend account that already holds the sending domain (`docs/runbooks/auth.md` section 4, step 1: SPF, DKIM and DMARC are verified there):

1. **API Keys** → create a key for the worker, with sending access to that domain only.
2. **Webhooks** → add `https://<pingback-domain>/resend/events` for the events `email.delivered`, `email.opened`, `email.bounced`, `email.suppressed`, `email.complained` and `email.failed`. Any other event is ignored. Its page then shows the signing secret.
3. **Domains** → the domain → turn on open tracking, which counts opens in the archive (F6-11). It asks for one more DNS record, a subdomain of its own. Leave click tracking off: it would send readers through another address.
4. Variables:

   | Service  | Variable                | Value                                                              |
   | -------- | ----------------------- | ------------------------------------------------------------------ |
   | worker   | `RESEND_API_KEY`        | The key from step 1                                                |
   | worker   | `EMAIL_FROM`            | The web app's sender; reports go out from `reports@` at its domain |
   | pingback | `RESEND_WEBHOOK_SECRET` | The signing secret from step 2                                     |

The Reports page shows an agency whether the domain's SPF, DKIM and DMARC records are there. It looks for them under the names Resend uses unless told otherwise, for the domain of `EMAIL_FROM`: an SPF text record at `send.<domain>`, the DKIM key at `resend._domainkey.<domain>`, and DMARC at `_dmarc.<domain>` or at the domain above it. Keep those names in Resend, or the page says "not found" of a record that is there.

A webhook hears of every email the Resend account sends. Each service acts only on reports it knows, so staging and production can each have one. Without these variables reports are still made and their links open, but nothing is emailed, and the Reports page says so.

**A new domain has to earn its name.** Mail providers trust a domain that starts small: for the first two or three weeks send to a few of the team's own addresses and the first pilots, and look at Resend's bounce and complaint rates before adding many recipients. An address that bounces or complains is paused by itself (F6-14).

### Slack for alerts (from step 14)

Agencies connect their own Slack to our app and pick a channel for each project; the worker posts their alerts there. Before step 14's deploy a founder makes the app at <https://api.slack.com/apps>: one for staging, in a test workspace of ours, and later one for production, each with secrets of its own.

1. **Create New App** → From a manifest → the test workspace, with this manifest and the web app's address filled in:

   ```yaml
   display_information:
     name: CiteQuotient
     description: Alerts when what AI answers say about your clients changes
   features:
     bot_user:
       display_name: CiteQuotient
       always_online: false
   oauth_config:
     redirect_urls:
       - https://<app address>/slack/callback
     scopes:
       bot:
         - chat:write
         - chat:write.public
         - channels:read
         - groups:read
   settings:
     org_deploy_enabled: false
     socket_mode_enabled: false
     token_rotation_enabled: false
   ```

   The app can post, also in public channels nobody has invited it to, and list the channels there are to pick from. It cannot read a message.

2. **Basic Information** → App Credentials shows the client ID, the client secret and the signing secret. The app's own tokens are not needed: each workspace gets one when it connects.
3. Variables:

   | Service            | Variable                                 | Value                                              |
   | ------------------ | ---------------------------------------- | -------------------------------------------------- |
   | web                | `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` | From step 2                                        |
   | web **and** worker | `TOKEN_ENCRYPTION_KEY`                   | `openssl rand -base64 32`; the same value for both |
   | pingback           | `SLACK_SIGNING_SECRET`                   | From step 2                                        |

4. Once the pingback service is deployed with its secret: **Event Subscriptions** → Enable Events → Request URL `https://<pingback-domain>/slack/events`. Slack asks the address for a word back and shows "Verified". Under **Subscribe to bot events** add `app_uninstalled` and `tokens_revoked`, then save.
5. Agencies outside the test workspace can connect once **Manage Distribution** → Activate Public Distribution is done. A listing in Slack's directory is not needed.
6. In the web app the Owner or an Admin opens **Alerts** → Rules and channels → Connect Slack, approves the app, and picks each project's channel. A private channel is listed once somebody has invited the app to it (`/invite @CiteQuotient`). "Slack is not set up here yet" means that a variable of step 3 is missing on the web app; "something went wrong" is explained in its log by Slack's own word, such as `bad_client_secret`.

Alerts by email use the Resend variables above and go out from `alerts@` at the same domain.

How to try all of this on staging is in "Step 14's live checks", below.

Alerts to agencies stay off until a founder turns them on for everybody in `/admin` (card “Client alerts”). Before that both founders read the false-alarm replay, `pnpm alerts:replay --weeks repeat`, which needs the four weeks of the repeat in the local database (`tools/seed/README.md`; decisions S14-20 and S14-40).

### Payments (from step 15)

Customers in India pay in rupees and customers abroad in dollars, both through Razorpay (FD-09). Staging uses the account's Test Mode, where no money moves, and production its Live Mode, which Razorpay opens once it has checked the company (KYC). Before step 15's deploy a founder, signed in to the company's Razorpay account:

1. **Test Mode** (the switch at the top of the Dashboard) → Account & Settings → **API Keys** → Generate Key. The key id starts with `rzp_test_`; the secret is shown once. Subscriptions, Payment Links and international payments must be on for the account: Account & Settings → Payment methods and International payments. In Live Mode Razorpay reviews each of them.
2. Variables:

   | Service  | Variable                                 | Value                                            |
   | -------- | ---------------------------------------- | ------------------------------------------------ |
   | worker   | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | From step 1                                      |
   | pingback | `RAZORPAY_WEBHOOK_SECRET`                | `openssl rand -hex 32`; the same value in step 3 |

   The worker does not start with a live key outside production, or with a test key in it.

3. Once the pingback service is deployed with its secret: Account & Settings → **Webhooks** → Add New Webhook → URL `https://<pingback-domain>/razorpay/events`, the secret, an alert email of ours, and these events: `subscription.authenticated`, `subscription.activated`, `subscription.charged`, `subscription.pending`, `subscription.halted`, `subscription.cancelled`, `subscription.completed`, `payment.failed`, `payment_link.paid`, `payment_link.expired`, `payment_link.cancelled`, `refund.created`, `refund.processed`, `refund.failed`. Test Mode and Live Mode each have webhooks of their own.
4. On `/admin`, card "Taking payment": **Enter our details** (legal name, address and GSTIN as on the registration certificate, the SAC that the accountant confirmed, a billing email), **Enter one** for this financial year's Letter of Undertaking (form RFD-11 on the GST portal), and then **Open payment**. Until payment is open every plan says that it is not, and until the letter is in customers abroad cannot pay. The card also says what the last nightly comparison with Razorpay found.

The same page lists every customer's GSTIN that nobody has looked up yet, under "Customers' GSTINs": enter it at https://www.gst.gov.in/ under Search Taxpayer, without a login, and mark it active or not active. One that is not active is left off the next invoices (decision S15-65). Under "Currency exceptions" a workspace can be let pay in another currency than its country's, before it pays for a plan (decision S15-66).

The emails about a plan (a renewal to pay, one that was not paid, data that is to be deleted) use the Resend variables above. They go out from `billing@` at the same domain, and answers go to the email address in our company's details on `/admin`. Razorpay's own emails to customers stay off: each page and mandate is made without them. Without a mail service nobody is asked for a renewal, and no data is deleted because a plan stopped.

The worker deletes workspaces by itself: on the day their Owner chose, or 30 days after their plan stopped, and then never less than a week after the last notice by email. It waits while a payment page is open, a mandate lives or an invoice is not written. The payments, the invoices with their PDFs (`invoices/` in R2: never empty that folder) and the audit log stay. A deletion that fails is an error in Sentry and is tried again five minutes later. What is deleted comes back only from a backup of the database, and backups made before that day still hold it until they expire.

Nothing deleted a workspace before step 15. The first worker that has it deletes, within five minutes, every workspace whose Owner asked for that 30 days ago or more. So before that deploy look in the database's SQL editor which ones are waiting; an Owner keeps theirs with **Cancel deletion**, in the banner on every page:

```sql
select name, deletion_scheduled_for from public.workspaces where status = 'deletion_scheduled';
```

Money goes back on `/admin`, under Payments: all or a part of a payment of the last 6 months, with a reason that the credit note prints, and with the end of the plan when that is ticked. A refund made in Razorpay's Dashboard is taken into our books too, with a credit note, but it never ends a plan. The credit notes' PDFs are in `credit-notes/` in R2: never empty that folder either.

Every month, from the 1st on: download last month's books on `/admin`, card "Books for the accountant", and send the ZIP file to the accountant (decision S15-71). It has a register of the invoices and one of the credit notes, the money Razorpay took and gave back with its fees, and every PDF. The worker makes it at 03:30 in India, and the card says what a month still waits for. The files are in `books/` in R2: never empty that folder either.

A webhook that is not answered for a day is switched off by Razorpay, which writes to the alert email. Nothing is lost by it: the worker asks Razorpay about every open payment itself, and compares every night. Switch the webhook on again in the Dashboard.

What the founders are told about payments, by email and on `/admin` (kind `billing`), and what to do:

| The alert says                                                 | What to do                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Razorpay does not accept our keys                              | Nobody can pay. Make a new key in the Dashboard and enter it on the worker.                                                                                                                                                                                   |
| Razorpay did not open a payment page, or another thing         | The reason Razorpay gives follows. Often a product or an international payment that is not enabled. What was asked for is tried again within the hour.                                                                                                        |
| An amount was paid for nothing, so it has to go back           | Somebody paid on a page that no longer fitted their plan, or a mandate charged after it was replaced. Give the payment back.                                                                                                                                  |
| Razorpay took an amount, and our books do not have it          | Look the payment up at Razorpay. One of ours carries our reference in its notes; one that somebody made in the Dashboard by hand has none.                                                                                                                    |
| Razorpay gave back another amount than our books say           | A refund that Razorpay could not complete, or one that our books missed while the worker was away for days. Look the payment up in the Dashboard and set it beside the one on `/admin`.                                                                       |
| Razorpay did not give back an amount                           | Nothing went back, and the reason Razorpay gives follows. Mostly our balance there is too low: refunds are paid out of what it has not sent to our bank yet. Wait for new payments or add funds in the Dashboard, then ask for the refund again on `/admin`.  |
| A refund did not reach its customer                            | They are still owed the money, and the credit note stands. Ask them for a bank account and pay it by transfer.                                                                                                                                                |
| Our books have a payment that Razorpay does not know           | The worker has the keys of another account than when it was paid, or of the other mode.                                                                                                                                                                       |
| A mandate is not one of this Razorpay account                  | As above. Cancel it in the account it was made in, or its customer goes on being charged there. Ours asks them for the next renewal by a payment page.                                                                                                        |
| A page was approved, but Razorpay lists no payment for it      | Look at the subscription in the Dashboard. The plan starts as soon as the payment is listed.                                                                                                                                                                  |
| All founding places had gone when a payment arrived            | Nothing. The price was promised when the page opened, so it is kept (decision S15-27).                                                                                                                                                                        |
| Invoices wait for our own details                              | Enter the company's details on `/admin`, card “Taking payment”. The invoices that waited are written within seconds.                                                                                                                                          |
| Invoices to customers abroad wait for a Letter of Undertaking  | File this financial year's on the GST portal and enter its reference number on `/admin`, card “Taking payment”. It is needed again every April, before the first payment from abroad.                                                                         |
| A payment has no invoice: its workspace has no billing details | Ask the Owner to fill them in on the billing page. They are asked for before a first payment, so this means that somebody took them out by hand.                                                                                                              |
| A copy of its data that a workspace asked for was not made     | The worker's log and Sentry say why: mostly storage or the database was away. The Owner sees “Try again” on Usage and billing; tell them when it works. The copies are in `exports/` in R2 and go by themselves after 7 days (decision S15-58).               |
| An email to the Owner of a workspace did not arrive            | Reach them another way; the billing details have the company's name and address. An account whose plan stopped is kept meanwhile: its last notice before the deletion is tried again every week, and nothing is deleted before one arrives (decision S15-52). |
| The books of a month could not be made for the accountant      | Sentry says why: mostly storage was away, or a PDF is missing from `invoices/` or `credit-notes/` in R2. It is tried again every night.                                                                                                                       |
| An invoice could not be printed 3 times                        | The invoice is written and the app shows it; only its PDF is missing. Look at the PDF service's log on Railway. It is tried again every hour.                                                                                                                 |

### Deploying staging (after the founders approve the step)

Once per machine: install the CLI (`brew install railway`); a founder signs in with `railway login`; then run `railway link` and choose the `citequotient` project and its `staging` environment.

From a clean checkout of the approved commit of `main`, at the repository root:

```bash
railway up --service worker --environment staging
```

```bash
railway up --service pingback --environment staging
```

```bash
railway up --service renderer --environment staging
```

`railway up` uploads the checkout, builds the service's Dockerfile on Railway and deploys it. A clean checkout holds no `.env.local`, and `.dockerignore` keeps every `.env*` file out of the images in any case. A pingback or renderer deploy goes live only after `/health` answers.

### Checks after a deploy

```bash
curl -s https://<pingback-domain>/health
```

The answer is `{"status":"ok","service":"pingback"}`. The worker's logs end with `worker ready: 8 queues (...); processing submit, collect, alert, fetch` (from step 04). A configuration problem stops either service with the variable names in its logs, and Railway restarts it up to 10 times.

From step 04 the worker posts every due task every 30 seconds, sweeps for missing pingbacks every 5 minutes, reads DataForSEO's error log every 30 minutes, and writes what `/admin` shows every 5 minutes. From step 14 it looks every 30 seconds for checks that are whole, runs the alert rules over them and sends what they find. Each founder alert (low balance, payment required, IP refused, daily spend, failure rate per engine, queue delay, and from step 14 an engine that gives too few answers) arrives as a new issue in the Sentry `worker` project, tagged `ops_alert`: keep the project's alert rule "a new issue is created → email" on, with the founders as recipients.

From step 10, the PDF service's logs start with `renderer: Chromium …` and `renderer listening on port 8090`: it starts its browser once before it answers the health check, so an image that cannot print never replaces one that can. Each print is one line, `{"event":"pdf_printed","ms":…,"bytes":…}`; one that failed says why (`pdf_failed`), and neither ever shows a report's address. `HTTP 401` or `the page led somewhere else` there means the Vercel bypass secret is missing or wrong.

To prove error reporting:

- **renderer:** it has no public address, so set `TEST_ROUTES_TOKEN` on it, redeploy, then from `railway ssh --service renderer --environment staging`: `node -e "fetch('http://localhost:8090/debug/sentry-test',{method:'POST',headers:{'x-test-token':process.env.TEST_ROUTES_TOKEN}}).then((r)=>r.text()).then(console.log)"`. Remove the token afterwards.
- **pingback:** set `TEST_ROUTES_TOKEN`, redeploy, then `curl -s -X POST -H "x-test-token: <token>" https://<pingback-domain>/debug/sentry-test`. Remove the token afterwards.
- **worker:** `railway ssh --service worker --environment staging`, then `node dist/sentry-test.js` inside the container. It prints the event id.

### Checking the DataForSEO pingback route (from step 02)

Step 02's testing instruction 2, run by a founder after deploying pingback with `REDIS_URL`, `PINGBACK_SECRET` and `TEST_ROUTES_TOKEN` set. Read the two secrets into the shell without echoing them, so they stay out of the terminal and its history; paste each value when asked:

```bash
read -rs PINGBACK_SECRET
```

```bash
read -rs TEST_ROUTES_TOKEN
```

1. A fake task id with the wrong token answers `401` and queues nothing:

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' "https://<pingback-domain>/dataforseo/pingback?token=wrong&id=check-1&tag=check"
   ```

2. The same id with the right token answers `200`:

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' "https://<pingback-domain>/dataforseo/pingback?token=$PINGBACK_SECRET&id=check-1&tag=check"
   ```

3. Exactly one item is queued: this lists one pingback, `check-1`. Repeat step 2 and it still lists one.

   ```bash
   curl -s -H "x-test-token: $TEST_ROUTES_TOKEN" "https://<pingback-domain>/debug/pingbacks"
   ```

pingback's logs show one JSON line per call (`dataforseo_pingback_rejected`, then `dataforseo_pingback`), with the receive time and never the token. The `check-1` job stays on the `collect` queue until step 04's worker runs: it then completes each step 02 job (this check's and the timing test's) as "not ours", because no task of ours has its id or tag, without calling DataForSEO; nothing needs clearing by hand. Remove `TEST_ROUTES_TOKEN` once the step 02 timing test is done.

Each error appears in that service's Sentry project with environment `staging`.

### Step 04's live checks (founders only, after the staging deploy)

These spend DataForSEO credit, so only a founder runs them, and only once the balance is topped up (decision S02-01). They need step 04 on staging: the migrations applied, the worker with `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD`, `PINGBACK_SECRET`, `PINGBACK_URL`, `APP_URL` and the four `R2_*` variables, the pingback service running, and the founder in `platform_admins` ("Founders' access to `/admin`", above). Read the staging database's connection string (the worker's `DATABASE_URL`) into the shell without echoing it:

```bash
read -rs DATABASE_URL && export DATABASE_URL
```

1. **Smoke run** (testing instruction 2; acceptance criterion 3). Two workspaces of yours ask the same 2 prompts on every engine, 3 runs each, on the standard queue: 24 tasks, about $0.03. The command shows the plan and asks you to type `yes`; the worker posts the tasks within 30 seconds:

   ```bash
   pnpm pipeline:smoke --owner <your email>
   ```

   It prints a line whenever something changes and stops once every check has closed (30 minutes at most; `--wait <minutes>` changes that). Watch `/admin` meanwhile: the queues, the spend and the balance move. The report lists, per engine, the answers, their statuses and model labels, how many tasks a pingback brought in, the cost, and two raw files. Open both in the R2 dashboard (bucket `citequotient-staging`): each must have been uploaded before the time the report gives for its answer row.

2. **Pingback service down** (instruction 3; criterion 4). Run the smoke again in a later hour with `--wait 60`. As soon as it says "24 new tasks", stop the pingback service in Railway, and deploy it again 10 minutes later ("Deploying staging", above). Every check must still close as complete: the report's "Collected after a pingback" count drops, and the sweeper (every 5 minutes, for tasks posted more than 15 minutes ago) and the error-log reader (every 30 minutes) collect the rest.

3. **One set of tasks for two workspaces** (instruction 4; criterion 7). Each smoke run is this test: its report says "24 DataForSEO tasks served 48 links". In DataForSEO's dashboard, the task log for that hour must show 24 tasks, not 48. Running the smoke twice in the same hour posts nothing new.

4. **The page fetcher on real pages** (instruction 5). From any machine, with no DataForSEO login in the shell, so Content Parsing stays off:

   ```bash
   pnpm fetcher:try <a page whose robots.txt disallows all bots> <a page over 2 MB> <a PDF> <a page that needs JavaScript>
   ```

   Expect "not checked: robots", "cut at the 2 MB cap", "labelled PDF, not parsed" and "not checked" with the reason, then run it again: each page comes "from the cache". To see the Content Parsing fallback on a page that answers 403 or a bot challenge, read the DataForSEO login into the shell too (`read -rs DATAFORSEO_LOGIN && export DATAFORSEO_LOGIN`, the same for `DATAFORSEO_PASSWORD`): it costs $0.00015, or $0.0015 with JavaScript, per page. With `DATABASE_URL` unset it uses the local database.

5. **Spend alert** (instruction 6). Set `DAILY_SPEND_BUDGET_USD` on the staging worker to `0.01`, redeploy it, and run a smoke: within 5 minutes of the spend passing the budget, the "Daily spend" alert shows on `/admin` and arrives as a Sentry issue email. Put the budget back afterwards.

### Step 10's live audits (founders only, after the staging deploy)

Each audit of 20 questions spends about $0.76 of DataForSEO and Anthropic credit, so only a founder runs them, and only once the balance is topped up (decision S02-01). They need step 10 on staging:

- the migrations applied, the pingback service and the PDF service running, and the founder in `platform_admins` ("Founders' access to `/admin`", above);
- the worker with the variables of step 04's checks, plus `ANTHROPIC_API_KEY`, `RENDERER_URL` and `RENDERER_TOKEN`. Without the key an audit still finishes, but its questions come from the templates and its answers are read for known brand names only, so neither its time nor its cost says anything about Gate 1;
- the web app with its four read-only `R2_*` variables (`docs/runbooks/secrets.md`), which serve the PDFs;
- an agency workspace with audits left: a pilot has 10 (`/admin` → New pilot workspace), so does Agency Starter. Set its branding on the Branding page first, since a report keeps the branding it was published with.

1. **Three audits at different times of day** (testing instruction 2; acceptance criteria 1 and 11; Gate 1). Audits → New audit, for a brand of each category in `fixtures/dataforseo-2026-12-04/brands.csv`, one of them in Hinglish, run at once. Then open `/admin` → Audits. Each line has the time from the start to the link, what each engine returned and when, the answers asked for again, and the cost; "Engines and stages" has the rest, and the line above the table sums them up. Gate 1 passes when every link was live inside 10 minutes and at least one audit asked for answers again. The times are kept with each audit, so nothing has to be copied, but deleting an audit takes its line away. If the queue misses minute 6 too often, the choices are in section 10 of the step file.

2. **The reports on a phone, signed out** (instruction 3; criterion 7). "Copy link" on the report, and open it on a phone that is not signed in; "Uptime monitor" below says how a phone gets past the preview's protection. Download the PDF there and compare it page by page with the web report and with the demo report: six A4 pages, the same blocks, the agency's branding and none of ours. The report's count of views goes up by one for each browser tab that opened it, and not for members of the workspace.

3. **Two awkward sites** (instruction 4). Audit a site that turns automated readers away, then one without a `robots.txt` (that address answers 404). On the first, what could not be read says "not checked" or "could not check"; on the second, every crawler is allowed.

4. **The cost** (instruction 5; criterion 11). On `/admin`, each audit's cost should be within 15% of its plan, and its DataForSEO part should equal what DataForSEO's dashboard shows for the same tasks. It is lower when another check asked the same questions in the same hour, since the two share the answers. If the dashboard shows less, because it gives money back for a request that failed, tell Claude: our record takes the price in DataForSEO's answer to each post.

### Step 14's live checks (founders only, after the staging deploy)

Testing instruction 2 of step 14: the alert messages, read in Slack and by email. They cost nothing and never call DataForSEO. They need step 14 on staging: the migrations applied, the web app, the worker and the pingback service with the variables of "Slack for alerts" and "Client report emails" above, and the founder in `platform_admins` ("Founders' access to `/admin`", above). Alerts can still be off for everybody in `/admin`: these reach the founder alone (decision S14-42). Read the staging database's connection string into the shell without echoing it:

```bash
read -rs DATABASE_URL && export DATABASE_URL
```

1. **By email** (acceptance criterion 1). The command says what it will do and asks you to type `yes`. In a workspace of yours named "Alerts smoke" it files the three sample alerts of the requirements for "Corvana CRM", as if this week's check had found them, and watches the worker send them, which takes up to a minute:

   ```bash
   pnpm alerts:smoke --owner <your email>
   ```

   One email comes with all three. Set it beside section 5 of the step: the same numbers and the same words. From 21:00 to 9:00 on your clock quiet hours hold it, and the command says until when; they can be turned off for that client on the Alerts page.

2. **In Slack** (criterion 5). In the web app open that workspace, then **Alerts** → Rules and channels, connect the test Slack and pick a channel for Corvana CRM. Run the command again: one Slack message and one email, each with all three alerts.

3. **What closes an alert** (criterion 8). On that workspace's Alerts page make Ledgerly an alias of Corvana CRM, and use "Update facts sheet" to set the plan's price to ₹499: both alerts close by themselves. Every run of the command starts afresh.

4. **Our app removed from Slack** (criterion 5, section 4.7). In Slack, remove the app from the test workspace. Within a minute you get one email about it. Run the command again: the alerts come by email, which says why.

### Step 15's live checks (founders only, after the staging deploy)

Testing instructions 2 to 4 of step 15: the life of a plan, paid for in Razorpay's Test Mode, where no money moves. They need step 15 on staging: the migrations applied; the web app, the worker, the PDF service and the pingback service with the variables of "Payments" and "Client report emails" above; payment opened on `/admin`, with our details and this financial year's Letter of Undertaking; and the founder in `platform_admins` ("Founders' access to `/admin`", above). Read the staging database's connection string into the shell without echoing it, and never production's:

```bash
read -rs DATABASE_URL && export DATABASE_URL
```

Each run is one command that makes a workspace of yours. At every step it says what to press, in the web app or in Razorpay's Dashboard, and sets what was charged beside what the requirements say, with ✓ or ✗ at each line. Nobody can wait for a month, so it moves the dates of that workspace's plan back, and the worker does within a minute or two what the new day asks for (decision S15-73). Emails go out at once, quiet hours or not. A run takes about an hour. Stop it when you like: the same command goes on from there. Finish within three days, because Test Mode forgets a saved card after that. With `--new` it starts again in a new workspace.

1. **In rupees** (acceptance criteria 4 and 5): Agency Starter by card, its renewal, the upgrade on day 10, Agency Growth by a payment link with the reminder 3 days before, Agency Starter again from a renewal on, and the cancellation with the copy of the data. Its first invoices carry IGST and the later ones CGST and SGST. For the smaller plan's renewal it asks for UPI AutoPay; Razorpay does not say whether Test Mode offers that, and if it does not, UPI AutoPay is left for Gate 3 below.

   ```bash
   pnpm billing:scenario inr --owner <your email>
   ```

2. **In dollars** (criteria 6 and 7): the same with export invoices, and with the notice 30 days before the founding price ends. In pounds it is `gbp`, which says that there are no prices until gap G3 is settled.

   ```bash
   pnpm billing:scenario usd --owner <your email>
   ```

3. **A renewal that is not paid** (criterion 4): the bank refuses the card, the emails of days 1, 3 and 7 come, tracking pauses on day 8, and 30 days later the workspace is deleted. That deletion is part of the run, and final.

   ```bash
   pnpm billing:scenario late --owner <your email>
   ```

4. **A refund**: on `/admin`, under Payments, give back a part of a payment of the run in dollars. Within a minute its credit note is under the invoice on that workspace's Usage and billing page, and Razorpay's Dashboard has the refund.

5. **For the accountant** (criterion 9): download the invoices of the first two runs and the credit note from their Usage and billing pages, and ask for a review of the template. Our details on them are what `/admin` has, so enter the real ones before the runs.

6. **The next morning** (criterion 8): after 3:00 in India `/admin`, card "Taking payment", says what the nightly comparison with Razorpay found. It has to be nothing, and no alert of the kind `billing` may be open.

Each run takes one of staging's 25 founding places, and none comes back. Once they are gone a run pays the list price, and the one in dollars leaves out the end of the founding price.

### Gate 3's live payments (founders only, after the production deploy)

Acceptance criterion 10 of step 15, once Razorpay has checked the company and opened Live Mode with international payments: one real payment in each currency, given back afterwards. Take the Brand plan for it, which costs the least and uses up none of the 25 founding places.

1. In production, make a brand workspace in India and pay the Brand plan by the month with UPI AutoPay, which Test Mode may not have shown. Compare the invoice with the sum on the page, and look at the usage meter.
2. Make one in the US and pay the same plan in dollars. It needs a card that was issued abroad: Razorpay may refuse an Indian one for a charge in dollars.
3. On `/admin`, under Payments, give each payment back in full, with “End the plan too” ticked. The credit notes are written within a minute, the mandates stop, and the money is back on the card or the account after some days. Razorpay keeps its fee.
4. The next morning look at the nightly comparison, as above. Then ask for the deletion of both workspaces under Settings.

## Storage on Cloudflare R2

R2 holds raw answers, screenshots and PDFs (decision R-05; an agency's logo stays in the database, S10-15). Nothing in step 01 reads it. Step 02 keeps the weekly repeat's raw files in the staging bucket under `repeat/week-N/` (about 100 MB for the whole step), and the worker uses the bucket from step 04.

### One-time setup (staging)

A founder does this in the Cloudflare dashboard.

1. Turn on R2. Cloudflare may ask for a payment method even for use inside the free allowance; the build stays far inside it.
2. Create the bucket `citequotient-staging`, with location hint Asia-Pacific and the Standard storage class. Leave public access off: no `r2.dev` address and no custom domain.
3. When step 02 needs it, create an R2 API token with **Object Read & Write** on `citequotient-staging` only. Cloudflare shows the secret access key once: keep it in the founders' password manager.
4. A service receives `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` and `R2_BUCKET` only when it starts reading them (`docs/runbooks/secrets.md`): the worker, in Railway's staging environment, from step 04. The worker writes each raw DataForSEO answer to `raw/dataforseo/<engine>/<yyyy>/<mm>/<dd>/<task id>.json` before storing the answer.

Production gets its own bucket, `citequotient-prod`, and its own token before pilots.

## Uptime monitor

UptimeRobot (free) watches `https://<pingback-domain>/health` and the web app's `/api/health`, every 5 minutes, alerting the shared inbox. Vercel Authentication shuts the monitor out of a protected preview, so before adding the web monitor the founders choose one: turn preview protection off for now (staging then shows anyone its sign-in and public pages and the health check; everything else needs an account), or monitor production once it exists. The same choice decides how step 10's report links are tried signed out on staging: with the protection on, Vercel → the deployment → **Share** gives a link that lets a phone in.
