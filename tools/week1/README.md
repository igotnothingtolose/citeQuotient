# Step 02 week-1 data validation tools

`pnpm week1` runs the DataForSEO side of step 02 (`docs/roadmap/step-02-week1-data-validation.md`): the 4-week repeat, the audit timing test, the Hindi code and mobile tests, and the Gate 1 live-check comparison. It is a TypeScript port of `tools/run_test/run_test.py` (decision S02-03).

- **Same files.** Each run gets `tasks.json`, `raw/<prompt>_<engine>_r<run>.json` and the three report CSVs, as `run_test.py` writes them. Over the 360 stored answers, its report writes the same `results.csv` and `surface_overview.csv` bytes as the Python script. `summary.csv` differs only in the order of tied counts: Python's order is random there, and the port uses the order brands first appear.
- **What it adds:** the settings `run_test.py` cannot send. Those are country-level codes for the US and UK on every engine, the Hindi language code, the mobile device, and the priority queue with pingbacks.

Only the founders run commands that call DataForSEO (decisions S01-04 and S02-01). Tests never do: they use the stored fixtures and fake calls, and the test set-up blocks the network.

Each run's committed results land in `docs/data/`. Claude writes them up each week in `docs/data/week1-report.md`, the step's data report.

## Safety

- **Only `repeat post`, `hindi post`, `mobile post`, `gate1 post` and `timing run` spend credit.** Each prints the task count, the estimated cost and the balance, then waits for you to type `yes`. Each refuses when the balance is below the estimate. Every other command is free.
- **`hindi languages` is free but live.** It reads DataForSEO's languages lists, and so does the check `hindi post` makes first. Only the founders run it.
- **Credentials** come from `DATAFORSEO_LOGIN` and `DATAFORSEO_PASSWORD` in the shell, never from a file; the timing test also needs `PINGBACK_SECRET` and `TEST_ROUTES_TOKEN`. Nothing prints them, and run folders hold them only as `REDACTED`.
- **`--sandbox`** uses DataForSEO's free Sandbox: dummy answers, the same login, no charge. Use it first to check the commands work.
- **Run folders** live in `tools/week1/runs/`, which git ignores. Raw answers go to the staging R2 bucket, never into the repository.

## Setup, once per shell

From the repository root, with Node 24 (`nvm use 24`) and `pnpm install` done:

```bash
read -r DATAFORSEO_LOGIN && export DATAFORSEO_LOGIN
```

```bash
read -rs DATAFORSEO_PASSWORD && export DATAFORSEO_PASSWORD
```

The second command shows nothing while you paste.

## The 4-week repeat (section 4.1)

The repeat covers 50 prompts, 4 engines and 3 runs: **600 tasks, $0.72 a week, $2.88 for the 4 weeks**.

- The 30 Indian prompts come from `fixtures/dataforseo-2026-12-04/prompts.csv`; the 10 US and 10 UK prompts are in `data/prompts_us_uk.csv`.
- Every engine is asked at country level: India 2356, US 2840, UK 2826.
- Settings: language `en`, desktop (sent to the Google engines, which accept a device), standard queue.

Run it on the same weekday for 4 consecutive weeks. For week N:

1. Check the plan; this makes no API call:

   ```bash
   pnpm week1 repeat plan --week 1
   ```

2. Post the tasks; this spends $0.72 after you type `yes`:

   ```bash
   pnpm week1 repeat post --week 1
   ```

3. Collect the answers. Standard-queue answers take 5 to 45 minutes. `fetch` checks every 60 seconds for up to 90 minutes, and you can run it again later at no cost:

   ```bash
   pnpm week1 repeat fetch --week 1
   ```

4. Write the report:

   ```bash
   pnpm week1 repeat report --week 1
   ```

   It writes `results.csv`, `summary.csv` and `surface_overview.csv` into `tools/week1/runs/repeat-week-1/`, and copies the two summaries to `docs/data/repeat/week-1/`. It then checks testing instruction 1: every prompt must have 3 of 3 runs on every engine, and any pair that falls short is listed with its errors.

5. Upload the run folder (raw answers, `tasks.json` and the CSVs) to the staging bucket, below.
6. Commit `docs/data/repeat/week-1/` in a pull request. Raw answers are never committed.

If a post fails partway, `pnpm week1 repeat post --week 1 --resume` posts only the tasks that are missing, so nothing is paid for twice. `pnpm week1 repeat status --week 1` counts the tasks per engine and status.

### Uploading a week to R2

This needs the R2 token with Object Read & Write on `citequotient-staging` only (`docs/runbooks/deployment.md`, "Storage on Cloudflare R2"). With the AWS CLI (`brew install awscli`), first read the token's keys into the shell without echoing them:

```bash
read -rs AWS_ACCESS_KEY_ID && export AWS_ACCESS_KEY_ID
```

```bash
read -rs AWS_SECRET_ACCESS_KEY && export AWS_SECRET_ACCESS_KEY
```

Then, replacing `<account-id>` with the Cloudflare account id:

```bash
aws s3 sync tools/week1/runs/repeat-week-1/ s3://citequotient-staging/repeat/week-1/ --endpoint-url https://<account-id>.r2.cloudflarestorage.com --region auto
```

Until the bucket exists, keep the run folder on the machine that fetched it, and copy it somewhere safe.

## The audit timing test (section 4.3)

The test times one priority-queue audit for LeadSquared: the 25 approved questions in `data/audit_questions.csv` (5 for each of the five intents), × 4 engines × 3 runs. That is **300 tasks for $0.72**, plus $0.004 for each Live re-request. The settings are India at country level (2356), `en`, desktop and the priority queue, with the pingback URL on every task.

It needs the pingback receiver on Railway staging with `PINGBACK_SECRET`, `REDIS_URL` and `TEST_ROUTES_TOKEN` set (`docs/runbooks/deployment.md`). In the same shell as the DataForSEO login, enter the two tokens as they are on the receiver:

```bash
read -rs PINGBACK_SECRET && export PINGBACK_SECRET
```

```bash
read -rs TEST_ROUTES_TOKEN && export TEST_ROUTES_TOKEN
```

Check the plan first; it makes no call:

```bash
pnpm week1 timing plan --run 1
```

Then run the test against the staging receiver:

```bash
pnpm week1 timing run --run 1 --pingback-host https://pingback-staging.up.railway.app
```

1. **Receiver check.** Before anything is posted, it sends the receiver one test pingback with a made-up task id, then checks that `/debug/pingbacks` lists it. A wrong token or an unreachable receiver stops the test before any money is spent. The check also measures the receiver's clock against this machine's, and pingback times are corrected for the difference.
2. **Posting.** It shows the count, the cost and the balance and asks for `yes`. It then sends the 4 task_post calls, one per engine with 75 tasks each, at the same moment, as an audit would. DataForSEO has one task_post endpoint per engine, so the step file's "3 calls of up to 100" cannot mix engines (S02-05).
3. **Watching.** Every 5 seconds it reads the receiver's pingbacks and fetches the tasks they name. Every 30 seconds it also fetches the tasks with no pingback yet, so a lost pingback still gets its answer, marked "found by sweep".
4. **Straggler rule (F1-08).** At minute 6, every missing answer is re-requested in Live mode, and each Live call is timed.
5. **End.** It stops when every answer is in, or at minute 20. It writes `timing.csv` (one row per task: submit, pingback, sweep and saved times, Live times, cost; no answer text), `timing_summary.csv` and `timing.md` into `tools/week1/runs/timing-run-1/`, and copies the two summaries to `docs/data/timing/run-1/`.

**What the report shows.**

- **Per engine:** the median, 90th percentile and longest time to ready; the share back by minutes 6 and 9; the Live re-requests and their latency.
- **The projected audit under the straggler rule:** either all answers in hand by a time, or the audit closing at minute 9 with its coverage per engine.
- **The cost.** Compare the task count (300) and the cost with the DataForSEO dashboard's task log (testing instruction 3).

**If the command stops.** If it is interrupted after posting, `pnpm week1 timing watch --run 1 --pingback-host ...` carries on: the receiver keeps every pingback, and a resumed watch never sends a second round of Live requests. `pnpm week1 timing report --run 1` rebuilds the report from the saved run.

**Later runs.** A second and third run at other times of day are worth $0.72 each if the first is close to the limit: use `--run 2` and `--run 3`.

`pnpm week1 timing baseline` prints the stored 4 Dec standard-queue times for comparison. They run from task_post to the fetch round that collected each answer, polled every 60 seconds, so they are upper bounds on the time to ready.

## The Hindi code test (section 4.4)

The 12 Hindi and Hinglish prompts (A07 to A10, B07 to B10, C07 to C10) on all 4 engines with `language_code` `hi`, 3 runs: **144 tasks, $0.17**. Everything else is as the stored 4 Dec run asked them, so its `en` answers are the baseline and only the language code changes (S02-06). That means ChatGPT and Gemini at India (2356), the Google engines at the prompt file's code (the Noida city code 1007826 for A07, A08 and A10), the standard queue and no device.

```bash
pnpm week1 hindi plan
```

```bash
pnpm week1 hindi languages
```

```bash
pnpm week1 hindi post
```

```bash
pnpm week1 hindi fetch
```

```bash
pnpm week1 hindi report
```

- **`languages`** reads each engine's languages list, which is free, and says whether it lists `hi`. **`post`** runs the same check first and posts nothing unless all four engines list it, as the step file asks: "Check each endpoint's supported-languages list first".
- **`report`** writes the three usual CSVs, then compares the run with the stored `en` answers to the same prompts, per engine and prompt language. It compares:
  - answers collected and answers present;
  - the answer language;
  - brands per answer, and the share of the `en` brands also found;
  - answers with sources, and the share of cited sources kept;
  - errors and model labels.

  It writes `hindi_comparison.csv` and `hindi_comparison.md`. It also writes `side_by_side.md`, which puts three answers next to their `en` counterparts for testing instruction 4: A10 on ChatGPT, B07 on Gemini and C10 on AI Mode. The summaries and the comparison are copied to `docs/data/hindi/`. `side_by_side.md` holds answer text, so it stays in the run folder.

