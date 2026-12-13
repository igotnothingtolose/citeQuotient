## What changed

<!-- One requirement area per pull request. Two or three sentences. -->

## Requirement IDs

<!-- From docs/roadmap/02-requirements-traceability.md, e.g. SP-32, DW-01. -->

## How it was tested

<!-- Commands run and their output (trimmed). CI must be green. -->

```text

```

## Screenshots

<!-- UI changes only: before and after, light and dark. Link the Vercel preview. -->

## Risks and follow-ups

<!-- What could break, what is deliberately left for a later step, open questions for the founders. -->

## Review checklist

Run [docs/review-checklist.md](../docs/review-checklist.md) and tick what applies:

- [ ] Requirement IDs listed; nothing from the "do not build" list
- [ ] Tests added or updated in this pull request; CI green
- [ ] No secrets, keys or `.env` files; new variables in `.env.example` and `packages/config`
- [ ] New tables have RLS keyed on workspace; no service key in the web app
- [ ] No raw answer exports; numbers come from the metric layer with range or run count
- [ ] "Not checked" and "no answer" shown as states, never as zeros
- [ ] Decisions recorded in `docs/decisions.md` (and CLAUDE.md if they change a rule)
