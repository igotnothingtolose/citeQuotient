# Phase 1 development roadmap

**Prepared 12 December 2026.** This folder breaks the Phase 1 build into 16 steps, each with objectives, implementation details, dependencies, sample data, acceptance criteria, testing instructions and expected outcomes. It follows the *Phase 1 Implementation Report* (rev 130) without changes to scope; where the requirements leave a question open, the step says so instead of guessing.

The build takes about 9 weeks (7 to 12) with Claude writing the code and the two of you reviewing, as the requirements estimate. The steps follow the report's build plan: pipeline and metric layer first, screens built against the 360 stored answers from week 1, and three gates at weeks 4, 7 and 9.

## Files

| File | What it holds |
|---|---|
| `00-README.md` | This overview: step map, dependencies, timeline, gates, fixtures, definition of done |
| `01-pre-development-brief.md` | Blockers, what we need from you, technical decisions, third-party services and costs |
| `02-requirements-traceability.md` | Every requirement with an ID and the step that builds it |
| `step-01` … `step-16` | One file per development step |

When the repository exists, copy this folder to `docs/roadmap/` and point CLAUDE.md at it, so every Claude session starts from the same plan.

## Step map

| Step | Delivers | Weeks | Depends on | Gate | Effort (Claude / your review, from the report) |
|---|---|---|---|---|---|
| [01](step-01-foundations-and-delivery-workflow.md) Foundations and delivery workflow | Repo, CI, environments, secrets, monitoring, review workflow, fixtures in the repo | 1 | Brief items B1, B2, D11 | — | Shared platform: 82 h (63–98) / 68 h (53–82) across steps 01, 03–06 |
| [02](step-02-week1-data-validation.md) Week-1 data validation | 4-week repeat started, 10-minute audit timed, Hindi and mobile tests run | 1 (repeat runs 1–4) | 01 (Railway only) | G1 input | Part of the shared platform; about $4 of data |
| [03](step-03-accounts-workspaces-and-data-model.md) Accounts, workspaces and data model | Sign-in (3 methods), workspaces, roles, invites, RLS, core schema, app shell | 1–2 | 01 | — | Shared platform |
| [04](step-04-collection-pipeline.md) Collection pipeline | DataForSEO adapters for 4 engines, queues, pingbacks, raw storage, shared answers, page fetcher | 1–2 | 01, 03 | — | Shared platform |
| [05](step-05-extraction-and-llm-choice.md) Extraction and LLM choice | Alias matcher, LLM pass, sentiment and phrases, source classification, week-1 model test, accuracy gates | 2–3 | 04, founder labels | G1 | Shared platform |
| [06](step-06-metric-layer.md) Metric layer | One set of functions for every number: metrics, ranges, intervals, verdicts, labels | 2–3 | 05 (02 for noise data) | G1 input | Shared platform |
| [07](step-07-guided-onboarding-and-plans.md) Guided onboarding and plans | Sign-up flow, trial, validated project setup, aliases, facts sheet, prompts, plan limits as data, pilot plan | 1–2 | 03, 04, 05 | G2 input | Part of F8: 22 h (18–27) / 19 h (15–22), shared with step 15 |
| [08](step-08-f2-tracking.md) F2 Tracking | Scheduler, checks, overview, prompt table, brand descriptions, branded panel, client switcher, all-clients screen | 3–4 | 04, 05, 06, 07 | G1 input | 28 h (21–33) / 23 h (18–28) |
| [09](step-09-f3-evidence.md) F3 Evidence | Evidence cards, sanitised rendering, highlighting, source table, run comparison, permalinks | 3–4 | 04, 05, 06 | — | 10 h (9–14) / 9 h (7–11) |
| [10](step-10-f1-instant-audit.md) F1 Instant audit | 10-minute audit, report page and PDF, report rendering engine | 3–4 | 04, 05, 06, 07 | G1 | 28 h (23–32) / 24 h (19–27) |
| [11](step-11-f4-competitor-gaps.md) F4 Competitor gaps | Who-wins matrix, per-rival view, client labels, new-brand queue | 5–6 | 06, 08, 09 | — | 12 h (10–16) / 10 h (9–12) |
| [12](step-12-f5-source-gaps-and-fixes.md) F5 Source gaps and fixes | Cited-site labels, verified gap pages, site checks, fix list, briefs, "Won" | 5–6 | 04, 05, 06, 07, 08, 09 | — | 22 h (18–26) / 18 h (15–22) |
| [13](step-13-f6-client-reports.md) F6 Client reports | Weekly and monthly white-label reports, narrative checks, delivery, archive, live client view | 5–6 | 06, 08–12 | G2 | 19 h (15–24) / 16 h (13–19) |
| [14](step-14-f7-alerts.md) F7 Alerts | Three rules, bundling, email and Slack, settings, learning state | 6–7 | 02, 06, 07, 08, 11 | G2 input | 8 h (6–10) / 7 h (5–9) |
| [15](step-15-f8-billing-and-usage.md) F8 Billing and usage | Usage meter, limits, INR and USD/GBP billing, GST invoices, cancel, failed payments | 6–7, USD 8–9 | 03, 04, 07 | G3 | Part of F8 (with step 07) |
| [16](step-16-qa-security-and-launch.md) QA, security and launch | Browser tests, security review, load test, pilot fixes, launch checklist | 8–9 | All | G3 | 18 h (15–22) / 15 h (12–19) |
| | **Total** | **9 weeks** | | | **249 h (197–300) / 207 h (164–250)** |

