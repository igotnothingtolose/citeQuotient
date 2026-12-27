import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  PAUSE_DAY,
  addDays,
  closesAt,
  dayOf,
  documentNumber,
  financialYear,
  periodFrom,
  providerFor,
  startOfDay,
  type Collection,
  type Currency,
  type Interval,
  type Period,
  type SubscriptionStatus,
} from '@cq/billing';
import {
  ENGINES,
  RUNS_PER_CHECK,
  periodHolding,
  type AlertClosing,
  type AlertRule,
  type Engine,
  type ReportKind,
  type StoredBrand,
  type StoredCitation,
} from '@cq/core';
import type postgres from 'postgres';
import { computeMetricWeek, finishMetricRequest } from '../src/pipeline/metrics';

export const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:24322/postgres';

export type Tx = postgres.TransactionSql;

export interface TestUser {
  readonly id: string;
  readonly email: string;
}

export const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex');

class Rollback extends Error {}

/** Runs `work` in a transaction that is always rolled back, so a test leaves nothing behind. */
export async function inRolledBackTransaction(
  sql: postgres.Sql,
  work: (tx: Tx) => Promise<void>,
): Promise<void> {
  await sql
    .begin(async (tx) => {
      await work(tx);
      throw new Rollback();
    })
    .catch((error: unknown) => {
      if (!(error instanceof Rollback)) throw error;
    });
}

/**
 * Adds a person to Supabase Auth's users table (enough for foreign keys and auth.uid()). `confirmed`
 * marks the email address verified, which choosing a free plan and starting an audit need (step 07);
 * `domain` gives the address a domain of the test's choosing (one free workspace per domain).
 */
export async function createUser(
  tx: Tx,
  name: string,
  { confirmed = false, domain = 'example.com' }: { confirmed?: boolean; domain?: string } = {},
): Promise<TestUser> {
  const user = { id: randomUUID(), email: `${name}.${randomUUID().slice(0, 8)}@${domain}` };
  await tx`insert into auth.users (id, email, aud, role, email_confirmed_at)
           values (${user.id}, ${user.email}, 'authenticated', 'authenticated', ${confirmed ? new Date() : null})`;
  return user;
}

/**
 * Runs `work` exactly as the Data API runs a signed-in person's request: as the `authenticated`
 * role, with their JWT claims. Inside a savepoint, so an expected error leaves the outer
 * transaction usable; on success the role and claims are reset.
 */
export async function asUser<T>(tx: Tx, user: TestUser, work: (sql: Tx) => Promise<T>): Promise<T> {
  return (await tx.savepoint(async (sp) => {
    const claims = JSON.stringify({
      sub: user.id,
      email: user.email,
      role: 'authenticated',
      aud: 'authenticated',
    });
    await sp`select set_config('request.jwt.claims', ${claims}, true)`;
    await sp`set local role authenticated`;
    const result = await work(sp);
    await sp`reset role`;
    await sp`select set_config('request.jwt.claims', '', true)`;
    return result;
  })) as T;
}

/** The same, for a request with no session (the anonymous key). */
export async function asAnon<T>(tx: Tx, work: (sql: Tx) => Promise<T>): Promise<T> {
  return (await tx.savepoint(async (sp) => {
    await sp`select set_config('request.jwt.claims', ${JSON.stringify({ role: 'anon' })}, true)`;
    await sp`set local role anon`;
    const result = await work(sp);
    await sp`reset role`;
    return result;
  })) as T;
}

export interface Refusal {
  readonly hint: string;
  readonly message: string;
  readonly detail?: Record<string, unknown>;
}

/** The refusal a statement meets, with its detail read as JSON; throws if it succeeds. */
export async function refusal(work: Promise<unknown>): Promise<Refusal> {
  try {
    await work;
  } catch (error) {
    const { hint, message, detail } = error as { hint?: string; message: string; detail?: string };
    if (!hint) throw error;
    return { hint, message, ...(detail ? { detail: JSON.parse(detail) as Record<string, unknown> } : {}) };
  }
  throw new Error('The statement was not refused');
}

export interface Workspace {
  readonly id: string;
  readonly type: 'agency' | 'brand';
}

/**
 * A workspace its owner created, on a plan (step 07): Agency Growth by default, the most generous
 * plan people can have, so tests that are not about limits never meet one. `null` leaves it
 * without a plan, as sign-up does until the Owner chooses one.
 */
export async function createWorkspace(
  tx: Tx,
  owner: TestUser,
  type: 'agency' | 'brand',
  name: string,
  plan: string | null = 'growth',
): Promise<Workspace> {
  const [row] = await asUser(
    tx,
    owner,
    (sql) => sql<Workspace[]>`select id, type from public.create_workspace(${type}, ${name}, 'IN')`,
  );
  if (!row) throw new Error('create_workspace returned nothing');
  if (plan)
    await tx`update public.workspaces set plan_id = ${plan}, plan_started_at = now() where id = ${row.id}`;
  return row;
}

export interface BilledTerms {
  readonly plan?: string;
  readonly status?: SubscriptionStatus;
  readonly currency?: Currency;
  readonly interval?: Interval;
  readonly priceMinor?: number;
  readonly foundingUntil?: string | null;
  /** The billing day the current period started on. */
  readonly from?: string;
  /** The day of the month it began on, when the period's first day is not it. */
  readonly anchor?: number;
  readonly collection?: Collection;
  readonly mandate?: string | null;
  readonly cancelled?: boolean;
  readonly next?: {
    readonly plan: string;
    readonly interval: Interval;
    readonly founding?: boolean;
    readonly priceMinor?: number;
  };
  readonly pastDueSince?: Date;
}

/**
 * Puts a workspace on a plan it pays for (step 15), as the worker does once a first payment is in: Agency
 * Starter by the month in rupees from today, unless the test says otherwise. One that is late, or paused
 * over it, has not paid for the period it is in.
 */
