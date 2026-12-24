# Fixtures

Real test data that every step tests against, copied from the founders' test-data folder (step 01 section 4.7). **Private:** it stays in this private repository. Never paste raw answers or DataForSEO JSON into third-party tools, and never export them (SP-33).

## Contents

| Path                                                                       | What it is                                                                                                                                                                     |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `dataforseo-2026-12-04/raw/*.json`                                         | 360 real answers: 30 prompts × 4 engines × 3 runs, one DataForSEO task per file, named `<prompt>_<engine>_r<run>.json` (engines `chatgpt`, `gemini`, `ai_overview`, `ai_mode`) |
| `dataforseo-2026-12-04/results.csv`, `summary.csv`, `surface_overview.csv` | Baseline outputs of `run_test.py`'s simple brand matcher: one row per answer, per prompt and engine, and per engine                                                            |
| `dataforseo-2026-12-04/tasks.json`                                         | The task log: task ids, cost, and when each task was posted and fetched                                                                                                        |
| `dataforseo-2026-12-04/prompts.csv`                                        | The 30 prompts: agencies in Noida, CRM in India and skincare in India, 10 each; 18 in English, 9 in Hinglish, 3 in Hindi                                                       |
| `dataforseo-2026-12-04/brands.csv`                                         | 95 known brands with their aliases                                                                                                                                             |
| `dataforseo-2026-12-04/live_checks.json`                                   | What 6 prompts (A01, A03, A07, B01, B04, C01) showed on the live sites, asked once each in signed-out browsers from Noida on 4–5 December 2026                                 |
| `dataforseo-2026-12-04/comparison.csv`                                     | `run_test.py compare`: DataForSEO against the live checks, and the failed Bright Data trial (Bright Data was dropped, decision R-02)                                           |
| `dataforseo-sandbox/raw/*.json`                                            | DataForSEO Sandbox answers under the same 360 names. **Dummy data**: for contract tests of the response shape only, never for numbers                                          |
| `spec-examples/worked-examples.json`                                       | The requirements' worked examples (step 06 section 5) as test vectors for the metric layer in `packages/core`, with their inputs and expected values                           |
| `spec-examples/f7-alerts.json`                                             | F7's three sample alerts (step 14 section 5): what the answers say and the message word for word, for `packages/alerts`                                                        |
| `MANIFEST.sha256`                                                          | SHA-256 of every file above and of `tools/run_test/run_test.py` and its `README.md`                                                                                            |

## Labels (step 05)

`labels/brands.csv` and `labels/sentiment.csv` will hold the founders' labels for step 05's model test: the true brands of each stored answer in order, and about 200 sentiment labels. `pnpm extraction:sheets` writes the sheets to fill in; `tools/extraction-eval/README.md` says how. Like every file here, they are guarded by the manifest once committed.

## Provenance and caveats

- **Captured on 4–5 December 2026.** The 360 tasks were posted at 17:53 UTC on 4 December and all were fetched by 18:15 UTC (`tasks.json`), on the Standard queue, for $0.432 in all. The live checks were made on 4–5 December.
- **Hindi and Hinglish prompts were sent with language code `en`**, like every prompt; the answers follow the prompt's language anyway. Step 02 tests DataForSEO's Hindi language code on the same 12 prompts.
- **Google engines (AI Overview, AI Mode) ran on desktop** (`device: desktop`, `os: windows`).
- **ChatGPT and Gemini ran at India country level** (location code 2356); ChatGPT with web search forced on.
- **Google answers for prompts A01–A03, A05–A08 and A10 used the Noida city code 1007826**; every other Google answer used India (2356).
- **Models seen** (`surface_overview.csv`): ChatGPT `gpt-6`; Gemini `3.5 Flash-Lite` and `4 Hydrogen`.
- **CSV encoding:** the files `run_test.py` wrote (`results.csv`, `summary.csv`, `surface_overview.csv`, `comparison.csv`) are UTF-8 with a byte-order mark and CRLF line ends; `prompts.csv` and `brands.csv` have neither. Read them with `parseCsv` from `tools/fixtures`, which handles both. `.gitattributes` keeps every byte as captured.
- **`tools/run_test/run_test.py`** reads `prompts.csv`, `brands.csv` and `live_checks.json` from its own folder and writes `output/` there; step 02 sets up the weekly repeat. Never run it from a test: its `post` command spends DataForSEO credit.

## Checks

- `pnpm fixtures:verify` checks every file against `MANIFEST.sha256` and fails on any changed, missing or unlisted file. `pnpm test` runs the same check, so CI does too. Without Node, run `shasum -a 256 -c fixtures/MANIFEST.sha256` from the repository root.
- The smoke test (`tools/fixtures/test/smoke.test.ts`) reads every raw file and checks the counts in `surface_overview.csv`: 90 answers per engine, 360 in all. It also checks each caveat above against the stored requests.
- Captured files are never edited. New captures go into a new dated folder, then `pnpm fixtures:manifest` rewrites the manifest, which is committed together with the data.
