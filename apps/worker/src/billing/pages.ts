import {
  chargeWords,
  overdueDays,
  priceName,
  quoteCheckout,
  startOfDay,
  type CheckoutProblem,
  type CheckoutQuote,
} from '@cq/billing';
import {
  applyPage,
  applyWithoutPage,
  CHECKOUT_MAX_ATTEMPTS,
  claimCheckouts,
  claimPages,
  closeCheckout,
  failCheckout,
  forgetRecurringPrice,
  keepRecurringPrice,
  openCheckout,
  openPageOf,
  readCheckout,
  recurringPriceId,
  releaseCheckout,
  type CheckoutAsked,
  type ClaimedCheckout,
  type OpenPage,
} from '@cq/db/pipeline';
import type {
  Answer,
  Charge,
  Mandate,
  PaymentFailure,
  PaymentLink,
  PaymentPage,
  PaymentProvider,
} from '@cq/payments';
import { takenPayment, tellFounders, tellOfFailure, tellOfPayment, type BillingDeps } from './deps';
import { TOKEN_MINOR } from './mandates';

/*
 * Payment pages (step 15 sections 4.2, 4.6 and 4.7; F8-09, F8-10): opens the provider's page for what an
 * Owner wants to pay for, and finds out what became of it. A page is looked at every few seconds while
 * somebody is probably on it, so a payment is noticed even if the provider's message about it never comes.
 */

const REQUESTS_PER_LOOK = 10;
const PAGES_PER_LOOK = 50;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** How long somebody has to pay on the page they asked for. */
const PAGE_LASTS_MS = 2 * HOUR_MS;
/** A mandate with a first payment is approved a moment before the provider lists that payment. */
const LISTED_WITHIN_MS = HOUR_MS;

/** Opens the pages that were asked for, oldest first; how many. */
export async function openPages(deps: BillingDeps, errors: unknown[]): Promise<number> {
  const { db, now, log } = deps;
  let opened = 0;
  for (const claimed of await claimCheckouts(db, now(), REQUESTS_PER_LOOK))
    try {
      if (await openPageFor(deps, claimed)) opened += 1;
    } catch (error) {
      log.warn(`billing: the payment page ${claimed.id} could not be opened`);
      errors.push(error);
    }
  return opened;
}

async function openPageFor(deps: BillingDeps, claimed: ClaimedCheckout): Promise<boolean> {
  const { db, provider, now } = deps;
  const { id, workspaceId, attempts } = claimed;
  const refuse = async (problem: CheckoutProblem, error: string | null = null): Promise<false> => {
    await failCheckout(db, id, problem, error, now());
    return false;
  };
  if (!provider) return refuse('provider', 'the worker has no keys for Razorpay');
  if (attempts > CHECKOUT_MAX_ATTEMPTS) return refuse('provider', 'given up after several attempts');
  /** Again at the next look when that may help; else whoever waits is told, and so are we. */
  const failed = async (failure: PaymentFailure): Promise<false> => {
    if (failure.kind === 'later' && attempts < CHECKOUT_MAX_ATTEMPTS) {
      await releaseCheckout(db, id, failure.error);
      return false;
    }
    await tellOfFailure(deps, 'open a payment page', failure);
    return refuse('provider', failure.error);
  };

  // A workspace has one page at a time. When the last one was paid after all, the plan is not what it was.
  const before = await openPageOf(db, workspaceId);
  if (before) {
    const closed = await closePage(deps, provider, before);
    if (!closed.ok) return failed(closed);
    if (closed.value === 'used') return refuse('changed');
  }

  const asked = await readCheckout(db, id);
  if (!asked) return false;
  const { kind, buys, current, currency, planName, place } = asked;
  if (!buys) return refuse('changed');
  if (!place) return refuse('provider', 'our own details or the customer’s are missing');
  const at = now();
  const quote = quoteCheckout({ kind, buys, current, currency, place, now: at });
  if (!quote.ok) return refuse(quote.problem);
  const { charge, renewsMinor } = quote;
  const description = chargeWords({
    ...quote,
    kind,
    planName,
    fromName: current?.planName ?? null,
    currency,
  });
  const quoted = { quote, priceMinor: buys.priceMinor, currency, description };

  if (renewsMinor === null && !charge) {
    // Nothing to pay and nothing to approve: there is no page to send anybody to.
    await applyWithoutPage(db, id, quoted, at);
    return false;
  }
  const expiresAt = lastsUntil(asked, quote, at);
  const page =
    renewsMinor === null && charge
      ? await provider.openLink({
          reference: id,
          description,
          currency,
          amountMinor: charge.total,
          expiresAt,
          returnUrl: `${deps.appUrl}/w/${workspaceId}/billing`,
        })
      : await openMandate(deps, provider, asked, quote, { description, expiresAt });
  if (!page.ok) return failed(page);
  const isLink = renewsMinor === null;
  const { id: pageId, url } = page.value;
  const stored = await openCheckout(
    db,
    id,
    quoted,
    { mandateId: isLink ? null : pageId, linkId: isLink ? pageId : null, url, expiresAt },
    now(),
  );
  // It was taken back while the provider made the page. Nobody has seen its address.
  if (!stored) await (isLink ? provider.closeLink(pageId) : provider.endMandate(pageId));
  return stored;
}