export async function billWorkspace(tx: Tx, workspaceId: string, terms: BilledTerms = {}): Promise<Period> {
  const { plan = 'starter', status = 'active', currency = 'INR', interval = 'month' } = terms;
  const { priceMinor = 999_900, foundingUntil = null, next, pastDueSince } = terms;
  const {
    from = dayOf(new Date()),
    collection = 'auto',
    mandate = `sub_${randomUUID().slice(0, 12)}`,
  } = terms;
  const { anchor = Number(from.slice(8)), cancelled = status === 'cancelled' } = terms;
  const period = periodFrom(from, interval, anchor);
  const late = pastDueSince ?? (status === 'past_due' || status === 'paused' ? period.start : null);
  const pausedAt = status === 'paused' && late ? startOfDay(addDays(dayOf(late), PAUSE_DAY)) : null;
  const stoppedAt = pausedAt ?? (status === 'cancelled' ? period.end : null);
  await tx`
    insert into public.subscriptions (
      workspace_id, plan_id, status, currency, interval, price_minor, founding, founding_until, started_at,
      period_start, period_end, anchor_day, paid_until, collection, provider, provider_subscription_id,
      cancel_at_period_end, next_plan_id, next_interval, next_founding, next_price_minor, past_due_since,
      paused_at, closes_at
    )
    values (
      ${workspaceId}, ${plan}, ${status}, ${currency}, ${interval}, ${priceMinor}, ${foundingUntil !== null},
      ${foundingUntil}, ${period.start}, ${period.start}, ${period.end}, ${anchor},
      ${late ? period.start : period.end}, ${collection}, ${providerFor(currency)},
      ${collection === 'auto' ? mandate : null}, ${cancelled}, ${next?.plan ?? null}, ${next?.interval ?? null},
      ${next ? (next.founding ?? false) : null}, ${next ? (next.priceMinor ?? 999_900) : null}, ${late},
      ${pausedAt},
      ${stoppedAt && closesAt(stoppedAt)}
    )
    on conflict (workspace_id) do update set
      plan_id = excluded.plan_id, status = excluded.status, currency = excluded.currency,
      interval = excluded.interval, price_minor = excluded.price_minor, founding = excluded.founding,
      founding_until = excluded.founding_until, started_at = excluded.started_at,
      period_start = excluded.period_start, period_end = excluded.period_end,
      anchor_day = excluded.anchor_day, paid_until = excluded.paid_until, collection = excluded.collection,
      provider = excluded.provider, provider_subscription_id = excluded.provider_subscription_id,
      cancel_at_period_end = excluded.cancel_at_period_end, next_plan_id = excluded.next_plan_id,
      next_interval = excluded.next_interval, next_founding = excluded.next_founding,
      next_price_minor = excluded.next_price_minor, past_due_since = excluded.past_due_since, paused_at = excluded.paused_at, closes_at = excluded.closes_at`;
  return period;
}

/**
 * The functions that run before a table is emptied, read from the catalog. A TRUNCATE itself would first wait
 * for a lock on the whole table, and the tests of the other packages, which share this database, for that.
 */
export async function runBeforeTruncate(tx: Tx, table: string): Promise<string[]> {
  const rows = await tx<{ name: string }[]>`
    select p.proname as name
    from pg_trigger t join pg_proc p on p.oid = t.tgfoid
    where t.tgrelid = ${`public.${table}`}::regclass and t.tgenabled = 'O'
      and (t.tgtype & 32) <> 0 and (t.tgtype & 2) <> 0`;
  return rows.map((row) => row.name);
}

/** Our own company's details and this year's Letter of Undertaking, as the founders enter them (step 15). */
export async function fillSeller(tx: Tx, state = '09', on = new Date()): Promise<void> {
  await tx`
    insert into public.seller_details (legal_name, address, state, gstin, sac, email)
    values ('Example Software Private Limited', '1 Example Road, Lucknow', ${state},
            ${state + 'AAAAA0000A1Z5'}, '998314', 'billing@example.com')
    on conflict (only_one) do update set state = excluded.state, gstin = excluded.gstin`;
  await tx`insert into public.seller_luts (financial_year, arn)
           values (${financialYear(dayOf(on))}, 'AD0900000000000')
           on conflict (financial_year) do nothing`;
}

/** Payment is open to everybody, and the workspace has given its billing details. */
export async function openPayments(tx: Tx, workspaceId: string, on = new Date()): Promise<void> {
  await fillSeller(tx, '09', on);
  await tx`insert into public.ops_flags (key) values ('payments_open') on conflict (key) do nothing`;
  await tx`
    insert into public.billing_details (workspace_id, legal_name, address, state)
    select w.id, w.name || ' LLP', '4 Example Lane, Pune', case when w.billing_country = 'IN' then '27' end
    from public.workspaces w where w.id = ${workspaceId}
    on conflict (workspace_id) do nothing`;
}

/** A first payment as the worker leaves it: the page that took it, its mandate, and what Razorpay said. */
export async function fillBilling(tx: Tx, workspaceId: string): Promise<void> {
  await openPayments(tx, workspaceId);
  const { start, end } = periodFrom(dayOf(new Date()), 'month');
  const id = randomUUID().slice(0, 12);
  await tx`update public.founding_places set workspace_id = ${workspaceId}, held_until = now() + interval '1 hour'
           where place = (select max(f.place) from public.founding_places f where f.workspace_id is null)`;
  const [checkout] = await tx<{ id: string }[]>`
    insert into public.checkouts (workspace_id, kind, plan_id, interval, founding, currency, state, price_minor,
                                  collection, net_minor, tax_minor, total_minor, tax_treatment, renews_minor, period_start,
                                  period_end, anchor_day, description, provider, mandate_id, url, expires_at,
                                  opened_at, settled_at, mandate_state)
    values (${workspaceId}, 'subscribe', 'starter', 'month', false, 'INR', 'done', 999900, 'auto', 999900, 179982,
            1179882, 'igst', 1179882, ${start}, ${end}, 1, 'Agency Starter', 'razorpay', ${`sub_${id}`},
            'https://rzp.example/i/1', now(), now(), now(), 'live')
    returning id`;
  const [payment] = await tx<{ id: string }[]>`
    insert into public.payments (workspace_id, checkout_id, kind, plan_id, interval, founding, description,
                                 period_start, period_end, currency, tax_treatment, net_minor, cgst_minor,
                                 sgst_minor, igst_minor, total_minor, provider, provider_payment_id, method_label,
                                 paid_at)
    values (${workspaceId}, ${checkout!.id}, 'subscribe', 'starter', 'month', false, 'Agency Starter', ${start},
            ${end}, 'INR', 'igst', 999900, 0, 0, 179982, 1179882, 'razorpay', ${`pay_${id}`}, 'UPI', now())
    returning id`;
  await fillCreditNote(tx, await fillInvoice(tx, payment!.id));
  await tx`insert into public.billing_notices (workspace_id, kind, about, due_at, state, sent_at)
           values (${workspaceId}, 'founding', '2028-12-21', now(), 'sent', now())`;
  await tx`insert into public.provider_prices (plan_id, currency, interval, amount_minor, provider_price_id)
           values ('starter', 'INR', 'month', 1179882, ${`plan_${id}`}) on conflict do nothing`;
  await tx`insert into public.webhook_events (id, type, occurred_at, mandate_id)
           values (${`evt_${id}`}, 'subscription.charged', now(), ${`sub_${id}`})`;
  await tx`insert into public.monthly_books (month, bytes, made_at) values ('2026-11', 1204, now())
           on conflict do nothing`;
}

/**
 * A payment's invoice with its PDF stored, so no other test is given it to print. Its number is of a financial
 * year far ahead: no two tests take the same one, and none takes one that the worker's tests count.
 */