## Dependencies

```mermaid
flowchart LR
  S01[01 Foundations] --> S02[02 Week-1 data tests]
  S01 --> S03[03 Accounts and data model]
  S01 --> S04[04 Collection pipeline]
  S03 --> S04
  S04 --> S05[05 Extraction]
  S05 --> S06[06 Metric layer]
  S02 -. 4-week repeat .-> S06
  S03 --> S07[07 Onboarding and plans]
  S04 --> S07
  S05 --> S07
  S06 --> S08[08 F2 Tracking]
  S07 --> S08
  S05 --> S09[09 F3 Evidence]
  S06 --> S09
  S06 --> S10[10 F1 Audit]
  S07 --> S10
  S08 --> S11[11 F4 Gaps]
  S09 --> S11
  S08 --> S12[12 F5 Source gaps]
  S09 --> S12
  S10 --> S13[13 F6 Reports]
  S11 --> S13
  S12 --> S13
  S08 --> S14[14 F7 Alerts]
  S11 --> S14
  S02 -. noise bands .-> S14
  S07 --> S15[15 F8 Billing]
  S04 --> S15
  S13 --> S16[16 QA and launch]
  S14 --> S16
  S15 --> S16
```

Steps 08, 09 and 10 can run side by side once 06 and 07 are in; so can 11, 12 and 13 after Gate 1. Step 02 runs in parallel from day 1 and does not wait for the pipeline.

## Timeline (from the report's build plan)

| Workstream | W1 | W2 | W3 | W4 | W5 | W6 | W7 | W8 | W9 |
|---|---|---|---|---|---|---|---|---|---|
| Claude: pipeline and platform | 01, 03, 04 | 03, 04, 05, 06 | 05, 06, 10 | 10 | 12 | 12 | | 16 | 16 |
| Claude: product screens | 03 shell, 07 | 07 | 08, 09 | 08, 09 | 11, 13 | 11, 13, 14, 15 | 14, 15 | 15 USD, pilot fixes | 15 USD, pilot fixes |
| Tests and data | 02 | repeat | repeat | repeat | | | | | |
| You: review and go-to-market | review; KYC, GST, Stripe invite | review; KYC, GST | review; KYC, GST | review | review; free audits | review; audits; pilots | review; audits; pilots | review; audits; pilots | review; audits; pilots |
| Gates | | | | **Gate 1** | | | **Gate 2** | | **Launch (Gate 3)** |

## Gates

