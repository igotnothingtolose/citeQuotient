# Step 14 — F7 Alerts

| | |
|---|---|
| **Timeline** | Weeks 6–7 ("F7 alerts and F8 billing"); alerts ship in week 7, once the 4-week repeat has produced noise thresholds |
| **Depends on** | Step 02 (repeat data), 06 (noise parameters and rule maths), 07 (facts sheet), 08 (checks), 11 (new-brand signal); step 09 (evidence links) |
| **Unblocks** | Pilots and launch |
| **Effort** | 8 h Claude (6–10) and 7 h review (5–9); no data cost; Slack is free |
| **Gate** | Gate 2 period (alerts live for pilots in week 7) |

## 1. Objective

Tell an agency, by email or Slack, only when something real happens: share of voice drops beyond normal swing, a new rival appears, or an engine states a wrong fact about the client. Every false alarm costs trust, so the rules trade a little sensitivity for far fewer false alarms, and share-of-voice alerts stay off until the data can support them.

## 2. Requirements covered

| ID | Requirement |
|---|---|
| SP-30 | Our own Slack app with OAuth and a channel picker; tokens encrypted and revocable |
| SP-36 | Alerts held when coverage drops or every brand moves together |
| F7-01 | A rules job runs three fixed rules when a check completes |
| F7-02 | Share-of-voice drop rule; daily prompts need two drops in a row |
| F7-03 | New-rival rule |
| F7-04 | Wrong-fact rule, with prices and plan names ranked high |
| F7-05 | One message per check per project; 7-day cool-down unless worse; one digest per agency per check; mute per project |
| F7-06 | Email through Resend and Slack through our app; numbers, normal swing and an evidence link in each message |
| F7-07 | Settings per project; thresholds fixed; rule states and last alert shown |
| F7-08 | Learning state for share-of-voice alerts during a project's first 4 weeks |
| F7-09 | Edge cases (section 4.7) |
| F7-10 | σ and ρ re-estimated monthly per engine (used here) |
| F7-11 | Actions from alerts: add as rival, make a sub-brand an alias, update the facts sheet |

## 3. Out of scope

WhatsApp, Microsoft Teams and SMS (Phase 2, WhatsApp first); user-written rules and anomaly models (Phase 2); per-user thresholds (fixed in Phase 1).

## 4. Implementation details

### 4.1 Trigger

When a check completes (not a partial one), an `alert` job runs the three rules for that project.

### 4.2 The three rules

| Rule | Fires when | Notes |
|---|---|---|
| **Share-of-voice drop** | Against μ, the mean of the previous 4 checks, overall and per engine: the drop Δ = μ − x is at least 3 points, **and** z_eff ≥ 1.96 (trials are brand mentions), **and** Δ > 2σ_repeat from the 4-week repeat | Daily prompts need two drops in a row. Uses step 06's functions. |
| **New rival** | A name outside the rival list reaches 2% of valid answers or 3 prompts this week, after staying under 1% in each of the previous 4 weeks | Signal from step 11's queue. The message offers "Add it as a rival?" |
| **Wrong fact** | The parse pass flags a claim that contradicts the facts sheet in at least 2 of 3 runs | Prices and plan names rank high; founding year and office count lower. The message offers "Update facts sheet". |

Why the extra conditions: a one-sided 2σ threshold alone still fires by chance 2.3% of the time; with 5 series (overall and 4 engines) and about 4.33 checks a month that is 0.023 × 5 × 4.33 ≈ 0.49 false alarms per project per month. 2.5σ alone gives 0.13; 2σ on two checks in a row gives 0.01. So weekly prompts use 2σ plus the 3-point floor and the empirical band, and daily prompts need two checks in a row. For wrong facts, requiring 2 of 3 runs cuts a claim invented at random 10% of the time to P(k ≥ 2) = 3(0.1)²(0.9) + (0.1)³ = 0.028 per check.

### 4.3 Bundling, cool-down and digests

A project's alerts go out as one message per check. The same alert does not repeat within 7 days unless it gets worse. An agency with many projects gets one digest per check, and any project can be muted (F7-05).

### 4.4 Delivery

- **Email** through Resend, sharing step 13's sending domain.
- **Slack** through our own Slack app: OAuth install per agency, a channel picker, the bot token stored encrypted and revocable (SP-30). When Slack reports the token revoked or the app removed, alerts fall back to email and the agency is told.
- **Every message** carries the numbers, the normal swing it was judged against, and a link to the evidence (step 09), for example: "Corvana CRM · Google AI Mode: share of voice fell from 18% to 9% this week. Normal weekly swing is about 4 points. PipeLoop gained 6 prompts. See the answers."

