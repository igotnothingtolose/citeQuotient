# Step 16 — QA, security and launch

| | |
|---|---|
| **Timeline** | Weeks 8–9 ("Security, load test, launch"), with pilot fixes in parallel |
| **Depends on** | All earlier steps; pilot feedback from weeks 6–9 |
| **Unblocks** | Launch |
| **Effort** | 18 h Claude (15–22) and 15 h review (12–19), plus your security sign-off |
| **Gate** | **Gate 3:** security checklist closed (with step 15's billing checks) |

## 1. Objective

Launch with confidence: the main journeys covered by automated browser tests, a staging environment that mirrors production, a security review with every item closed and signed off by you, a load test at 25-agency volume, pilot feedback fixed without letting the scope grow, and a checked production cutover.

## 2. Requirements covered

| ID | Requirement |
|---|---|
| QA-01 | Automated browser tests |
| QA-02 | Staging environment and launch checklist |
| QA-03 | Security review; security checklist closed |
| QA-04 | Load test |
| QA-05 | Fixes from pilots, holding the scope |
| SP-32 | Security items verified: secrets, rotated keys, IP allow-list if possible, RLS, sanitised rendering, rate limits, audit log |
| SP-38 | Launch dependencies in place: terms and privacy policy, sending domain, payment accounts |
| G3 | Security checklist closed (billing half in step 15) |

## 3. Out of scope

New features. Anything pilots ask for that is outside Phase 1 goes to a Phase 2 backlog with the requirement it would change.

## 4. Implementation details

### 4.1 Automated browser tests (Playwright, against staging)

Sign-up and sign-in (three methods; Google through a test account), onboarding with domain and rival checks, an audit end to end on recorded fixtures, tracking screens and the client switcher, evidence cards, gaps and the new-brand queue, the fix list and "Won", report generation and delivery to a test inbox, the live client view, an alert to email, billing in provider test modes, and cancel with data export. They run nightly and before every production deploy.

### 4.2 Staging and the launch checklist

Staging mirrors production (same migrations, configuration and seeded fixtures; DataForSEO spend capped). The launch checklist:

- [ ] Production Supabase on Pro with daily backups, and a restore drill done once.
- [ ] Railway production on Pro; Vercel production domain; Cloudflare DNS.
- [ ] Sending domain authenticated (SPF, DKIM, DMARC) and warmed; Resend plan sized to the expected daily volume.
- [ ] Sentry alerts and uptime monitors pointed at both of you.
- [ ] DataForSEO: auto-recharge, balance alert, duplicate-task cap, IP allow-list if Railway gives fixed outbound addresses.
- [ ] Payments live: Razorpay KYC complete and live keys set; the USD rail approved; the CA-approved invoice template in use.
- [ ] Legal pages live: terms, privacy policy (DPDP and the reuse of identical answers), refund and cancellation, contact, pricing.
- [ ] Google sign-in brand verification complete.
- [ ] DataForSEO's written confirmation on white-label display filed.
- [ ] Runbooks written: incident response, DataForSEO outage, LLM outage, payment webhook failure, data-deletion request, leaked-key rotation.
- [ ] Production keys held only by the two of you.
- [ ] Go/no-go meeting held against the three gates.

### 4.3 Security review

| Area | Check |
|---|---|
| Isolation | RLS on every table, re-run across all tables; the service key only on workers; admin pages limited to founders |
| Secrets | Rotated DataForSEO password; all secrets only in Vercel, Railway and GitHub settings; gitleaks clean history; production keys held by founders |
| Web | Sanitiser suite green (XSS); strict content-security headers; CSRF protection on state-changing routes; rate limits on sign-in, audits and public links |
| Page fetcher (server-side request forgery) | Domains supplied by users cannot reach private, loopback or cloud-metadata addresses; redirects re-checked; size and time caps enforced |
| Public links | Tokens of at least 128 bits; expiry honoured; passcodes hashed; revoked links dead; view counting does not leak data |
| Uploads | Logos limited to PNG, JPEG or WebP (or SVG sanitised), size-checked |
| Webhooks | Razorpay, Stripe or Paddle and Slack signatures verified; replays rejected |
| LLM paths | Prompt-injection fixtures pass for answers and fetched pages; strict JSON; no tools |
| Data rules | No raw answers or JSON in any export (automated check); DPDP consent, export and deletion flows work; audit log covers billing and deletions |
| Dependencies | Dependency audit clean or accepted with a note |
| Backups | Restore from backup into a scratch project succeeds |

You sign off the completed checklist; it is one of Gate 3's two criteria.

### 4.4 Load test

Simulated at about 25 agencies' volume, using DataForSEO's Sandbox, recorded fixtures and a mocked LLM so it costs nothing: about 1–1.5 million jobs a month (about 3 jobs per answer); a Growth account's 28,429 answers a month (about 285 submit calls and 28,429 fetches); 10 audits at once (2,400 priority tasks); a burst of 50 PDFs on the 1 GB worker; a month of parsed answers against Supabase's 8 GB disk. Measured: queue delay, failure rate, audit time, PDF time and database growth, with fixes where a limit is near.

### 4.5 Pilot fixes and holding the scope

Pilot feedback is triaged against requirement IDs. Fixes inside Phase 1 are made; requests outside it (client logins, custom report domains, integrations, an API, brand-voice drafts, more alert channels, a report builder) go to the Phase 2 backlog, as the requirements' "hold the scope" principle says.

### 4.6 Cutover

Production migrations applied from `main` with your approval; DNS switched; paid tiers started where the brief defers them to launch; pilot workspaces moved from staging if they ran there; first production audit and first weekly check watched in the admin view.

## 5. Sample data used

The full fixture set (the 360 answers, the repeat weeks, the requirements' worked examples) drives the browser tests and the load test; the DataForSEO Sandbox responses give realistic shapes at zero cost.

## 6. Dependencies

- **Needs:** steps 01–15; pilot feedback; your sign-off; the launch accounts in brief section 2.2.
- **Provides:** a launched product.

## 7. Acceptance criteria

- [ ] Browser tests cover every journey in 4.1 and pass on staging two nights running.
- [ ] Every launch-checklist item in 4.2 is ticked.
- [ ] Every security-review row in 4.3 is closed, and you have signed the checklist.
- [ ] Load-test report shows queue delay, failure rate, audit time and PDF time within agreed limits at 25-agency volume, with any fixes made.
- [ ] Pilot feedback is triaged; Phase 1 fixes merged; out-of-scope requests logged in the Phase 2 backlog.
- [ ] **Gate 3** passed together with step 15's billing evidence.

## 8. Testing instructions

1. `pnpm e2e --env staging` and read the report.
2. Walk the security checklist with Raghav; try the fetcher against `http://169.254.169.254/` and a private address; try an expired and a revoked public link.
3. Run `pnpm load:test --profile agencies-25` and review the results together.
4. Do the backup-restore drill into a scratch Supabase project.

## 9. Expected outcomes

A tested, reviewed and load-checked product in production, with paid plans live, legal pages up, monitoring in place and a clear backlog for Phase 2.

## 10. Risks and open questions

- **Scope creep from pilot feedback** is the main risk in this step (requirements); the backlog rule is the guard.
- **Load-test limits** (acceptable queue delay, audit time under load) need agreeing before the test.
