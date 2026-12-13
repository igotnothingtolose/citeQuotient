# Step 02 — Week-1 data validation

| | |
|---|---|
| **Timeline** | Week 1 for the one-off tests; the 4-week repeat runs weeks 1–4 (lane "Tests and data") |
| **Depends on** | Step 01's Railway staging environment and pingback skeleton; the rotated DataForSEO key |
| **Unblocks** | Step 04 (pingback and priority settings), step 06 (ρ and noise bands), step 10 (straggler timings), step 14 (σ for alerts), Gate 1 |
| **Effort** | Part of the Shared platform estimate; about $4 of DataForSEO data |
| **Gate** | Gate 1 inputs: audit timing and the live-check tolerance |

## 1. Objective

Close the open data questions in week 1 so the build never waits on them. Start the 4-week repeat on day one, because noise thresholds need four weekly runs before "real change" verdicts and share-of-voice alerts can be trusted. Time a real 25-question audit on the priority queue. Test the Hindi language code and the Google engines on mobile. Record everything in one data report that later steps read.

## 2. Requirements covered

| ID | Requirement |
|---|---|
| WK-01 | Time a 25-question audit on the priority queue with pingbacks from a cloud server, to the last answer |
| WK-02 | Start the weekly repeat on day one: 30 Indian prompts plus 10 US and 10 UK prompts, for 4 weeks |
| WK-03 | Run the Hindi and Hinglish prompts with the Hindi language code |
| WK-04 | Run the Google engines on mobile for 30 prompts and decide the device |
| WK-06 | Chase DataForSEO on Gemini sources and duplicate tasks; get written confirmation on white-label display |
| G1 | Gate 1 inputs: the audit timing and the live-check comparison used for the agreed tolerance |

## 3. Out of scope

The production pipeline (step 04) and the extraction model test (step 05). This step uses the existing `run_test.py` and a minimal pingback receiver so it can start on day one.

## 4. Implementation details

### 4.1 The 4-week repeat (starts day 1)

- **Prompts:** the 30 prompts in `fixtures/dataforseo-2026-12-04/prompts.csv`, plus 10 US and 10 UK prompts in a new `prompts_us_uk.csv`. Claude drafts the 20 new prompts in the same format (id, category, language, prompt, location code); you approve them on day 1. Suggestion: mirror the CRM and skincare categories where they fit those markets.
- **Settings:** country level for every engine, matching Phase 1 production: India 2356, US 2840, UK 2826. (The original test used a Noida city code for most Noida prompts on the Google engines; the repeat uses the country code so the noise bands describe production.) Language code `en` as in the original test, until decision D13. Desktop. Standard queue. 3 runs. All 4 engines.
- **How:** `tools/run_test/run_test.py post`, `fetch`, `report`, run on the same weekday each week for 4 consecutive weeks. The script polls, so it needs no pingback endpoint. Each week's raw files go to the staging R2 bucket under `repeat/week-N/`; only the CSV summaries are committed. Step 04's importer later loads every raw file into the database.
- **Volume and cost:** 30 Indian prompts × 4 engines × 3 runs × 4 weeks = 1,440 answers ($1.73); 20 US and UK prompts × 4 × 3 × 4 = 960 answers ($1.15).
- **Why it cannot slip:** step 06 estimates ρ (how alike the 3 runs are) and σ_repeat (the normal week-to-week swing) per engine from these four weeks; F2's change verdicts and F7's share-of-voice rule depend on both.

### 4.2 Minimal pingback receiver

Deploy `apps/pingback` to Railway staging with one route that DataForSEO calls when a task finishes (the pingback URL carries `$id` and `$tag` placeholders that DataForSEO fills in). It checks a secret token in the URL, answers 200 within 10 seconds, records the receive time and pushes the task id onto a queue for fetching. Step 04 hardens this into the production receiver.

### 4.3 Priority-queue audit timing (the Gate 1 risk)

- **Questions:** 25 buyer questions for one real brand from the CRM category in `brands.csv`, drafted by Claude across the five intents, reviewed by you.
- **Submit:** 25 questions × 4 engines × 3 runs = 300 tasks on the priority queue, in 3 calls of up to 100 tasks, each tagged (question, engine, run) and carrying the pingback URL.
- **Measure:** for every task, submit time, pingback time and fetch-complete time. Report per engine: median, 90th percentile and longest time to ready; the share of answers back by minute 6 and by minute 9.
- **Straggler drill:** at minute 6, re-request any missing answer in Live mode and time it, as F1's straggler rule requires.
- **Output:** projected audit time under the straggler rule, and the cost: 300 × $0.0024 = $0.72, plus $0.004 for each Live re-request.
- One run is required; two more at other times of day are worth $0.72 each if the first is close to the limit.

### 4.4 Hindi language code test

The 12 Hindi and Hinglish prompts (A07–A10, B07–B10, C07–C10) with DataForSEO's Hindi language code on all 4 engines, 3 runs: 144 answers, about $0.17 (the readiness review budgeted about 120). Check each endpoint's supported-languages list first. Compare against the stored `en` answers for the same prompts: answer script and language, brands found (with `run_test.py report`), sources present, and any errors. Recommend a choice for decision D13.