export async function fillInvoice(tx: Tx, paymentId: string): Promise<string> {
  const day = `${2030 + Math.floor(Math.random() * 30)}-04-01`;
  const sequence = 1 + Math.floor(Math.random() * 9999);
  const [row] = await tx<{ id: string }[]>`
    insert into public.invoices (workspace_id, payment_id, financial_year, sequence, number, issued_on, seller_name,
                                 seller_address, seller_state, seller_gstin, seller_email, sac, buyer_name,
                                 buyer_address, buyer_country, buyer_state, description, period_start, period_end,
                                 currency, tax_treatment, net_minor, cgst_minor, sgst_minor, igst_minor,
                                 total_minor, method_label, paid_on, printed_at)
    select p.workspace_id, p.id, ${financialYear(day)}, ${sequence}, ${documentNumber('invoice', day, sequence)},
           ${day}, 'Example Software Private Limited', '1 Example Road, Lucknow', '09', '09AAAAA0000A1Z5',
           'billing@example.com', '998314', 'Example LLP', '4 Example Lane, Pune', 'IN', '27', p.description,
           p.period_start, p.period_end, p.currency, p.tax_treatment, p.net_minor, p.cgst_minor, p.sgst_minor,
           p.igst_minor, p.total_minor, p.method_label, ${day}, now()
    from public.payments p where p.id = ${paymentId}
    returning id`;
  return row!.id;
}

/** A part of an invoice that went back, with its credit note: stored too, and numbered as `fillInvoice` does. */
export async function fillCreditNote(tx: Tx, invoiceId: string): Promise<string> {
  const day = `${2030 + Math.floor(Math.random() * 30)}-04-01`;
  const sequence = 1 + Math.floor(Math.random() * 9999);
  const [refund] = await tx<{ id: string }[]>`
    insert into public.refunds (workspace_id, payment_id, amount_minor, reason, state, provider_refund_id, sent_at,
                                settled_at)
    select i.workspace_id, i.payment_id, 118, 'Agreed', 'done', ${`rfnd_${randomUUID()}`}, now(), now()
    from public.invoices i where i.id = ${invoiceId}
    returning id`;
  const [row] = await tx<{ id: string }[]>`
    insert into public.credit_notes (workspace_id, refund_id, invoice_id, financial_year, sequence, number, issued_on,
                                     reason, refunded_on, net_minor, cgst_minor, sgst_minor, igst_minor, total_minor,
                                     printed_at)
    select i.workspace_id, ${refund!.id}, i.id, ${financialYear(day)}, ${sequence},
           ${documentNumber('credit_note', day, sequence)}, ${day}, 'Agreed', ${day}, 100, 0, 0, 18, 118, now()
    from public.invoices i where i.id = ${invoiceId}
    returning id`;
  return row!.id;
}

/** A guided-setup check the person filed, as the web app files it (step 07): its id. */
export async function fillSetup(
  tx: Tx,
  user: TestUser,
  workspaceId: string,
  input = 'corvana.com',
): Promise<string> {
  const [row] = await asUser(
    tx,
    user,
    (as) => as<{ id: string }[]>`
      insert into public.setup_requests (workspace_id, kind, input) values (${workspaceId}, 'domain', ${input})
      returning id`,
  );
  return row!.id;
}

/**
 * Files an alias or facts suggestion request (step 07, F8-04, F8-05) as the web app does, with what
 * it asks about in `params`; returns its id.
 */
export async function fillSuggestion(
  tx: Tx,
  user: TestUser,
  workspaceId: string,
  kind: 'aliases' | 'facts',
  params: unknown,
  input = 'Corvana CRM',
): Promise<string> {
  const [row] = await asUser(
    tx,
    user,
    (as) => as<{ id: string }[]>`
      insert into public.setup_requests (workspace_id, kind, input, params)
      values (${workspaceId}, ${kind}, ${input}, ${as.json(params as Parameters<Tx['json']>[0])})
      returning id`,
  );
  return row!.id;
}

/**
 * Leaves five rows in a queue, of which Postgres has counted one, as autovacuum may at any moment: a claim is
 * then planned for one row. `file` adds a row under the id it is given. Returns the ids in the order the rows
 * wait in.
 *
 * A claim that picks its rows in `where id in (select … limit n for update skip locked)` then picks again for
 * each row it meets, and takes all five. The count is not rolled back with the rest: it stays until the next
 * one, and changes nothing but plans.
 */
export async function fillGrownQueue(
  tx: Tx,
  table: string,
  file: (id: string) => Promise<unknown>,
): Promise<string[]> {
  // The rows of one transaction share their time, so they wait in the order of their ids. Filed in that order
  // too, they are also met in it, whether Postgres reads the table or its key.
  const ids = Array.from({ length: 5 }, () => randomUUID()).sort();
  // Other suites' rows would be counted too, and from a count of two such a claim keeps to its limit.
  await tx`delete from public.${tx(table)}`;
  for (const [index, id] of ids.entries()) {
    await file(id);
    if (index === 0) await tx`analyze public.${tx(table)}`;
  }
  return ids;
}

/** A project with one row in every project table, so every table has something to protect. */
export async function fillWorkspace(tx: Tx, user: TestUser, workspaceId: string, { invite = true } = {}) {
  return asUser(tx, user, async (sql) => {
    const [project] = await sql<{ id: string }[]>`
      insert into public.projects (workspace_id, brand_name, market, language)
      values (${workspaceId}, 'Corvana CRM', 'IN', 'en') returning id`;
    const projectId = project!.id;
    const [client] = await sql<{ id: string }[]>`
      insert into public.brands (workspace_id, project_id, name, role)
      values (${workspaceId}, ${projectId}, 'Corvana', 'client') returning id`;
    const [rival] = await sql<{ id: string }[]>`
      insert into public.brands (workspace_id, project_id, name, role)
      values (${workspaceId}, ${projectId}, 'PipeLoop', 'rival') returning id`;
    await sql`insert into public.brand_aliases (workspace_id, brand_id, alias, script)
      values (${workspaceId}, ${client!.id}, 'कोर्वाना', 'devanagari')`;
    await sql`insert into public.project_domains (workspace_id, project_id, domain, is_primary)
      values (${workspaceId}, ${projectId}, 'corvana.com', true)`;
    await sql`insert into public.rival_domains (workspace_id, brand_id, domain)
      values (${workspaceId}, ${rival!.id}, 'pipeloop.com')`;
    await sql`insert into public.facts (workspace_id, project_id, field, value)
      values (${workspaceId}, ${projectId}, 'price', 'Starter plan ₹799/month')`;
    const [prompt] = await sql<{ id: string }[]>`
      insert into public.prompts (workspace_id, project_id, text, intent, language, country)
      values (${workspaceId}, ${projectId}, 'best crm for small business in india', 'discovery', 'en', 'IN')
      returning id`;
    if (invite) {
      await sql`insert into public.invites (workspace_id, email, role, token_hash)
        values (${workspaceId}, ${`invitee.${randomUUID().slice(0, 8)}@example.com`}, 'member', ${sha256Hex(randomUUID())})`;
    }
    await sql`insert into public.consents (document, version) values ('terms', 'test')`;
    return { projectId, clientBrandId: client!.id, rivalBrandId: rival!.id, promptId: prompt!.id };
  });
}

export interface PipelineRows {
  readonly taskId: string;
  readonly answerId: string;
  readonly checkId: string;
  readonly linkId: string;
}

