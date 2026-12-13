# Phase 1 requirements traceability

Every requirement in the Phase 1 Implementation Report (rev 130) has an ID below and the step that builds it. Each step file repeats the IDs it covers, with the full detail. If a requirement is not in this list, it is not in Phase 1.

Sources: **Main** = the report's main tab; **SP** = Shared platform tab; **F1–F8** = feature tabs; **RR** = Data Readiness Review; **Plan** = the build-plan and architecture diagrams in the main tab; **Strategy** = the plan table in the strategy doc (cited by the report for plan limits).

Steps: S01 Foundations · S02 Week-1 data validation · S03 Accounts and data model · S04 Collection pipeline · S05 Extraction · S06 Metric layer · S07 Onboarding and plans · S08 F2 Tracking · S09 F3 Evidence · S10 F1 Instant audit · S11 F4 Competitor gaps · S12 F5 Source gaps · S13 F6 Client reports · S14 F7 Alerts · S15 F8 Billing · S16 QA and launch.

## Scope and delivery

| ID | Requirement | Source | Step |
|---|---|---|---|
| SC-01 | One loop of 8 features (audit, track, diagnose, act, report), 4 engines, 3 markets, measured at country level | Main | S01 |
| SC-02 | Engines: ChatGPT, Gemini, AI Overviews, AI Mode | Main | S04 |
| SC-03 | Markets India, US, UK; prompts in English, Hindi and Hinglish | Main | S04, S08 |
| SC-04 | Out of Phase 1: Perplexity, city targeting (a city named in the prompt's words still works), AI Overview presence check | Main, RR | S01, S10 |
| SC-05 | Phase 2, not built: client logins, custom report domains, integrations, an API, brand-voice drafts, extra alert channels, user-written rules, report builder, run diff view, demand data for questions, fix-list exports, single sign-on | Main, F1–F7, SP | S01 |
| DW-01 | Private GitHub repo; Claude writes the code in small pull requests with tests | Main | S01 |
| DW-02 | GitHub Actions run type checks and tests; Vercel builds a preview of each pull request | Main | S01 |
| DW-03 | Founders review and merge; production deploys need founder approval; only founders hold production keys | Main | S01 |
| DW-04 | A second Claude session reviews each pull request before the founders | Main | S01 |
| DW-05 | A CLAUDE.md file keeps decisions in the repo | Main | S01 |
| DW-06 | Environments: development, staging (separate Supabase project), production | SP | S01 |
| DW-07 | Two workstreams: pipeline and platform; product screens built against the 360 stored answers from week 1 | Main, Plan | S01 |
| DW-08 | Three gates: week 4, week 7, week 9 | Main | S01 |

## Shared platform

| ID | Requirement | Source | Step |
|---|---|---|---|
| SP-01 | Stack: Next.js on Vercel; Supabase Postgres and Auth; Railway workers; Redis with BullMQ; headless Chromium; Cloudflare R2; Resend; Sentry | Main, SP | S01 |
| SP-02 | Sign-in with Google, email magic link, and email and password (Supabase Auth) | SP, F8 | S03 |
| SP-03 | Data model: workspace (agency or brand) → members with roles → client projects → prompts, rivals, aliases, facts sheet, checks and answers | SP | S03 |
| SP-04 | Roles Owner (billing), Admin, Member; Client viewer waits for Phase 2; unlimited seats | SP | S03 |
| SP-05 | Row-level security keyed on workspace; the web app uses the signed-in user's session; only workers use the service key | SP | S03 |
| SP-06 | Invites by email; single sign-on later | SP | S03 |
| SP-07 | The web app reads and writes one Postgres database; slow or external work runs in workers behind a queue | SP | S01, S04 |
| SP-08 | Queues for submit, collect, extract, metrics, fetch, report, alert and billing sync, each with its own concurrency limit; exponential backoff; dead-letter queue with an admin view; repeatable jobs; a unique key per task | SP | S04 |
| SP-09 | Always-on pingback receiver on Railway answers within 10 seconds and queues the fetch | SP, RR | S04 |
| SP-10 | Submit up to 100 tasks a call with tags (project, prompt, engine, run; up to 255 characters) and the pingback URL; standard queue for tracking, priority for audits | SP | S04 |
| SP-11 | Failed callbacks recovered from DataForSEO's errors endpoint | SP, RR | S04 |
| SP-12 | Full raw JSON saved to R2 on arrival (about 33 KB an answer) | SP | S04 |
| SP-13 | One adapter per engine writes one common answer record (fields listed in S04) | SP, RR | S04 |
| SP-14 | The cost field on every task feeds F8's usage meter and a daily spend check | SP | S04, S15 |
| SP-15 | DataForSEO status codes handled as specified (20000, 20100, 40601, 40602, 40101, 40102, 40205, 40200, 40210, 40207) | SP | S04 |
| SP-16 | Shared answers: identical engine, prompt text, location, language, device and hour fetched once and reused across customers; extraction stays per project; nobody sees who else tracks a prompt | Main, SP, F2, F8 | S04, S08 |
| SP-17 | A second provider for one engine later means one more adapter and nothing else | SP | S04 |
| SP-18 | Alias matcher: normalise text (lower case, Unicode normalisation, Latin accents removed, Devanagari kept), one pass over all aliases, word-boundary rules and context words | SP | S05 |
| SP-19 | One LLM call per answer with strict JSON: every brand with its position, and claims about the client that contradict the facts sheet; citations classified by rules | SP | S05 |
| SP-20 | Each brand labelled positive, neutral or negative with up to three phrases kept only if they appear word for word | SP | S05 |
| SP-21 | Extraction gate: 95% precision and 90% recall per engine on the 360 stored answers; Hindi reported separately | SP, Main | S05 |
| SP-22 | Sentiment gate: about 200 founder-labelled mentions, 80% agreement per engine; Hindi and Hinglish reported separately; a failing engine shows phrases and its labels wait | SP | S05 |
| SP-23 | Cost controls: prompt caching; batch API for weekly checks; skip the LLM only for ChatGPT answers that name no tracked brand when the alias matcher and ChatGPT's brand list agree | SP | S05 |
| SP-24 | Test Claude Haiku 5.5 and Gemini 2.5 Flash-Lite in week 1 and keep the more accurate; budget $0.0005 an answer; one swappable interface | Main, SP | S05 |
| SP-25 | Page fetcher: plain HTTP, 10-second timeout, 2 MB cap, honest user agent with a contact link, robots.txt respected and cached 24 hours, reader-mode text, JSON-LD read, pages cached 30 days, PDFs and videos labelled not parsed | SP | S04 |
| SP-26 | Blocked or script-only pages fetched by DataForSEO Content Parsing, with JavaScript when needed | SP, F5 | S04 |
| SP-27 | Report pages are Next.js routes rendered from frozen snapshots with the same components as the app | SP | S10, S13 |
| SP-28 | PDFs from headless Chromium on a Railway worker (about 1 GB): A4, print styles, embedded fonts including Devanagari, 2–5 seconds a report | SP | S10 |
| SP-29 | Email through Resend for sign-in, invites, reports and alerts; bounce and complaint webhooks; SPF, DKIM and DMARC on our domain | SP | S01, S03, S13 |
| SP-30 | Our own Slack app with OAuth and a channel picker; tokens encrypted and revocable | SP, F7 | S14 |
| SP-31 | Monitoring: Sentry, a free uptime monitor, alerts on DataForSEO balance, failure rate per engine and queue delay, and a daily spend check across DataForSEO and the LLM | SP | S01, S04 |
| SP-32 | Security: secrets only in Vercel and Railway settings; rotated DataForSEO password; IP allow-list if Railway gives fixed outbound addresses; RLS; sanitised rendering; rate limits; audit log for billing and deletions | SP, Main | S01, S03, S16 |
| SP-33 | Compliance: DPDP Act (purpose, consent, deletion on request); DataForSEO terms (no raw exports); GST invoicing | SP | S03, S09, S15 |
| SP-34 | One metric layer: every number in the app, reports and alerts comes from the same functions, with range, run count, coverage and model label | Main | S06 |
| SP-35 | Say "not checked" rather than guess: missing sources, blocked pages, absent AI Overviews and slow engines get visible states | Main | S06, S09, S10, S12 |
| SP-36 | Model label stored on every answer; charts annotated; metrics split when two labels appear in one week; alerts held when coverage drops or all brands move together | Main, F2 | S04, S06, S08, S14 |
| SP-37 | Margin protections: Growth's daily prompts once a day (decision D5), batch parsing of weekly runs, shared identical prompts, page fetches cached 30 days | Main | S04, S05, S08 |
| SP-38 | Dependencies lined up before the build needs them (DataForSEO settings, HTTPS endpoint, LLM account, GSTIN, LUT, Razorpay KYC, Stripe invite, sending domain, terms and privacy policy) | Main | S01, S15, S16 |

## Week-1 tests (Data Readiness Review checklist)

| ID | Requirement | Source | Step |
|---|---|---|---|
| WK-01 | Time a 25-question audit on the priority queue with pingbacks from a cloud server, to the last answer | RR, Main | S02 |
| WK-02 | Start the weekly repeat on day one: 30 Indian prompts plus 10 US and 10 UK prompts, for 4 weeks | RR, Main | S02 |
| WK-03 | Run the Hindi and Hinglish prompts with the Hindi language code | RR | S02 |
| WK-04 | Run the Google engines on mobile for 30 prompts and decide the device | RR | S02 |
| WK-05 | Measure the LLM's parsing cost per answer on the 360 stored answers | Main, RR | S05 |
| WK-06 | Chase DataForSEO on Gemini sources and on what counts as a duplicate task; get written confirmation that answers may be shown in white-label reports | RR, Main | S02 |
| WK-07 | Turn run_test.py's DataForSEO calls into the common answer record | RR | S04 |

## F1 Instant audit

| ID | Requirement | Step |
|---|---|---|
| F1-01 | Intake: domain, category, market (India, US or UK), language, up to five rivals; F8's domain check confirms the site resolves and loads | S10 |
| F1-02 | Question drafting: an LLM reads the home, about and pricing pages and drafts 20 buyer questions (15–25 allowed) across discovery, comparison, problem, price and brand; a template list per category balances the mix; editable; the default is to run at once | S10 |
| F1-03 | Templates word discovery, comparison, problem and price questions without the brand; a drafted question that names the prospect counts as branded | S10 |
| F1-04 | Submit questions × 4 engines × 3 runs to the priority queue in calls of up to 100 tasks, each tagged (audit, question, engine, run) with our pingback URL | S10 |
| F1-05 | robots.txt check: OAI-SearchBot, GPTBot, Googlebot and Google-Extended decide reach; ChatGPT-User, PerplexityBot, Perplexity-User, Claude-SearchBot and Claude-User shown as information with no reach; reports what the file allows; llms.txt noted as information | S10 |
| F1-06 | Facts from 5 key pages (prices, founding year, locations, services) extracted by an LLM, labelled "from your website"; unsure facts dropped | S10 |
| F1-07 | Each pingback triggers a fetch; raw JSON to storage; adapter writes the common answer record | S10 |
| F1-08 | Straggler rule: at minute 6 missing answers are re-requested in Live mode; at minute 9 the audit closes and shows coverage per engine | S10 |
| F1-09 | Extraction overlaps collection: brands in order, every source classified, "cited but not named" flagged, claims compared with the site's facts | S10 |
| F1-10 | Source gaps: the 60 most-cited third-party pages are fetched; pages that list rivals but not the prospect appear with the proving snippet | S10 |
| F1-11 | The metric layer computes share of voice, mention rate and question wins; a ranking rule and one LLM call produce five fixes, each tied to the questions it should move | S10 |
| F1-12 | Branded questions stay out of headline numbers and get their own block | S10 |
| F1-13 | Publish at an unguessable link with no login, expiry (90 days by default) and view counts; headless Chromium prints the same page to PDF; agency plans carry the agency's logo, colours and call to action, the Free plan carries ours | S10 |
| F1-14 | Twelve report blocks: headline, share of voice, questions you lose, sources AI cited, pages that list rivals not you, wrong facts, AI crawler access, five fixes, branded questions, how AI describes each brand, questions you nearly win, sources by who they help | S10 |
| F1-15 | A method line closes the report | S10 |
| F1-16 | Audit maths: answers and cost, coverage, mention rate, non-branded headline, share of voice, question winner, lost question, fix score, time budget | S06, S10 |
| F1-17 | Audit edge cases (16 scenarios listed in S10) | S10 |
| F1-18 | Data cost about $0.76 per 20-question audit, $0.93 for 25, $1.14 if every answer goes to Live mode | S10 |
| F1-19 | A typical audit takes 6–8 minutes; it must finish inside 10 | S10 |

## F2 Tracking

| ID | Requirement | Step |
|---|---|---|
| F2-01 | An agency workspace holds client projects; a project is one brand with domains, aliases, rivals and their aliases, market, language and facts sheet | S03 |
| F2-02 | Each prompt has text, intent tag, language, country, schedule and status; weekly by default; Growth adds daily runs for up to 30 priority prompts | S03, S08 |
| F2-03 | Branded rule: a saved prompt whose text contains a client alias is branded, whatever its intent; prompts are re-marked when aliases change | S08 |
| F2-04 | The four metrics count non-branded prompts only; branded prompts get their own panel | S06, S08 |
| F2-05 | The prompt screen shows the smallest change the non-branded prompts can detect and warns below 25 | S08 |
| F2-06 | Scheduler: weekly checks spread across the week by project; daily prompts at a fixed hour; prompt × 4 engines × 3 runs to the standard queue, up to 100 tasks a call | S08 |
| F2-07 | A prompt that another project already runs is scheduled into that hour | S08 |
| F2-08 | Collect: 40101 retried once; 40102 stored as "no answer"; a check still missing runs after 24 hours closes as partial with its run count | S04, S08 |
| F2-09 | Mention rate, share of voice, average position and citation rate per prompt, engine and date, with range across the 3 runs and run count; rolled up by project, engine, intent, language and week | S06 |
| F2-10 | Supporting measures: citation share and sentiment shares, with the same ranges and run counts | S06 |
| F2-11 | Change verdict: compared with the previous four weeks; "real change" only when the clustered z-test and the empirical band both agree, otherwise "within normal swing" | S06 |
| F2-12 | Project overview with four metric tiles and a trend chart with a range band, prompt table, engine and intent splits, filters, CSV export of metrics (not raw answers) | S08 |
| F2-13 | "How AI describes each brand" table with phrases and counts linking to the answers | S08 |
| F2-14 | Branded prompts panel | S08 |
| F2-15 | Client switcher on agency workspaces: searchable, keeps filters and dates; none on brand workspaces | S08 |
| F2-16 | All-clients screen: one row per client with metrics and changes in words, non-branded prompt count and the change needed to count as real; real drops first; warning under 25 prompts | S08 |
| F2-17 | Every number links to the answers behind it in F3 | S08 |
| F2-18 | Tracking maths: validity, mention rate and range, Wilson interval, design effect, bootstrap, share of voice and its position-weighted variant, average position, citation rate, non-branded rate, citation share, sentiment share, change test, minimum detectable change, volume | S06 |
| F2-19 | Measurement choices: 3 runs; lowest and highest run on every number plus a bootstrap interval on project totals with 20 or more prompts; weekly default, daily on Growth; desktop at launch; batch parsing for weekly checks, real time for daily prompts and audits | S05, S06, S08 |
| F2-20 | Tracking edge cases (17 scenarios listed in S08) | S08 |

## F3 Evidence

| ID | Requirement | Step |
|---|---|---|
| F3-01 | Each answer record holds the markdown, brands with character offsets and order, citations (URL, domain, title, class), flags, model label, capture time and raw-file link | S04, S05 |
| F3-02 | Markdown rendered through a sanitiser (no scripts, forms or auto-loading images; links open in a new tab with noopener); Devanagari uses an Indian-script font | S09 |
| F3-03 | Client mentions in the accent colour, rivals in grey, unknown brands underlined and sent to F4's queue | S09 |
| F3-04 | Kept phrases underlined in the answer; the card lists every brand's label and phrases; a "branded prompt" badge | S09 |
| F3-05 | URLs normalised: tracking parameters stripped, google.com redirects unwrapped, hosts lower-cased, fragments dropped | S05 |
| F3-06 | Sources classified in order: own domains and subdomains, rival domains, community list, Google Business Profiles matched to aliases by business name, then third party with optional sub-types | S05 |
| F3-07 | Flags: "cited but not named", "named but not cited", "no sources shown" | S05, S09 |
| F3-08 | Fan-out queries shown for ChatGPT only | S09 |
| F3-09 | Runs 1–3 side by side with a summary of presence and source overlap | S09 |
| F3-10 | Every answer has a stable permalink for F6 and F7 | S09 |
| F3-11 | Evidence maths: position by character offset, source mix, cited-but-not-named rate, Jaccard overlap | S06, S09 |
| F3-12 | Build choices: stored markdown, screenshots only on request; rules first and an LLM only for unseen domains, cached per domain; profile matching exact then fuzzy with doubtful cases to review; parsed data in Postgres, raw in R2 | S05, S09 |
| F3-13 | Evidence edge cases (12 scenarios listed in S09) | S05, S09 |
| F3-14 | Domain lists editable per project; every change recomputes past answers; the agency can relabel any domain | S05, S09 |
| F3-15 | Evidence comes from our stored markdown, never a live fetch | S09 |

## F4 Competitor gaps

| ID | Requirement | Step |
|---|---|---|
| F4-01 | Presence: for the latest check of each prompt and engine, runs naming each brand (of 3) and average position | S11 |
| F4-02 | Winner: present in at least 2 of 3 runs with the best average position; ties go to higher share of voice, then stay shared | S06, S11 |
| F4-03 | Rival labels per cell: they win and you're absent; both present, they rank higher; both present, you rank higher; you win; nobody wins | S11 |
| F4-04 | Client labels per cell: Strong, Weak, Missing, Open; counts use non-branded prompts; branded cells stay in the matrix, marked | S06, S11 |
| F4-05 | Per-rival view: gaps by engine and intent, gap prompts with answer links, head-to-head record, source types behind their wins | S11 |
| F4-06 | Who-wins matrix: prompts down the side, engines across, the winner in each cell | S11 |
| F4-07 | New-brand queue: unmatched names ranked by answers and prompts; add as rival, merge, or ignore; decisions apply to past answers | S11 |
| F4-08 | A global ignore list plus one per project | S11 |
| F4-09 | Recomputed on every check and whenever rivals or aliases change; materialised and stored per check | S11 |
| F4-10 | Gap maths: presence, winner, gaps and gap rate, client labels, head-to-head, source types behind wins, open questions, new-brand threshold | S06, S11 |
| F4-11 | New-brand detection: the LLM in the parse pass, cross-checked against ChatGPT's own brand entities | S05, S11 |
| F4-12 | Gap edge cases (10 scenarios listed in S11) | S11 |
| F4-13 | The winner rule is fixed and stated on the page; every cell links to its three answers | S11 |

## F5 Source gaps and fixes

| ID | Requirement | Step |
|---|---|---|
| F5-01 | Gather every third-party URL cited in the last 30 days with its answers, prompts and engines | S12 |
| F5-02 | Label each cited site Missing, Shared or Unique from the share of non-branded answers citing it that name the client; fewer than 3 citing answers stay unlabelled | S12 |
| F5-03 | "Your cited pages": own URLs cited in the last 30 days with the change on the previous 30 | S12 |
| F5-04 | Fetch new pages and cache them 30 days, with the Content Parsing fallback | S12 |
| F5-05 | Verify names by alias search; doubtful pages go to a small LLM answering in JSON; every result keeps the snippet and the date checked | S12 |
| F5-06 | Page priority score S(u) | S12 |
| F5-07 | Monthly check of about 10 client pages: comparison page, FAQ, schema types, facts against the facts sheet, robots.txt | S12 |
| F5-08 | Freshness from Last-Modified and dateModified, with a low-priority "refresh this page" fix after 12 months; nine crawlers; llms.txt as information | S12 |
| F5-09 | Fix list: type, target questions, owner, status (To do, In progress, Done, Won), due date, notes | S12 |
| F5-10 | One LLM brief per item: what, why, target questions, outline or outreach note; briefs, not articles | S12 |
| F5-11 | "Won": target questions watched after Done; a rise beyond normal swing within 2–6 weeks suggests Won; a person confirms or overrides with a note | S12 |
| F5-12 | Before-and-after maths: 4 weeks before Done against weeks 2–5 after, F2's test with the design effect | S06, S12 |
| F5-13 | Coverage of cited pages: checked third-party pages that name the client | S12 |
| F5-14 | Source-gap edge cases (14 scenarios listed in S12) | S12 |
| F5-15 | Own JSON-LD parser; fix list in the app (exports in Phase 2) | S12 |

## F6 Client reports

| ID | Requirement | Step |
|---|---|---|
| F6-01 | Branding set once per agency: logo, colours, display name, sender name and reply-to, footer, call to action | S13 |
| F6-02 | Reports live on our domain under the agency's path | S13 |
| F6-03 | Weekly (one screen) and monthly (full) templates with fixed sections: summary, trend with range band, metric table, wins and losses, what changed, actions completed, before and after, method | S13 |
| F6-04 | Three more fixed sections: how AI describes each brand, branded questions, cited pages | S13 |
| F6-05 | Every headline number uses non-branded prompts | S13 |
| F6-06 | Schedule per project with an optional "hold for approval" step | S13 |
| F6-07 | A job freezes a metrics snapshot, renders from the app's components, asks an LLM for a 3–5 sentence narrative using only the given numbers, and prints the PDF | S13 |
| F6-08 | Every number in the narrative must be in the snapshot, or template sentences replace it | S13 |
| F6-09 | Every quoted phrase must match a stored phrase word for word, or template sentences replace it | S13 |
| F6-10 | Deliver: PDF to storage, unguessable link, email from Resend under the agency's display name and reply-to; monthly emails attach the PDF, weekly ones carry the link only | S13 |
| F6-11 | Archive of past reports for re-sending and download, with opens and link views | S13 |
| F6-12 | Live client view: unguessable view-only link to the client's current dashboard in the agency's branding, updated after every check; sections chosen by the agency; optional passcode; revoke and reissue; stops on archive or cancellation | S13 |
| F6-13 | Report maths: trend band, wins and losses, month-on-month test, before-and-after verdict thresholds | S06, S13 |
| F6-14 | Report edge cases (14 scenarios listed in S13) | S13 |
| F6-15 | On agency plans the agency's name, mark, colour and call to action are on every page; ours appear nowhere | S13 |
| F6-16 | Before and after reports what moved on the targeted questions, never that the action alone caused it | S13 |

## F7 Alerts

| ID | Requirement | Step |
|---|---|---|
| F7-01 | When a check completes, a rules job runs three fixed rules for that project | S14 |
| F7-02 | Share-of-voice drop: against the mean of the previous 4 checks, overall and per engine; at least 3 points, passes the clustered test, outside the repeat's noise band; daily prompts need two drops in a row | S14 |
| F7-03 | New rival: a name outside the rival list reaches 2% of valid answers or 3 prompts after staying under 1% in each of the previous 4 weeks | S14 |
| F7-04 | Wrong fact: a claim contradicting the facts sheet in at least 2 of 3 runs; prices and plan names rank high | S14 |
| F7-05 | One message per check per project; the same alert does not repeat within 7 days unless it gets worse; one digest per agency per check; mute per project | S14 |
| F7-06 | Email through Resend; Slack through our app to a chosen channel; each message carries the numbers, the normal swing and an evidence link | S14 |
| F7-07 | Settings per project: channels, rules on or off, recipients, quiet hours; thresholds fixed; settings page shows each rule's state and the last alert | S14 |
| F7-08 | Learning state: share-of-voice alerts off for a project's first 4 weeks; new-rival and wrong-fact alerts work from day one | S14 |
| F7-09 | Alert edge cases (9 scenarios listed in S14) | S14 |
| F7-10 | σ and ρ re-estimated monthly per engine | S06, S14 |
| F7-11 | Actions from alerts: add the new brand as a rival, make a sub-brand an alias in one click, update the facts sheet | S14 |

## F8 Onboarding, usage and billing

| ID | Requirement | Step |
|---|---|---|
| F8-01 | Sign up with Google, magic link or email and password; create an agency or brand workspace; choose a plan or a 14-day trial with no card and one project, which starts with an audit | S07 |
| F8-02 | Domain check: DNS lookup, HTTPS fetch following redirects, final domain recorded; status 200, a title, not parked; bot-protected sites accepted with a warning; parked domains blocked | S07 |
| F8-03 | Rivals get the same checks; paths, typos and social profiles fixed or flagged; host normalised with the path kept as a product page; social profiles rejected | S07 |
| F8-04 | Aliases suggested from the site title, brand name and audit answers, plus LLM transliterations into Devanagari; the user confirms | S07 |
| F8-05 | Facts sheet pre-filled by an LLM from the site and confirmed by the user | S07 |
| F8-06 | Prompts imported from the audit or suggested by intent, with schedule and language | S07 |
| F8-07 | Usage meter per billing period with warnings at 80% and 100%, every gate explained, a projection, and an admin view of our cost per account | S15 |
| F8-08 | Hard limits on projects, prompts and audits; at 100% tracking keeps running but new prompts and audits wait; block with an upgrade prompt | S07, S15 |
| F8-09 | INR through Razorpay Subscriptions (cards, UPI AutoPay, e-mandates); GSTIN; CGST and SGST or IGST at 18%; invoices numbered in sequence per financial year | S15 |
| F8-10 | USD and GBP through Stripe if invited, otherwise Razorpay International or Paddle; exports zero-rated under the LUT with export wording | S15 |
| F8-11 | Founding price 40% off list for the first 25 agencies, locked 24 months; annual billing gives two months free; 30 days' notice before the founding price ends | S15 |
| F8-12 | Growth in INR exceeds the ₹15,000 auto-debit limit: annual prepay as the default offer, or a monthly invoice with a payment link; reminder 3 days before | S15 |
| F8-13 | Self-serve cancel effective at period end with a data export and optional reason; upgrades prorated at once; downgrades at renewal | S15 |
| F8-14 | Failed payments: retries and emails on days 1, 3 and 7; tracking pauses on day 8 with data kept; account closes after 30 days and data is deleted after notice | S15 |
| F8-15 | Our own invoice PDFs from billing records, exported to accounting monthly | S15 |
| F8-16 | Billing maths: GST, founding and annual prices, proration, usage projection, payment fees | S15 |
| F8-17 | Onboarding and billing edge cases (scenarios listed in S07 and S15) | S07, S15 |
| F8-18 | One internal subscription record stays the source of truth across both payment providers | S15 |
| F8-19 | A chartered accountant reviews the invoice template before launch | S15 |
| F8-20 | Plans and limits (Strategy): Free audit, Brand, Agency Starter, Agency Growth, Agency Scale | S07, S15 |
| F8-21 | Usage events from every feature | S04, S15 |

## Demo report, QA and gates

| ID | Requirement | Source | Step |
|---|---|---|---|
| DR-01 | Audit as 6 A4 pages and monthly report as 4 A4 pages per the demo report; the web link and the PDF come from the same page | Main | S10, S13 |
| DR-02 | Honest measurement: every number shows its range or runs; changes labelled in words; before and after never claims causation | Main | S06, S10, S13 |
| QA-01 | Automated browser tests | Main | S16 |
| QA-02 | Staging environment and launch checklist | Main | S16 |
| QA-03 | Security review; security checklist closed | Main | S16 |
| QA-04 | Load test | Main | S16 |
| QA-05 | Fixes from pilots, holding the scope | Main | S16 |
| G1 | Gate 1, end of week 4: tracked answers match the live checks within the agreed tolerance; extraction passes the accuracy bar; the audit finishes inside 10 minutes | Main | S02, S05, S10 |
| G2 | Gate 2, end of week 7: at least 3 pilot agencies set up; one client report sent | Main | S07, S13 |
| G3 | Gate 3, end of week 9: billing, cancel and the usage meter work in both currencies; security checklist closed | Main | S15, S16 |