### 4.5 Settings

Per project: channels, each rule on or off, recipients and quiet hours (alerts during quiet hours are held until 9:00 in the recipient's zone). Thresholds are fixed in Phase 1. The settings page lists each rule with its state (on, off or learning), its channels and the last alert sent (F7-07). Which plans include alerts follows decision D14 (the strategy table lists alerts under Agency Growth; F7 itself does not gate by plan).

### 4.6 Learning state and thresholds

For a project's first 4 weeks, share-of-voice alerts are off and the settings page says "available after N more checks"; new-rival and wrong-fact alerts work from day one (F7-08). σ and ρ come from step 06's noise parameters and are re-estimated monthly per engine as repeat data grows (F7-10).

### 4.7 Edge cases (F7-09)

| Scenario | Handling |
|---|---|
| Every brand drops on one engine (for example AI Overviews vanish for many prompts) | Coverage check first: if valid answers fall below 80% of normal, alert us, not the client |
| A partial check | No share-of-voice alerts from partial checks |
| The prompt set changed | The baseline resets and that series returns to the learning state |
| The "new rival" is a sub-brand (Corvana Desk) | One click makes it an alias and closes the alert |
| The facts sheet is out of date (the client raised prices) | The alert offers "update facts sheet"; alerts on that fact close |
| Slack access is revoked | Fall back to email and tell the agency |
| An alert storm (15 projects, many alerts) | One digest per agency per check; mute per project |
| Quiet hours (a check finishes at 2 a.m.) | Held until 9:00 in the recipient's zone |
| The engine's model changes | Share-of-voice alerts held for that check; one "engine changed" note sent instead |

## 5. Sample data used

- **F7's samples** as acceptance fixtures: the share-of-voice message above; new rival "Corvana CRM: a new brand, Ledgerly, appeared in 16 of 294 answers (5.4%) across 6 prompts, after staying under 1% for 4 weeks. Add it as a rival?"; wrong fact "Corvana CRM: ChatGPT says the starter plan costs ₹499 a month (3 of 3 runs, 2 prompts). Your facts sheet says ₹799. See the answers."
- **F7's maths:** AI Mode with 144 of 800 mentions (18%) over the previous 4 weeks and 18 of 200 (9%) this week gives Δ 9 points, z 3.09, z_eff 2.08 and, with σ_repeat 2, fires; 32 of 200 (16%) gives Δ 2 and sends nothing.
- **Real data:** the 4-week repeat supplies σ_repeat and ρ per engine; a false-alarm simulation replays the repeat weeks through the rules and counts how often they would have fired.

## 6. Dependencies

- **Needs:** steps 02, 06, 07, 08, 09, 11; a Slack app registered under a test workspace; Resend.
- **Provides:** alerts for pilots and launch.

## 7. Acceptance criteria

- [ ] The three sample messages are produced from their fixtures with the same numbers and wording pattern.
- [ ] Rule tests: the AI Mode example fires; the 16% variant does not; a weekly drop under 3 points never fires; a daily prompt needs two drops in a row.
- [ ] New-rival rule fires only after 4 weeks under 1%; wrong-fact rule needs 2 of 3 runs.
- [ ] One message per check per project; the same alert is suppressed for 7 days unless worse; multi-project agencies get one digest; mute works.
- [ ] Slack: install, pick a channel, receive an alert; revoke the app and confirm the email fallback and the notice to the agency.
- [ ] Learning state shows "available after N more checks" for new projects; the other two rules work from day one.
- [ ] Coverage under 80% of normal alerts us, not the client; partial checks and model changes never produce share-of-voice alerts to clients.
- [ ] One-click alias and "update facts sheet" close the matching alerts.
- [ ] The false-alarm replay over the repeat weeks is reviewed with you before alerts are switched on for pilots.

## 8. Testing instructions

1. `pnpm test --filter alerts` for rule maths, cool-down, bundling and edge cases.
2. In staging, install the Slack app in a test workspace, trigger each rule with fixtures, and read the messages in Slack and email.
3. Run `pnpm alerts:replay --weeks repeat` and review how many alerts the rules would have sent over the four repeat weeks.

## 9. Expected outcomes

Few, trustworthy alerts that state the numbers and the normal swing, link to the evidence, and offer the obvious next action.

## 10. Risks and open questions

- **False alarms before thresholds settle** (requirements risk table): the learning state and the replay review guard against it.
- **D14** decides which plans get alerts.
