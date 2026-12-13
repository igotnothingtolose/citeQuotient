# Step 09 — F3 Evidence

| | |
|---|---|
| **Timeline** | Weeks 3–4 ("F2 tracking and F3 evidence") |
| **Depends on** | Steps 04, 05 and 06 |
| **Unblocks** | Steps 08 (number links), 11 (cell links), 12, 13 (report links) and 14 (alert links) |
| **Effort** | 10 h Claude (9–14) and 9 h review (7–11) |
| **Gate** | None directly |

## 1. Objective

Show the actual answer behind every number: the rendered text safely displayed, the brands in order and how each is described, every source sorted by type, the flags that matter (especially "your page was cited but you weren't named"), the three runs side by side, and a stable link that reports and alerts can point to. It adds no data cost: everything comes from answers F2 already stores.

## 2. Requirements covered

| ID | Requirement |
|---|---|
| SP-33 | No raw JSON or answer dumps exported; a processed CSV instead |
| SP-35 | A "no sources shown" badge rather than a guess |
| F3-02 | Markdown rendered through a sanitiser; links open in a new tab with noopener; Devanagari font |
| F3-03 | Client mentions in the accent colour, rivals in grey, unknown brands underlined and sent to F4's queue |
| F3-04 | Kept phrases underlined; the card lists every brand's label and phrases; "branded prompt" badge |
| F3-07 | Flags shown: cited but not named, named but not cited, no sources shown |
| F3-08 | Fan-out queries for ChatGPT only |
| F3-09 | Runs 1–3 side by side with a summary line |
| F3-10 | A stable permalink for every answer, used by F6 and F7 |
| F3-11 | Position, source mix, cited-but-not-named rate and Jaccard overlap displayed (computed in step 06) |
| F3-12 | Stored markdown, screenshots only when a user asks; side-by-side comparison (diff view in Phase 2) |
| F3-13 | Evidence edge cases (section 4.7) |
| F3-14 | Domain lists editable per project; any domain can be relabelled; changes recompute past answers |
| F3-15 | Evidence from our stored markdown, never a live fetch |

## 3. Out of scope

Extraction and classification logic (step 05); a text diff between runs (Phase 2).

## 4. Implementation details

### 4.1 The evidence card

Header: prompt · engine · run k of 3 · capture time in the viewer's zone · model label · country · language, plus a "branded prompt" badge when the prompt names the client. Then:

1. **The rendered answer**, with the client's mentions in the agency's accent colour, rivals in grey, unknown brands underlined (linking to F4's review queue), and each kept phrase underlined.
2. **Brands in order:** position, brand, role (client, rival, unknown sent to review), sentiment label and phrases.
3. **Sources:** number, URL and title, type (own, rival, community, business profile of the client or a rival, or third party with its sub-type).
4. **Flags**, for example: "Your page corvana.com/features/whatsapp was cited, but this answer never names Corvana."
5. **Fan-out queries** (ChatGPT only, the searches it ran behind the answer).
6. **Runs compared:** runs 1, 2 and 3 side by side with a summary such as "Corvana named in 2 of 3 runs; sources overlap 40%" (Jaccard on cited domains).

### 4.2 Safe rendering

Stored markdown is rendered to HTML through an allow-list sanitiser: no scripts, forms, iframes or auto-loading images (external images show as a link); links open in a new tab with `rel="nofollow noopener noreferrer"`; tables kept; sections longer than a set length fold. Highlights are inserted from step 05's character offsets before rendering, so they land correctly in English, Hindi and Hinglish text; a Devanagari face (Noto Sans Devanagari) is loaded. The sanitiser is the only thing between third-party text and a client's browser, so it gets its own test suite.

### 4.3 Never a live fetch

The card renders only from our stored markdown and extraction (F3-15): DataForSEO keeps results for 30 days and HTML for 7. Screenshots are an explicit user request (F3-12): a "request screenshot" button appears only while DataForSEO still holds the task, records the cost ($0.004 for a SERP, $0.0048 for a page) and is capped per workspace.

### 4.4 Permalinks

Every answer has a stable URL per project. Inside the app it requires workspace membership. Reports and the live client view (step 13) link to a read-only, agency-branded evidence route under their own unguessable token, so a client can open the answer behind a number without signing in and without seeing anything else. This route design is a proposal; the requirements only say F6 and F7 point to permalinks.

### 4.5 Answer lists

Clicking any number in F2, F4 or F5 opens a filtered list of the answers behind it (by prompt, engine, run, date or flag), each opening its card.

### 4.6 Domain lists

A project settings page lists every cited domain with its class. The agency can relabel any domain (for example, a rival that is also a partner, or a site that is really a marketplace) and add own or rival domains. Each change triggers step 05's recompute of past answers and step 06's metrics.

### 4.7 Edge cases (F3-13)

| Scenario | Handling |
|---|---|
| No sources shown (9% of ChatGPT and 24% of Gemini answers in testing) | "No sources shown" badge; out of citation denominators |
| Google Business Profile citations (18% of AI Overview and 38% of AI Mode references) | Shown as the client's or a rival's profile when the name matches an alias |
| Tracking parameters and google.com redirect links | Normalised before classifying |
| Subdomains and country sites (blog.corvana.com, corvana.in) | Own |
| Marketplace listings | Third party, marketplace sub-type |
| A rival is also a partner | Stays "rival"; the agency can relabel |
| Very long answers with tables | Tables kept; long sections fold |
| Hindi answers | Indian-script fonts; Devanagari aliases; highlighting across scripts |
| Unsafe content (injected HTML, odd links) | Sanitised; nofollow noopener; external images not loaded |
| Brand appears only in a source title | Not a mention; visible in the source list |
| One domain cited several times | Counted once per answer in domain shares; every URL listed |
| A client asks for every raw answer | Evidence inside reports and a processed CSV of derived fields (brands, labels, sources, flags); no raw JSON and no answer-text dump |

## 5. Sample data used

- **The 360 stored answers:** every card renders, including the Devanagari answers (prompts A10, B10, C10) and Hinglish answers; the 22 Gemini and 8 ChatGPT answers without sources show the badge; AI Overview and AI Mode business-profile references show as profiles; all 90 ChatGPT answers show fan-out queries.
- **F3's sample card** (fictional) as a UI fixture: "best CRM for small business in India" · ChatGPT · run 2 of 3 · 7 December 2026, 10:42 IST · gpt-6 · India · English. Brands: 1 PipeLoop (rival), 2 Briskly (rival), 3 Salesmint (rival), 4 Corvana (client), 5 Ledgerly (unknown, sent to review). Sources: bestcrmguide.in/top-crm-india (third party, listicle); pipeloop.com/pricing (rival); reddit.com/r/IndianStartups/… (community); corvana.com/features/whatsapp (own); Google Business Profile: Briskly Technologies (rival profile). The cited-but-not-named flag; three fan-out queries; descriptions (PipeLoop positive "popular pick", "simple pipeline"; Briskly positive "generous free plan"; Salesmint neutral "GST-ready invoicing"; Corvana neutral "affordable option for small teams"; Ledgerly neutral, no phrase).

## 6. Dependencies

- **Needs:** steps 04–06.
- **Provides:** cards, answer lists and permalinks for steps 08, 11, 12, 13 and 14.

## 7. Acceptance criteria

- [ ] The F3 sample card renders exactly as described in section 5.
- [ ] Sanitiser tests: `<script>`, `<form>`, `<iframe>` and inline event handlers removed; external images not loaded; every link has `target="_blank"` and `rel="nofollow noopener noreferrer"`.
- [ ] Highlights land on the right words in English, Hinglish and Devanagari answers from the fixtures.
- [ ] Run comparison shows "k of 3" and the source-overlap percentage (Jaccard), checked against step 06's test vector (0.4 for {a, b, c, d} and {a, b, e}).
- [ ] Permalinks are stable across deploys; a non-member gets "not found"; the report-scoped route shows one answer, read-only, in agency branding.
- [ ] Relabelling a domain recomputes past answers and the affected metrics.
- [ ] The processed CSV contains no answer text and no raw JSON (automated check).
- [ ] Rendering a card makes no outbound network calls (test with network blocked).
- [ ] The screenshot button appears only within DataForSEO's retention window and records its cost.

## 8. Testing instructions

1. `pnpm test --filter evidence` for the sanitiser, highlight and permalink suites.
2. Open 15 random fixture cards on staging: 5 per language, at least 3 Gemini answers without sources, and 3 AI Mode answers with business profiles.
3. Relabel one community domain as third party in a demo project; confirm the source mix and citation figures change on F2's screens.
4. Download the processed CSV and search it for a sentence from an answer: it must not be there.

## 9. Expected outcomes

Every number in the product can be traced to the answers behind it, shown safely and in the right script, with sources and flags that tell an agency exactly what to fix.

## 10. Risks and open questions

- **Report-scoped evidence route** (4.4) is a proposal for how clients open evidence without logins (client logins are Phase 2).
- **Screenshots** are useful only while DataForSEO still holds the task (results 30 days, HTML 7 days).
