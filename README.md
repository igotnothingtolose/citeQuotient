# CiteQuotient

AI visibility (answer engine optimisation) platform for agencies and brands: audit a prospect, track a client across ChatGPT, Gemini, Google AI Overviews and Google AI Mode, see the answers behind every number, act on gaps, and send white-label reports.

Phase 1 is built step by step from the plan in [`docs/roadmap/`](docs/roadmap/00-README.md). Start with [`CLAUDE.md`](CLAUDE.md) for the rules, the stack and the workflow.

## Quick start

Requirements: Node 24 (`nvm use`), pnpm through Corepack (`corepack enable pnpm`), and gitleaks for the pre-commit hook (`brew install gitleaks`).

```bash
pnpm install
pnpm test
```

More in [`docs/runbooks/local-development.md`](docs/runbooks/local-development.md).

## Layout

| Path              | What it holds                                                                                                   |
| ----------------- | --------------------------------------------------------------------------------------------------------------- |
| `apps/`           | `web` (Next.js), `worker` (BullMQ workers), `pingback` (DataForSEO pingback receiver), `renderer` (PDF service) |
| `packages/`       | `core` (metric layer), `adapters`, `extraction`, `db`, `ui`, `emails`, `config`                                 |
| `fixtures/`       | Captured DataForSEO answers used by tests                                                                       |
| `tools/run_test/` | The original week-1 test script                                                                                 |
| `docs/`           | Roadmap, decisions, review checklist, runbooks                                                                  |

## Workflow

Work lands through small pull requests with tests; CI must be green; every pull request is reviewed against [`docs/review-checklist.md`](docs/review-checklist.md). Merging deploys nothing: each step is deployed only after the founders approve it. Decisions are recorded in [`docs/decisions.md`](docs/decisions.md).

The captured DataForSEO answers in `fixtures/` stay in this private repository; they may be shown inside the product but never exported raw to third parties.
