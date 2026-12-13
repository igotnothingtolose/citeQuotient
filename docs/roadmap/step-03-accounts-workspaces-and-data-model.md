# Step 03 — Accounts, workspaces and data model

| | |
|---|---|
| **Timeline** | Weeks 1–2 ("Sign-in, schema" and "App shell" in the build plan) |
| **Depends on** | Step 01 |
| **Unblocks** | Steps 04–16 (every feature stores data in this model) |
| **Effort** | Part of the Shared platform estimate (82 h Claude / 68 h review across steps 01, 03–06) |
| **Gate** | None directly |

## 1. Objective

Let people sign in three ways, belong to agency or brand workspaces with roles, and see only their own workspace's data, enforced in the database rather than in screens. Lay down the core schema every feature builds on, and the app shell the screens live in.

## 2. Requirements covered

| ID | Requirement |
|---|---|
| SP-02 | Sign-in with Google, email magic link, and email and password, through Supabase Auth |
| SP-03 | Workspace (agency or brand) → members with roles → client projects → prompts, rivals, aliases, facts sheet, checks and answers |
| SP-04 | Roles Owner (billing), Admin, Member; Client viewer waits for Phase 2; unlimited seats |
| SP-05 | Row-level security keyed on workspace; the web app uses the user's session; only workers use the service key |
| SP-06 | Invites by email; single sign-on later |
| SP-29 | Sign-in and invite emails sent through Resend from our domain |
| SP-32 | RLS, rate limits on sign-in, and an audit log for billing and deletions (log created here) |
| SP-33 | DPDP basics for customer accounts: purpose shown, consent recorded, deletion on request |
| F2-01 | A project is one brand: domains, aliases, rivals and their aliases, market, language, facts sheet |
| F2-02 | Prompt fields: text, intent, language, country, schedule, status (scheduling logic in step 08) |

## 3. Out of scope

The guided setup wizard, domain checks and plan limits (step 07); answers, tasks and extractions tables (steps 04–05); billing tables (step 15); client logins and the Client viewer role (Phase 2); single sign-on.

## 4. Implementation details

### 4.1 Sign-in