/** A mandate for the renewals, with the payment that is due now as its first. */
async function openMandate(
  { db }: BillingDeps,
  provider: PaymentProvider,
  { id, planName, currency, buys }: CheckoutAsked,
  { charge, renewsMinor, renewsFrom }: CheckoutQuote,
  page: { readonly description: string; readonly expiresAt: Date },
): Promise<Answer<PaymentPage>> {
  if (!buys || renewsMinor === null) throw new Error('a mandate is for renewals that are charged by itself');
  const { planId, interval } = buys;
  const terms = { planId, currency, interval, amountMinor: renewsMinor };
  let priceId = await recurringPriceId(db, terms);
  if (priceId === null) {
    const made = await provider.createPrice({
      currency,
      amountMinor: renewsMinor,
      interval,
      name: priceName(planName, interval),
    });
    if (!made.ok) return made;
    priceId = await keepRecurringPrice(db, terms, made.value.id);
  }
  const opened = await provider.openMandate({
    reference: id,
    priceId,
    interval,
    from: renewsFrom,
    upfront: renewsFrom && charge ? { name: page.description, currency, amountMinor: charge.total } : null,
    expiresAt: page.expiresAt,
  });
  if (opened.ok || opened.kind !== 'gone') return opened;
  // The price is not one of this account's, as after a change of account: it is made again next time.
  await forgetRecurringPrice(db, priceId);
  return { ...opened, kind: 'later' };
}

/**
 * Until when a page can be used. Somebody who asked for one has two hours; a renewal's link that we send
 * out can be paid until tracking would pause. No page outlives what it was worked out on: an upgrade its
 * period, a mandate the day of its first charge.
 */
function lastsUntil(
  { byPerson, kind, current }: CheckoutAsked,
  { renewsFrom }: CheckoutQuote,
  at: Date,
): Date {
  const twoHours = at.getTime() + PAGE_LASTS_MS;
  const ends = [twoHours];
  if (!byPerson && current) {
    const { pause } = overdueDays(current.overdueSince ?? current.paidUntil);
    ends[0] = Math.max(twoHours, startOfDay(pause).getTime());
  }
  if (renewsFrom) ends.push(renewsFrom.getTime() - MINUTE_MS);
  if (kind === 'upgrade' && current) ends.push(current.period.end.getTime() - MINUTE_MS);
  return new Date(Math.min(...ends));
}

/** Looks at the open pages that are due; how many were used. */
export async function lookAtPages(deps: BillingDeps, errors: unknown[]): Promise<number> {
  const { db, provider, now, log } = deps;
  if (!provider) return 0;
  let used = 0;
  for (const page of await claimPages(db, now(), PAGES_PER_LOOK))
    try {
      if ((await lookAtPage(deps, provider, page)) === 'used') used += 1;
    } catch (error) {
      log.warn(`billing: the payment page ${page.id} could not be looked at`);
      errors.push(error);
    }
  return used;
}

/**
 * What became of a page:
 * - `waiting`: nobody has used it yet;
 * - `settling`: it was approved, and its first payment is still on the way;
 * - `used`: the workspace has what it was for, or the founders know why not;
 * - `over`: it was not used and cannot be any more.
 */
export type Became = 'waiting' | 'settling' | 'used' | 'over';

/** Looks at one page. Null when the provider could not say; then it is looked at again. */
export async function lookAtPage(
  deps: BillingDeps,
  provider: PaymentProvider,
  page: OpenPage,
): Promise<Became | null> {
  const { now } = deps;
  if (page.unwanted || page.expiresAt <= now()) {
    const closed = await closePage(deps, provider, page);
    return closed.ok ? closed.value : unheard(deps, closed);
  }
  const became = await readPage(deps, provider, page);
  if (!became.ok) return unheard(deps, became);
  if (became.value === 'over') await closeCheckout(deps.db, page.id, 'cancelled', now());
  return became.value;
}

