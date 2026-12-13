# Phase 1 pre-development brief

**Prepared 12 December 2026** from the *Phase 1 Implementation Report: Features, Options and Costs* (the requirements doc, rev 130), the *Phase 1 Data Readiness Review*, the plan table in the *AEO Platform Strategy* doc, and the test data in `~/AEO /aeo-data-test`. Prices were re-checked on 12 December 2026 (sources at the end).

Development can start on day 1 with what you already have. Five things need your action in week 1 or they will hold up a gate: rotate the DataForSEO password, open a Railway account for the pingback endpoint, label the 360 test answers, pick the product name and domain, and start the Stripe, Razorpay and GST paperwork. Everything else can follow the step order in `00-README.md`.

---

## 1. Potential blockers

Ranked by how early they bite. "Gate" refers to the three go/no-go gates in the requirements: Gate 1 (end of week 4), Gate 2 (end of week 7) and Gate 3 / launch (end of week 9).

| # | Blocker | What it delays | What to do | Owner | Needed by |
|---|---|---|---|---|---|
| B1 | The DataForSEO API password appeared in a screenshot (requirements risk table). | Any shared environment; spend safety. | Rotate it, store it only in Railway/Vercel/GitHub secrets, turn on the low-balance alert and auto-recharge, and set the hourly duplicate-task cap as a spending guard. | Dhananjay | Day 1 |
| B2 | No public HTTPS endpoint yet. DataForSEO pingbacks cannot reach a laptop. | The 10-minute audit test (Step 02) and the whole pipeline (Step 04). | Create the Railway account on day 1 so Claude can deploy the pingback receiver. | Dhananjay | Day 1 |
| B3 | The priority queue and pingbacks are untested; one AI Overview task took 21 minutes on the standard queue in the readiness test. | F1's 10-minute promise and Gate 1. | Step 02 times a 25-question audit on the priority queue in week 1. Fallback (in the requirements): Live re-request at minute 6, publish at minute 9 with coverage. | Claude + Raghav | Week 1 |
| B4 | The extraction accuracy gate needs ground truth: you label the 360 stored answers and about 200 brand mentions (the 200 mentions take about 2 hours). | The LLM choice, the 95% precision / 90% recall gate and Gate 1. | Block out time in weeks 1–2. Step 05 gives you a labelling sheet generated from the fixtures. | Both founders | Week 2 |
| B5 | Product name and domain are not decided. | Sending domain and its warm-up (reports and alerts), Google sign-in branding, Razorpay live keys (Razorpay asks for About, Contact, Pricing, Terms, Privacy and Refund pages), Paddle approval, report URLs. | Decide in week 1. Buy the domain at cost (Cloudflare Registrar) and add DNS records for Resend at once so the domain ages while we build. | Both founders | Week 1 |
| B6 | Stripe is invite-only for new Indian businesses; Paddle needs seller approval; Razorpay International needs its own enablement. | USD and GBP billing (Step 15) and Gate 3. | Request the Stripe invite now, and apply to Paddle as the fallback once the site is live. | Dhananjay | Week 1 (apply) / week 6 (decide) |
| B7 | GSTIN, Letter of Undertaking (LUT) and Razorpay KYC. Company and GST registration are not in the report's budget. | GST-correct invoices, zero-rated exports, Razorpay live mode (Step 15). | If the company or GSTIN does not exist yet, start now; file the LUT on the GST portal; start Razorpay KYC in test mode. | Dhananjay | Week 3 (timeline lane "KYC, GST, Stripe invite" runs weeks 1–3) |
| B8 | Legal: terms of service and a privacy policy covering India's DPDP Act and the reuse of identical AI answers across customers; written confirmation from DataForSEO that captured answers may be shown in white-label client reports (readiness review housekeeping item 3). | Taking pilot agencies' client data (Gate 2) and sending client reports (F6). | Draft and review the documents by week 5; email DataForSEO now and keep the reply. | Dhananjay | Week 5 |
| B9 | Gemini answers caught 59% of the brands seen live and 24% showed no sources; Hindi extraction is untested. An engine may miss the 95/90 gate. | Gate 1 and trust in Gemini numbers. | Decide now what happens when an engine misses the gate (decision D8). | Both founders | Week 2 |
| B10 | Review bandwidth. Claude writes code faster than two people can review it. | Every step; the requirements put the build at 9 weeks only at about 15 hours a week of review each. | Keep pull requests small, review daily, and use the second Claude review session (Step 01). | Both founders | Ongoing |
| B11 | The 4-week repeat must start in week 1. | Noise thresholds, "real change" verdicts (F2, F6) and share-of-voice alerts (F7). | Step 02 starts it on day 1 with the existing `run_test.py`, so it does not wait for the new pipeline. | Claude + Raghav | Day 1 |
| B12 | Plan prices, limits and the Free plan are not final. The requirements carry the strategy doc's plan table, but you noted on 11 December that limits and pricing are still open and that you doubt a Free plan with monthly audits. No GBP prices exist anywhere. | Plan configuration and billing (Steps 07 and 15). | Plans are built as configuration, so this can wait until week 6, but GBP prices and the Free-plan decision must exist before billing is tested. | Both founders | Week 6 |
| B13 | Vercel's free Hobby plan is for non-commercial personal use only, and Vercel may use Hobby content to train AI models. | Any web deployment of this product. | Budget Vercel Pro from the first preview deploy (week 1–2). | Dhananjay | Week 1 |
| B14 | Gate 1 says tracked answers must match the live checks "within the agreed tolerance", but no tolerance is written down. | Gate 1 sign-off. | Agree a number (decision D3). | Both founders | Week 2 |
| B15 | Gate 2 needs at least 3 pilot agencies set up by week 7. | Gate 2. | Line up prospects now; the timeline starts free audits to prospects in week 5 and pilots in week 6. | Both founders | Week 5 |

