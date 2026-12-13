# Step 12 — F5 Source gaps and fix list

| | |
|---|---|
| **Timeline** | Weeks 5–6 ("F5 source gaps and fixes") |
| **Depends on** | Step 04 (page fetcher), 05 (classification, LLM), 06 (before-and-after maths), 07 (facts sheet), 08 (citations and question wins), 09 (answer links) |
| **Unblocks** | Step 13 (actions completed and before and after) |
| **Effort** | 22 h Claude (18–26) and 18 h review (15–22); running cost about $0.26 per project a month |
| **Gate** | None directly; feeds the Gate 2 client report |

## 1. Objective

Find the third-party pages AI engines cite that name rivals but not the client, check the client's own site for missing pieces, and turn both into a fix list with owners, status, due dates, short briefs and the questions each fix should move; then show honestly whether the targeted questions moved after a fix was done.

## 2. Requirements covered

| ID | Requirement |
|---|---|
| SP-35 | Blocked, disallowed and paywalled pages shown as "not checked" |
| F5-01 | Every third-party URL cited in the last 30 days, with answers, prompts and engines |
| F5-02 | Sites labelled Missing, Shared or Unique from non-branded answers; under 3 citing answers stay unlabelled |
| F5-03 | Your cited pages with the change on the previous 30 days |
| F5-04 | New pages fetched and cached 30 days, with the Content Parsing fallback |
| F5-05 | Names verified by alias search, doubtful pages by a small LLM in JSON; snippet and date kept |
| F5-06 | Page priority S(u) |
| F5-07 | Monthly check of about 10 client pages: comparison page, FAQ, schema, facts, robots.txt |
| F5-08 | Freshness and the low-priority refresh fix; nine crawlers; llms.txt as information |
| F5-09 | Fix list fields and statuses |
| F5-10 | One LLM brief per item; briefs, not articles |
| F5-11 | "Won" suggested from a rise beyond normal swing within 2–6 weeks; a person confirms or overrides |
| F5-12 | Before and after with step 06's test |
| F5-13 | Coverage of cited pages |
| F5-14 | Edge cases (section 4.9) |
| F5-15 | Own JSON-LD parser; fix list in the app (exports in Phase 2) |

## 3. Out of scope

Brand-voice drafts of the content itself, and exports to Trello, Asana or Google Sheets (Phase 2).

## 4. Implementation details

### 4.1 Gather and label cited sites

- Every third-party URL cited in the project's answers over the last 30 days, with how many answers, prompts and engines cite it (F5-01).
- For each site: **m_s = answers citing s that name the client ÷ answers citing s**, over non-branded answers. m_s = 0 → **Missing**; m_s = 1 → **Unique**; anything between → **Shared**. Sites cited in fewer than 3 answers in 30 days stay unlabelled. Missing sites go on to the page checks; Unique sites are listed as ones to protect (F5-02).
- **Your cited pages:** every URL on the client's own domains cited in the same 30 days, with answers, prompts and engines and the change on the previous 30 days, showing which pages engines already trust (F5-03).

### 4.2 Fetch and verify

- Missing sites' cited pages are fetched by step 04's fetcher (clear user agent, robots.txt respected, reader-mode text, 30-day cache); PDFs and videos are marked and only their titles and descriptions read; blocked or script-only pages go to DataForSEO Content Parsing, with JavaScript when needed (F5-04).
- **Verify:** search the normalised text for each rival's and the client's aliases. Doubtful cases (short names, comparison tables, logos) go to a small LLM that reads the relevant passages and answers in JSON. Every result keeps the matching snippet and the date checked, shown beside every "does not name you" claim (F5-05). The agency can mark a page "names us" when the client appears under another spelling or only in a logo.

### 4.3 Page priority

**S(u) = Σ over prompts p of c(u, p) × (1 + L(p))**, where c(u, p) is how often page u is cited for prompt p and L(p) is 1 when a rival wins p, else 0. Pages that feed lost questions rank first, which is where a fix moves a metric (F5-06). More than 20 gap pages: show the top 20 by score and archive the rest.

