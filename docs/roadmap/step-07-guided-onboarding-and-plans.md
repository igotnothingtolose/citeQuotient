# Step 07 — Guided onboarding and plans

| | |
|---|---|
| **Timeline** | Weeks 1–2 ("App shell and onboarding"); LLM suggestions land at the end of week 2 once step 05's interface exists; audit hand-offs connect when step 10 lands |
| **Depends on** | Step 03 (accounts and schema), step 04 (page fetcher), step 05 (LLM interface) |
| **Unblocks** | Steps 08 and 10 (projects and prompts to track and audit), step 12 (facts sheet), step 14 (facts for wrong-fact alerts), step 15 (plans), Gate 2 (pilot workspaces) |
| **Effort** | Part of F8: 22 h Claude (18–27) and 19 h review (15–22), shared with step 15 |
| **Gate** | Gate 2 input: pilot agencies can be set up |

## 1. Objective

Make setup impossible to get wrong: every domain and rival is validated, aliases and facts are suggested and confirmed, prompts start from the audit or from intent templates, and plan limits are real data that the product enforces. This is the setup error Pallix's QA found (rivals entered as paths, typos and social profiles), designed out.

## 2. Requirements covered

| ID | Requirement |
|---|---|
| F8-01 | Sign up with Google, magic link or email and password; create an agency or brand workspace; choose a plan or a 14-day trial with no card and one project, which starts with an audit |
| F8-02 | Domain check: DNS, HTTPS fetch following redirects, final domain recorded; status 200, a title, not parked; bot-protected accepted with a warning; parked blocked |
| F8-03 | Rivals get the same checks; host normalised with the path kept as a product page; typos flagged; social profiles rejected |
| F8-04 | Aliases suggested from the site title, brand name and audit answers, plus LLM transliterations into Devanagari; the user confirms |
| F8-05 | Facts sheet pre-filled by an LLM from the site and confirmed by the user |
| F8-06 | Prompts imported from the audit or suggested by intent, with schedule and language |
| F8-08 | Hard limits on projects, prompts and audits; at 100%, tracking keeps running but new prompts and audits wait; block with an upgrade prompt (enforcement here, meter in step 15) |
| F8-17 | Onboarding edge cases: bot protection, parked domains, rival paths and social profiles, two agencies tracking one brand, free-plan abuse |
| F8-20 | Plans and limits held as data: Free audit, Brand, Agency Starter, Agency Growth, Agency Scale |
| G2 | Pilot agencies can be set up (pilot plan) |

## 3. Out of scope

Payments, invoices, the usage meter screen, upgrades and cancellation (step 15); the audit itself (step 10); the prompt screen's sensitivity display and branded re-marking (step 08).

## 4. Implementation details

### 4.1 Sign-up flow

Sign in (step 03) → choose **agency** or **brand** workspace → choose a plan, or start the **14-day trial** (no card, one project, which starts with an audit once step 10 lands) → guided project setup. Billing country is captured here because currency follows it (step 15).

### 4.2 Guided project setup

