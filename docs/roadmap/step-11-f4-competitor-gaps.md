# Step 11 — F4 Competitor gaps and new-brand queue

| | |
|---|---|
| **Timeline** | Weeks 5–6 ("F4 gaps and F6 reports") |
| **Depends on** | Step 06 (presence, winner and label functions), step 08 (stored checks), step 09 (answer links); step 05 (new-brand candidates) |
| **Unblocks** | Step 13 (wins and losses, near wins), step 14 (new-rival alerts) |
| **Effort** | 12 h Claude (10–16) and 10 h review (9–12) |
| **Gate** | None directly; part of what pilots see from week 6 |

## 1. Objective

Show, for each rival, the questions they win where the client is absent, who wins every question on every engine, and the kinds of sources behind their wins; and catch new brands as they start to appear. Everything is computed from F2's stored data at no extra data cost.

## 2. Requirements covered

| ID | Requirement |
|---|---|
| F4-01 | Presence per latest check: runs naming each brand (of 3) and average position |
| F4-02 | Winner: present in at least 2 of 3 runs with the best average position; ties to higher share of voice, then shared |
| F4-03 | Rival labels per cell: they win and you're absent; both present, they rank higher; both present, you rank higher; you win; nobody wins |
| F4-04 | Client labels: Strong, Weak, Missing, Open; non-branded counts; branded cells marked |
| F4-05 | Per-rival view: gaps by engine and intent, gap prompts with links, head-to-head, source types behind wins |
| F4-06 | Who-wins matrix |
| F4-07 | New-brand queue with add, merge and ignore; decisions apply to past answers |
| F4-08 | Global ignore list plus one per project |
| F4-09 | Recomputed on every check and on rival or alias changes; materialised per check; history kept |
| F4-10 | Gap maths, using step 06's functions |
| F4-11 | Candidates from the parse pass, cross-checked against ChatGPT's brand entities (queue side) |
| F4-12 | Edge cases (section 4.6) |
| F4-13 | The winner rule is fixed and stated on the page; every cell links to its three answers |

## 3. Out of scope

Alerting on new rivals (step 14); showing gaps in client reports (step 13).

## 4. Implementation details

### 4.1 Computation (materialised per check)

After each check, the `metrics` job stores per prompt and engine (latest check): presence of every brand (k of 3, average position), the winner, the rival label for each rival, the client label, and the inputs for head-to-head and source types. Stored per check, so history survives (F4-09). All formulas come from step 06:

- **Winner:** among brands present in at least 2 of 3 runs, the best average position; ties go to the higher share of voice, then the win is shared and both are shown.
- **Rival labels:** "They win, you're absent" (rival in 2 or 3 runs, client in none); "Both present, they rank higher"; "Both present, you rank higher"; "You win"; "Nobody wins".
- **Client labels:** Strong (client wins), Weak (a rival wins; client named in 1–3 runs), Missing (a rival wins; client in no run), Open (nobody wins). Counts use non-branded prompts; branded cells stay in the matrix, marked.
- **Gaps:** cells where a rival is present in at least 2 runs and the client in none; gap rate = gaps ÷ (prompts × engines).
- **Head-to-head:** of cells where both appear, the share where the rival ranks higher.
- **Source types behind wins:** the citation mix (as in F3) in the answers each rival wins.
- **Open questions:** cells with no winner, flagged as the cheapest questions to win.

### 4.2 Screens

- **Who wins each question:** prompts down the side, engines across the top, the winner in each cell ("Nobody", "No AI Overview" where relevant); branded rows marked; filters by intent and engine. This is the demo-friendly view.
- **Per rival:** gaps by engine and intent; the list of gap prompts with links to the answers; the head-to-head record; source types behind their wins. This is the working view.
- **Client labels:** counts of Missing, Weak, Strong and Open cells, with a note that Weak cells are where engines already name the client but rank a rival higher.
- The winner rule is written on the page in one sentence; every cell opens its three answers in F3 (F4-13), so "why is PipeLoop the winner here?" always has an answer.

### 4.3 Recompute

On every check, and whenever rivals or aliases change, labels are recomputed from stored answers; a change to the rival list is marked on the date it happened (F4-09, F4-12).

### 4.4 New-brand queue

- **Candidates:** names the parse pass found that match no alias (step 05), cross-checked against ChatGPT's own brand entities (F4-11).
- **Threshold:** a name enters the queue when it appears in at least 2% of valid answers, or in 3 or more prompts. Ranked by answers and prompts.
- **Actions:** add as rival; merge into a known brand (it becomes an alias, recording the parent where relevant); ignore (generic words, publishers, marketplaces). Every decision applies to past answers through step 05's recompute (F4-07).
- **Ignore lists:** a global list (publishers, marketplaces, generic words) plus one per project (F4-08).

