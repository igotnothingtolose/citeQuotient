# Step 08 — F2 Tracking

| | |
|---|---|
| **Timeline** | Weeks 3–4 ("F2 tracking and F3 evidence") |
| **Depends on** | Steps 04, 05, 06 and 07 |
| **Unblocks** | Steps 11 (F4 reads F2's checks), 12, 13 and 14; Gate 1 (tracked answers against live checks) |
| **Effort** | 28 h Claude (21–33) and 23 h review (18–28) |
| **Gate** | Gate 1 input |

## 1. Objective

Run every tracked prompt 3 times on 4 engines, weekly or daily, and show four metrics with their ranges, run counts and honest verdicts, per client and across all of an agency's clients.

## 2. Requirements covered

| ID | Requirement |
|---|---|
| SC-03 | India, US and UK; English, Hindi and Hinglish prompts |
| SP-16 | Identical prompts across customers share one fetched answer (scheduler side) |
| SP-36 | Model labels shown; charts annotated; metrics split when two labels appear in a week |
| SP-37 | Daily prompts run once a day if decision D5 says so |
| F2-02 | Prompt fields; weekly by default; daily for up to 30 priority prompts on Growth |
| F2-03 | Branded rule on save and re-marking when aliases change |
| F2-04 | Headline metrics use non-branded prompts; branded prompts get their own panel |
| F2-05 | Prompt screen shows the smallest detectable change and warns below 25 non-branded prompts |
| F2-06 | Scheduler: weekly spread by project; daily at a fixed hour; standard queue; up to 100 tasks a call |
| F2-07 | A prompt another project already runs is scheduled into that hour |
| F2-08 | Partial checks after 24 hours shown with their run count |
| F2-12 | Overview with four tiles and a trend with range band; prompt table; engine and intent splits; filters; CSV export of metrics |
| F2-13 | "How AI describes each brand" table with phrases linking to answers |
| F2-14 | Branded prompts panel |
| F2-15 | Client switcher |
| F2-16 | All-clients screen |
| F2-17 | Every number links to its answers in F3 |
| F2-19 | Weekly by default, daily on Growth; desktop at launch |
| F2-20 | Tracking edge cases (section 4.8) |

## 3. Out of scope

The evidence card itself (step 09); competitor views (step 11); alerts (step 14). Metric formulas are in step 06; this step calls them.

## 4. Implementation details

### 4.1 Scheduler

- **Weekly checks** spread across the week by project: each project gets a stable weekday and hour slot derived from its id, so load is smooth (F2-06).
- **Daily prompts** (Growth only, up to 30) run at a fixed hour. Runs per daily check follow decision D5: 3 runs (F2's design) or 1 run a day (the cost model's margin protection).
- **Shared-prompt alignment** (F2-07): before assigning a slot, the scheduler looks for the same prompt text, engine, country, language and device already scheduled by any project, and uses that hour so step 04 can share the answer.
- A check posts prompt × 4 engines × 3 runs to the standard queue in calls of up to 100 tasks, with the 3 runs spread inside the hour (duplicate-task limit, step 04).
- Repeatable BullMQ jobs drive both schedules; pausing a prompt or a project removes its jobs.

### 4.2 Branded rule

On save, the alias matcher checks the prompt text for any client alias (Latin, Devanagari and transliterated aliases); a match marks it branded whatever its intent (F2-03). When aliases change, every prompt is re-marked; if a tracked prompt becomes branded, the headline series restart from that date with a marker on the chart, and step 14 treats it as a changed prompt set.

### 4.3 Prompt screen

Prompts with intent, language, country, schedule, status and a branded badge. A banner states the smallest change the project's non-branded prompts can detect for a metric near 35% (from step 06: 25 prompts → 11.4 points) and warns when there are fewer than 25 non-branded prompts (F2-05). Editing a prompt saves a new version: the trend breaks at the edit and history is kept. On a downgrade, the lowest-priority prompts over the new limit pause and keep their history.

### 4.4 Project overview

- **Four tiles:** mention rate, share of voice, average position, citation rate. Each shows this week, the range across the 3 runs, what it is based on (for example "294 valid answers of 300"), last week, and the change in words ("+7.3 points, within normal swing"). Gemini numbers always show their model label and coverage (main report risk mitigation).
- **Trend chart:** weekly points with a shaded band for the range (bootstrap interval for projects with 20 or more prompts), and markers for model changes and branded re-marking.
- **Splits and filters:** by engine and intent; filters for engine, intent, language, prompt and dates; the same filters carry across the client switcher.
- **CSV export of metrics only.** Raw answers are never exported (SP-33).

### 4.5 Prompt table and links

One row per prompt, one column per engine, each cell "k of 3" (or "No AI Overview", "not enough runs"); branded prompts marked. Every number on every F2 screen links to the answers behind it in F3 (F2-17).

### 4.6 Brand descriptions and the branded panel

- **How AI describes each brand** (F2-13): brand, share of voice, positive, neutral and negative shares, and the phrases used most with their counts, each linking to those answers. Non-branded prompts only. Under 20 mentions shows "not enough mentions" with phrases still listed; an engine that failed step 05's sentiment gate shows phrases without labels.
- **Branded prompts panel** (F2-14): number of branded prompts and valid answers, mention rate, positive share and top phrases.
- Citation share sits beside the four tiles as a supporting measure (F2-10).

### 4.7 Client switcher and all-clients screen

- **Client switcher** (F2-15): on agency workspaces, a menu at the top of every screen lists client projects with a search box; choosing one opens that client's overview with the same filters and dates. Brand workspaces have no switcher.
- **All-clients screen** (F2-16): the agency's home. One row per client: this week's four metrics, each with its change in words; the number of non-branded prompts; the change needed to count as real for a metric near 35%. Rows with a real drop come first; a row under 25 prompts carries a warning to add prompts; each row opens that client's overview.

### 4.8 Edge cases (F2-20)

| Scenario | Handling |
|---|---|
| No AI Overview for a prompt | "No AI Overview"; out of AI Overview denominators; still billed |
| An engine stalls or fails | The check closes as partial after 24 hours with its run count; no change flags or alerts from it |
| The model label changes | Label stored on every answer; chart annotated; metrics split when two labels appear in one week |
| Every brand moves at once | Chart annotated; alerts held (step 14) |
| Duplicate-task limit (40205) | Shared identical prompts; a project's 3 runs spread; the cap kept only as a spending guard |
| A prompt is edited | New version; the trend breaks at the edit; history kept |
| The brand is renamed | Aliases carry date ranges |
| Hindi or Hinglish prompts | Language code per decision D13; transliterated aliases |
| Only 1 of 3 runs returned | "Not enough runs" instead of a number |
| Plan downgraded | Lowest-priority prompts pause; history kept |
| Time zones | Stored in UTC; shown in the viewer's zone; weeks run Monday to Sunday |
| DataForSEO keeps results 30 days | Every raw response saved on arrival (step 04) |
| An alias added matches a tracked prompt | Prompts re-marked; headline series restart from that date, marked; step 14 treats it as a changed prompt set |
| Every tracked prompt is branded | Headline metrics read "no non-branded prompts"; setup suggests discovery prompts |
| Fewer than 20 mentions for sentiment | "Not enough mentions"; phrases still show |
| Two customers track the same prompt | Fetched once and reused; each project extracts and scores it separately; neither can see the other |
| A client has few non-branded prompts | Warning below 25 on the prompt screen; the all-clients screen shows the change needed to count as real |

## 5. Sample data used

- **Real data:** the 360 stored answers as week 0 of the three demo projects and the 4-week repeat as weeks 1–4, giving real trend lines, ranges and Devanagari prompts on every screen.
- **Acceptance fixtures** from F2's samples (fictional, week of 30 November 2026), seeded so the screens can be checked number by number:

| Fixture | Expected on screen |
|---|---|
| Corvana overview (25 non-branded, 3 branded prompts) | Mention rate 38.1% (35.7% to 39.8%, 294 of 300 valid, last week 30.8%, "+7.3 points, within normal swing"); share of voice 14.2% (13.1% to 15.0%, 789 mentions, last week 13.6%, within normal swing); average position 3.1 (2.9 to 3.4, 112 answers, last week 3.4, within normal swing); citation rate 25.6% (23.0% to 27.6%, 262 answers with sources, last week 12.9%, "+12.7 points, real change") |
| Corvana prompt table | "best CRM for small business in India": 2, 0, 3, 1 of 3; "Corvana vs PipeLoop" (branded): 3, 3, 3, 2; "CRM with WhatsApp integration": 0, 0, No AI Overview, 1; "CRM under ₹1,000 a month": 1, 0, 2, 0 |
| Brand descriptions | PipeLoop 27.9%, 64/32/4%, "simple pipeline" (41), "WhatsApp integration" (37); Briskly 20.5%, 58/36/6%; Salesmint 16.1%, 48/45/7%; Corvana 14.2%, 41/53/6%, "affordable" (21), "basic reporting" (9) |
| Branded panel | 3 prompts, 35 valid answers, Corvana named in 34 (97.1%), 71% positive, "WhatsApp integration" (14), "good value" (9) |
| Northlight all-clients | Halvora Skincare first (30 prompts; mention rate 21.4%, down 11.9 points, real change; needs 10.4 points); Corvana CRM (25; 11.4); Brindle Pet Foods (20; 12.8; under-25 warning); Quillmark Legal (10; 18.1; under-25 warning) |

## 6. Dependencies

- **Needs:** steps 04–07.
- **Provides:** stored checks and metrics for steps 11–14; the screens pilot agencies use.

## 7. Acceptance criteria

- [ ] Weekly checks for 20 seeded projects spread across at least 5 weekdays; daily prompts run at the fixed hour; only Growth can schedule daily prompts, up to 30.
- [ ] Two projects with the same prompt are placed in the same hour and share one set of DataForSEO tasks.
- [ ] Prompts are marked branded on save; adding an alias re-marks prompts and puts a restart marker on the chart.
- [ ] The prompt screen shows 11.4 points for a 25-prompt project and warns at 24.
- [ ] Every value in the Corvana and Northlight fixtures appears exactly as in section 5, including the order of the all-clients rows.
- [ ] Every number on the overview, prompt table and brand table opens the right answers in F3.
- [ ] CSV export contains metrics only; a test confirms no answer text appears in it.
- [ ] A partial check shows its run count and no verdict; two Gemini model labels in a week split the Gemini line with an annotation.
- [ ] The client switcher keeps filters and dates; brand workspaces have none.
- [ ] Cost check: the admin cost view for a seeded Growth-sized project matches the volume formula (24,829 answers, about $42 a month; 17,629 answers, about $30, with daily prompts once a day).

## 8. Testing instructions

1. Seed the Corvana and Northlight fixtures (`pnpm seed:spec`) and compare every screen with section 5.
2. Load the stored answers and the repeat weeks for the demo projects; check that ranges, verdicts and Devanagari prompts display correctly.
3. On staging, create a project with 25 non-branded prompts, run one real weekly check (300 answers, about $0.36 at standard price), and watch it complete in the admin view.
4. Add an alias that matches a tracked prompt and confirm the re-marking and the chart marker.

## 9. Expected outcomes

Agencies can track every client weekly (and Growth agencies daily), see honest numbers with ranges and verdicts, move between clients and see all of them on one screen.

## 10. Risks and open questions

- **Decision D5** changes the daily schedule and, if 1 run a day, needs the range rule from gap G5.
- **Verdicts before week 4** read "baseline" until step 06 has noise parameters from the repeat.
- **Gemini quality:** its numbers carry the model label and coverage everywhere until the repeat shows whether it holds up.