| Stage | What happens | Rules |
|---|---|---|
| **Domain** | DNS lookup, then an HTTPS fetch that follows redirects and records the final domain | Must be a real site: status 200, a `<title>`, not a parked or placeholder page (parking-provider signatures, "domain for sale" text, near-empty pages). Several own domains are allowed (country sites and redirects all count as the client's). A site behind bot protection is accepted with a warning, since DNS shows it exists. A parked domain is blocked with a clear message. |
| **Rivals** | The same checks for each rival | "rivalco.com/crm" is normalised to the host and the path kept as a product page; a domain that does not resolve is flagged as a likely typo; Instagram, Facebook, LinkedIn, X and YouTube profile links are rejected as domains with a message. |
| **Aliases** | Suggestions from the site title, the brand name and, when an audit ran, the names found in its answers; the LLM adds Devanagari transliterations | Nothing is saved until the user confirms; the same for each rival's aliases. Context words can be added for generic names. |
| **Facts sheet** | The fetcher reads the home, about and pricing pages; the LLM pre-fills prices, plans, locations, services and founding year | Each fact is confirmed or edited by the user and stored with its source (website or user). |
| **Prompts** | Imported from the audit's questions when one exists, or suggested by intent (discovery, comparison, problem, price, brand) from category templates | Each prompt gets a schedule (weekly by default; daily only on Growth, up to 30) and a language. Prompts are marked branded on save by the alias rule (built with step 08). |

### 4.3 Plans as data

A `plans` table holds prices and limits so pricing can change without code (brief, decision D2). Initial rows come from the strategy doc's plan table, which the requirements cite:

| Plan | Price a month (excl. GST) | Projects | Prompts | Daily prompts | Audits a month | White-label | Notes |
|---|---|---|---|---|---|---|---|
| Free audit | ₹0 / $0 | — | — | — | 3 | No (our branding) | No tracking |
| Brand | ₹2,999 / $39 | 1 | 25 | — | — | — | Weekly checks |
| Agency Starter | ₹9,999 / $119 | 5 | 100 | — | 10 | Yes | |
| Agency Growth | ₹24,999 / $299 | 15 | 300 | 30 | 15 | Yes | Alerts listed under this plan in the strategy table (decision D14) |
| Agency Scale | Custom | 40+ | Custom | Custom | Custom | Yes | API and custom report domains are Phase 2; handled as a manual deal |
| Trial | Free for 14 days | 1 | Plan default | — | Starts with 1 audit | — | No card |
| Pilot (proposal, D10) | Free for 30 days | 3 client projects | Starter limits (proposal) | — | Starter limits (proposal) | Yes | Admin-only; from the strategy doc's 30-day pilot |

GBP prices are not defined anywhere yet (gap G3); the table has a GBP column left empty until you set them.

### 4.4 Enforcing limits

Creating a project or prompt, or starting an audit, checks the plan: at the limit, the action is blocked with an upgrade prompt that explains the gate (for example "2 audits left this month"). Tracking of existing prompts never stops because a limit is reached (F8-08). The meter screen, warnings at 80% and 100% and the projection come in step 15.

### 4.5 Free-plan abuse controls

Email verification before the first audit (step 03), one free workspace per email domain, and rate limits on free audits per account and per audited domain (F8-17, F1-17). For public email providers such as gmail.com, "one per email domain" would block everyone after the first sign-up, so this step applies it per verified address there and per domain for company addresses. Confirm this reading.

### 4.6 Pilots and the admin console

A founders-only admin page creates a workspace on the pilot plan for an agency, extends trials, changes plans by hand, and shows each workspace's usage. Pilot workspaces carry the agency's white-label branding (step 13). Gate 2 needs at least 3 by the end of week 7.

### 4.7 Two agencies, one brand

Allowed. Workspaces never share customer data; when both track an identical prompt in the same hour, the answer is fetched once and reused, and neither agency can see the other (F8-17, SP-16).

### 4.8 Trial end

The requirements define the trial's start but not its end. Proposal: on day 14 tracking pauses with data kept and the workspace is asked to choose a plan, mirroring the failed-payment pause in step 15. Confirm.

## 5. Sample data used

- Real company domains from the three test categories in `brands.csv` (CRM vendors, skincare brands, Noida agencies) for domain-check tests, including ones that redirect between country sites.
- `brands.csv` aliases as the expected output for alias suggestions on those brands, with Devanagari transliterations checked by you.
- `prompts.csv` as intent examples for the prompt templates (discovery, comparison, problem, price, brand across English, Hinglish and Hindi).
- Hand-made fixtures for parked domains, social-profile rivals and a rival typed with a path.

## 6. Dependencies

- **Needs:** steps 03, 04 and 05; step 10 for the audit hand-off (trial start and prompt import).
- **Provides:** validated projects, rivals, aliases, facts and prompts; plan limits; pilot workspaces.

## 7. Acceptance criteria

- [ ] A new user can complete sign-up → workspace type → trial or plan → project setup on staging.
- [ ] Domain tests: a live site passes and records its final domain after a redirect; a parked domain is blocked with a message; a bot-protected site is accepted with a warning; an unresolvable domain is rejected.
- [ ] Rival tests: "rivalco.com/crm" becomes host `rivalco.com` with product page `/crm`; an Instagram URL is rejected; a misspelt domain is flagged.
- [ ] Alias suggestions for five brands from `brands.csv` include their listed aliases; Devanagari suggestions are present and only saved after confirmation.
- [ ] The facts sheet is pre-filled from a real site and every fact shows its source.
- [ ] Prompt suggestions cover all five intents; daily schedules are offered only on Growth and capped at 30.
- [ ] Limits: a 6th project on Agency Starter and a 101st prompt are blocked with an upgrade prompt; tracking of existing prompts continues.
- [ ] Free-plan controls: a second free workspace from the same company domain is refused; free audits are rate-limited.
- [ ] An admin can create a pilot workspace with 3 client projects and white-label enabled.
- [ ] The `/pricing` page renders from the plans table.

## 8. Testing instructions

1. Run the onboarding test suite (`pnpm test --filter onboarding`), which uses recorded HTTP fixtures for the domain and rival cases.
2. On staging, set up one project for a real CRM vendor from `brands.csv`; review the alias and fact suggestions together and note anything wrong.
3. On a seeded Agency Starter workspace with 5 projects, try to add a sixth; confirm the message and that existing checks still run.
4. Create a pilot workspace from the admin page and sign in as its owner.

## 9. Expected outcomes

Projects start clean: real domains, normalised rivals, confirmed aliases in both scripts, a confirmed facts sheet and sensible prompts. Plans and limits exist as data and are enforced. Pilot agencies can be set up for Gate 2.

## 10. Risks and open questions

- **D2 (prices, Free plan, GBP)** and **D14 (alerts on which plans)** change rows in the plans table, not code.
- **D10 (pilot terms)** and the trial-end behaviour (4.8) are proposals.
- **Per-domain free limit** reading for public email providers (4.5) needs your confirmation.
