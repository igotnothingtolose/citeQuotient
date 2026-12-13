# Step 13 — F6 Client reports and live client view

| | |
|---|---|
| **Timeline** | Weeks 5–6 ("F4 gaps and F6 reports") |
| **Depends on** | Step 06 (snapshots and maths), 08 (metrics), 09 (evidence links), 10 (report engine and PDF), 11 (wins and losses), 12 (actions and before and after) |
| **Unblocks** | **Gate 2** (one client report sent); pilots |
| **Effort** | 19 h Claude (15–24) and 16 h review (13–19); about $0.04 per project a month with weekly reports |
| **Gate** | **Gate 2:** one client report has gone out |

## 1. Objective

Send each client a weekly or monthly report in the agency's brand, as a link and a PDF, with trends and ranges, wins and losses, what changed, actions completed and an honest before and after; and give each client a live, view-only link to its own dashboard between reports. Numbers in a sent report never change, and the AI-written summary can never invent a number or a quote.

## 2. Requirements covered

| ID | Requirement |
|---|---|
| SP-27 | Report pages rendered from frozen snapshots with the app's components |
| SP-29 | Report email through Resend with bounce and complaint handling |
| F6-01 | Agency branding: logo, colours, display name, sender name and reply-to, footer, call to action |
| F6-02 | Reports on our domain under the agency's path |
| F6-03 | Weekly (one screen) and monthly (full) templates with the eight fixed sections |
| F6-04 | Three more fixed sections: how AI describes each brand, branded questions, cited pages |
| F6-05 | Headline numbers use non-branded prompts |
| F6-06 | Schedule per project with an optional "hold for approval" |
| F6-07 | Frozen snapshot, same components, a 3–5 sentence LLM narrative from the given numbers only, PDF |
| F6-08 | Number check, with template sentences as the fallback |
| F6-09 | Phrase check, with template sentences as the fallback |
| F6-10 | Delivery: PDF stored, unguessable link, email under the agency's name and reply-to; monthly attaches the PDF, weekly sends the link |
| F6-11 | Archive with re-send, download, opens and link views |
| F6-12 | Live client view with agency-chosen sections, optional passcode, revoke and reissue, and shutdown on archive or cancellation |
| F6-13 | Report maths via step 06 |
| F6-14 | Edge cases (section 4.9) |
| F6-15 | The agency's mark on every page; ours nowhere on agency plans |
| F6-16 | Before and after never claims causation |
| DR-01 | Monthly report as the demo report's 4 A4 pages; link and PDF from the same page |
| DR-02 | Every number shows its range or runs; changes in words |
| G2 | One client report sent |

## 3. Out of scope

Custom report domains and client logins (Phase 2, with the Scale plan); a drag-and-drop report builder (Phase 2).

## 4. Implementation details

### 4.1 Branding (set once per agency)

Logo (uploaded to R2, with a size and contrast check and a preview before saving), accent colour, display name, email sender name and reply-to address, footer and call to action (F6-01). Used by reports, the live client view, audits (step 10) and report-scoped evidence (step 09). Reports live on our domain under the agency's path, for example `/r/<agency>/<token>` (F6-02).

### 4.2 Templates

