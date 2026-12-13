# Pull-request review checklist

Every pull request is checked against this list before it is merged (DW-04, S01-02). The reviewer posts the result as a pull-request comment: each item marked pass, fail or not applicable, with the file and line for every failure. A failure is fixed in the same pull request, then the list is run again.

## 1. Scope

- [ ] The description lists the requirement IDs it implements (from `docs/roadmap/02-requirements-traceability.md`), and the code does what those IDs say: no less, no more.
- [ ] One requirement area per pull request; small enough to review in one sitting.
- [ ] Nothing from the "do not build" list in CLAUDE.md (Perplexity, city targeting, AI Overview presence check, Phase 2 items).
- [ ] The work belongs to the current roadmap step; anything for a later step is left out and noted.

## 2. Tests

- [ ] New behaviour has tests in the same pull request, and they would fail if the behaviour broke (not just "it runs").
- [ ] Numbers are tested against the requirements' worked examples or the stored fixtures, with the expected value written next to the test.
- [ ] Edge cases listed in the step file are covered or explicitly deferred.
- [ ] CI is green: type check, lint, formatting, unit tests, integration tests, build, gitleaks.
- [ ] No test calls a paid API. DataForSEO tests use `fixtures/` only (S01-04).

## 3. Secrets and configuration

- [ ] No keys, passwords, tokens or `.env` files in the diff, test data, logs or error messages.
- [ ] Every new environment variable is in `.env.example` with a comment and validated in `packages/config`.
- [ ] The Supabase service-role key and the DataForSEO password are used only by workers, never by the web app or its bundle.
- [ ] Public links and pingback URLs use unguessable tokens (at least 128 bits) compared in constant time.

## 4. Data and security

- [ ] Every new table has row-level security enabled, with policies keyed on workspace membership; writes also check the role.
- [ ] Queries in the web app run with the signed-in user's session.
- [ ] Rendered answer or page HTML goes through the sanitiser; links open with `noopener`.
- [ ] Page text and answer text are passed to an LLM as data only, with strict JSON output, a schema and no tools.
- [ ] Rate limits and audit-log entries where the step requires them (sign-in, billing, deletions).

## 5. Honest measurement

- [ ] Every number comes from `packages/core` (the metric layer); nothing re-implements a metric.
- [ ] Every number shows its range or run count, coverage and model label where the requirements say so.
- [ ] "Not checked", "no answer", "no AI Overview", "not enough runs" and "not enough mentions" are visible states, never zeros.
- [ ] Changes are labelled "real change" or "within normal swing"; before-and-after never claims causation.
- [ ] Branded prompts stay out of headline numbers.

## 6. Data terms and money

- [ ] No raw answer or DataForSEO JSON export to third parties; CSV exports carry metrics only.
- [ ] Money in minor units with its currency; times in UTC; weeks Monday to Sunday.

## 7. Product fit

- [ ] Screens match the prototype (https://claude.ai/artifact/Bw1sQy4BKpQNCigu9eU5hV): layout, wording, states. Screenshots attached.
- [ ] Hindi text renders in the Devanagari font; keyboard focus is visible; colour is not the only signal.

## 8. Code quality

- [ ] Strict types, no `any` without a comment; no floating promises; errors handled where they can happen.
- [ ] Names say what things are; comments explain why, not what.
- [ ] Dependencies added are needed, maintained and pinned through the pnpm catalog where shared.

## 9. Records

- [ ] Decisions made in this pull request are in `docs/decisions.md`; CLAUDE.md updated if a rule or command changed.
- [ ] The step file's acceptance criteria touched by this pull request are noted in the description.
