# Step 15 — F8 Usage meter, limits and billing

| | |
|---|---|
| **Timeline** | Weeks 6–7 (meter, limits, INR billing, cancel, failed payments); weeks 8–9 (USD and GBP billing, pilot fixes) |
| **Depends on** | Step 03 (workspaces, audit log), 04 (cost and usage events), 07 (plans and limit enforcement); brief items B6, B7, D2, D9, D12 |
| **Unblocks** | **Gate 3** and launch |
| **Effort** | Part of F8: 22 h Claude (18–27) and 19 h review (15–22), shared with step 07; running cost is payment fees |
| **Gate** | **Gate 3:** billing, cancel and the usage meter work in both currencies |

## 1. Objective

Make the product safe to sell: a visible usage meter with clear gates, INR and USD plans (and GBP once priced) with GST-correct invoices, founding and annual prices, honest handling of the ₹15,000 auto-debit limit, self-serve cancel, and failed-payment handling that keeps customers' data safe.

## 2. Requirements covered

| ID | Requirement |
|---|---|
| SP-14 | Task costs feed the usage meter and the admin cost view |
| SP-33 | GST invoicing (and DPDP deletion after notice on account closure) |
| SP-38 | GSTIN, LUT, Razorpay KYC and the Stripe invite lined up |
| F8-07 | Usage meter per billing period; warnings at 80% and 100%; gates explained; projection; admin cost view |
| F8-08 | At 100%, tracking continues, new prompts and audits wait; upgrade prompt |
| F8-09 | INR through Razorpay Subscriptions; GSTIN; CGST and SGST or IGST at 18%; numbering per financial year |
| F8-10 | USD and GBP through Stripe, Razorpay International or Paddle; zero-rated exports under the LUT |
| F8-11 | Founding price, annual billing, 30 days' notice before the founding price ends |
| F8-12 | Growth in INR and the ₹15,000 limit: annual prepay by default, or invoice plus payment link; reminder 3 days before |
| F8-13 | Self-serve cancel with data export; upgrades prorated now; downgrades at renewal |
| F8-14 | Failed payments: days 1, 3, 7; pause on day 8; close after 30 days and delete after notice |
| F8-15 | Our own invoice PDFs; monthly export to accounting |
| F8-16 | Billing maths |
| F8-17 | Billing edge cases (section 4.10) |
| F8-18 | One internal subscription record as the source of truth |
| F8-19 | Chartered accountant reviews the invoice template before launch |
| F8-20 | Plans and prices from the plans table (step 07) |
| F8-21 | Usage events from every feature feed the meter |
| G3 | Billing, cancel and usage meter work in both currencies |

## 3. Out of scope

Pay-as-you-go overage (Phase 1 blocks with an upgrade prompt); a billing platform such as Orb or Lago (limits are simple counts); a second INR rail such as Cashfree or PayU (backup only).

## 4. Implementation details

### 4.1 Usage meter