- **Supabase Auth** with three methods: Google OAuth (a Google Cloud OAuth client; its consent-screen branding needs the domain, a privacy policy and terms pages), magic link, and email and password with email verification required (verification also guards against free-plan abuse, F8-17).
- Supabase's auth emails go through Resend as custom SMTP, so they come from our sending domain (SP-29).
- Next.js uses Supabase's server-side session helpers; protected routes redirect to sign-in.
- Rate limits on sign-in and magic-link requests (Supabase's built-in limits plus an app-level limit per IP and per email).

### 4.2 Core schema (created in this step)

```text
workspaces        id, type (agency | brand), name, billing_country, plan_id, status, created_at
members           workspace_id, user_id, role (owner | admin | member), status, invited_by
invites           workspace_id, email, role, token_hash, expires_at, accepted_at
projects          id, workspace_id, brand_name, market (IN | US | UK), language (en | hi | hinglish),
                  status (active | paused | archived), created_at
project_domains   project_id, domain, is_primary, final_domain, check_status, checked_at
brands            id, project_id, name, role (client | rival), parent_brand_id, source
brand_aliases     brand_id, alias, script (latin | devanagari), match_case, context_words[],
                  valid_from, valid_to          -- date ranges handle rebrands (F2-20)
rival_domains     brand_id, domain, product_path
facts             project_id, field (price | plan | location | service | founding_year | other),
                  value, source (website | user), confirmed_at
prompts           id, project_id, text, intent (discovery | comparison | problem | price | brand),
                  language, country, schedule (weekly | daily), priority_rank,
                  status (active | paused), is_branded, version, supersedes_id, created_at
audit_log         id, workspace_id, actor_id, action, entity, entity_id, details, created_at  (append-only)
consents          user_id, document (terms | privacy), version, accepted_at
```

Every table carries `workspace_id` (denormalised where needed) so each RLS policy is one membership check. Editing a prompt's text creates a new version and keeps history (F2-20); later steps add `checks`, `tasks`, `answers`, `answer_links`, `extractions`, metric tables, audits, fixes, reports, alerts and billing tables.

### 4.3 Roles

| Action | Owner | Admin | Member |
|---|---|---|---|
| Billing, plan changes, cancel, delete workspace | Yes | No | No |
| Invite and remove members, set roles | Yes | Yes (not the owner) | No |
| Branding, alert channels, report schedules | Yes | Yes | No |
| Projects, prompts, rivals, aliases, facts, fixes, reports | Yes | Yes | Yes |

The requirements fix the three roles and that the Owner holds billing; the rest of this matrix is a proposal for you to confirm. Seats are unlimited (SP-04). The read-only Client viewer role is Phase 2; until then clients use F6's live view-only link (step 13).

### 4.4 Isolation

- RLS on every table through a `is_member(workspace_id)` helper; write policies also check the role.
- The web app calls Supabase only with the signed-in user's session; the service-role key exists only in worker and pingback environments, and a build check fails if it appears in the web bundle (SP-05).
- Shared answers (step 04) are reachable only through `answer_links` rows that belong to the user's own projects, so no customer can learn that another customer tracks the same prompt (SP-16).

### 4.5 Invites

Owners and Admins invite by email (Resend); the token is stored hashed and expires (proposal: 7 days); accepting adds the member with the invited role and writes an audit-log entry.

### 4.6 DPDP basics

Sign-up shows what the account data is used for and links the terms and privacy policy; acceptance is stored in `consents` with document versions. A "delete my workspace" request (Owner only) schedules deletion after notice and writes to the audit log; step 15 adds the data export and the failed-payment deletion schedule. Final wording comes from your legal documents (brief B8).

### 4.7 App shell and public pages

- Layout and navigation for Projects, Audits, Reports, Fixes, Alerts, Settings and Billing (sections fill in as steps land), a workspace switcher for people in more than one workspace, empty states, and fonts that include a Devanagari face.
- Public routes: `/terms`, `/privacy`, `/refunds`, `/contact`, `/pricing` (plans read from the plans table in step 07). Razorpay's live-mode activation and Google's OAuth branding both look for these pages.

### 4.8 Seed data

`pnpm seed` creates:

- **Northlight Digital** (agency) with the requirements' fictional clients Corvana CRM, Halvora Skincare, Brindle Pet Foods and Quillmark Legal, and their rivals (PipeLoop, Briskly, Salesmint) for UI work.
- Three **real-data demo projects** from the test categories: agencies in Noida, CRM software in India and skincare in India, with prompts from `prompts.csv` and brands and aliases from `brands.csv`.
- One **brand workspace** with a single project (no client switcher).

## 5. Sample data used

`prompts.csv` and `brands.csv` seed the three real-data projects; the requirements' Corvana and Northlight names seed the fictional agency.

## 6. Dependencies

- **Needs:** step 01; a Google Cloud OAuth client; the Resend sending domain (for magic links and invites); placeholder policy texts until your legal documents arrive.
- **Provides:** users, workspaces, roles, projects, brands, aliases, facts and prompts for every later step.

## 7. Acceptance criteria

- [ ] On staging, a new user can sign up and sign in with Google, magic link, and email and password; password sign-ups must verify their email first.
- [ ] Magic-link and invite emails arrive from our sending domain and pass SPF, DKIM and DMARC.
- [ ] A user can create an agency or a brand workspace; a brand workspace holds exactly one project.
- [ ] Role checks: a Member cannot invite people or open billing; an Admin cannot remove the Owner.
- [ ] RLS test suite: for every table, a user from workspace A gets zero rows and cannot write when targeting workspace B, through the API and directly in SQL with their JWT.
- [ ] The service-role key is absent from the web bundle (automated check).
- [ ] Editing a prompt's text creates a new version; the old version stays readable.
- [ ] Invites expire, are single-use and are logged; member changes and deletion requests appear in the audit log.
- [ ] Consent to terms and privacy is stored with versions at sign-up.
- [ ] `pnpm seed` creates the fictional agency, the three real-data projects and a brand workspace without errors.

## 8. Testing instructions

1. Run the RLS suite (`pnpm test:rls`), which signs in two seeded users from different workspaces and attempts every read and write across the boundary.
2. On staging, sign up three times with a real Google account, a magic link and a password; check each email's headers for SPF, DKIM and DMARC passes.
3. Invite a second founder as Member; confirm the Members and Billing pages are hidden and their API routes return 403.
4. Edit a seeded prompt's text and confirm two versions exist.
5. Request workspace deletion as Owner; confirm the audit-log entry and the scheduled-deletion state.

## 9. Expected outcomes

People can sign in and work inside isolated workspaces; the schema for projects, brands, aliases, facts and prompts is in place with history; the app shell and the public policy pages exist for later steps and for Razorpay and Google checks.

## 10. Risks and open questions

- **Role permissions** beyond "Owner holds billing" are a proposal (4.3): confirm or adjust.
- **Invite expiry** (7 days) is a proposal.
- **Legal texts** are placeholders until brief item B8 is done; Google brand verification waits for them.
