# Step 10 — F1 Instant audit and the report engine

| | |
|---|---|
| **Timeline** | Weeks 3–4 ("F1 audit: queue, fetcher, PDF") |
| **Depends on** | Steps 04, 05, 06 and 07; step 02's timing results |
| **Unblocks** | Free audits to prospects (week 5); step 13 (reuses the report engine); step 07's trial start and prompt import |
| **Effort** | 28 h Claude (23–32) and 24 h review (19–27) |
| **Gate** | **Gate 1:** the audit finishes inside 10 minutes |

## 1. Objective

Turn a domain into a branded AI-visibility audit in about 10 minutes for about $0.76 of data: the conversation starter for every sale and the agency's own sales tool. Build the report engine (report routes, print styles, PDF) that F6 reuses.

## 2. Requirements covered

| ID | Requirement |
|---|---|
| SC-04 | A city named in a question works through the words; no city targeting |
| SP-27 | Report pages are Next.js routes rendered from frozen snapshots with the app's components |
| SP-28 | PDFs from headless Chromium on Railway: A4, print styles, embedded fonts including Devanagari, 2–5 seconds |
| SP-35 | "Not checked", "could not check", "no answer" and coverage shown instead of guesses |
| F1-01 | Intake: domain, category, market, language, up to five rivals; domain check |
| F1-02 | Question drafting: 20 questions (15–25), five intents, category templates, editable, runs at once by default |
| F1-03 | Non-brand intents worded without the brand; a question naming the prospect is branded |
| F1-04 | Questions × 4 engines × 3 runs to the priority queue in calls of up to 100, tagged, with pingback |
| F1-05 | robots.txt check for nine crawlers (four decide reach, five informational); llms.txt noted |
| F1-06 | Facts from 5 key pages, labelled "from your website", unsure facts dropped |
| F1-07 | Pingbacks trigger fetches; raw saved; common record written |
| F1-08 | Straggler rule: Live re-request at minute 6; close at minute 9 with coverage per engine |
| F1-09 | Extraction overlaps collection, including claims against the site's facts |
| F1-10 | The 60 most-cited third-party pages checked; rivals-not-you pages with snippets |
| F1-11 | Share of voice, mention rate, question wins; five ranked fixes from a rule and one LLM call |
| F1-12 | Branded questions kept out of the headline, in their own block |
| F1-13 | Unguessable link, no login, expiry (90 days) and view counts; same page as PDF; agency or our branding |
| F1-14 | Twelve report blocks |
| F1-15 | The method line |
| F1-16 | Audit maths (via step 06) |
| F1-17 | Audit edge cases (section 4.9) |
| F1-18 | About $0.76 per 20-question audit, $0.93 for 25, $1.14 worst case |
| F1-19 | 6–8 minutes typical; inside 10 minutes |
| DR-01 | The audit laid out as the demo report's 6 A4 pages; link and PDF from the same page |
| DR-02 | Every number shows its range or runs |
| G1 | The audit finishes inside 10 minutes |

## 3. Out of scope

Grounding questions in search-demand data (Phase 2); the monthly report (step 13); tracking (step 08).

## 4. Implementation details

### 4.1 The audit job (one job, fanned out, folded back)