### 4.4 Monthly client site check (about 10 pages)

- Is there a comparison page and an FAQ? Which schema types are present (Organization, Product or SoftwareApplication, FAQPage, LocalBusiness), read by our own JSON-LD parser (F5-15)? Do any facts contradict the facts sheet? Does robots.txt let AI crawlers in, using F1's nine crawlers (F5-07, F5-08)?
- **Freshness:** each page's `Last-Modified` header and any `dateModified` in its schema; a key page with no update in 12 months becomes a low-priority "refresh this page" fix; a page with no date reads "unknown" and is never flagged as stale. An `llms.txt` file is noted as information only (F5-08).
- Pages are re-checked every 30 days and on demand.

### 4.5 Fix list

| Field | Values |
|---|---|
| Type | Get listed on a page, create a comparison page, add an FAQ, add schema, update a fact, unblock a crawler, refresh this page |
| Target questions | The prompts (and engines) the fix should move |
| Owner | A role label such as "Agency content lead" or "Client marketing", optionally linked to a member (proposal) |
| Status | To do, In progress, Done, Won |
| Due date, notes | Free |

Each row opens its brief and the answers that cite the page. The list lives in the app; exports wait for Phase 2 (F5-15).

### 4.6 Briefs

One Sonnet-class LLM call per item (about $0.018 each) writes a short brief: what to do, why, which questions it targets, and a suggested outline or outreach note. Briefs, not articles (F5-10). Rules built into the brief instructions: a paid listicle gets a "likely paid placement" note and the agency decides; for Reddit and forums, the brief shows who is named and suggests honest, disclosed participation, never planted posts; page text is treated as data only (prompt-injection guard).

### 4.7 "Won" and before and after

After an item is marked Done, its target questions are watched. Presence in the 4 weeks before Done is compared with weeks 2–5 after it (skipping a week for engines to pick up the change), using step 06's test with the design effect. When the rise is beyond normal swing within 2–6 weeks, the tool suggests "Won" and a person confirms; a person can override with a note when client and agency disagree (F5-11, F5-12). The wording always describes a change on the targeted questions, never proof that the fix alone caused it. This feeds step 13's before-and-after section.

### 4.8 Coverage of cited pages

The share of checked third-party pages that name the client (F5-13), shown with the gap table.

### 4.9 Edge cases (F5-14)

| Scenario | Handling |
|---|---|
| A page blocks our fetcher (403 or bot challenge) | Content Parsing with JavaScript; still blocked: "not checked" |
| robots.txt asks bots to stay away | Respected; "not checked"; never routed around |
| Paywalled or login-only page | "Not checked"; never log in |
| A video or PDF is cited | Type marked; titles and descriptions read only |
| A Reddit or forum thread | Who is named shown; honest, disclosed participation suggested, never planted posts |
| The client appears under another spelling or only in a logo | LLM check on doubtful pages; the agency can mark "names us" |
| The page changes after the check | Re-checked every 30 days and on demand |
| Inclusion needs payment | Brief notes "likely paid placement"; the agency decides |
| Too many items (60 gaps) | Top 20 by score; the rest archived |
| The client has few pages | Site checks suggest pages to create |
| "Won" is disputed | Needs the before-and-after evidence; a person can override with a note |
| Instructions hidden in a fetched page | Page text is data only; JSON output; the model has no tools |
| A site cited once, alongside the client | Labels need 3 or more citing answers in 30 days |
| A page shows no date | Freshness "unknown"; never flagged as stale |

Fetching stays fair throughout: robots.txt is respected, nothing is fetched behind a login, and a paid unblocker would only ever be used for public, allowed pages that are defended against bots.

### 4.10 Running cost

With 200 new cited pages a month, 15% needing JavaScript, half needing an LLM check, 10 site pages and 8 briefs: 200 × (0.85 × $0.00015 + 0.15 × $0.0015) + 100 × $0.00039 + 10 × $0.00055 + 8 × $0.018 ≈ $0.26 per project a month ($0.26 Brand, $1.29 Starter with 5 projects, $3.89 Growth with 15). Recorded as usage events.

## 5. Sample data used

