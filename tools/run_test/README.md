# AEO data test (DataForSEO and Bright Data)

Runs 30 buyer questions on ChatGPT, Gemini, Google AI Overview and Google AI Mode,
3 times each (360 answers, about $0.43 on the Standard queue), and reports which
brands and sources appear and how stable they are between runs.

## Files

| File | What it is |
|---|---|
| `run_test.py` | The script. Needs Python 3.8+, no installs. |
| `prompts.csv` | 30 prompts in 3 categories (agencies in Noida, CRM software, skincare). Edit freely. |
| `brands.csv` | Known brands and their other spellings, used to detect brands in answers. Add any you see in `names_to_review`. |
| `live_checks.json` | What 6 of the prompts showed in a real, logged-out browser on 4-5 Dec. Used by `compare`. |

## Steps

**1. Put the files in one folder**, for example `Desktop/aeo-data-test`.

**2. Open a terminal in that folder**

- Mac: open Terminal and run `cd ~/Desktop/aeo-data-test`
- Windows: open PowerShell and run `cd $HOME\Desktop\aeo-data-test`

Check Python is installed: `python3 --version` (Windows: `py --version`). If it isn't, install it from python.org.
On Windows, type `py` wherever these steps say `python3`.

**3. Add your API credentials** (DataForSEO dashboard → API Access. The API password is not your account password.)

- Mac: `export DATAFORSEO_LOGIN="your-api-login"` then `export DATAFORSEO_PASSWORD="your-api-password"`
- Windows: `$env:DATAFORSEO_LOGIN="your-api-login"` then `$env:DATAFORSEO_PASSWORD="your-api-password"`

Or skip this, and the script will ask (the password stays hidden). Never paste credentials into the files.

**4. Free check with dummy data**

```
python3 run_test.py all --sandbox
```

This only checks that the script runs. The data is fake.

**5. Small paid trial (2 prompts, 24 answers, about $0.03)**

```
python3 run_test.py all --limit 2
```

It posts the tasks, waits for the answers (usually 5 to 45 minutes) and writes the reports into `output/`.
Open `output/summary.csv` and check it looks sensible. Then rename the `output` folder to `output_trial`.

**6. Full run (30 prompts, 360 answers, about $0.43)**

```
python3 run_test.py post
python3 run_test.py fetch
python3 run_test.py report
```

- `post` is the only step that costs money. It shows the cost and your balance, and asks you to type `yes`.
- `fetch` is free. It checks every minute for up to 90 minutes. If you close it, just run it again later.
- `report` is free and can be re-run anytime, for example after adding brands to `brands.csv`.

**7. Send these back for comparison:** `output/surface_overview.csv` and `output/summary.csv`.

## What the reports mean

- `surface_overview.csv`: one row per surface. How many answers came back, how many had sources, average brands per answer, consistency, and actual cost.
- `summary.csv`: one row per prompt and surface. For example, `ROI Hunt (3/3)` means the brand appeared in all 3 runs. `brand_consistency` runs from 0 (completely different brands each run) to 1 (identical brands every run).
- `results.csv`: one row per answer, with brands in order of appearance, cited sources, model, and the start of the answer.
- `raw/`: every full answer as JSON. This is your proof.

Notes: `gbp:Name` in sources means Google cited a Google Business Profile, not a website. ChatGPT runs with web search forced on. The LLM scrapers use India (country level). Google uses Noida for the Noida prompts and India for the rest.

## Testing Bright Data (same prompts, same reports)

**1. Get your API key.** In the Bright Data dashboard, open Account settings, then API keys, and create or copy a key.
Bright Data's free tier gives 5,000 records a month, and this test uses 360, so it should cost nothing.

**2. In Terminal, go to the folder and add the key** (never paste it into the files or a chat):

```
cd ~/"AEO "/aeo-data-test
export BRIGHTDATA_API_KEY="your-bright-data-api-key"
```

**3. Tiny trial first (1 prompt x 4 surfaces x 1 run = 4 records):**

```
python3 run_test.py all --provider brightdata --limit 1 --runs 1
```

Type `yes` when asked. It should end with "Wrote ...". If any surface shows an error, paste the message.
Then rename the trial folder: `mv output_brightdata output_brightdata_trial`

**4. Full run (30 prompts x 4 surfaces x 3 runs = 360 records):**

```
python3 run_test.py all --provider brightdata
```

Leave Terminal open until it prints "Wrote ...". If you close it, run `python3 run_test.py fetch --provider brightdata`
and then `python3 run_test.py report --provider brightdata` later.

**5. Compare both providers:**

```
python3 run_test.py compare
```

This prints a side-by-side table and writes `comparison.csv`:

- `live_brands_found_by_api`: of the brands the live sites showed, how many the provider found in at least one of its 3 runs.
- `every_run_brands_seen_live`: of the brands the provider found in all 3 runs, how many the live sites also showed. This is the trust number.
- `agreement_between_providers`: how much DataForSEO and Bright Data agree with each other (0 to 1).

Bright Data results go in `output_brightdata/`, and DataForSEO results stay in `output/`.
The live checks are from 4-5 Dec, so some difference is expected from answers changing over time.