| Stage | Time | What happens |
|---|---|---|
| 1. Intake | Under 1 minute | Domain, category (for example "CRM software"), market (India, US or UK), language, up to five rivals. Step 07's domain check confirms the site resolves and loads. |
| 2. Question drafting | About 20 seconds | A Sonnet-class LLM reads the home, about and pricing pages and drafts 20 buyer questions (15–25 allowed) across discovery, comparison, problem, price and brand. A template list per category keeps the mix balanced and words discovery, comparison, problem and price questions without the brand. The user may edit; the default is to run at once. Questions are drafted in the chosen language. |
| 3. Submit | Seconds | 20 × 4 × 3 = 240 tasks to the priority queue in 3 calls of up to 100, each tagged (audit, question, engine, run) with the pingback URL. |
| 4. Site checks (parallel) | About 1 minute | robots.txt (4.2) and 5 key pages; an LLM extracts facts (prices, founding year, locations, services), labelled "from your website", dropping any fact it is unsure of. |
| 5. Collect | 2–6 minutes | Pingbacks trigger fetches; raw JSON to R2; the adapter writes the answer record (step 04). |
| 6. Straggler rule | Minutes 6 and 9 | At minute 6, missing answers are re-requested in Live mode (seconds for AI Mode, up to about 2 minutes for ChatGPT and Gemini). At minute 9 the audit closes and shows its coverage, for example "236 of 240 answers", per engine. |
| 7. Extract | Overlapping | Real-time extraction (step 05): brands in order, sources classified, "cited but not named" flagged, claims compared with the site's facts. |
| 8. Source gaps | About 1 minute | The 60 most-cited third-party pages are fetched (30-day cache) and checked for rival and prospect names; pages that list rivals but not the prospect go into the report with the proving snippet. |
| 9. Score and rank fixes | About 20 seconds | The metric layer computes share of voice, mention rate and question wins; a ranking rule (4.3) and one LLM call produce five fixes, each tied to the questions it should move. |
| 10. Branded apart | — | Questions that name the prospect (F2's rule) stay out of the headline numbers and get their own block. |
| 11. Publish | About 20 seconds | The web report goes live at an unguessable link; headless Chromium prints the same page to PDF. |

The time budget (T ≈ slowest engine + extraction tail + render ≤ 9 + 0.5 + 0.5 minutes) is an internal engineering target; users see a progress view with stages and live coverage. (This answers the 8 December doc comment on whether the budget is shown.)

### 4.2 AI crawler check

| Crawler | Meaning | Counts toward fix reach |
|---|---|---|
| OAI-SearchBot | ChatGPT search; sites that block it are not shown in ChatGPT search answers | Yes |
| GPTBot | OpenAI training | Yes |
| Googlebot | AI Overviews and AI Mode follow it | Yes |
| Google-Extended | Gemini training and grounding; blocking it does not remove a site from AI Overviews or AI Mode | Yes |
| ChatGPT-User, PerplexityBot, Perplexity-User, Claude-SearchBot, Claude-User | Information only; none decides whether an engine we track can show the site | No |

The table reports what the file allows, not what each bot does (OpenAI says robots.txt may not apply to ChatGPT-User; Perplexity says its user fetcher generally ignores it). An `llms.txt` file is noted when present, as information only. A 404 robots.txt means every crawler is allowed; a timeout shows "could not check".

### 4.3 Fix ranking

Candidate fixes come from findings: unblock a crawler, get listed on a page that lists rivals, publish a comparison page, add an FAQ or schema, correct a wrong fact. Each gets **score = (reach × severity × confidence) ÷ effort**, with reach = question-engine cells affected ÷ (Q × E), severity and effort 1–3, confidence 0–1. The five informational crawlers add no reach. A default severity, effort and confidence per fix type is set in configuration, anchored to F1's examples (unblock OAI-SearchBot: reach 0.25, severity 3, confidence 0.9, effort 1, score 0.675; get listed on a page cited for 6 questions on 2 engines: 0.15, 2, 0.8, 2, 0.120; publish a comparison page for 4 questions on 2 engines: 0.10, 2, 0.7, 2, 0.070). The top five go to one LLM call that words them and ties each to its questions.

### 4.4 The report: twelve blocks and a method line

| Block | Shows |
|---|---|
| Headline | The one finding that matters, with its number |
| Share of voice | Each brand's share of brand mentions in non-branded answers, overall and per engine |
| Questions you lose | Questions where rivals are named and the prospect is not, with the exact answer |
| Sources AI cited | Most-cited domains by type |
| Pages that list rivals, not you | Verified pages with the snippet as proof |
| Wrong facts | Claims that contradict the prospect's site, framed as "compared with your website" |
| AI crawler access | Which AI crawlers robots.txt allows |
| Five fixes | Ranked actions, each with the questions it should move |
| Branded questions | Questions that name the prospect, kept out of the headline numbers |
| How AI describes each brand | Each brand's sentiment and most-used phrases, from non-branded answers |
| Questions you nearly win | The prospect is named but a rival wins (F4's Weak label) |
| Sources by who they help | Cited sites labelled Missing, Shared or Unique (F5's rule, from `packages/core`) |

The method line closes it, for example: "20 questions × 4 engines × 3 runs = 240 answers, captured 7 September 2026, India, desktop, English. 236 of 240 answers returned; headline numbers use the 19 questions that don't name Corvana."

Layout follows the demo report's six A4 pages: Audit 1 (headline, four key numbers, share of voice, first fix), Audit 2 (lost questions, the rival that wins each per engine, ChatGPT's exact answer), Audit 3 (share of voice by engine, citations by site type, most-cited sites labelled Missing, Shared or Unique), Audit 4 (rivals-not-you pages, wrong price, robots.txt for nine crawlers), Audit 5 (how AI describes each brand, near wins, the question that names the prospect), Audit 6 (five ranked fixes, method, the agency's call to action).

### 4.5 Branding, link and PDF

- Agency plans carry the agency's logo, colours and call to action; the Free plan carries ours (F1-13).
- The link is an unguessable token (at least 128 bits), needs no login, expires after 90 days by default, and counts views (the strategy says no sign-up to view; decision D4).
- **Report engine (shared with step 13):** a Next.js report route renders a frozen audit snapshot with the app's components; print styles produce A4 pages; a Railway worker (about 1 GB) runs headless Chromium to print the same route to PDF in 2–5 seconds, with fonts embedded (including Noto Sans Devanagari) and vector charts; target under 2 MB; the PDF is stored in R2.

### 4.6 Repeat audits, limits and deletion

- The same domain with the same settings within 24 hours reuses the earlier results; the Free plan allows 3 audits a month; audits are rate-limited per domain; plan audit limits come from step 07.
- On a deletion request, the audit's answers links, extractions, report and PDF are deleted; links expire after 90 days by default.

### 4.7 Error handling

40101 retried once; 40102 recorded as "no answer"; 40200 or 40210 block new audits and alert us. A site that blocks the fetcher goes to Content Parsing; if still blocked, facts and crawler checks say "not checked".

### 4.8 Cost tracking

Each audit records its data and LLM cost: 240 × $0.0024 = $0.576 for answers, about $0.120 for parsing, $0.035 for 66 page fetches and checks, $0.030 for drafting, facts and fixes, about $0.76 in all; $0.93 for 25 questions; $1.14 if every answer went to Live mode. PDF rendering costs under $0.001.

### 4.9 Edge cases (F1-17)

| Scenario | Handling |
|---|---|
| The brand appears in no answer | The report still shows who wins and where they are cited; position metrics read "not mentioned", never zero |
| No rivals given | The five most-mentioned brands become rivals, marked "found in answers" |
| Redirects or several country sites | Follow redirects; every listed domain counts as the prospect's own |
| The brand name is a common word ("Spark", "Notion") | Alias rules need a context word; the LLM confirms; doubtful matches go to review |
| No AI Overview for a question | "No AI Overview"; out of AI Overview percentages; still billed |
| One engine is slow | Live re-request at minute 6; close at minute 9 with coverage per engine |
| DataForSEO errors | Section 4.7 |
| robots.txt missing or unreachable | 404 means all crawlers allowed; a timeout shows "could not check" |
| The site blocks our fetcher | Content Parsing fallback; still blocked: "not checked" |
| Hindi or Hinglish market | Questions drafted in the chosen language; Hindi language code per decision D13 |
| The same domain audited again and again | Reuse results for 24 hours; 3 audits a month on Free; rate limit per domain |
| Instructions hidden in the prospect's pages | Page text treated as data only; strict JSON; no tools for the model |
| A city named in a question ("Best CRM in Pune") | Works through the words; true city targeting is Phase 2 |
| The prospect asks to delete the audit | Delete answers and report; links expire after 90 days by default |
| The site itself is out of date | Wrong facts read "compared with your website"; onboarding later replaces this with a facts sheet |
| A drafted question names the prospect ("Corvana vs PipeLoop") | Counted as branded and shown in the branded block |

## 5. Sample data used

- **Step 02's timing report** sets the minute-6 and minute-9 expectations per engine.
- **F1's Corvana sample** as the acceptance fixture: headline "AI recommends PipeLoop in 14 of 19 buyer questions. Corvana appears in 3."; share of voice Corvana 4.5%, PipeLoop 31.7%, Briskly 23.1%, Salesmint 18.1%, others 22.6%; the lost question "Best CRM for small business in India" (ChatGPT names PipeLoop, Briskly and Salesmint in all 3 runs); sources 43% review sites and listicles, 24% rival sites, 15% community, 6% own site; "Top 10 CRM tools for Indian SMEs" names 4 rivals and not Corvana; ChatGPT's ₹499 starter price in 3 of 3 runs against ₹799 on the pricing page; OAI-SearchBot blocked; fix 1 "Unblock OAI-SearchBot: affects all 20 questions on ChatGPT"; branded question "How much does Corvana CRM cost?" (12 of 12 answers, 8 positive); phrases (PipeLoop "simple pipeline", "WhatsApp integration"; Briskly "generous free plan"; Corvana "affordable"); near win "CRM under ₹1,000 a month" on AI Overviews (Corvana 1 of 3, Salesmint wins); saasreviewhub.com Missing, crmratings.in Shared, startupstack.in Unique; the method line in 4.4.
- **The demo report's audit pages 1–6** as the visual specification.
- **Real audits** on staging for brands from `brands.csv` in all three categories, including one Hinglish audit.

## 6. Dependencies

- **Needs:** steps 04–07; step 02's timing; a Sonnet-class model through the LLM interface; the Railway PDF worker.
- **Provides:** the audit, the report engine for step 13, and question lists for step 07's prompt import.

## 7. Acceptance criteria

- [ ] An audit from intake to published link completes on staging for three real brands, each inside 10 minutes, with the straggler rule exercised at least once; typical runs take 6–8 minutes.
- [ ] Coverage per engine appears on the report and in the method line.
- [ ] Question drafting gives 20 questions (15–25 configurable) across all five intents; non-brand intents never contain the brand; a question naming the prospect lands in the branded block.
- [ ] The Corvana fixture renders all twelve blocks and the method line with the values in section 5.
- [ ] The crawler table lists nine crawlers; only the first four add reach; `llms.txt` shows as information.
- [ ] Fix scores for F1's three examples compute to 0.675, 0.120 and 0.070, and the five fixes each list their questions.
- [ ] The link works signed out, expires after 90 days, counts views, and the PDF matches the web page (same blocks, A4, Devanagari text intact, under 2 MB).
- [ ] Agency-plan audits carry the agency's branding and none of ours; Free-plan audits carry ours.
- [ ] Re-auditing the same domain within 24 hours reuses results; a fourth Free audit in a month is blocked.
- [ ] Each edge case in 4.9 has an automated test.
- [ ] Measured data cost of a 20-question audit is within 15% of $0.76.

## 8. Testing instructions

1. `pnpm test --filter audit` for drafting rules, crawler parsing, fix scoring, edge cases and the fixture report.
2. On staging, run three audits at different times of day; save the timing log (per-engine readiness, stragglers, Live re-requests, total) for Gate 1.
3. Open each report signed out on a phone; download the PDF and compare it page by page with the web view and the demo report.
4. Audit a site that blocks bots and one with no robots.txt; check "not checked" and "all allowed" states.
5. Compare the audit's recorded cost with DataForSEO's dashboard for the same tasks.

## 9. Expected outcomes

A working 10-minute audit that agencies can send as a link or PDF, branded as theirs, with every number backed by its runs and coverage; the shared report engine for F6.

## 10. Risks and open questions

- **10-minute promise:** if step 02 or these runs show the priority queue misses minute 6 too often, the documented options are Live mode for everything ($0.96 an audit) or the standard queue for a "report by email within the hour" variant ($0.29).
- **D4 (sign-up to view):** built as no sign-up, per the requirements.
- **Fix-type defaults** for severity, effort and confidence are anchored to F1's three examples; review the table once.
- **Doc comments of 8 December** on question drafting and facts are answered in 4.1: the LLM reads the site and writes questions with templates as guardrails; facts come from the site, labelled as such, until a client's facts sheet exists.
