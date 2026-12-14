# Questions for DataForSEO (step 02 section 4.7)

Three emails for the founders to send to DataForSEO support, as approved on 14 Dec 2026. Fill in the parts in [brackets] before sending. Record each written reply in `docs/decisions.md` and in section 6 of `docs/data/week1-report.md`, or note the date it was chased again (acceptance criterion: "DataForSEO's three replies recorded").

The figures come from the stored 4 Dec 2026 answers (`fixtures/dataforseo-2026-12-04/`).

| Email                                                 | Sent    | Reply |
| ----------------------------------------------------- | ------- | ----- |
| 1. Gemini answers without sources                     | Not yet |       |
| 2. What counts as a duplicate task (error 40205)      | Not yet |       |
| 3. Showing answers in the app and white-label reports | Not yet |       |

## 1. Gemini answers without sources

```text
Subject: Follow-up to ticket [number]: Gemini answers returned without sources

Hello,

I'm following up on ticket [number] about Gemini answers that come back without sources.

On 4 December 2026 at 17:53 UTC we posted 90 tasks to the Gemini LLM Scraper (task_post, standard queue, location_code 2356, language_code en): 30 prompts, 3 times each. All 90 returned an answer, but 22 (24%) had an empty sources array. On the same prompts, ChatGPT (with force_web_search) had sources in 91% of answers, Google AI Overview in 98% and AI Mode in 99%.

The gap is larger for prompts in Hinglish (10 of 27 without sources) and Hindi (3 of 9) than in English (9 of 54). By model label: "4 Hydrogen" 19 of 79, "3.5 Flash-Lite" 3 of 11. Example task ids:
- 12041753-3391-0626-0000-2d89df997c2a
- 12041753-3391-0626-0000-df14833d9c7b
- 12041753-3391-0626-0000-04c5f42c3018

Could you tell us:
1. Why do these answers have no sources: did Gemini answer without searching the web, or were sources shown on the page but not captured?
2. Is there a parameter that makes Gemini search the web (like force_web_search for ChatGPT), or another way to get the sources it showed?
3. Can we tell from the response whether Gemini searched, so we can show "no sources" rather than treat the answer as incomplete?

Thank you,
[name], account [login email]
```

## 2. What counts as a duplicate task (error 40205)

```text
Subject: What counts toward the hourly duplicate-task limit (error 40205)?

Hello,

We are building a product on your AI Optimization and SERP APIs that measures how AI engines answer buyer questions. To measure how much answers vary, we ask every prompt 3 times on each engine: 3 identical tasks (same endpoint, keyword, location_code and language_code; different tag) in one task_post call. The same prompt may also be tracked for two of our customers; we plan to post an identical prompt once an hour and reuse the answer, but want to be sure of the rules.

Before we set the duplicate-task limit in our dashboard, could you tell us:
1. Which parameters make two tasks duplicates: endpoint, keyword, location, language, device and os, priority, tag, or pingback_url?
2. Do our 3 runs of one prompt, posted together, count as duplicates of each other?
3. Does the same prompt posted twice in one hour from our account (for two customers, with different tags) count?
4. Is the limit per account or per endpoint, and over a clock hour or a rolling 60 minutes? Is a task refused with 40205 charged?
5. What setting would you suggest so that 3 runs of a prompt are never refused?

Thank you,
[name], account [login email]
```

## 3. Showing captured answers in the app and in white-label reports

Point 3 (one answer shown to more than one customer, SP-16) was added to the step file's question; the founders approved it with the rest.

```text
Subject: Written confirmation: showing captured answers in our app and in white-label client reports

Hello,

We are building [product name] (working name CiteQuotient), a service for marketing agencies and brands in India, the US and the UK that shows how AI engines describe their brands. Its data comes from your AI Optimization API (ChatGPT and Gemini LLM Scraper) and SERP API (Google AI Overview and AI Mode), on our account [login email].

Please confirm in writing that this use is allowed under your terms:
1. Our customers, signed in to our app, see the captured answers: the answer text, the brands it names and the sources it cites, alongside metrics we compute.
2. Agencies can send their own clients reports under the agency's branding (white-label), as a web page at a private link and as a PDF, showing our metrics and extracts or the full text of captured answers as evidence.
3. The same captured answer may be shown to more than one of our customers when they track the same prompt.
4. We keep the raw responses in our own storage and never export raw answers or your JSON: our CSV exports carry our own metrics only.

If any of this needs a different plan or agreement, or comes with conditions (attribution, how long we may keep data, limits on reports), please let us know.

Thank you,
[name], account [login email]
```
