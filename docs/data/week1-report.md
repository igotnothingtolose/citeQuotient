# Step 02 data report

The evidence from step 02's DataForSEO runs (step file section 4.8): timing, the repeat's coverage and model labels, the Hindi and mobile comparisons, the Gate 1 live check, DataForSEO's replies, and the recommendations for D3, D6 and D13. Claude updates it each week of the repeat from the files `pnpm week1` writes under `docs/data/` (`tools/week1/README.md`).

**Status on 14 Dec 2026: no live run yet.** Every live run waits for the founders' DataForSEO top-up (decision S02-01). The tables hold the stored 4 Dec 2026 baselines; rows marked "not run yet" fill in as runs come in.

## The runs

The founders run every command that calls DataForSEO (S01-04, S02-01).

| Run                 | Command                                                                                                                                                           | Answers | Planned cost                          | Status      | Results                    |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------------------------------- | ----------- | -------------------------- |
| Repeat, week 1      | `pnpm week1 repeat post --week 1`, then `fetch` and `report`                                                                                                      | 600     | $0.72                                 | Not run yet | `docs/data/repeat/week-1/` |
| Repeat, week 2      | The same with `--week 2`, on the same weekday                                                                                                                     | 600     | $0.72                                 | Not run yet | `docs/data/repeat/week-2/` |
| Repeat, week 3      | The same with `--week 3`                                                                                                                                          | 600     | $0.72                                 | Not run yet | `docs/data/repeat/week-3/` |
| Repeat, week 4      | The same with `--week 4`                                                                                                                                          | 600     | $0.72                                 | Not run yet | `docs/data/repeat/week-4/` |
| Audit timing, run 1 | `pnpm week1 timing run --run 1 --pingback-host https://pingback-staging.up.railway.app`                                                                           | 300     | $0.72, plus $0.004 a Live retry       | Not run yet | `docs/data/timing/run-1/`  |
| Hindi code          | `pnpm week1 hindi languages`, then `hindi post`, `fetch` and `report`                                                                                             | 144     | $0.17                                 | Not run yet | `docs/data/hindi/`         |
| Google on mobile    | `pnpm week1 mobile post`, then `fetch` and `report`                                                                                                               | 180     | $0.22                                 | Not run yet | `docs/data/mobile/`        |
| Gate 1 live check   | In week 3 or 4, the founders' check into `docs/data/gate1/live_checks_2.json`, then `pnpm week1 gate1 compare --week N --live docs/data/gate1/live_checks_2.json` | none    | Free on a repeat day; $0.09 otherwise | Not run yet | `docs/data/gate1/week-N/`  |
| **All**             |                                                                                                                                                                   | 3,024   | **$3.99**, plus Live retries          |             |                            |

**Spend against the plan.** The acceptance criterion is about $4 for the repeat and tests, plus $0.72 per extra timing run, within 20%. Actual spend, from the DataForSEO dashboard: not yet.

## 1. Audit timing (section 4.3, WK-01)

**Baseline: the stored 4 Dec run on the standard queue.** These are 360 tasks collected by `run_test.py fetch` polling every 60 seconds. Times are minutes:seconds from task_post to the fetch that collected each answer, so they are upper bounds (`pnpm week1 timing baseline`).

| Engine       | Answers | Median | 90th percentile | Longest | By minute 6  | By minute 9  |
| ------------ | ------- | ------ | --------------- | ------- | ------------ | ------------ |
| ChatGPT      | 90/90   | 1:53   | 1:58            | 2:00    | 90/90 (100%) | 90/90 (100%) |
| Gemini       | 90/90   | 2:03   | 2:08            | 4:27    | 90/90 (100%) | 90/90 (100%) |
| AI Overviews | 90/90   | 2:16   | 4:27            | 21:50   | 83/90 (92%)  | 83/90 (92%)  |
| AI Mode      | 90/90   | 0:36   | 2:18            | 2:19    | 90/90 (100%) | 90/90 (100%) |