const hex64 = (seed: string) => sha256Hex(seed);

/**
 * One run of one check, collected: a task, its answer, the check, the link and a usage event, as
 * the workers write them with the service connection (step 04). `prompt` is the prompt version.
 */
export async function fillPipeline(
  tx: Tx,
  workspaceId: string,
  rows: { readonly projectId: string; readonly promptId: string },
  { engine = 'chatgpt', cacheKey = hex64(randomUUID()), runIndex = 1 } = {},
): Promise<PipelineRows> {
  const [task] = await tx<{ id: string }[]>`
    insert into public.tasks (unique_key, provider_task_id, engine, queue, run_index, cache_key, prompt_text,
                              location_code, language_code, device, state, posted_at, fetched_at, status_code, cost_micros)
    values (${`${cacheKey}.r${runIndex}.a1`}, ${randomUUID()}, ${engine}, 'standard', ${runIndex}, ${cacheKey},
            'best crm for small business in india', 2356, 'en', 'desktop', 'collected', now(), now(), 20000, 1200)
    returning id`;
  const [answer] = await tx<{ id: string }[]>`
    insert into public.answers (task_id, provider, engine, model_label, location_code, language_code, device, captured_at,
                                prompt_text, cache_key, run_index, status, markdown, citations, raw_object_key, raw_bytes,
                                cost_micros)
    values (${task!.id}, 'dataforseo', ${engine}, 'gpt-6', 2356, 'en', 'desktop', now(),
            'best crm for small business in india', ${cacheKey}, ${runIndex}, 'ok', 'Corvana is a CRM.',
            ${tx.json([{ url: 'https://corvana.com/', domain: 'corvana.com', title: 'Corvana', kind: 'website', position: 1 }])},
            ${`raw/dataforseo/${engine}/2026/12/15/${randomUUID()}.json`}, 1234, 1200)
    returning id`;
  const [check] = await tx<{ id: string }[]>`
    insert into public.checks (workspace_id, project_id, prompt_version_id, scheduled_for, runs_expected)
    values (${workspaceId}, ${rows.projectId}, ${rows.promptId}, date_trunc('hour', now()), 12)
    returning id`;
  const [link] = await tx<{ id: string }[]>`
    insert into public.answer_links (workspace_id, project_id, prompt_version_id, check_id, engine, run_index,
                                     cache_key, task_id, answer_id, answered_at)
    values (${workspaceId}, ${rows.projectId}, ${rows.promptId}, ${check!.id}, ${engine}, ${runIndex},
            ${cacheKey}, ${task!.id}, ${answer!.id}, now())
    returning id`;
  await tx`
    insert into public.usage_events (workspace_id, project_id, kind, quantity, cost_micros, answer_id, source)
    values (${workspaceId}, ${rows.projectId}, 'answer', 1, 1200, ${answer!.id}, ${`answer_link:${link!.id}`})`;
  return { taskId: task!.id, answerId: answer!.id, checkId: check!.id, linkId: link!.id };
}

/**
 * Step 05's rows for one collected run: the answer's extraction for the project, a domain label
 * (which files a recompute request, since the project now has an extraction), a learned domain and
 * a provider batch, as the workers and a member write them.
 */
export async function fillExtraction(
  tx: Tx,
  workspaceId: string,
  rows: { readonly projectId: string },
  run: { readonly answerId: string },
): Promise<void> {
  await tx`
    insert into public.extractions (workspace_id, project_id, answer_id, extractor_version, status, llm_model,
                                    llm_timing, brands, no_sources, cited_not_named, named_not_cited, llm,
                                    facts_hash, cost_micros)
    values (${workspaceId}, ${rows.projectId}, ${run.answerId}, '05.1', 'complete', 'claude-haiku-5-5', 'realtime',
            ${tx.json([{ position: 1, brand_id: null, name: 'Corvana', role: 'client' }])}, false, false, false,
            ${tx.json({ skipped: false, calls: [], output: null, factsHash: 'abc', failure: null })}, 'abc', 210)`;
  await tx`
    insert into public.project_domain_labels (workspace_id, project_id, domain, class, subtype)
    values (${workspaceId}, ${rows.projectId}, ${`${randomUUID().slice(0, 8)}.example`}, 'third_party', 'directory')`;
  await tx`
    insert into public.domain_classes (site, class, subtype, model)
    values (${`${randomUUID().slice(0, 8)}.example`}, 'third_party', 'news', 'claude-haiku-5-5')`;
  await tx`
    insert into public.llm_batches (provider, model, provider_batch_id, items, item_count)
    values ('anthropic', 'claude-haiku-5-5', ${`msgbatch_${randomUUID()}`}, '[{}]', 1)`;
}

/**
 * Step 06's rows for one collected run: its check closed as partial (which files a metric request
 * for its week), a stored metric value for its prompt, and a set of noise parameters, as the
 * workers write them.
 */
export async function fillMetrics(
  tx: Tx,
  workspaceId: string,
  rows: { readonly projectId: string; readonly promptId: string; readonly clientBrandId: string },
  run: { readonly checkId: string },
): Promise<void> {
  await tx`update public.checks set status = 'partial', runs_returned = 1, closed_at = now() where id = ${run.checkId}`;
  await tx`
    insert into public.metric_values (workspace_id, project_id, week, grain, check_id, checked_on, prompt_version_id,
                                      engine, brand_id, metric, value, numerator, denominator, runs, n_valid,
                                      n_requested)
    select ${workspaceId}, ${rows.projectId}, date_trunc('week', c.scheduled_for at time zone 'UTC')::date, 'prompt',
           c.id, (c.scheduled_for at time zone 'UTC')::date, ${rows.promptId}, 'chatgpt', ${rows.clientBrandId},
           'mention_rate', 1, 1, 1, 1, 1, 12
    from public.checks c where c.id = ${run.checkId}`;
  await tx`
    insert into public.noise_params (engine, metric, rho, sigma, rho_clusters, sigma_changes, weeks, source)
    values ('chatgpt', 'mention_rate', 0.55, 0.02, 120, 90, 4, 'repeat')`;
}

/** The workers' and founders' own rows: page cache, robots.txt, alerts, snapshots, dead letters. */
export async function fillOperations(tx: Tx, founder: TestUser): Promise<void> {
  const url = `https://example.com/${randomUUID()}`;
  const [page] = await tx<{ id: string }[]>`
    insert into public.pages (normalized_url, url, method, status, http_status, text, expires_at)
    values (${url}, ${url}, 'own', 'ok', 200, 'Example', now() + interval '30 days') returning id`;
  await tx`insert into public.page_fetches (page_id, url, method, status, http_status)
           values (${page!.id}, ${url}, 'own', 'ok', 200)`;
  await tx`insert into public.robots_cache (origin, body, http_status, expires_at)
           values (${`https://${randomUUID()}.example.com`}, 'User-agent: *', 200, now() + interval '1 day')`;
  await tx`insert into public.platform_admins (user_id, note) values (${founder.id}, 'test') on conflict do nothing`;
  await tx`insert into public.ops_flags (key, value) values ('submissions_paused', '{"code": 40210}')
           on conflict (key) do nothing`;
  await tx`insert into public.ops_alerts (kind, subject, message) values ('failure_rate', 'gemini', 'Gemini failing')`;
  await tx`insert into public.ops_snapshots (queues, daily_spend_micros) values ('{}', 1200)`;
  await tx`insert into public.dead_letters (queue, job_id, job_name, error, attempts)
           values ('collect', ${randomUUID()}, 'collect', 'boom', 8)`;
  await tx`insert into public.schedule_slots (slot_key, hour_of_week) values (${sha256Hex(randomUUID())}, 58)`;
}