- **Monthly (full report),** laid out as the demo report's four A4 pages:
  1. Headline, the AI-written summary (numbers checked), weekly trend with range band, what changed (narrative plus annotations such as a model change).
  2. The four metrics with ranges, run counts and verdicts in words; share of voice by engine; wins and losses.
  3. How AI describes each brand (share of voice against positive sentiment, phrases used most); branded questions (mention rate, sentiment and wrong facts for questions that name the client); cited pages (the client's most-cited pages and citation share).
  4. Actions completed; before and after; method.
- **Weekly (one-screen summary):** the requirements fix the sections but not the weekly layout. Proposal: the summary, the four metric tiles with verdicts, a small trend, counts of wins, losses and actions completed, and a link to the live view.
- Every headline number uses non-branded prompts (F6-05). Sections are fixed in Phase 1 (F6-03, F6-04).

### 4.3 Schedule and approval

Per project, for example Mondays at 9:00 IST or the 1st of each month, sent at 9:00 in each recipient's time zone, with an optional "hold for approval" step where the agency reviews the draft and releases it (F6-06).

### 4.4 Generating a report

1. **Freeze a snapshot** of every number from step 06 at generation time; a sent report never changes.
2. **Render** the report route with the same components as the app.
3. **Narrative:** a Sonnet-class LLM writes 3–5 sentences using only the numbers in the snapshot (about $0.01 a report).
4. **Number check:** every number in the narrative must appear in the snapshot, after normalising formats (14% and 14.0%, ₹ amounts, "3 of 3"); if any does not, template sentences replace the narrative (N ⊆ S).
5. **Phrase check:** every quoted phrase must match a stored phrase word for word, or template sentences replace the narrative (Q ⊆ P).
6. **PDF** through step 10's Chromium worker (about 300 KB, under 2 MB, vector charts, embedded Devanagari font).

### 4.5 Delivery and archive

The PDF goes to R2, the report gets an unguessable link, and Resend emails the client under the agency's display name with the agency's reply-to: monthly reports carry the link and the attached PDF, weekly reports the link only (F6-10). The archive lists every past report for re-sending and download, with email opens and link views counted (F6-11).

### 4.6 Report maths (from step 06)

Trend band = lowest and highest of the 3 runs (bootstrap interval for 20+ prompts); wins and losses per question-engine cell against the previous period, with moves between 1 and 2 runs "unsettled" and not counted; monthly totals tested with the clustered z-test before a rise or fall is reported; before and after compares 4 weeks before an action with weeks 2–5 after it and needs at least 2 weeks of "after" data and 100 runs in each window, otherwise "too early to tell" (F6-13). The before-and-after wording describes what moved on the targeted questions, never that the action caused it (F6-16).

### 4.7 Live client view

Each client project gets an unguessable, view-only link to its current dashboard in the agency's branding, updated after every check. The agency chooses the sections shown (for example the four tiles with verdicts, the weekly trend, the prompt table), can add a passcode (stored hashed), and can revoke the link and issue a new one. The link stops working when the project is archived or the agency cancels, and then shows the agency's contact details. There is no sign-in, no editing, no settings or billing, no other client and no mention of our product (F6-12). It is served from current metrics, so it adds no data cost.

### 4.8 Branding rule

On agency plans, the agency's name, mark, accent colour and call to action appear on every page, and ours appear nowhere: not in the report, the PDF metadata, the email, the live view or the evidence route (F6-15).

### 4.9 Edge cases (F6-14)

| Scenario | Handling |
|---|---|
| First report, fewer than 2 checks | A "baseline report" with current numbers and no change labels |
| A week is missing (provider outage) | A gap in the line with a note; no change label for that week |
| The engine's model changed | Annotated on the chart and in "What changed" |
| A poor logo upload | Size and contrast check with a preview before saving |
| The client's email bounces | Tell the agency; pause sending to that address |
| The client unsubscribes | Honoured; the agency sees who opted out |
| The agency wants to hide a bad week | Numbers cannot be edited; the agency can add a comment |
| The narrative invents a number | The number check fails; template sentences are used |
| The plan is downgraded and projects pause | Reports for paused projects stop; the archive stays |
| Recipients in other time zones | Sent at 9:00 in each recipient's zone |
| A large PDF | Vector charts; under 2 MB |
| Deliverability | SPF, DKIM and DMARC on our domain; the agency's name as sender display name; warm-up |
| A client forwards its link | It shows one project, read-only; the agency can add a passcode, or revoke and reissue |
| The project is archived or the agency cancels | The link stops working and shows the agency's contact details |

## 5. Sample data used

- **F6's sample** (November 2026 monthly report for Corvana CRM, sent by Northlight Digital on 1 December) as the acceptance fixture: summary "Corvana's share of voice rose from 11% to 14% in November. ChatGPT drove most of the gain; Gemini was flat."; won 5 question-engine cells (including "CRM under ₹1,000 a month" on AI Overviews), lost 2; PipeLoop 28.1% share of voice and 64% positive, Corvana 14.0% and 41%, Corvana phrases "affordable" and "basic reporting"; 3 branded questions, named in 97% of answers, 71% positive, ChatGPT has not repeated the old ₹499 price since 19 November; citation share 3.5%, up from 3.3% in October, most cited corvana.com/features/whatsapp in 64 answers; a Gemini model change annotated on 18 November; 3 fixes done, 1 confirmed won; method "25 non-branded prompts × 4 engines × 3 runs each week; 1,176 of 1,200 answers returned; 3 branded prompts reported apart; India, desktop, English".
- **Before and after rows:** "Listed on 'Top 10 CRM tools for Indian SMEs', 14 Oct": 6 target questions, 17 of 288 runs (5.9%) before, 49 of 288 (17.0%) after, real change. "FAQ schema on the pricing page, 10 Nov": 3 questions, 22 of 144 (15.3%) before, measuring until 10 December, too early to tell.
- **Live view sample:** Corvana's team opens Northlight's link and sees this week's four tiles with verdicts, the weekly trend and the prompt table Northlight chose, under Northlight's logo, and nothing else.
- **The demo report's monthly pages 1–4** as the visual specification.
- **Real data:** a monthly report for a demo project built from the 4-week repeat.

## 6. Dependencies

- **Needs:** steps 06, 08–12; Resend with the warmed sending domain; agency branding inputs from pilots.
- **Provides:** reports and live views for pilots; Gate 2 evidence.

## 7. Acceptance criteria

- [ ] The Corvana November fixture renders all sections with the values in section 5, as four A4 pages matching the demo report, and the PDF matches the web page.
- [ ] A narrative containing a number not in the snapshot, or a quote not in the stored phrases, is replaced by template sentences (automated tests with planted errors).
- [ ] A sent report's numbers stay identical after new checks arrive (snapshot test).
- [ ] Scheduled sends go out at 9:00 in the recipient's zone; "hold for approval" holds until released.
- [ ] Monthly emails carry link and PDF, weekly emails the link only, both under the agency's display name and reply-to, passing SPF, DKIM and DMARC.
- [ ] The archive re-sends and downloads past reports and counts opens and link views.
- [ ] Live view: shows only the chosen sections; passcode works; revoking breaks the old link; archiving or cancelling shows the agency's contact details; no sign-in, settings, billing, other clients or mention of our product.
- [ ] A search of report HTML, PDF metadata, emails and the live view finds no trace of our product name on agency plans.
- [ ] Every edge case in 4.9 has a test; a bounce pauses that address and notifies the agency.
- [ ] **Gate 2:** at least one real client report from a pilot agency has been delivered, with its archive record and delivery event.

## 8. Testing instructions

1. `pnpm seed:spec`, generate the Corvana November report, and compare the web page and the PDF with section 5 and the demo report.
2. Run the narrative tests (`pnpm test --filter reports`) with planted invented numbers and quotes.
3. On staging, schedule a weekly report to your own address with "hold for approval"; approve it; check the headers and the attachment rules.
4. Open a live client view in a private window; set a passcode; revoke it; archive the project.

## 9. Expected outcomes

Agencies send reports that look like their own work, with numbers clients can trust and a before and after that proves the work without overclaiming, plus a live link clients can open any time.

## 10. Risks and open questions

- **Weekly layout** is a proposal (4.2).
- **Before and after needs 4 or more weeks per action** (requirements risk table): early pilots will see "too early to tell" until the windows fill.
- **Inbox placement** depends on the sending domain having been set up and warmed since week 1 (brief B5).