- **The answer language** is a rough reading, with links left out. An answer is Devanagari when at least a quarter of its letters are; Hindi answers keep brand names in Latin letters. It is Hinglish when at least 5% of its Latin-letter words are common Hindi words (hai, mein, aur, ke ...), and English otherwise. On the stored answers this reads all 216 answers to English prompts as English and all 36 answers to Hindi-script prompts as Devanagari. Of the Hinglish prompts' answers, AI Mode gave 11 of 27 in Devanagari and ChatGPT 1. The side-by-side reading is the check on it.

## The mobile test (section 4.5)

The 30 Indian prompts on AI Overviews and AI Mode with `device` `mobile`, 3 runs: **180 tasks, $0.22**. Everything else is as the stored run asked them: its locations, `en` and the standard queue.

```bash
pnpm week1 mobile plan
```

```bash
pnpm week1 mobile post
```

```bash
pnpm week1 mobile fetch
```

```bash
pnpm week1 mobile report
```

`report` compares the run with the stored desktop answers, per engine. It compares:

- AI Overview presence: on AI Overviews, an answer is present when Google showed one;
- brands per answer, and the share of the desktop brands kept;
- answers with sources, and the share of cited sources kept;
- errors.

It writes `mobile_comparison.csv` and `mobile_comparison.md` and copies them, with the summaries, to `docs/data/mobile/`.

## The Gate 1 live-check comparison (section 4.6)

```bash
pnpm week1 gate1 compare
```

This computes "found" and "trusted" per engine from the stored answers and `live_checks.json`, exactly as `run_test.py compare` does. It gives the readiness review's figures (testing instruction 5), found / trusted:

- ChatGPT 94% / 95%
- Gemini 59% / 85%
- AI Overviews 74% / 100%
- AI Mode 78% / 88%

They are committed in `docs/data/gate1/stored-2026-12-04/`.

**The new check.** In week 3 or 4, on the day that week's repeat is posted, check the same 6 prompts (A01, A03, A07, B01, B04, C01) in signed-out browsers from India, one ask per engine. Record the brands in `docs/data/gate1/live_checks_2.json`, in the same format as `live_checks.json`. Once the week is collected:

```bash
pnpm week1 gate1 compare --week 3 --live docs/data/gate1/live_checks_2.json --tolerance 10
```

It computes found and trusted for that week and shows each beside the readiness review's figure. With `--tolerance`, it also judges each figure against decision D3, counted in percentage points below the review's published figure; D3's proposal is 10. Without `--tolerance` it shows the figures only, until D3 is decided. The results go to `docs/data/gate1/week-3/`.

**No repeat posted on the day of the check?** Capture the 6 prompts that day instead, asked as the repeat asks them: **72 tasks, $0.09**. Run `pnpm week1 gate1 plan --week 3`, then `post`, `fetch` and `report` with `--week 3`. Then add `--capture` to the comparison:

```bash
pnpm week1 gate1 compare --week 3 --capture --live docs/data/gate1/live_checks_2.json --tolerance 10
```

## Options

| Option                | Meaning                                                                                           |
| --------------------- | ------------------------------------------------------------------------------------------------- |
| `--week N`            | The repeat week, 1 to 4; each week has its own run folder. With `gate1`: the week to compare      |
| `--live FILE`         | The new live check, in the format of `live_checks.json` (`gate1`, with `--week`)                  |
| `--tolerance POINTS`  | Decision D3: how many percentage points below the review's figures a score may fall (`gate1`)     |
| `--capture`           | Compare the week's Gate 1 capture rather than its repeat run (`gate1 compare`)                    |
| `--run N`             | The timing run; each run has its own run folder                                                   |
| `--pingback-host URL` | The pingback service's https address (timing test)                                                |
| `--sandbox`           | DataForSEO's free Sandbox; its run folders end in `-sandbox` and nothing is copied to `docs/data` |
| `--yes`               | Post without the `yes` question (not needed for the Sandbox)                                      |
| `--resume`            | Post only the tasks a failed post left out                                                        |
| `--poll SECONDS`      | Seconds between rounds: repeat `fetch` 60, timing 5                                               |
| `--sweep SECONDS`     | Seconds between sweeps for lost pingbacks (timing, default 30)                                    |
| `--max-wait MINUTES`  | How long to keep waiting: repeat `fetch` 90, timing 20                                            |

## Development

- `pnpm --filter @cq/week1 test` runs every test with the network blocked.
- `test/golden.test.ts` holds the port to the stored reports.
- `test/timing.test.ts` runs the timing test end to end against a fake DataForSEO and a fake receiver (`test/fakes.ts`).
- `test/compare.test.ts` checks the Gate 1 port against the readiness review's figures. It also checks the Hindi and mobile plans against what the stored run sent, and their comparisons, with the stored answers standing in for collected runs.
- `test/python-cases.json` and `src/python-html.json` were written by Python 3.12. They record how Python behaves where JavaScript differs (whitespace, rounding, `sum()`, `html.unescape`), and `src/python.ts` says how to regenerate them.