export interface AnswerLinkOptions {
  readonly engine?: 'chatgpt' | 'gemini' | 'ai_overview' | 'ai_mode';
  /** When DataForSEO's task was posted: now unless given. */
  readonly postedAt?: Date;
  readonly status?: 'ok' | 'no_answer' | 'no_ai_overview' | 'error';
}

/**
 * One collected answer to the project's prompt, in a check of its own, as the pipeline stores it
 * (written as the service, like the workers): its task posted with a DataForSEO id, the answer and
 * the workspace's link to it. Step 09's screenshots read the task behind a link.
 */
export async function fillAnswerLink(
  tx: Tx,
  workspaceId: string,
  rows: { readonly projectId: string; readonly promptId: string },
  { engine = 'ai_overview', postedAt, status = 'ok' }: AnswerLinkOptions = {},
): Promise<{ linkId: string; taskId: string; answerId: string; providerTaskId: string }> {
  const posted = (postedAt ?? new Date()).toISOString();
  const cacheKey = sha256Hex(randomUUID());
  const providerTaskId = randomUUID();
  const [check] = await tx<{ id: string }[]>`
    insert into public.checks (workspace_id, project_id, prompt_version_id, scheduled_for, runs_expected)
    select ${workspaceId}, ${rows.projectId}, ${rows.promptId},
           coalesce(max(c.scheduled_for) + interval '1 hour', '2031-01-01T00:00:00Z'), 1
    from public.checks c where c.prompt_version_id = ${rows.promptId}
    returning id`;
  const [task] = await tx<{ id: string }[]>`
    insert into public.tasks (unique_key, provider_task_id, engine, queue, run_index, cache_key, prompt_text,
                              location_code, language_code, device, state, posted_at, fetched_at, status_code)
    values (${`${cacheKey}.r1.a1`}, ${providerTaskId}, ${engine}, 'standard', 1, ${cacheKey},
            'best crm for small business in india', 2356, 'en', 'desktop', 'collected', ${posted}, ${posted}, 20000)
    returning id`;
  const [answer] = await tx<{ id: string }[]>`
    insert into public.answers (task_id, provider, engine, model_label, location_code, language_code, device,
                                captured_at, prompt_text, cache_key, run_index, status, markdown, raw_object_key,
                                raw_bytes, cost_micros)
    values (${task!.id}, 'dataforseo', ${engine}, null, 2356, 'en', 'desktop', ${posted},
            'best crm for small business in india', ${cacheKey}, 1, ${status},
            ${status === 'ok' ? 'PipeLoop and Corvana.' : ''},
            ${`raw/dataforseo/${engine}/2031/01/${providerTaskId}.json`}, 100, 2000)
    returning id`;
  const [link] = await tx<{ id: string }[]>`
    insert into public.answer_links (workspace_id, project_id, prompt_version_id, check_id, engine, run_index,
                                     cache_key, task_id, answer_id, answered_at)
    values (${workspaceId}, ${rows.projectId}, ${rows.promptId}, ${check!.id}, ${engine}, 1, ${cacheKey},
            ${task!.id}, ${answer!.id}, ${posted})
    returning id`;
  return { linkId: link!.id, taskId: task!.id, answerId: answer!.id, providerTaskId };
}

/** A domain check as the worker answers one that is live (`SiteCheck` in @cq/onboarding), as far as SQL reads it. */
export async function checkedDomain(
  tx: Tx,
  user: TestUser,
  workspaceId: string,
  domain: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const id = await fillSetup(tx, user, workspaceId, domain);
  const result = {
    kind: 'domain',
    input: domain,
    host: domain,
    finalHost: domain,
    status: 'live',
    verdict: 'ok',
    checkedAt: '2026-12-18T09:00:00.000Z',
    ...extra,
  };
  await tx`update public.setup_requests
           set state = 'done', result = ${tx.json(result)}, started_at = now(),
               finished_at = now()
           where id = ${id}`;
  return id;
}

/**
 * An audit as the worker leaves it (step 10): published with a live link whose token is returned, or
 * still collecting its answers. It gets a hidden project of its own unless one is given. Written with
 * the service connection.
 */
export async function fillAudit(
  tx: Tx,
  workspaceId: string,
  options: {
    readonly createdBy?: string | null;
    readonly domain?: string;
    readonly state?: 'collecting' | 'published';
    readonly projectId?: string;
  } = {},
): Promise<{ auditId: string; projectId: string; token: string }> {
  const { createdBy = null, domain = 'corvana.com', state = 'published' } = options;
  const [project] = options.projectId
    ? [{ id: options.projectId }]
    : await tx<{ id: string }[]>`
        insert into public.projects (workspace_id, brand_name, market, language, status, kind)
        values (${workspaceId}, 'Corvana CRM', 'IN', 'en', 'archived', 'audit') returning id`;
  const [audit] = await tx<{ id: string }[]>`
    insert into public.audits (workspace_id, project_id, created_by, domain, brand_name, category, market, language,
                               question_count, settings_key, state, started_at, submitted_at)
    values (${workspaceId}, ${project.id}, ${createdBy}, ${domain}, 'Corvana CRM', 'CRM software', 'IN', 'en', 20,
            ${sha256Hex(randomUUID())}, 'collecting', now() - interval '8 minutes', now() - interval '7 minutes')
    returning id`;
  const token = randomBytes(32).toString('base64url');
  if (state === 'published')
    await tx`
      update public.audits
      set state = 'published', closed_at = now() - interval '1 minute', published_at = now(),
          report = ${tx.json({ version: 1 })}, branding = ${tx.json({ owner: 'agency', name: 'Northlight Digital' })},
          link_token = ${token}, link_hash = ${sha256Hex(token)}, link_expires_at = now() + interval '90 days',
          answers_requested = 240, answers_returned = 236, cost_micros = 760000
      where id = ${audit!.id}`;
  return { auditId: audit!.id, projectId: project.id, token };
}

export interface SourceRows {
  /** A page that lists PipeLoop and not the client. */
  readonly pageId: string;
  /** A fix of the project's own, with one target question. */
  readonly fixId: string;
}

/**
 * Step 12's rows for one project, as the worker leaves them: the counts of the last 30 days, a cited
 * site and one of its pages that lists a rival, a check of the client's site, and a fix with its target
 * question and the request that wrote its brief.
 */