Per billing period: client projects, tracked prompts, daily prompts, audits and answers collected, against the plan's limits (answers are not limited). Warnings at 80% and 100%, and every gate explained in words ("2 audits left this month"). An "at this pace" column projects the period: projected = u × D ÷ d, and run-out day = d × L ÷ u. A founders-only admin view adds our cost per account from DataForSEO's cost field and LLM tokens (shared answers' cost split as in step 04).

### 4.2 Billing architecture

- `subscriptions` is the single source of truth (F8-18): workspace, plan, currency (INR, USD, GBP), interval (monthly or annual), status (trialing, active, past_due, paused, cancelled), period start and end, provider (Razorpay, Stripe, Razorpay International or Paddle) and its ids, founding flag and locked-until date, cancel-at-period-end.
- Each provider is an adapter fed by signed webhooks, stored in `webhook_events` and processed idempotently; a nightly reconciliation compares provider state with ours and flags differences.
- `invoices` uses gap-free numbering in sequence per financial year (F8-09); `payments`, `refunds` and `credit_notes` complete the ledger. Billing events and deletions go to the audit log (SP-32).

### 4.3 INR (Razorpay Subscriptions)

Cards, UPI AutoPay and e-mandates. Indian business customers enter a GSTIN (format checked; status check per gap G9, which needs a data source or a manual step). Tax at 18%: CGST 9% + SGST 9% when the customer is in our registered state (decision D12), otherwise IGST 18%; without a valid GSTIN the invoice is issued as business-to-consumer. Invoices are our own PDFs (Chromium), with the SAC code and wording your chartered accountant confirms, exported to accounting monthly (F8-15). The CA reviews the template before launch (F8-19).

### 4.4 USD and GBP

Stripe if the invite arrives; otherwise Razorpay International (same integration, about 7 business days to settle, fewer billing features) or Paddle as merchant of record (decision D9). Exports are zero-rated under the LUT, with "Supply meant for export under LUT without payment of IGST" in place of tax. If Paddle is used, Paddle sells to the customer and issues the customer's invoice; confirm our own invoice and LUT treatment for that case with the CA. GBP prices are not yet defined (gap G3).

### 4.5 Founding and annual prices

- Founding price: 40% off list (P_founding = 0.6P) for the first 25 agencies, locked for 24 months; a counter enforces the 25. Annual billing gives two months free (P_annual = 10P).
- Exact prices are stored as rows, not computed at checkout, so they match the requirements: Starter ₹9,999 → ₹5,999 (from ₹5,999.40), $119 → $71.40; Growth ₹24,999 → ₹14,999, $299 → $179.40; annual Starter ₹99,990.
- 30 days before a founding price ends, the customer gets notice, as the founding terms promise.

### 4.6 The ₹15,000 auto-debit limit

Growth in INR is ₹29,499 with GST, above the limit for auto-debits without extra authentication, so each monthly renewal would need the customer's approval (the founding Growth price, ₹14,999 + GST ≈ ₹17,699, is also above it). Annual prepay is the default offer for Growth in INR; the alternative is a monthly invoice with a payment link, with a reminder 3 days before renewal (F8-12).

### 4.7 Plan changes and cancel

- **Upgrades** are prorated at once: charge now = (D − d) ÷ D × (P_new − P_old), plus GST. **Downgrades** take effect at renewal, pausing the lowest-priority prompts over the new limit (history kept) and stopping reports for paused projects (step 13).
- **Cancel** is one button on the billing page: choose an optional reason, see "Access until 31 December; download your data", confirm. Effective at the end of the period, with a data export of processed data (projects, prompts, metrics CSV, reports and fix list; no raw answers, per DataForSEO's terms).

### 4.8 Failed payments

Retries and emails on days 1, 3 and 7; on day 8 tracking pauses and data is kept; after 30 days the account closes and data is deleted after notice (F8-14, SP-33).

### 4.9 Payment fees (admin reporting)

Razorpay charges on the amount collected including GST: about 2.99% domestic with Subscriptions (2% + 0.99%), about 3.99% on international cards, plus 18% GST on its fee, which a GST-registered seller can claim back. Paddle takes 5% + 50¢ a sale. The admin view shows fees per month (the requirements estimate about $101 a month on $3,077 of revenue at 25 founding agencies).

### 4.10 Edge cases (F8-17, billing)

| Scenario | Handling |
|---|---|
| A Growth renewal above ₹15,000 | Annual prepay, or an invoice with a payment link; reminder 3 days before |
| A payment fails (expired card, revoked mandate) | Retries on days 1, 3 and 7; tracking pauses on day 8; data kept 30 days |
| An invalid GSTIN (typo or cancelled registration) | Format and status checked; without a valid GSTIN the invoice is business-to-consumer |
| A plan change mid-cycle | Upgrades prorated now; downgrades at renewal, pausing the lowest-priority prompts over the new limit |
| The 24-month founding price ends | Notice 30 days ahead |
| A refund request | A person decides (admin action); Razorpay keeps its fee and the GST on it |
| An Indian agency wants to pay in USD | Currency follows the billing country; support can make an exception (admin override) |
| Tax outside India | UK VAT and US sales tax apply as volume grows; a merchant of record takes this on for its 5% + 50¢ |

## 5. Sample data used

F8's worked examples as test vectors:

| Case | Expected |
|---|---|
| Agency Starter, December 2026, customer in Maharashtra, company registered in Uttar Pradesh (assumption) | ₹9,999.00 + IGST 18% ₹1,799.82 = ₹11,798.82 |
| Same-state customer | CGST ₹899.91 + SGST ₹899.91 |
| UK agency | $119.00 with "Supply meant for export under LUT without payment of IGST" |
| Founding prices | ₹5,999 and $71.40 (Starter); ₹14,999 and $179.40 (Growth) |
| Annual Starter | ₹99,990, saving ₹19,998 |
| Upgrade Starter → Growth on day 10 of 30 | ₹10,000 + ₹1,800 GST |
| Usage projection | 7 audits by day 18 → 11.7 for the month; limit 10 runs out on day 25.7 |
| Razorpay fee on a Starter charge of ₹11,798.82 | ₹352.78 + ₹63.50 GST |
| Paddle | $6.45 of $119 (5.4%), $15.45 of $299 (5.2%), $2.45 of $39 (6.3%) |
| Usage meter (Agency Starter, day 18 of 30) | Projects 4 of 5 (stays at 4); prompts 86 of 100 (stays at 86); audits 7 of 10 (runs out around day 26); answers 4,380, not limited (about 7,300 at this pace) |

## 6. Dependencies

- **Needs:** steps 03, 04, 07; Razorpay test mode now and KYC for live; GSTIN and LUT; the Stripe invite or a Paddle approval; your decisions D2 (prices, GBP), D9 (USD rail) and D12 (registered state); the CA's review.
- **Provides:** paid plans, invoices and the meter for launch; Gate 3 evidence.

## 7. Acceptance criteria

- [ ] Every test vector in section 5 passes.
- [ ] The meter shows the sample's values for a seeded Starter workspace on day 18, with warnings at 80% and 100% and explained gates.
- [ ] At a limit, new prompts and audits are blocked with an upgrade prompt; existing tracking continues.
- [ ] INR end to end in Razorpay test mode: subscribe (card and UPI AutoPay), invoice with correct CGST and SGST or IGST and the next number in the financial-year sequence, upgrade with proration, downgrade at renewal, cancel with data export, failed payment through days 1, 3, 7 and the day-8 pause.
- [ ] Growth in INR offers annual prepay by default and the invoice-plus-link option, with the 3-day reminder.
- [ ] USD end to end on the chosen rail in its test mode, with zero-rated export wording on our invoice; GBP once prices exist.
- [ ] Founding price applies to the first 25 agencies only and records its 24-month lock; the 30-day notice is scheduled.
- [ ] Webhooks are verified and idempotent; the reconciliation job reports no mismatches after the test runs.
- [ ] The CA has reviewed and approved the invoice template.
- [ ] **Gate 3:** billing, cancel and the meter verified in INR and USD, including one live transaction in each currency (refunded afterwards), once KYC allows. (The live-transaction check is a proposal.)

## 8. Testing instructions

1. `pnpm test --filter billing` for the maths, invoice numbering, proration and state machine.
2. Run the INR scenario script against Razorpay test mode and keep the generated invoices for the CA.
3. Run the USD scenario on the chosen rail's test mode.
4. Simulate a failed payment with provider test cards and step the clock through days 1, 3, 7, 8 and 30 in staging.
5. Cancel a seeded workspace and open the data export: processed data only, no raw answers.

## 9. Expected outcomes

Customers can subscribe, see exactly where they stand against their limits, upgrade, downgrade and cancel on their own, and receive correct GST invoices in INR or export invoices in USD; the internal subscription record stays right across providers.

## 10. Risks and open questions

- **Stripe invite (B6):** Paddle or Razorpay International is the fallback; decide by week 6.
- **GSTIN status check (G9)** needs a data source or a manual step.
- **GBP prices (G3)** and the Free plan (G2) must be settled before billing is tested.
- **Paddle and the LUT:** confirm the invoice treatment with the CA if Paddle is chosen.
