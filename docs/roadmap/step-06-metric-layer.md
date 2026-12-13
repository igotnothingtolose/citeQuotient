# Step 06 — Metric layer

| | |
|---|---|
| **Timeline** | Weeks 2–3 ("Extraction and metric layer"); noise parameters re-estimated at the end of week 4 |
| **Depends on** | Step 05 (extractions); step 02 (4-week repeat for ρ and σ) |
| **Unblocks** | Every screen, report and alert (steps 08–14) |
| **Effort** | Part of the Shared platform estimate |
| **Gate** | Gate 1 input (the audit and tracking numbers come from here) |

## 1. Objective

Compute every number the product shows in one place, from one set of functions, each returning its value with its range, run count, coverage and model label, or a named state when there is nothing honest to show. Prove the functions against the worked examples in the requirements before any screen uses them. This is the requirement that rules out showing two values for one metric, as Pallix did.

## 2. Requirements covered

| ID | Requirement |
|---|---|
| SP-34 | One metric layer: every number in the app, reports and alerts comes from the same functions, with range, run count, coverage and model label |
| SP-35 | Visible states instead of guesses (not checked, no answer, no AI Overview, not enough runs, not mentioned) |
| SP-36 | Model label carried on every metric; metrics split when two labels appear in one week; change points annotated |
| F1-16 | Audit maths: answers and cost, coverage, mention rate, non-branded headline, share of voice, question winner, lost question, fix score, time budget |
| F2-04 | The four metrics use non-branded prompts only |
| F2-09 | Mention rate, share of voice, average position, citation rate per prompt, engine and date with range and run count; roll-ups by project, engine, intent, language and week |
| F2-10 | Citation share and sentiment shares with ranges and run counts |
| F2-11 | "Real change" only when the clustered z-test and the empirical band agree; otherwise "within normal swing" |
| F2-18 | Tracking maths (validity, ranges, Wilson, design effect, bootstrap, share of voice and its position-weighted variant, average position, citation rate, non-branded rate, citation share, sentiment share, change test, minimum detectable change, volume) |
| F2-19 | 3 runs; lowest and highest run on every number; bootstrap interval on project totals with 20 or more prompts |
| F3-11 | Position by character offset, source mix, cited-but-not-named rate, Jaccard overlap |
| F4-02 | Winner rule and ties |
| F4-04 | Client labels Strong, Weak, Missing, Open |
| F4-10 | Gap maths (presence, gaps, gap rate, head-to-head, source types behind wins, open questions, new-brand threshold) |
| F5-12 | Before and after: 4 weeks before against weeks 2–5 after, with the design effect |
| F6-13 | Trend band, wins and losses, month-on-month test, before-and-after verdict thresholds |
| F7-10 | σ and ρ estimated per engine from the repeat and re-estimated monthly |
| DR-02 | Every number shows its range or runs; changes labelled in words |

## 3. Out of scope

Screens and charts (steps 08–13). F5's page-priority and site-label formulas live in the same package but are specified and tested in step 12; F8's billing maths is in step 15.

## 4. Implementation details

### 4.1 Shape of every result

`packages/core` is pure TypeScript with no database or network access. Every function returns:

```text
MetricValue {
  value | state        state ∈ not_checked, no_answer, no_ai_overview, not_enough_runs,
                       not_mentioned, not_enough_mentions, no_non_branded_prompts
  range [low, high]    lowest and highest across the 3 runs (or bootstrap interval for totals)
  interval [low, high] Wilson interval with the design effect, where shown
  runs, n_valid, coverage, model_labels[]
  verdict?             real_change | within_normal_swing | too_early_to_tell | baseline
}
```

Screens, report snapshots and alert rules all call these functions; none re-implements a formula. A contract test feeds the same project to the app API, a report snapshot and the alert rules and expects identical values.

### 4.2 Definitions