export async function fillSources(
  tx: Tx,
  workspaceId: string,
  rows: { readonly projectId: string; readonly promptId: string; readonly rivalBrandId: string },
): Promise<SourceRows> {
  await tx`
    insert into public.source_snapshots (project_id, workspace_id, window_from, window_to, answers, previous_answers, basis)
    values (${rows.projectId}, ${workspaceId}, '2026-11-06', '2026-12-06', 12, 0, '{}')`;
  await tx`
    insert into public.cited_sites (project_id, workspace_id, site, kind, class, answers, naming, prompt_ids, engines)
    values (${rows.projectId}, ${workspaceId}, 'bestcrmguide.in', 'website', 'third_party', 9, 0,
            ${tx.array([rows.promptId])}::uuid[], '{chatgpt,gemini}')`;
  const [page] = await tx<{ id: string }[]>`
    insert into public.source_pages (workspace_id, project_id, page_key, url, title, host, site, class, answers, score,
                                     prompt_ids, engines, verdict, decided_by, page_kind, named, snippet, checked_at,
                                     recheck_at, gap_since)
    values (${workspaceId}, ${rows.projectId}, 'https://bestcrmguide.in/top-10', 'https://bestcrmguide.in/top-10',
            'Top 10 CRM tools for Indian SMEs', 'bestcrmguide.in', 'bestcrmguide.in', 'third_party', 9, 17,
            ${tx.array([rows.promptId])}::uuid[], '{chatgpt,gemini}', 'rivals_not_you', 'search', 'page',
            ${tx.json([{ id: rows.rivalBrandId, name: 'PipeLoop' }])}, '#1 PipeLoop: from ₹999 a user', now(),
            now() + interval '30 days', now())
    returning id`;
  await tx`insert into public.site_checks (workspace_id, project_id, pages, findings)
           values (${workspaceId}, ${rows.projectId}, 8, ${tx.json({ version: 1 })})`;
  const [fix] = await tx<{ id: string }[]>`
    insert into public.fixes (workspace_id, project_id, type, title)
    values (${workspaceId}, ${rows.projectId}, 'comparison_page', 'Publish a Corvana vs PipeLoop comparison page')
    returning id`;
  await tx`insert into public.fix_targets (fix_id, prompt_id, project_id, workspace_id)
           values (${fix!.id}, ${rows.promptId}, ${rows.projectId}, ${workspaceId})`;
  await tx`insert into public.source_requests (workspace_id, project_id, kind, fix_id, state, attempts, started_at, finished_at)
           values (${workspaceId}, ${rows.projectId}, 'brief', ${fix!.id}, 'done', 1, now(), now())`;
  return { pageId: page!.id, fixId: fix!.id };
}

export interface ReportRows {
  readonly reportId: string;
  readonly linkId: string;
  /** Opens the report at `/r/<agency>/<token>`. */
  readonly token: string;
}

/**
 * A client report as the worker leaves it once it is made (step 13): held until somebody approves it,
 * with its link. `sendOn` makes it one a schedule asked for; `evidence` are the answers it cites.
 */
export async function fillReport(
  tx: Tx,
  project: { readonly workspaceId: string; readonly projectId: string },
  options: {
    readonly kind?: ReportKind;
    readonly from?: string;
    readonly sendOn?: string;
    readonly evidence?: readonly string[];
  } = {},
): Promise<ReportRows> {
  const { kind = 'monthly', from = '2026-11-01', sendOn = null, evidence = [] } = options;
  const [report] = await tx<{ id: string }[]>`
    insert into public.client_reports (workspace_id, project_id, kind, period_from, period_to, trigger, send_on, hold,
                                       state, made_at, report, branding)
    values (${project.workspaceId}, ${project.projectId}, ${kind}, ${from}, ${periodHolding(kind, from).to},
            ${sendOn ? 'schedule' : 'person'}, ${sendOn}, true, 'held', now(),
            ${tx.json({ version: 1, evidence: [...evidence] })},
            ${tx.json({ owner: 'agency', name: 'Northlight Digital' })})
    returning id`;
  const [link] = await tx<{ id: string; token: string }[]>`
    select l.id, l.token
    from private.add_client_link(${project.workspaceId}, ${project.projectId}, 'report', 'northlight-digital',
                                 ${report!.id}) l`;
  return { reportId: report!.id, linkId: link!.id, token: link!.token };
}

/**
 * Sets aside the reports a database already holds, so that a look at what is due finds a test's own and
 * nothing else; what other suites commit from here on stays out of this transaction's sight. Only rows
 * of reports are touched: two suites that each changed every project would wait for one another.
 */
export async function setReportsAside(tx: Tx): Promise<void> {
  await tx`set transaction isolation level repeatable read`;
  await tx`update public.report_schedules set enabled = false where enabled`;
  await tx`update public.report_recipients set told_at = now() where paused is not null and told_at is null`;
  await tx`
    update public.client_reports set state = 'failed', failure = 'went_wrong', claimed_at = null
    where state = 'preparing'`;
  await tx`update public.client_reports set pdf_state = 'failed', pdf_claimed_at = null where pdf_state = 'pending'`;
  await tx`update public.report_deliveries set state = 'cancelled' where state = 'due'`;
}

/**
 * Step 13's rows for one project, as its members and the worker leave them: a monthly schedule, one
 * recipient, a report that went out to them, and the live view's link.
 */
export async function fillReports(
  tx: Tx,
  user: TestUser,
  project: { readonly workspaceId: string; readonly projectId: string },
): Promise<ReportRows & { readonly recipientId: string; readonly viewId: string }> {
  await asUser(
    tx,
    user,
    (as) =>
      as`select public.set_report_schedule(${project.projectId}, 'monthly', true, 'first_of_month', true)`,
  );
  const [recipient] = await asUser(
    tx,
    user,
    (as) => as<{ id: string }[]>`
      select public.add_report_recipient(${project.projectId}, 'meera@corvana.example', 'Meera Kulkarni',
                                         'Head of marketing', 'Asia/Kolkata') as id`,
  );
  const report = await fillReport(tx, project);
  await asUser(tx, user, (as) => as`select public.approve_report(${report.reportId})`);
  const [view] = await asUser(
    tx,
    user,
    (as) => as<{ id: string }[]>`
      select public.issue_view_link(${project.projectId}, 'northlight-digital') as id`,
  );
  return { ...report, recipientId: recipient!.id, viewId: view!.id };
}

// Alerts (step 14) -----------------------------------------------------------------------------------

export interface FilledAlert {
  readonly rule?: AlertRule;
  readonly key?: string;
  readonly facts?: Readonly<Record<string, unknown>>;
  /** The day of the check a message about it has gone out for; none has unless this is given. */
  readonly told?: string;
  readonly closed?: AlertClosing;
}