On the standard queue, 7 AI Overview answers were not collected within 9 minutes; the slowest took 21:50. The priority queue and the minute-6 Live retry (F1-08) are what the timing run tests.

**Priority-queue audit, run 1.** Not run yet. It needs the pingback receiver deployed to Railway staging, with `REDIS_URL`, `PINGBACK_SECRET` and `TEST_ROUTES_TOKEN` set. Its `timing.md` (per engine: median, 90th percentile and longest time to ready, the share back by minutes 6 and 9, Live retries and their latency, the cost, and the projected audit) goes here.

## 2. The 4-week repeat (section 4.1, WK-02)

**Coverage per engine.** Answers collected out of tasks, from each week's `surface_overview.csv`.

| Week            | Posted (UTC)     | Prompts                                            | ChatGPT | Gemini | AI Overviews | AI Mode |
| --------------- | ---------------- | -------------------------------------------------- | ------- | ------ | ------------ | ------- |
| Stored baseline | 4 Dec 2026 17:53 | 30 Indian (Noida code on 8 for the Google engines) | 90/90   | 90/90  | 90/90        | 90/90   |
| 1               | Not run yet      | 50: 30 Indian, 10 US, 10 UK                        |         |        |              |         |
| 2               | Not run yet      | 50                                                 |         |        |              |         |
| 3               | Not run yet      | 50                                                 |         |        |              |         |
| 4               | Not run yet      | 50                                                 |         |        |              |         |

**Answers with sources, brands per answer and run-to-run consistency**, per engine and week:

| Week            | ChatGPT        | Gemini         | AI Overviews   | AI Mode        |
| --------------- | -------------- | -------------- | -------------- | -------------- |
| Stored baseline | 91%, 4.3, 0.65 | 76%, 4.1, 0.57 | 98%, 3.4, 0.54 | 99%, 3.3, 0.49 |
| 1               |                |                |                |                |
| 2               |                |                |                |                |
| 3               |                |                |                |                |
| 4               |                |                |                |                |

The stored figures are over each engine's 90 answers (30 prompts × 3 runs). Answers with sources: ChatGPT 82, Gemini 68, AI Overviews 88, AI Mode 89.

**Model labels seen.**

| Week            | ChatGPT | Gemini                     | AI Overviews  | AI Mode       |
| --------------- | ------- | -------------------------- | ------------- | ------------- |
| Stored baseline | gpt-6   | 4 Hydrogen, 3.5 Flash-Lite | None returned | None returned |
| 1 to 4          |         |                            |               |               |

DataForSEO returns no model label for the two Google engines. The stored Gemini answers came from two models: "4 Hydrogen" (79 answers) and "3.5 Flash-Lite" (11).

## 3. Hindi language code (section 4.4, WK-03)

**Not run yet.** First, `pnpm week1 hindi languages` reads each engine's free languages list. DataForSEO's documentation shows `hi` only in AI Mode's sample answer. A sample is not the full list, so only the lists themselves settle it. `hindi post` posts nothing unless all four engines list `hi`.

**Baseline: the stored `en` answers to the 12 Hindi and Hinglish prompts.** Answer language is read roughly: Devanagari, Hinglish (Hindi in Latin letters) or English (S02-06).

| Engine       | Hindi prompts (9 answers) | Hinglish prompts (27 answers) |
| ------------ | ------------------------- | ----------------------------- |
| ChatGPT      | 9 Devanagari              | 26 Hinglish, 1 Devanagari     |
| Gemini       | 9 Devanagari              | 27 Hinglish                   |
| AI Overviews | 9 Devanagari              | 27 Hinglish                   |
| AI Mode      | 9 Devanagari              | 16 Hinglish, 11 Devanagari    |

With `en`, every engine already answers Hindi-script prompts in Devanagari, and mostly answers Hinglish prompts in Hinglish. Gemini's missing sources are worst on these prompts. Gemini answers without sources:

- Hinglish prompts: 10 of 27;
- Hindi prompts: 3 of 9;
- English prompts: 9 of 54.

**The comparison** (`docs/data/hindi/hindi_comparison.md`) goes here once the run is in. Per engine and prompt language it covers:

- answers collected and present;
- the answer language;
- brands per answer, and the share of the `en` brands also found;
- answers with sources, and the share of cited sources kept;
- errors and model labels.

The side-by-side reading of three answers (testing instruction 4) is noted here too.

## 4. Google engines on mobile (section 4.5, WK-04)

**Not run yet.** The desktop baseline is the stored 4 Dec answers to the 30 Indian prompts:

| Engine       | Answer present                    | With sources | Brands per answer | Run-to-run consistency |
| ------------ | --------------------------------- | ------------ | ----------------- | ---------------------- |
| AI Overviews | 90/90 (an AI Overview every time) | 98%          | 3.4               | 0.54                   |
| AI Mode      | 90/90                             | 99%          | 3.3               | 0.49                   |

The comparison (`docs/data/mobile/mobile_comparison.md`) goes here once the run is in. Per engine it covers:

- AI Overview presence;
- brands per answer, and the share of desktop brands kept;
- answers with sources, and the share of cited sources kept;
- errors.

## 5. Gate 1 live-check comparison (section 4.6, G1)

**The readiness review's figures, reproduced from the stored answers and `live_checks.json`** (testing instruction 5; `docs/data/gate1/stored-2026-12-04/`):

| Engine       | Found       | Trusted      | Answers with sources | Run-to-run consistency |
| ------------ | ----------- | ------------ | -------------------- | ---------------------- |
| ChatGPT      | 33/35 = 94% | 18/19 = 95%  | 91%                  | 0.65                   |
| Gemini       | 22/37 = 59% | 11/13 = 85%  | 76%                  | 0.57                   |
| AI Overviews | 20/27 = 74% | 14/14 = 100% | 98%                  | 0.54                   |
| AI Mode      | 21/27 = 78% | 7/8 = 88%    | 99%                  | 0.49                   |

"Found": of the brands seen live, the share the API returned in at least one of its 3 runs. "Trusted": of the brands the API returned in all 3 runs, the share also seen live. Both are computed as `run_test.py compare` computes them.

**The new check, in week 3 or 4: not done yet.** The founders check A01, A03, A07, B01, B04 and C01 in signed-out browsers from India, one ask per engine, on the day a repeat week is posted (or on another day, with the Gate 1 capture). They record the brands in `docs/data/gate1/live_checks_2.json`. The comparison, with D3's tolerance once agreed, goes here.

## 6. DataForSEO's replies (section 4.7, WK-06)

The three approved emails are in `docs/data/dataforseo-emails.md`. Replies are recorded in `docs/decisions.md` as they arrive.

| Question                                                              | Sent    | Reply |
| --------------------------------------------------------------------- | ------- | ----- |
| 1. Why 24% of Gemini answers show no sources                          | Not yet |       |
| 2. What counts toward the duplicate-task limit (error 40205)          | Not yet |       |
| 3. Written confirmation of display in the app and white-label reports | Not yet |       |

## 7. Recommendations

Each recommendation is written once its evidence is in.

| Decision                | Default now                                                         | Evidence                                                                               | Recommendation           |
| ----------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------ |
| D3 Gate 1 tolerance     | Proposal: each score at most 10 points below the readiness review's | The week 3 or 4 live check (section 5) and the repeat's week-to-week swing (section 2) | Waits for the live check |
| D6 Device               | Desktop at launch                                                   | Mobile against desktop (section 4); tracking both doubles Google costs                 | Waits for the mobile run |
| D13 Hindi language code | `en`, as in the test                                                | `hi` against `en` (section 3)                                                          | Waits for the Hindi run  |