- **Unit:** one answer = one prompt, on one engine, in one run, on one date. **Valid** when the engine returned something; "no answer" and "no AI Overview" leave every denominator (AI Overview presence is still billed).
- **Non-branded by default:** headline metrics use non-branded prompts; branded prompts are computed separately for their own panel (F2-04).
- **Too few runs:** fewer than 2 valid runs of 3 gives `not_enough_runs` instead of a number (F2-20).
- **Partial checks** produce values but no verdicts (F2-20, F7-09).

### 4.3 Formulas

| Measure | Formula and rules |
|---|---|
| Mention rate | MR = valid answers naming the brand ÷ valid answers; range = [min over runs, max over runs] of MR_r |
| Wilson interval | (p̂ + z²/2n ± z√(p̂(1−p̂)/n + z²/4n²)) ÷ (1 + z²/n), z = 1.96 |
| Design effect | DEFF = 1 + (m − 1)ρ, n_eff = n ÷ DEFF; m = 3 runs; ρ per engine from the repeat (default 0.6 until measured, as in the requirements' examples) |
| Bootstrap | For project totals with 20 or more prompts: resample prompts 1,000 times with a fixed seed; 2.5th and 97.5th percentiles |
| Share of voice | SoV_b = M_b ÷ Σ M_k, each brand counted at most once per answer; position-weighted variant counts a mention at position p as 1/p |
| Average position | Mean position over answers that name the brand; shown only beside mention rate; `not_mentioned` when no answer names it, never zero |
| Citation rate | Answers citing an own URL or the client's business profile ÷ answers showing sources |
| Citation share | Citations of own URLs and profile ÷ all citations |
| Sentiment share | Mentions labelled positive (neutral, negative) ÷ mentions of the brand; `not_enough_mentions` under 20 mentions (phrases still show) |
| Source mix | Citations of each type ÷ all citations, a domain counted once per answer |
| Cited but not named | Answers citing an own URL without naming the brand ÷ answers citing an own URL |
| Run agreement | Presence as k of 3; source overlap J(A, B) = \|A ∩ B\| ÷ \|A ∪ B\| on cited domains |
| Coverage | Answers returned ÷ answers requested, per engine |
| Change test | z = (p̂₁ − p̂₂) ÷ √(p̄(1−p̄)(1/n₁ + 1/n₂)); z_eff = z ÷ √DEFF |
| Verdict | "Real change" only when z_eff > 1.96 **and** the move exceeds the noise band from the 4-week repeat; otherwise "within normal swing" |
| Minimum detectable change | MDC ≈ 1.96 √(2p(1−p) ÷ n_eff), per client from its own non-branded prompts |
| Volume | Answers a month = W·R·E·4.33 + D·R·E·30 |
| Presence (F4) | π_b(p, e) = k ÷ 3 |
| Winner (F1, F4) | Among brands with π ≥ 2/3, the best (lowest) average position; position = order of first mention by character offset; ties go to the higher share of voice, then the win is shared |
| Lost question (F1) | A rival wins on at least 2 engines and the prospect appears in none of the 3 runs on those engines |
| Client labels (F4) | Open (no winner); Strong (client wins); Weak (a rival wins, client in 1–3 runs); Missing (a rival wins, client in no run) |
| Gaps (F4) | G_r = cells where π_r ≥ 2/3 and π_c = 0; gap rate = G_r ÷ (P × E); head-to-head H_r = cells where both appear and the rival ranks higher ÷ cells where both appear |
| New-brand threshold (F4, F7) | f = valid answers naming the brand ÷ valid answers; queue at f ≥ 2% or 3+ prompts; F7 alerts if it was under 1% in each of the previous 4 weeks |
| Fix score (F1) | (reach × severity × confidence) ÷ effort; reach = question-engine cells affected ÷ (Q × E); severity and effort 1–3, confidence 0–1 |
| Audit answers and cost (F1) | N = Q × E × R; cost = N × queue price, plus Live re-requests |
| Time budget (F1) | T ≈ max over engines of t_e + extraction tail + render ≤ 9 + 0.5 + 0.5 minutes (an internal engineering target, not shown to users) |
| Wins and losses (F6) | Win: π_c goes from 0 to ≥ 2/3; loss: from ≥ 2/3 to 0; moves between 1 and 2 runs are "unsettled" and not counted |
| Month-on-month (F6) | Monthly totals tested with the clustered z-test before a rise or fall is reported |
| Before and after (F5, F6) | Δ = mentions after ÷ runs after − mentions before ÷ runs before; 4 weeks before Done against weeks 2–5 after; the change test with DEFF; a verdict needs at least 2 weeks of "after" data and 100 runs in each window, otherwise "too early to tell" |
| Share-of-voice drop (F7) | Δ = μ − x, μ the mean of the previous 4 checks; alert when Δ ≥ 3 points, z_eff ≥ 1.96 and Δ > 2σ_repeat (rule logic in step 14) |

### 4.4 Noise parameters from the 4-week repeat

- **ρ per engine:** how alike the 3 runs of one prompt are, estimated as an intraclass correlation of run-level brand presence within prompt, engine and week.
- **σ_repeat per engine and metric:** the standard deviation of week-to-week changes across the repeat prompts; the noise band is 2σ.
- Stored in `noise_params` (engine, metric, ρ, σ, sample size, estimated_at), first estimated after week 4 and re-estimated monthly as repeat data grows (F7-10). Until then the defaults are DEFF 2.2 and a learning state for alerts.

### 4.5 Model labels

Every result lists the model labels behind it. When one engine shows two labels in the same week, metrics for that engine are split by label and the chart marks the change; reports and alerts read the same annotation (SP-36).

### 4.6 Materialisation

After each check closes, a `metrics` job computes and stores values per prompt, engine and date, and roll-ups by project, engine, intent, language and week (F2-09), in `metric_values` with value or state, range, interval, runs, n, coverage, model labels and verdict. Roll-ups for F4 cells are stored per check for step 11. Screens read stored values; reports freeze them into snapshots.

### 4.7 Change comparison window

F2's text says each week is "compared with the previous four"; its worked example tests this week against last week. This step implements the worked example for the z-test (this week against last week) and uses the previous four weeks for the noise band. Confirm, or name the other reading.

## 5. Sample data used

**Worked examples as test vectors** (`fixtures/spec-examples/`), each expected to the decimals shown:

| From | Input | Expected |
|---|---|---|
| F1 | 20 questions × 4 engines × 3 runs | N = 240; 240 × $0.0024 = $0.576; with 24 Live re-requests +$0.096 = $0.672 |
| F1 | 236 of 240 returned | Coverage 98.3% |
| F1 | Corvana in 10 of 224 non-branded valid answers | MR 4.5%; with the branded question counted 22 of 236 = 9.3% |
| F1 | 221 mentions: Corvana 10, PipeLoop 70, Briskly 51, Salesmint 40, others 50 | SoV 4.5%, 31.7%, 23.1%, 18.1%, 22.6% |
| F1 | PipeLoop positions 1, 1, 2; Briskly 2, 2, 1 | Averages 1.33 and 1.67; PipeLoop wins |
| F1 | Three fixes on 80 cells | Scores 0.675, 0.120, 0.070 |
| F2 | 112 of 294 valid; runs 35/98, 38/98, 39/98 | MR 38.1%; range 35.7% to 39.8% |
| F2 | p̂ 0.381, n 294 | Wilson 32.7% to 43.8%; with DEFF 2.2 (n_eff 134) 30.3% to 46.6% |
| F2 | 112 of 789 mentions | SoV 14.2% |
| F2 | Positions 1, 3, 4, 2, 5 | Average 3.0 |
| F2 | 67 of 262 answers with sources | Citation rate 25.6% |
| F2 | Branded prompts counted in | MR 146/329 = 44.4%; SoV 146/863 = 16.9% |
| F2 | 124 of 1,310 citations | Citation share 9.5% |
| F2 | PipeLoop 141 of 220 positive; Corvana 46 of 112 | 64.1%; 41.1% |
| F2 | MR 112/294 against 91/295 | z 1.85; z_eff 1.25; within normal swing |
| F2 | Citation rate 67/262 against 34/264 | z 3.70; z_eff 2.49; real change |
| F2 | MDC at p 35%, DEFF 2.2, 98% valid | 10 prompts 18.1; 20 → 12.8; 25 → 11.4; 30 → 10.4; 50 → 8.1; 100 → 5.7 points |
| F2 | Growth: 270 weekly, 30 daily | 14,029 + 10,800 = 24,829 answers; at $0.0017 = $42.21 |
| F3 | First mentions at characters 112, 340, 521, 980 | Positions 1–4 |
| F3 | 19 of 67 own-cited answers do not name Corvana | CBN 28.4% |
| F3 | Domains {a, b, c, d} and {a, b, e} | J = 0.4 |
| F4 | PipeLoop 23 gap cells of 100 | Gap rate 23% |
| F4 | Both present in 24 cells, PipeLoop higher in 17 | H = 70.8% |
| F4 | "best CRM for small business in India" | 3 Weak cells (Corvana in 2, 3, 1 runs) and 1 Missing |
| F4 | Ledgerly 16 of 294 across 6 prompts | f = 5.4%, queued |
| F5 / F6 | 17 of 288 before, 49 of 288 after | z 4.19; z_eff 2.82; real change |
| F6 | 5 wins, 2 losses | Net +3 cells |
| F7 | AI Mode 144/800 before, 18/200 now, σ 2 | Δ 9; z 3.09; z_eff 2.08; fires. 32/200 now: Δ 2, no alert |

**Real data:** metrics computed on the 360 stored answers for the three demo projects, and on the repeat weeks as they arrive, to check the functions on messy input (Devanagari, missing sources, two Gemini model labels).

## 6. Dependencies

- **Needs:** step 05's extractions; step 02's repeat data (ρ, σ).
- **Provides:** every number for steps 08–14; noise parameters for verdicts and alerts.

## 7. Acceptance criteria

- [ ] Every test vector in section 5 passes to the stated precision.
- [ ] Property tests: rates stay within 0–1; every range contains its value; denominators never include "no answer" or "no AI Overview"; one brand counted once per answer in share of voice.
- [ ] States: 1 valid run of 3 gives `not_enough_runs`; a brand never named gives `not_mentioned` for position; under 20 mentions gives `not_enough_mentions`; a project with only branded prompts gives `no_non_branded_prompts`.
- [ ] Bootstrap results are identical across two runs with the same seed, and applied only to totals with 20 or more prompts.
- [ ] Two model labels in one week split that engine's metrics and produce an annotation.
- [ ] After a closed check, `metric_values` holds per-prompt values and the roll-ups by project, engine, intent, language and week.
- [ ] Noise parameters estimated from the 4-week repeat at the end of week 4 and stored per engine; a monthly re-estimation job is scheduled.
- [ ] Contract test: the app API, a report snapshot and the alert rules return identical values for the same seeded project.

## 8. Testing instructions

1. `pnpm test --filter core` runs the test vectors and property tests.
2. `pnpm metrics:recompute --project demo-crm-india` on the stored answers; open the metric table in the admin view and compare a few values by hand with `output/summary.csv` counts.
3. At the end of week 4, run `pnpm noise:estimate` and review ρ and σ per engine with Raghav before alerts and verdicts switch on.

## 9. Expected outcomes

One tested source of truth for every number, with honest ranges, intervals, verdicts and states, ready for tracking, evidence, gaps, reports and alerts.

## 10. Risks and open questions

- **Comparison window** (4.7): confirm the reading.
- **Daily prompts at 1 run a day** (decision D5): ranges for a single daily run are not defined in the requirements (gap G5); if you choose 1 run, decide how daily values show their range (for example, over the last 3 daily runs).
- **ρ and σ** are rough until 4 weeks of repeat data exist; verdicts show "baseline" or the learning state until then.