/** An alert as the worker leaves one: about a new brand, Ledgerly, unless the test says otherwise. */
export async function fillAlert(
  tx: Tx,
  project: { readonly workspaceId: string; readonly projectId: string | null },
  over: FilledAlert = {},
): Promise<string> {
  const { rule = 'new_rival', told = null, closed = null } = over;
  const facts = tx.json({
    on: '2026-12-02',
    week: '2026-11-30',
    cadence: 'weekly',
    ...(over.facts ?? {
      name: 'Ledgerly',
      answers: 4,
      valid: 120,
      prompts: 3,
      quiet_weeks: 4,
      part_of: null,
      link_id: null,
    }),
  });
  const [alert] = await tx<{ id: string }[]>`
    insert into public.alerts (workspace_id, project_id, rule, key, facts, seen_on, told_on, told_facts, closing,
                               closed_at)
    values (${project.workspaceId}, ${project.projectId}, ${rule}, ${over.key ?? `${rule}:name:ledgerly`}, ${facts},
            '2026-12-02', ${told}, ${told && facts}, ${closed}, ${closed && new Date()})
    returning id`;
  return alert!.id;
}

/** One alert on its way to a member's inbox or to a Slack channel, or one that has arrived. */
export async function fillNotice(
  tx: Tx,
  alertId: string,
  to: { readonly user: TestUser } | { readonly channel: string },
  state: 'due' | 'sent' = 'due',
): Promise<string> {
  const user = 'user' in to ? to.user.id : null;
  const channel = 'channel' in to ? to.channel : null;
  const [notice] = await tx<{ id: string }[]>`
    insert into public.alert_notices (workspace_id, alert_id, told_on, told, channel, user_id, slack_channel_id,
                                      slack_channel_name, due_at, state, sent_at)
    select workspace_id, id, coalesce(told_on, seen_on), 'new', ${user ? 'email' : 'slack'}, ${user}, ${channel},
           ${channel && 'client-corvana'}, now(), ${state}, ${state === 'sent' ? new Date() : null}
    from public.alerts where id = ${alertId}
    returning id`;
  return notice!.id;
}

/** Slack as an Owner connects it: a box that opens nowhere stands for the encrypted token. */
export const connectSlack = (
  as: Tx,
  workspaceId: string,
  team = 'T0NORTHLIGHT',
  box = 'v1.a-box-for-a-token',
) =>
  as<{ before: string | null }[]>`
    select public.save_slack_connection(${workspaceId}, ${team}, 'Northlight', 'U0BOT', ${box}) as before`.then(
    (rows) => rows[0]!.before,
  );

/** Step 14's rows for one project: an alert on its way to its Owner, the check it is from, and Slack. */
export async function fillAlerts(
  tx: Tx,
  owner: TestUser,
  project: { readonly workspaceId: string; readonly projectId: string },
): Promise<{ readonly alertId: string }> {
  const alertId = await fillAlert(tx, project, { key: 'new_rival:name:quillmark' });
  await fillNotice(tx, alertId, { user: owner });
  await tx`
    insert into public.alert_checks (project_id, workspace_id, cadence, checked_on, outcome)
    values (${project.projectId}, ${project.workspaceId}, 'weekly', '2026-11-30', '{}')`;
  await asUser(tx, owner, (as) => connectSlack(as, project.workspaceId));
  return { alertId };
}

// All of it ------------------------------------------------------------------------------------------

/**
 * A workspace with a row in every table that belongs to one, as its people and the workers leave them. A table
 * that a later step adds joins here, and with it the tests of who reads it and of what a deletion leaves.
 */
export async function fillEverything(tx: Tx, owner: TestUser, workspaceId: string) {
  const rows = await fillWorkspace(tx, owner, workspaceId);
  const project = { workspaceId, projectId: rows.projectId };
  const run = await fillPipeline(tx, workspaceId, rows);
  await fillExtraction(tx, workspaceId, rows, run);
  await fillMetrics(tx, workspaceId, rows, run);
  await fillSetup(tx, owner, workspaceId, 'rivalagency.com');
  // A screenshot of its answer (step 09), as the worker leaves one.
  await tx`insert into public.screenshots (workspace_id, project_id, link_id, state, image_key, image_type, image_bytes)
           values (${workspaceId}, ${rows.projectId}, ${run.linkId}, 'done', ${`screenshots/${workspaceId}/b.png`},
                   'image/png', 1)`;
  // An audit and its branding (step 10).
  await fillAudit(tx, workspaceId, { createdBy: owner.id });
  await asUser(
    tx,
    owner,
    (as) =>
      as`insert into public.workspace_branding (workspace_id, display_name) values (${workspaceId}, 'Rival Agency')`,
  );
  // A name it ignores and a rival it added after its first answer, which marks the day (step 11).
  await asUser(
    tx,
    owner,
    (as) => as`insert into public.ignored_names (workspace_id, project_id, name, reason)
               values (${workspaceId}, ${rows.projectId}, 'SaaSReviewHub', 'not_a_brand')`,
  );
  await asUser(tx, owner, (as) => as`select public.add_rival(${rows.projectId}, 'Ledgerly')`);
  // Its cited pages, site check and fix list (step 12).
  const sources = await fillSources(tx, workspaceId, rows);
  // A schedule, a recipient, a report that went out to them and the live view's link (step 13).
  const { reportId, recipientId, viewId } = await fillReports(tx, owner, project);
  // An alert on its way to the Owner, the check it is from, and Slack (step 14).
  const alerts = await fillAlerts(tx, owner, project);
  // It paid for its plan, and its Owner asked for a copy of its data (step 15).
  await fillBilling(tx, workspaceId);
  await asUser(tx, owner, (as) => as`select public.request_data_export(${workspaceId})`);
  return { ...rows, ...run, ...sources, reportId, recipientId, viewId, ...alerts };
}

// Whole checks ---------------------------------------------------------------------------------------

/** One run of a check as a test writes it: the brands its answer names, in order, and what it cites. */
export interface FilledRun {
  readonly engine: Engine;
  readonly run: number;
  readonly names?: readonly (Pick<StoredBrand, 'brand_id' | 'name' | 'role'> &
    Partial<Pick<StoredBrand, 'sentiment' | 'phrases'>>)[];
  readonly cites?: readonly StoredCitation[];
  /** `StoredClaim[]`: what it says against the facts sheet. */
  readonly claims?: readonly unknown[];
  /** The brands it names that nobody tracks. */
  readonly strangers?: readonly string[];
}

/** The runs of a weekly check, 3 on each engine, as `answer` writes them. */
export const everyRun = (
  answer: (engine: Engine, run: number) => Omit<FilledRun, 'engine' | 'run'>,
): FilledRun[] =>
  ENGINES.flatMap((engine) =>
    Array.from({ length: RUNS_PER_CHECK }, (_, index) => ({
      engine,
      run: index + 1,
      ...answer(engine, index + 1),
    })),
  );

/** A cited page as the extraction stores it: a stranger's, unless `over` says whose. */
export function webCitation(url: string, over: Partial<StoredCitation> = {}): StoredCitation {
  const host = new URL(url).hostname;
  return {
    position: 1,
    kind: 'website',
    title: null,
    url,
    source_url: null,
    host,
    site: host.replace(/^www\./, ''),
    class: 'third_party',
    brand_id: null,
    subtype: null,
    by: 'default',
    review_brand_ids: null,
    ...over,
  };
}