### 4.5 Parent and product brands

"Corvana" and "Corvana Desk": the agency chooses to merge or keep them separate; aliases record the parent (F4-12).

### 4.6 Edge cases (F4-12)

| Scenario | Handling |
|---|---|
| Two brands tie | Higher share of voice wins; if still tied, the win is shared and both are shown |
| A rival appears in 1 of 3 runs | Not a win; shown as "sometimes" |
| A brand name is a common word ("Monday", "Spark") | Alias rules need a context word; doubtful matches go to review |
| Parent and product brands | The agency merges or keeps them separate; aliases record the parent |
| Publishers and marketplaces named ("According to SaaSReviewHub…") | Global ignore list plus one per project |
| Nobody wins a question | Shown as an open question and flagged as an opportunity |
| The rival list changes mid-month | History recomputed from stored answers; the change date marked |
| The client appears nowhere (a new brand) | Every cell is a gap; sorted by rival strength and source type |
| Hindi and English spellings of one brand | Merged through aliases |
| An agency serves two competing clients | Separate projects; nothing shown across them |

## 5. Sample data used

- **F4's Corvana sample** (25 non-branded prompts × 4 engines = 100 cells, latest week) as the acceptance fixture:

| Fixture | Expected |
|---|---|
| Per rival | PipeLoop: 23 gap cells across 14 prompts; ahead in 17 of 24 head-to-head cells; review sites 46%, own site 28%, YouTube 11%. Briskly: 15 across 9; ahead in 12 of 21; listicles 39%, Reddit 22%, own site 20%. Salesmint: 9 across 6; Corvana ahead in 11 of 18; own site 41%, news 19% |
| Who wins | "best CRM for small business in India": PipeLoop, Briskly, PipeLoop, PipeLoop. "Corvana vs PipeLoop" (branded): Corvana, Corvana, Corvana, PipeLoop. "CRM with WhatsApp integration": Briskly, Nobody, No AI Overview, Briskly. "CRM under ₹1,000 a month": Salesmint, Nobody, Corvana, Salesmint |
| Client labels | Missing 42, Weak 34, Strong 13, Open 11 |
| New-brand queue | Ledgerly 16 answers (5.4%), 6 prompts → add as rival; PipeLoop CRM 12, 4 → merge into PipeLoop; SaaSReviewHub 9, 7 → ignore (review site) |

- **Real data:** the CRM demo project over the 4-week repeat, with rivals from `brands.csv` (for example Zoho CRM, Freshsales, HubSpot, TeleCRM, Kylas); `output/summary.csv`'s `names_to_review` column seeds realistic new-brand candidates and noise (for example list fragments) that the queue must handle.

## 6. Dependencies

- **Needs:** steps 05, 06, 08, 09.
- **Provides:** labels, wins and new-brand signals for steps 13 and 14; F1's near-win block uses the same Weak label.

## 7. Acceptance criteria

- [ ] Every value in the section 5 fixture appears on the matrix, per-rival view, client-label summary and queue.
- [ ] Tie rule tests: equal presence and position resolve by share of voice; an exact tie shows a shared win.
- [ ] A rival in 1 of 3 runs shows as "sometimes", never as a winner.
- [ ] Branded rows are marked and excluded from the label counts.
- [ ] Adding a rival mid-month recomputes history and shows the change date.
- [ ] Queue: a name at 2% of valid answers or in 3 prompts appears; add, merge and ignore each update past answers; an ignored publisher stays out of every project via the global list.
- [ ] The winner rule sentence is on the page; every matrix cell opens its three answers.
- [ ] Two competing clients in one agency workspace never appear in each other's views.

## 8. Testing instructions

1. `pnpm seed:spec` then open the F4 screens for Corvana and compare with section 5.
2. Run `pnpm test --filter gaps` for ties, labels, thresholds and recompute.
3. In the CRM demo project, work through the new-brand queue: add one, merge one, ignore one; confirm the matrix and F2's share of voice update.

## 9. Expected outcomes

Agencies see exactly where each rival beats their client, which questions are open, and which new names are worth tracking, all traceable to the answers.

## 10. Risks and open questions

- **Alias quality decides everything here:** a missed alias turns the client's own mention into a "gap". The queue and step 07's alias suggestions are the guard.