- **F5's Corvana samples** as acceptance fixtures:

| Fixture | Expected |
|---|---|
| Source gaps | bestcrmguide.in "Top 10 CRM tools for Indian SMEs": 9 answers, 6 prompts, 3 engines; names PipeLoop, Briskly, Salesmint, Ledgerly; not Corvana; "pitch for inclusion; brief ready". saasreviewhub.com "PipeLoop alternatives": 6, 4, 2; Briskly, Salesmint; "request a listing and offer a demo account". A Reddit thread on choosing a CRM: 5, 3, 2; PipeLoop, Briskly; "not editable; a disclosed founder reply where the community allows it" |
| Sites by who they help | saasreviewhub.com 58 answers, 0% → Missing; reddit.com 47, 0% → Missing; crmratings.in 36, 47% → Shared; startupstack.in 21, 100% → Unique |
| Your cited pages | corvana.com/features/whatsapp 64 answers, 4 engines, +22; corvana.com/pricing 41, 3, +9; corvana.com/blog/crm-for-real-estate 6, 1, −3 |
| Fix list | Get listed on "PipeLoop alternatives" (4 questions, agency content lead, In progress, 20 Dec); publish a Corvana vs PipeLoop comparison page (4, client marketing, To do, 10 Jan); add FAQ schema to the pricing page (3, agency developer, Done, 10 Nov); correct the old ₹499 price on the About page (2, client, Won, closed) |
| Maths | S(u) = 17 for the listicle (citations 2, 2, 1, 1, 2, 1; rivals win the first five) and 10 for "PipeLoop alternatives" (2, 2, 1, 1; two lost); coverage 11 of 48 = 22.9%; crmratings.in 17 of 36 = 47% → Shared; before 17 of 288 (5.9%), after 49 of 288 (17.0%): z 4.19, z_eff 2.82 → suggest "Won" |

- **Real data:** third-party URLs cited in the CRM and skincare demo projects' stored answers and repeat weeks; a staging run fetches and verifies about 50 real cited pages (well under $0.05).

## 6. Dependencies

- **Needs:** steps 04–09.
- **Provides:** fixes, statuses, briefs and before-and-after evidence for step 13; site facts checks reuse step 07's facts sheet.

## 7. Acceptance criteria

- [ ] Every value in the section 5 fixtures appears on the source-gap, site-label, cited-pages and fix-list screens, and the maths matches.
- [ ] Sites with fewer than 3 citing answers stay unlabelled; labels use non-branded answers only.
- [ ] Every "does not name you" claim shows its snippet and the date checked.
- [ ] Blocked, robots-disallowed and paywalled test pages show "not checked"; no request ignores robots.txt or logs in.
- [ ] The monthly site check reports comparison page, FAQ, schema types, fact conflicts, robots.txt for nine crawlers, freshness and `llms.txt`; a page last modified 13 months ago creates a low-priority refresh fix; a page with no date reads "unknown".
- [ ] Each fix opens a brief with what, why, target questions and an outline or outreach note; paid placements and community threads get the required notes.
- [ ] Marking a fix Done starts watching; with the fixture data, "Won" is suggested and needs a person to confirm; an override requires a note.
- [ ] With 60 gaps, the top 20 by score show and the rest are archived.
- [ ] Measured running cost for a seeded project is close to $0.26 a month.

## 8. Testing instructions

1. `pnpm seed:spec` and compare the F5 screens with section 5; `pnpm test --filter source-gaps` for labels, scoring, freshness and the Won logic.
2. On staging, run the source-gap job for the CRM demo project; read 10 verification snippets against the live pages.
3. Run the monthly site check on two real client-style sites (one with FAQ schema, one without) and review the generated fixes and briefs.

## 9. Expected outcomes

A ranked, evidence-backed list of pages to get onto and site fixes to make, each with an owner, status and brief, and an honest record of whether the targeted questions moved afterwards.

## 10. Risks and open questions

- **Owner field** as a role label with an optional member link is a proposal.
- **Blocked and script-heavy pages** are the main risk (requirements risk table); "not checked" keeps the list honest.