---

## 2. What we need from you

### 2.1 Decisions

Each row shows what the requirements already say, so the default is clear. Claude builds the default unless you decide otherwise by the date shown.

| # | Decision | What the requirements say (default) | Decide by |
|---|---|---|---|
| D1 | Product name and domain | Not decided. | Week 1 |
| D2 | Plan prices, limits, Free plan, GBP prices | Strategy plan table: Free audit ₹0/$0 with 3 audits a month; Brand ₹2,999 / $39 (1 project, 25 prompts, weekly); Agency Starter ₹9,999 / $119 (5 projects, 100 prompts, 10 white-label audits); Agency Growth ₹24,999 / $299 (15 projects, 300 prompts, 30 daily priority prompts, 15 audits, alerts); Agency Scale custom. No GBP prices. | Week 6 |
| D3 | Gate 1 tolerance for "tracked answers match the live checks" | Not defined. Proposal: on a fresh live check of the 6 prompts in `live_checks.json`, each engine's "found" and "trusted" scores fall no more than 10 points below the readiness review's (ChatGPT 94/95, Gemini 59/85, AI Overviews 74/100, AI Mode 78/88). | Week 2 |
| D4 | Audit link: sign-up to view or not | F1 says an unguessable link with expiry and view counts, and no sign-up to view (from the strategy). Your 8 December comment asked which is better. Recommendation: keep it as written. With no clients yet, any sign-up wall costs replies, and view counts already tell the agency who opened it. | Week 3 |
| D5 | Growth's daily prompts: 1 run or 3 runs a day | F2 posts each check as prompt × 4 engines × 3 runs. The cost model recommends running the 30 daily prompts once a day to protect margins at founding prices. The readiness review lists this as your week-1 decision. If you choose 1 run a day, we also need a rule for the range shown on a daily prompt (see gap G5). | Week 1 |
| D6 | Device | Desktop at launch; decide after the mobile test, since both doubles Google costs. | Week 2 |
| D7 | Extraction model | Test Claude Haiku 5.5 and Gemini 2.5 Flash-Lite on the 360 answers and keep the more accurate; on a tie, Haiku (the Claude plan's API credits pay for it). | End of week 1 |
| D8 | What happens when an engine misses the extraction gate | Not defined for brand extraction. (For sentiment labels: the engine still shows phrases and its labels wait until it passes.) Proposal: show that engine's numbers with its model label, coverage and a "lower accuracy" note, and keep them out of headline totals until it passes. | Week 2 |
| D9 | USD and GBP payment rail | Stripe if invited; otherwise Razorpay International or Paddle. | Week 6 |
| D10 | Pilot terms in the product | Only the strategy doc defines pilots: a 30-day free white-label pilot for up to three client projects. The F8 tab does not specify how a pilot is set up. Proposal: an admin-only "pilot" plan with those limits. | Week 4 |
| D11 | Claude plan for the build | Claude Ultra ($200 a month). Cheaper option: Claude Max ($100), with 5-hour limits and half Ultra's weekly usage. See section 5. | Day 1 |
| D12 | Registered state of the company | Decides CGST + SGST versus IGST on invoices. The F8 sample uses Uttar Pradesh as an assumption. | Week 5 |
| D13 | Hindi language code | "Still to be tested." Decide after the Step 02 test whether Hindi and Hinglish prompts go out with the Hindi code or, as in the test, with `en`. | Week 2 |
| D14 | Alerts on which plans | The F7 tab does not gate alerts by plan; the strategy plan table lists alerts only under Agency Growth. | Week 6 |

### 2.2 Accounts and access

Create these under a company email you both control. Never paste a key or password into chat or a file: enter secrets directly in GitHub, Vercel or Railway settings. Only the two of you hold production keys.

| When | Account | What to set up |
|---|---|---|
| Day 1 | GitHub (Team plan) | A private organisation and repository; give Claude Code access; turn on branch protection for `main` (required reviews and status checks). |
| Day 1 | Claude subscription | Ultra or Max (D11). Link the plan's monthly API credits to an Anthropic Console organisation (Settings > Billing on claude.ai; new subscribers can claim after 7 days). |
| Day 1 | DataForSEO (existing) | Rotate the API password; auto-recharge and low-balance alert on; duplicate-task cap set as a spending guard; ask support what counts as a duplicate task; chase the Gemini sources email. |
| Day 1 | Railway | Hobby plan for the build (move to Pro before pilots). Needed for the pingback receiver. |
| Day 1 | Google AI Studio | An API key for the week-1 Gemini test (free tier is fine for public test data). |
| Week 1 | Supabase | An organisation; one free project for staging; local development runs in Docker with the Supabase CLI. Production (Pro) comes before pilots. |
| Week 1 | Vercel | A Pro team linked to the GitHub repository (preview deploys for every pull request). |
| Week 1 | Cloudflare | Domain (at-cost registrar), DNS, and an R2 bucket. |
| Week 1 | Resend | Add the sending domain and its SPF, DKIM and DMARC records early so it can warm up. |
| Week 1 | Sentry, UptimeRobot | Free plans to start. |
| Week 2 | Google Cloud | An OAuth client for "Sign in with Google"; brand verification needs the home page, privacy policy and terms links on a verified domain. |
| Week 1–3 | Razorpay | Test mode now; KYC and website details for live mode. |
| Week 1 | Stripe | Invite request through Stripe Sales. |
| Week 5 | Paddle | Seller application as the USD/GBP fallback (needs the live site). |
| Week 6 | Slack | A Slack app (our own) for F7 alerts, created in a test workspace. |

### 2.3 Data, content and people

- **Test data.** I have read-only access to `~/AEO /aeo-data-test`. When the repository exists, copy the folder into `fixtures/` (or give me write access and I will). Step 01 lists exactly which files go in.
- **Ground-truth labels.** Label the 360 stored answers (brands in order) and about 200 brand mentions (sentiment). Part of the about 72 hours of founder-only work in the requirements.
- **US and UK prompts.** 10 US and 10 UK prompts for the 4-week repeat. Claude drafts them in Step 02; you approve them on day 1.
- **Brand assets for our own branding** (Free-plan reports, emails, login screens): logo, colours, display name. Agency branding comes from each agency.
- **Business details for policy pages**: support email, postal address, phone (Razorpay and Google both check these).
- **Legal documents**: terms of service, privacy policy (DPDP Act, reuse of identical answers), refund and cancellation policy.
- **A chartered accountant** to review the invoice template before launch (F8 requirement).
- **Prospects and pilots**: a list for free audits from week 5, and at least 3 pilot agencies set up by week 7.

### 2.4 Your time

About 15 hours a week each for review (the build pace depends on it), about 72 hours of founder-only tasks over the build (KYC and vendor accounts, labelling, terms, pilots, security sign-off), and a gate sign-off at the end of weeks 4, 7 and 9.

---

## 3. Technical considerations

These are the build decisions Claude will follow unless you object. None changes a product requirement; they fill in how.

| Area | Approach | Why |
|---|---|---|
| Repository | One TypeScript monorepo: `apps/web` (Next.js), `apps/worker` (Node workers), `apps/pingback` (always-on receiver), `packages/core` (metric layer), `packages/adapters`, `packages/extraction`, `packages/db`, `packages/ui`, `packages/emails`. | One language and one set of types across the web app, workers and reports; the same UI components render the app and the reports (a requirement). |
| Existing test script | Port `run_test.py`'s DataForSEO calls to TypeScript adapters; keep the Python script only for the week-1 repeat. | The readiness review names `run_test.py` as the adapters' starting point; the requirements choose Node workers. |
| Database | Supabase Postgres with SQL migrations in the repo (Drizzle ORM), row-level security keyed on workspace, local Supabase via the CLI. | Isolation is a requirement; migrations make staging and production identical. |
| Queue | BullMQ on Railway Redis: one queue each for submit, collect, extract, metrics, fetch, report, alert and billing sync, with per-service concurrency, exponential backoff, a dead-letter queue and a unique key on every task. | Matches the requirements' queue design and stops double posting. |
| Raw storage | Every DataForSEO response saved to R2 on arrival, keyed by provider, engine, date and task id. | DataForSEO keeps results for 30 days and HTML for 7. |
| Shared answers | Cache key = engine + exact prompt text + location + language + device + hour; extraction stays per project. | Requirement (agency review addition); also avoids the duplicate-task limit (error 40205). |
| LLM | One provider interface (Anthropic and Google adapters), strict JSON validated against schemas, prompt caching, batch API for weekly checks, cost recorded per call. | Lets the week-1 winner be swapped later; keeps parsing under the $0.0005-an-answer budget. |
| Metric layer | A pure TypeScript package that every screen, report and alert calls; results materialised per check. Unit tests use the worked examples in the requirements as test vectors. | "One metric layer for every screen" is a requirement; the worked examples make the maths testable. |
| Statistics | Wilson interval, two-proportion z-test divided by √DEFF, ρ per engine from the 4-week repeat, prompt-level bootstrap with a fixed seed (1,000 resamples), minimum detectable change. | All defined in F2; a fixed seed keeps reports reproducible. |
| Time | Store UTC; weeks run Monday to Sunday; show the viewer's zone; send reports and held alerts at 9:00 in the recipient's zone. | F2, F6 and F7 edge cases. |
| Security | Row-level security; service key only on workers; unguessable tokens of at least 128 bits for public links; hashed passcodes; sanitised HTML; strict content-security headers; rate limits per IP, workspace and audited domain; encrypted Slack tokens; audit log for billing and deletions. | Requirements' security list. |
| PDFs | Playwright with headless Chromium on a Railway worker (about 1 GB), A4 print styles, embedded fonts including a Devanagari face (Noto Sans Devanagari, free licence), vector charts, under 2 MB. | F1, F6 and shared platform requirements. |
| Email | React Email templates sent through Resend from a sending subdomain, with bounce and complaint webhooks and an unsubscribe link. | A subdomain protects the main domain's reputation while it warms up. |
| Billing | One internal subscription record is the source of truth; Razorpay and Stripe or Paddle are adapters fed by signed webhooks; we generate our own GST invoices with gap-free numbering per financial year. | F8 requirement. |
| Monitoring | Sentry on web and workers; alerts on DataForSEO balance, failure rate per engine and queue delay; a daily spend check across DataForSEO and the LLM. | Shared platform requirement. |
| Environments | Development (local), staging (separate Supabase project) and production; CI uses DataForSEO's free Sandbox plus the stored fixtures, never paid calls. | The requirements specify the three environments; the Sandbox makes CI free. |
| Plans as data | Prices, limits and entitlements live in a plans table, not in code. | Pricing is still open (B12). |

---

## 4. Gaps and inconsistencies found in the requirements

None of these blocks the start, but each needs a one-line answer before the step that uses it. The roadmap follows the requirements as written and marks each of these as an open question in the relevant step.

| # | Gap | Where | Step affected |
|---|---|---|---|
| G1 | The build-plan diagram's caption says "15 weeks", but its bars, the gates and the text all say 9 weeks. The roadmap uses 9 weeks. | Main report | All |
| G2 | A Free plan (3 audits a month) is in the requirements, but you have since doubted it (B12). | F1, F8, cost model | 07, 10, 15 |
| G3 | No GBP price list, although GBP billing is required. | F8 | 15 |
| G4 | Alerts appear only under Agency Growth in the strategy plan table; F7 does not gate by plan (D14). | F7, strategy | 14, 15 |
| G5 | If daily prompts run once a day (D5), F2 does not say how the "range across 3 runs" is shown for a daily prompt. | F2, cost model | 08 |
| G6 | Gate 1 tolerance is not defined (D3). | Main report | 05, Gate 1 |
| G7 | Behaviour when an engine misses the brand-extraction gate is not defined (D8). | Shared platform | 05 |
| G8 | Pilots (30 days, up to three client projects) are defined only in the strategy doc (D10). | Strategy, Gate 2 | 07 |
| G9 | F8 asks to check a GSTIN's "format and status"; a status check needs a data source (a paid GST verification service or a manual check). Format checks are free. | F8 | 15 |
| G10 | The readiness review budgets about 120 answers for the Hindi-code test; the 12 Hindi and Hinglish prompts × 4 engines × 3 runs make 144 (about $0.17). | Readiness review | 02 |
| G11 | In the test data, Google answers for 8 of the 10 Noida agency prompts used a Noida city location code; Phase 1 is country-level only. Those answers are fine for parsing tests, not as country-level baselines. | Test data | 04, 05, 06 |
| G12 | The F1 doc comments from 8 December (time budget, question drafting, facts, sign-up to view) have no recorded answers. The roadmap treats the time budget as an internal engineering target, not something shown to users. | F1 | 10 |
| G13 | The readiness review mentions 360 Bright Data answers; the local folder holds only a failed Bright Data trial. Not needed, since Bright Data is dropped. | Test data | — |

---

## 5. Third-party services and subscriptions

Prices are list prices checked on 12 December 2026. "Lean path" is the cheapest compliant way to run the same stack; the report's figures are kept alongside for comparison. Nothing in the lean path changes a product requirement: it only changes plan tiers and start dates.

### 5.1 Paid services at a glance

Every paid item, why it cannot be avoided, what could replace it, and the earliest sensible start. Alternatives marked "report" are the ones the requirements already list.

| Paid service | Why it is necessary | Alternatives | Start paying |
|---|---|---|---|
| DataForSEO (usage) | The data source decided on 7 December for all four engines; only the $1 trial credit and the Sandbox are free | Oxylabs or Decodo as a ChatGPT backup; model APIs with web search (their answers differ from the apps); own scrapers (two people cannot maintain them) (report) | Only if your balance is low: one $50 top-up covers the build |
| Claude plan (Max or Ultra) | Claude writes all the code; the Free plan has no Claude Code and Pro's usage is too small for a 9-week build | Max ($100) instead of Ultra ($200); usage credits at API rates for peak weeks (report) | Now (choose the tier, D11) |
| GitHub Team ($8 a month) | Branch protection and required reviews on a private repo are what enforce your review gate | GitHub Free plus Claude Code permission rules (weaker) | Day 1 (recommended) |
| Vercel Pro ($20–40 a month) | The free Hobby plan forbids commercial use | Railway, Render or Fly.io for the web app as well (report), which would depart from the chosen stack | First preview deploy (week 1–2) |
| Supabase Pro ($40 a month) | Production needs backups and no auto-pausing | Neon with Auth.js or Better Auth; Clerk for sign-in (report) | Before pilots (about week 5) |
| Railway Hobby, then Pro ($5, then about $40 a month) | Always-on pingback receiver, workers, Redis and the PDF renderer | Render or Fly.io; pg-boss on Postgres instead of Redis; Trigger.dev from $10; Inngest free to 50,000 runs (report) | Hobby on day 1; Pro before pilots |
| Domain (about $10–11 a year for a .com) | Email sending, Google sign-in branding, payment-provider checks | — | Week 1 |
| Resend Pro ($20 a month) | Only once sends pass 100 a day or 3,000 a month | Postmark; Amazon SES (report) | When volume needs it |
| Sentry Team ($26–29 a month) | Only for more than one user or more than 5,000 errors a month | Better Stack (report) | At launch, or when needed |
| Razorpay (fees only) | INR subscriptions with UPI AutoPay and e-mandates | Cashfree or PayU as a backup rail (report) | Only when customers pay |
| Stripe, Razorpay International or Paddle (fees only) | USD and GBP billing | Lemon Squeezy as merchant of record (report) | Only when customers pay |
| LLM APIs (usage) | Extraction, question drafting, briefs, report narratives | GPT-6 Luna or GPT-5 nano for extraction (report) | Claude calls covered by the plan's API credits; Gemini free for the week-1 test |
| Cloudflare R2 (usage) | Raw answers, PDFs, logos | Supabase Storage; Amazon S3 (report) | Free tier covers the build |

### 5.2 Needed during development

| Service | Used for | Free option | Paid price | Lean-path recommendation |
|---|---|---|---|---|
| **DataForSEO** | All four engines (ChatGPT, Gemini, AI Overviews, AI Mode); page-fetch fallback | $1 trial credit for new accounts; the Sandbox returns dummy data free (CI and contract tests) | Pay as you go, $50 minimum top-up, balance never expires. Per answer: $0.0012 standard, $0.0024 priority, $0.004 Live (LLM Scraper and AI Mode). AI Overviews come from Organic SERP at $0.0006, doubled to $0.0012 by `load_async_ai_overview`. Content Parsing $0.00015 a page; $0.0015 with JavaScript (confirm the JavaScript option on that endpoint). | **Necessary** (the chosen data source). The earlier 360-answer test cost $0.43, so it may have run on the trial credit. If you have already topped up, that balance likely covers the build; if not, one $50 top-up does (the 3,000 extra test answers cost about $4). After that, top up only when the balance alert fires. |
| **Claude subscription** | Claude Code writes all the code | None that fits (Free excludes Claude Code) | Ultra $200 a month: no 5-hour limit for verified accounts, 10× Pro weekly usage, $200 of API credits. Max $100: 5-hour limits, 5× Pro weekly, $100 of API credits. Pro $20: Claude Code included, 1× usage, no API credits. | **Necessary.** The report recommends Ultra. To save $100 a month, start on Max, check the usage page in week 1 (the report's own mitigation) and move to Ultra only if limits stall work. Pro is too small for a full build. |
| **Claude API** | Extraction candidate (Haiku 5.5); question drafting, briefs, report narratives (Sonnet 5.5) | Max and Ultra include monthly API credits ($100 / $200). They cannot be spent on Claude Code and do not roll over. | Haiku 5.5: $0.10 in / $0.50 out per million tokens (batch $0.05 / $0.25) for prompts up to 100,000 tokens. Sonnet 5.5: $2 / $10 (batch $1 / $5). | **$0 cash** while usage stays inside the plan's credits (the report puts the product's Claude calls at about $32 a month now). |
| **Gemini API** | Extraction candidate (Gemini 2.5 Flash-Lite) | Free tier, but Google uses free-tier prompts to improve its products and the Batch API is not available on it | $0.10 in / $0.40 out per million tokens (batch $0.05 / $0.20); paid prompts are not used to improve Google products | Use the **free tier for the week-1 test only** (the 360 answers are public AI output, no customer data). Pay only if Gemini wins. |
| **GitHub** | Private repository, pull requests, CI | Free: unlimited private repos and 2,000 Actions minutes a month, but required reviewers and repository rules are not available on private repos | Team: $4 per user a month ($8 for two), 3,000 minutes, required reviewers and rules on private repos | **Recommended from day 1** ($8 a month): branch protection is what enforces "you review and merge" when Claude writes the code. Alternative: Free plus Claude Code permission rules that forbid pushing to `main` (weaker). |
| **Vercel** | Next.js web app and preview deploys | Hobby is free but non-commercial only, and Vercel may train AI on Hobby content: **not usable** for this product | Pro: $20 a month platform fee with 1 deploying seat and $20 of usage credit; each extra deploying seat $20; viewer seats free | **Necessary from the first preview deploy.** Report: 2 seats ($40). Lean: 1 deploying seat plus a free viewer seat for the other founder ($20); add the second seat only if needed. Check in week 1 that deploys from Claude's commits work with one seat. |
| **Supabase** | Postgres and sign-in | Free: 2 active projects, 500 MB database each, 1 GB files, 5 GB egress, 50,000 monthly active users; paused after a week of inactivity; no backups | Pro: from $25 a month with $10 compute credit (covers Micro); Small compute $15 (report: $40 a month) | **Free for staging and local development** through about week 5; **Pro for production** from just before pilots (backups and no pausing matter once agencies' data arrives). |
| **Railway** | Workers, Redis queue, pingback receiver, PDF renderer, page fetcher | Free plan: $5 of usage a month with 0.5 GB RAM per service (too small for Chromium); new trial accounts get a one-time $5 | Hobby $5 a month including $5 of usage; Pro $20 a month including $20 of usage. Usage: RAM $10 per GB-month, CPU $20 per vCPU-month, egress $0.05 per GB | **Hobby during the build** (needed on day 1 for pingbacks). **Pro before pilots**: Railway positions Pro for production apps and teams (report: about $40 a month with usage). |
| **Cloudflare R2** | Raw answers, PDFs, logos | 10 GB-month storage, 1 million Class A and 10 million Class B operations a month, free egress | Storage $0.015 per GB-month, rising to $0.0185 (pay-as-you-go subscriptions started before 1 January 2027 keep $0.015 until 15 March 2027) | **Free during the build** (the test data is 12 MB; a Growth account adds about 0.8–0.9 GB a month later). Create the subscription before 1 January to keep the lower price until March. |
| **Domain** | Product URL, sending domain, report links | — | At cost through Cloudflare Registrar (a .com was about $10–11 a year; other endings vary) | **Necessary** (B5). |
| **Resend** | Sign-in emails, invites, reports, alerts | Free: 3,000 emails a month, 100 a day, 3 domains | Pro $20 a month for 50,000 ($35 for 100,000) | **Free during the build and early pilots**; upgrade when daily sends approach 100. |
| **Sentry** | Errors on web and workers | Developer: 1 user, 5,000 errors, 1 uptime monitor | Team: $26 a month billed annually or $29 monthly; unlimited users, 50,000 errors | **Free during the build**; Team at launch if both of you need access or errors pass 5,000 a month. |
| **Uptime monitor** | Is the app up? | UptimeRobot Free (50 monitors, 5-minute checks; its current terms allow commercial use) or Sentry's included monitor | — | **Free.** |
| **Google Cloud (OAuth)** | "Sign in with Google" | Free | — | Free; brand verification for the app name and logo takes minutes to a few business days. |
| **Open-source tools** | Next.js, BullMQ, Redis, Playwright and Chromium, Drizzle, Vitest, React Email, Noto Sans Devanagari | Free | — | Free. |

### 5.3 Needed at or after launch

| Service | Used for | Free option | Paid price | Notes |
|---|---|---|---|---|
| **Razorpay** | INR subscriptions (cards, UPI AutoPay, e-mandates) | Test mode is free; no setup or annual fee | 2% per domestic payment plus 18% GST on the fee; international cards 3% plus GST; Subscriptions add about 0.99% | **Necessary** for INR. Razorpay also lists a 0% platform-fee offer for new merchants activating on or after 1 July 2026, with a ₹199 KYC fee: check the terms when you activate. Live keys need the website pages listed in B5. |
| **Stripe** | USD and GBP (if invited) | — | Check Stripe India's rates if invited | Invite-only for new Indian businesses. |
| **Paddle** | USD and GBP fallback, as merchant of record (collects and files sales tax and VAT) | — | 5% + 50¢ per transaction, no monthly fee | Only if Stripe does not come through and Razorpay International is not enough. Paddle takes on UK VAT and US sales tax for its fee. |
| **Razorpay International** | USD and GBP fallback on the same integration | — | 3% plus GST on international cards, plus the Subscriptions fee | Settles in about 7 business days; fewer billing features (per the requirements). |
| **Slack** | F7 alerts through our own Slack app | Creating and distributing a Slack app is free | — | Needed from week 6. |
| **Vercel second seat, Sentry Team, Resend Pro** | More users, errors or email | — | $20, $26–29, $20 a month | Upgrade on need, not by date. |

### 5.4 Postponed or optional

| Service | Why it might be needed | Price (as given in the requirements, checked 7–8 December) | When |
|---|---|---|---|
| Oxylabs or Decodo | A tested backup for ChatGPT data if DataForSEO fails (risk rated low likelihood) | Oxylabs from $0.50 per 1,000 results on small plans; Decodo $0.50–$1.50 per 1,000 requests on small plans | After launch; validate with a free trial before paying. |
| Browserless | Hosted PDF rendering, only if our Chromium workers struggle | From $25 a month | Only if needed. |
| Bright Data Web Unlocker, ScrapingBee, Firecrawl | Alternative page-fetch fallbacks | Web Unlocker $1.50 per 1,000 with 5,000 free a month; ScrapingBee from $19; Firecrawl from about $16 | Not planned: DataForSEO Content Parsing is the chosen fallback. |
| DataForSEO AI keyword data | Grounding audit questions in search demand | $0.01 a task + $0.0001 a keyword | Phase 2 (per F1). |
| WhatsApp Business API, Teams, SMS | More alert channels | Paid per conversation (WhatsApp) | Phase 2 (per F7). |

### 5.5 Professional services (not in the report's cash estimate)

Company and GST registration, the LUT, legal drafting of the terms and privacy policy (DPDP), and a chartered accountant's review of the invoice template. These are quote-based and were not priced here.

### 5.6 Cost summary

| | Report estimate | Lean path (same stack) |
|---|---|---|
| **Build cash, about 9 weeks** | $555–1,420 | About $370–420 on Claude Max, or $580–630 on Claude Ultra, plus up to $200 of capped usage credits if a heavy week needs them |
| **Monthly running cost before the first customer** | About $533 ($173 hosting and services + $208 Claude Ultra and GitHub + $152 for 200 audits) | About $360 on Max or $460 on Ultra (about $103 hosting and services + $108–208 Claude and GitHub + the same $152 of audits) |

How the lean build figure is made: Claude Max at $100 (or Ultra at $200) for about 2.1 months; GitHub Team $17; Vercel Pro with one deploying seat $42; Supabase free until week 5, then Pro with Small compute for about a month ($40); Railway Hobby until week 5, then Pro (about $45 in all); domain about $12; DataForSEO $0–50 depending on your current balance; Gemini, Sentry, Resend, R2 and uptime monitoring on free tiers. Variable costs after launch are unchanged from the report: about $0.0017 a tracked answer and $0.76 a 20-question audit.

---

## Sources

- Requirements: [Phase 1 Implementation Report](https://claude.ai/artifact/1MLhBg4t5iHDvWWCH6dyU3), [Phase 1 Data Readiness Review](https://claude.ai/artifact/NJBHrTgK912T1ygvuGTwpq), [AEO Platform Strategy](https://claude.ai/artifact/2PPuKGJKDrzgfMtmtRRzDq), [Demo report](https://claude.ai/artifact/JfzUuPbRoMqLZKB6TLGFou)
- Anthropic: [API pricing](https://platform.claude.com/docs/en/about-claude/pricing), [Claude plans](https://claude.com/pricing), [API credits for subscribers](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers)
- DataForSEO: [LLM Scraper pricing](https://dataforseo.com/pricing/ai-optimization/llm-scraper), [AI Mode pricing](https://dataforseo.com/pricing/serp/google-ai-mode-serp-api), [Organic SERP pricing](https://dataforseo.com/pricing/serp/google-organic-serp-api), [OnPage pricing](https://dataforseo.com/pricing/on-page/onpage-api), [Pricing overview, $50 minimum and $1 trial](https://dataforseo.com/pricing)
- Hosting: [Vercel Pro](https://docs.vercel.com/docs/plans/pro-plan), [Vercel fair use (Hobby is non-commercial)](https://vercel.com/docs/limits/fair-use-guidelines), [Supabase pricing](https://supabase.com/pricing.md), [Railway plans](https://docs.railway.com/pricing/plans), [Cloudflare R2 pricing](https://developers.cloudflare.com/r2/pricing), [Cloudflare Registrar](https://www.cloudflare.com/products/registrar/)
- Services: [Resend pricing](https://resend.com/pricing.md), [Sentry pricing](https://sentry.io/pricing), [GitHub pricing](https://github.com/pricing), [Gemini API pricing](https://aistudio.google.com/docs/pricing), [UptimeRobot free plan](https://uptimerobot.com/free-uptime-monitoring/)
- Payments: [Razorpay pricing](https://razorpay.com/blog/razorpay-payment-gateway-pricing-explained/), [Razorpay website details for activation](https://razorpay.com/docs/payments/dashboard/account-settings/business-website-details/), [Stripe India invite-only](https://support.stripe.com/questions/moving-to-invite-only-in-india), [Paddle pricing](https://www.paddle.com/pricing)
- Google sign-in: [OAuth brand verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification)