### 4.5 Google engines on mobile

All 30 Indian prompts on AI Overviews and AI Mode with the mobile device setting where the endpoint accepts one: 30 × 2 engines × 3 runs = 180 answers, about $0.22. Compare AI Overview presence, brands and sources against desktop. Recommend a choice for decision D6 (the requirements' default is desktop at launch, since tracking both doubles Google costs).

### 4.6 Live-check comparison for Gate 1

In week 3 or 4, you repeat the manual live check of the same 6 prompts (A01, A03, A07, B01, B04, C01) in signed-out browsers from India, one ask per engine, recording brands in `live_checks_2.json` in the same format as `live_checks.json`. The same day, the pipeline captures those prompts. Claude computes, per engine, "found" (brands seen live that the API caught in at least one of 3 runs) and "trusted" (brands the API returned in every run that also appeared live), exactly as `run_test.py compare` does. These numbers are measured against the tolerance you agree (decision D3) for Gate 1.

### 4.7 Questions for DataForSEO (founder task)

Email support and keep the written replies in `docs/decisions.md`:

1. Why 24% of Gemini answers show no sources (follow up the existing ticket).
2. What counts toward the hourly duplicate-task limit (error 40205): do 3 runs of one prompt in the same hour count, and does the same prompt for two customers?
3. Written confirmation that captured answers may be shown inside the app and in white-label client reports, with no raw exports.

### 4.8 The data report

`docs/data/week1-report.md`, updated weekly during the repeat: timing tables, Hindi and mobile comparisons, repeat coverage per engine per week, model labels seen, DataForSEO's replies, and the recommendations for D3, D6 and D13.

## 5. Sample data used

`prompts.csv` and `run_test.py` (the repeat and the Hindi test); `brands.csv` (questions for the timing test and brand matching in comparisons); `live_checks.json` (format and baseline for the Gate 1 comparison); the stored answers (the `en` baseline for the Hindi comparison and the desktop baseline for mobile).

## 6. Dependencies

- **Needs:** step 01 (Railway staging, R2 staging, secrets); your approval of the 20 new prompts and the 25 audit questions; your time for the live check (about 1–2 hours).
- **Provides:** pingback and priority-queue facts for step 04; timings for step 10; four weeks of repeat data for steps 06, 08, 11 and 14; inputs to decisions D3, D6 and D13.

## 7. Acceptance criteria

- [ ] Repeat week 1 posted on day 1 or 2 for all 50 prompts × 4 engines × 3 runs (600 answers); weeks 2–4 follow on the same weekday.
- [ ] Each week's raw files are in R2 staging and the CSV summary is committed.
- [ ] Pingback receiver on staging answers within 10 seconds and logs every pingback.
- [ ] Timing report shows, per engine, median, 90th percentile and longest time to ready, the share back by minute 6 and 9, Live re-request latency and the total cost.
- [ ] Hindi-code test complete (144 answers) with a written recommendation for D13.
- [ ] Mobile test complete (180 answers) with a written recommendation for D6.
- [ ] Gate 1 live-check comparison computed per engine (found and trusted) from `live_checks_2.json`.
- [ ] DataForSEO's three replies recorded in `docs/decisions.md` (or chased again with dates noted).
- [ ] DataForSEO spend for this step matches the plan (about $4 for the repeat and tests, plus $0.72 per extra timing run) within 20%.

## 8. Testing instructions

1. After posting repeat week 1, run `run_test.py fetch` until done, then `report`; open `summary.csv` and check every prompt has 3 of 3 runs on every engine, or a recorded error.
2. Hit the staging pingback URL with a fake id and the wrong token: it must return 401 and enqueue nothing. With the right token: 200 and one queued item.
3. For the timing test, compare the timing report's task count (300) with the DataForSEO dashboard's task log and cost.
4. Spot-check three Hindi-code answers against their `en` counterparts by reading them side by side.
5. Re-run the Gate 1 comparison script on the original `live_checks.json` and the stored answers: it must reproduce the readiness review's figures (ChatGPT 94% / 95%, Gemini 59% / 85%, AI Overviews 74% / 100%, AI Mode 78% / 88%) before it is trusted on the new check.

## 9. Expected outcomes

The 4-week repeat is running from day one; the 10-minute audit risk is measured, not guessed; the Hindi code and device decisions have evidence; Gate 1's tolerance check has a method and a baseline.

## 10. Risks and open questions

- **If the priority queue is slow** (most answers not back by minute 6), the straggler rule is the fallback; if Live re-requests also miss minute 9, raise it before step 10 starts: options in F1 include Live mode for everything ($0.96 an audit).
- **D3 tolerance** must be agreed before the week-4 comparison is read.
- **D5 (daily prompts once or 3 times a day)** is also a week-1 decision in the readiness review; it changes step 08's scheduler.