/** The Google engines disclose no model (S04-01). */
const MODEL_LABEL: Readonly<Record<Engine, string | null>> = {
  chatgpt: 'gpt-6',
  gemini: 'gemini-3-pro',
  ai_overview: null,
  ai_mode: null,
};

/**
 * A check of one question with every run collected and extracted, closed unless `open`, in a
 * statement per table: for tests that need weeks of answers. Returns the runs' links in their order.
 */
export async function fillCheck(
  tx: Tx,
  project: { readonly workspaceId: string; readonly projectId: string },
  check: {
    readonly promptId: string;
    /** When it was scheduled for, `2026-11-10T06:00:00Z`. */
    readonly at: string;
    readonly runs: readonly FilledRun[];
    readonly open?: boolean;
  },
): Promise<{ readonly checkId: string; readonly linkIds: string[] }> {
  const { workspaceId, projectId } = project;
  const [created] = await tx<{ id: string }[]>`
    insert into public.checks (workspace_id, project_id, prompt_version_id, scheduled_for, runs_expected)
    values (${workspaceId}, ${projectId}, ${check.promptId}, ${check.at}::timestamptz, ${check.runs.length})
    returning id`;
  const checkId = created!.id;
  const cacheKeys = new Map<Engine, string>();
  const runs = check.runs.map(({ engine, run, names = [], cites = [], claims = [], strangers = [] }) => {
    const cacheKey = cacheKeys.get(engine) ?? sha256Hex(randomUUID());
    cacheKeys.set(engine, cacheKey);
    return {
      engine,
      run,
      cache_key: cacheKey,
      model: MODEL_LABEL[engine],
      task_id: randomUUID(),
      answer_id: randomUUID(),
      link_id: randomUUID(),
      brands: [
        ...names,
        ...strangers.map((name) => ({ brand_id: null, name, role: 'unknown' as const })),
      ].map((brand, index) => ({
        position: index + 1,
        first_offset: index * 20,
        mention_count: 1,
        spans: [],
        sentiment: null,
        phrases: [],
        found_by: 'alias',
        ...brand,
      })),
      citations: cites.map((citation, index) => ({ ...citation, position: index + 1 })),
      claims,
      new_brands: strangers.map((name) => ({ name, first_offset: 0, seen_by: ['llm'], counts_for: null })),
    };
  });
  const rows = tx.json(runs as unknown as postgres.JSONValue);
  const shape = tx`x(engine public.engine, run smallint, cache_key text, model text, task_id uuid, answer_id uuid,
                     link_id uuid, brands jsonb, citations jsonb, claims jsonb, new_brands jsonb)`;
  await tx`
    insert into public.tasks (id, unique_key, provider_task_id, engine, queue, run_index, cache_key, prompt_text,
                              location_code, language_code, device, state, posted_at, fetched_at, status_code)
    select x.task_id, x.cache_key || '.r' || x.run || '.a1', gen_random_uuid(), x.engine, 'standard', x.run, x.cache_key,
           'a question', 2356, 'en', 'desktop', 'collected', now(), now(), 20000
    from jsonb_to_recordset(${rows}) as ${shape}`;
  await tx`
    insert into public.answers (id, task_id, provider, engine, model_label, location_code, language_code, device,
                                captured_at, prompt_text, cache_key, run_index, status, markdown, raw_object_key,
                                raw_bytes)
    select x.answer_id, x.task_id, 'dataforseo', x.engine, x.model, 2356, 'en', 'desktop', ${check.at}::timestamptz,
           'a question', x.cache_key, x.run, 'ok', 'An answer.', 'raw/dataforseo/test/' || x.answer_id || '.json', 100
    from jsonb_to_recordset(${rows}) as ${shape}`;
  await tx`
    insert into public.answer_links (id, workspace_id, project_id, prompt_version_id, check_id, engine, run_index,
                                     cache_key, task_id, answer_id, answered_at)
    select x.link_id, ${workspaceId}, ${projectId}, ${check.promptId}, ${checkId}, x.engine, x.run, x.cache_key,
           x.task_id, x.answer_id, ${check.at}::timestamptz
    from jsonb_to_recordset(${rows}) as ${shape}`;
  await tx`
    insert into public.extractions (workspace_id, project_id, answer_id, extractor_version, status, brands, claims,
                                    citations, new_brands, no_sources, cited_not_named, named_not_cited, llm,
                                    facts_hash)
    select ${workspaceId}, ${projectId}, x.answer_id, '05.1', 'complete', x.brands, x.claims, x.citations,
           x.new_brands, x.citations = '[]', false, false, '{}', 'none'
    from jsonb_to_recordset(${rows}) as ${shape}`;
  if (!check.open)
    await tx`update public.checks set status = 'complete', runs_returned = runs_expected, closed_at = now()
             where id = ${checkId}`;
  return { checkId, linkIds: runs.map((run) => run.link_id) };
}

/** Another question of a project; branded, or of another intent, when it says so. */
export async function fillPrompt(
  tx: Tx,
  project: { readonly workspaceId: string; readonly projectId: string },
  text: string,
  {
    branded = false,
    intent = 'discovery',
    schedule = 'weekly',
    since,
  }: {
    readonly branded?: boolean;
    readonly intent?: string;
    readonly schedule?: 'weekly' | 'daily';
    /** When it was added: now unless given. */
    readonly since?: string;
  } = {},
): Promise<string> {
  const [row] = await tx<{ id: string }[]>`
    insert into public.prompts (
      workspace_id, project_id, text, intent, language, country, is_branded, schedule, created_at
    )
    values (
      ${project.workspaceId}, ${project.projectId}, ${text}, ${intent}, 'en', 'IN', ${branded}, ${schedule},
      -- Not now(), which is one moment for a whole transaction: a list keeps the order they came in.
      coalesce(${since ?? null}::timestamptz, clock_timestamp())
    )
    returning id`;
  return row!.id;
}

/** Works out the numbers a project's checks asked for, as the metrics job does. */
export async function workOutNumbers(tx: Tx, projectId: string, now: Date): Promise<void> {
  const open = await tx<{ id: number; week: string }[]>`
    select r.id::int, r.week::text from public.metric_requests r
    where r.project_id = ${projectId} and r.finished_at is null order by r.week`;
  for (const { id, week } of open) {
    await tx`update public.metric_requests set started_at = ${now} where id = ${id}`;
    const { rows } = await computeMetricWeek(tx, projectId, week, now);
    await finishMetricRequest(tx, id, { rows, error: null }, now);
  }
}

/**
 * Sets aside the alerts a database already holds, so that a look at what is on its way finds a test's own
 * and nothing else; what other suites commit from here on stays out of this transaction's sight.
 */
export async function setAlertsAside(tx: Tx): Promise<void> {
  await tx`set transaction isolation level repeatable read`;
  await tx`update public.alert_notices set state = 'cancelled' where state = 'due'`;
  await tx`update public.slack_connections set told_at = now() where lost_at is not null and told_at is null`;
}