async function unheard(deps: BillingDeps, failure: PaymentFailure): Promise<null> {
  if (failure.kind !== 'later') await tellOfFailure(deps, 'show a payment page', failure);
  return null;
}

/**
 * Closes a page that nobody should use any more. One that was used meanwhile gives the workspace what it
 * was for instead.
 */
async function closePage(
  deps: BillingDeps,
  provider: PaymentProvider,
  page: OpenPage,
): Promise<Answer<'used' | 'over'>> {
  let became = await readPage(deps, provider, page);
  if (became.ok && became.value === 'waiting') {
    const { kind, id } = page.at;
    if (kind === 'link') {
      const closed = await provider.closeLink(id);
      became = closed.ok ? { ok: true, value: await settleLink(deps, provider, page, closed.value) } : closed;
    } else {
      const ended = await provider.endMandate(id);
      became = ended.ok ? { ok: true, value: await settleMandate(deps, provider, page, ended.value) } : ended;
    }
  }
  // A page the provider does not know can be paid by nobody.
  if (!became.ok && became.kind !== 'gone') return became;
  if (became.ok && became.value === 'used') return { ok: true, value: 'used' };
  if (became.ok && became.value !== 'over')
    return { ok: false, kind: 'later', error: 'the last page is just being paid' };
  await closeCheckout(deps.db, page.id, page.expiresAt <= deps.now() ? 'expired' : 'cancelled', deps.now());
  return { ok: true, value: 'over' };
}

async function readPage(
  deps: BillingDeps,
  provider: PaymentProvider,
  page: OpenPage,
): Promise<Answer<Became>> {
  const { kind, id } = page.at;
  if (kind === 'link') {
    const link = await provider.readLink(id);
    return link.ok ? { ok: true, value: await settleLink(deps, provider, page, link.value) } : link;
  }
  const mandate = await provider.readMandate(id);
  return mandate.ok ? { ok: true, value: await settleMandate(deps, provider, page, mandate.value) } : mandate;
}

async function settleLink(
  deps: BillingDeps,
  provider: PaymentProvider,
  page: OpenPage,
  { state, charges: [charge] }: PaymentLink,
): Promise<Became> {
  if (charge) return use(deps, provider, page, { charge, method: null, mandateLives: false });
  if (state === 'paid') return settling(deps, page);
  return state === 'open' ? 'waiting' : 'over';
}

async function settleMandate(
  deps: BillingDeps,
  provider: PaymentProvider,
  page: OpenPage,
  { state, charges, method }: Mandate,
): Promise<Became> {
  if (state === 'open') return 'waiting';
  const mandateLives = state !== 'ended' && state !== 'expired';
  const { totalMinor } = page;
  if (totalMinor === null)
    return mandateLives ? use(deps, provider, page, { charge: null, method, mandateLives }) : 'over';
  const charge =
    charges.find(({ amountMinor }) => amountMinor === totalMinor) ??
    charges.find(({ amountMinor }) => amountMinor > TOKEN_MINOR);
  if (charge) return use(deps, provider, page, { charge, method, mandateLives });
  return mandateLives ? settling(deps, page) : 'over';
}

/** Approved or paid, though the payment is not listed yet. Normal for a moment; after that we look into it. */
async function settling(deps: BillingDeps, { id, openedAt }: OpenPage): Promise<Became> {
  if (deps.now().getTime() - openedAt.getTime() > LISTED_WITHIN_MS)
    await tellFounders(
      deps,
      `page ${id}`,
      `The payment page ${id} was approved, but Razorpay lists no payment for it: look it up there by its note`,
    );
  return 'settling';
}

/** Gives the workspace what the page was for. */
async function use(
  deps: BillingDeps,
  provider: PaymentProvider,
  page: OpenPage,
  used: { readonly charge: Charge | null; readonly method: string | null; readonly mandateLives: boolean },
): Promise<Became> {
  const { charge, method, mandateLives } = used;
  const payment = charge && (await takenPayment(provider, charge));
  const applied = await applyPage(deps.db, page.id, { payment, method, mandateLives }, deps.now());
  await tellOfPayment(deps, applied, payment);
  return 'used';
}