| Gate | When | Pass criteria (from the requirements) | Evidence | Steps |
|---|---|---|---|---|
| **Gate 1** | End of week 4 | Tracked answers match the live checks within the agreed tolerance (decision D3); extraction passes the accuracy bar (95% precision and 90% recall per engine; 80% sentiment agreement); the audit finishes inside 10 minutes | Step 02 tolerance report; step 05 accuracy report; step 10 timing log of 3 real audits | 02, 05, 10 (with 04, 06, 08, 09 working) |
| **Gate 2** | End of week 7 | At least 3 pilot agencies set up; one client report has gone out | Pilot workspaces in production; the sent report in the archive with its delivery record | 07, 13 (with 08, 11, 12, 14) |
| **Gate 3** | End of week 9 | Billing, cancel and the usage meter work in both currencies; the security checklist is closed | Step 15 test log (INR and USD); step 16 security checklist signed off | 15, 16 |

If a gate fails, the step that owns the criterion is reopened before later steps continue; the requirements give a fallback for each known risk (Live mode for the audit, labelled Gemini numbers, Paddle for USD).

## Sample data and fixtures

The test data in `~/AEO /aeo-data-test` goes into the repo in step 01. The requirements' worked examples (the fictional Corvana CRM and Northlight Digital numbers) become test vectors.

| Fixture | From | Used in steps |
|---|---|---|
| 360 real DataForSEO answers, `{prompt}_{engine}_r{1-3}.json` (12.2 MB) | `output/raw/` | 04 adapter golden tests; 05 extraction scoring and model test; 06 metrics on real data; 08, 09, 10, 13 screens and reports |
| 30 prompts in 3 categories (agencies in Noida, CRM in India, skincare in India; English, Hinglish, Hindi) | `prompts.csv` | 02 repeat and Hindi test; 07 seed projects; 08 prompt table |
| 95 known brands with aliases | `brands.csv` | 05 seed alias list; 07 alias suggestions |
| Live checks of 6 prompts (4–5 December) | `live_checks.json` | 02 Gate 1 tolerance; 05 found and trusted scores |
| Per-answer and per-prompt results from the simple matcher | `output/results.csv`, `output/summary.csv`, `output/surface_overview.csv`, `comparison.csv` | 04 count checks; 05 baseline and candidate new brands (`names_to_review`) |
| DataForSEO Sandbox responses (dummy data) | `output_sandbox/raw/` | 04 contract tests only, never as real data |
| The test script | `run_test.py` | 02 weekly repeat; 04 reference for the TypeScript adapters |
| Founder labels: brands in the 360 answers and about 200 sentiment labels | Created in step 05 | 05 accuracy gates |
| 4-week repeat (30 Indian + 10 US + 10 UK prompts) | Created in step 02 | 06 ρ and noise bands; 08 trends; 11; 14 thresholds |
| Worked examples from the requirements (Corvana CRM, Northlight Digital) | Report tabs F1–F8 | 06 unit tests; acceptance fixtures in 08–15 |
| Demo report (audit pages 1–6, monthly pages 1–4) | Demo report artifact | 10 and 13 visual specification |

Two cautions travel with the data. Google answers for 8 of the 10 Noida agency prompts used a Noida city code, so treat them as parsing fixtures, not as country-level baselines. The DataForSEO data stays in the private repo: the requirements allow showing answers inside the app and reports, but not raw exports to third parties.

## Definition of done (every step)

1. Every requirement ID listed in the step is implemented, or recorded as an open question the founders have answered.
2. Work lands as small pull requests, each with tests; CI (type checks, lint, unit and integration tests) is green; a Vercel preview exists for UI changes.
3. The second Claude session has reviewed the pull request, and a founder has approved and merged it.
4. The step's acceptance criteria are all ticked, and its testing instructions have been run by a founder on staging.
5. CLAUDE.md and `docs/decisions.md` record any decision made during the step.
6. Production deploys, where the step has any, are approved by a founder.

## Conventions used in the step files

- Requirement IDs (for example `F2-11`) refer to `02-requirements-traceability.md`.
- Numbers in acceptance criteria come from the requirements' worked examples; where a test uses them, the expected value is written next to it.
- "Not checked", "no answer", "no AI Overview", "not enough runs" and "not enough mentions" are visible states, never zeros (requirement SP-35).
- Money is stored in minor units with its currency; times are stored in UTC; weeks run Monday to Sunday.
