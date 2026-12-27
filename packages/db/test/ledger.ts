import { randomUUID } from 'node:crypto';
import { periodFrom, periodWords, startOfDay, taxOn, type Currency, type Day, type Taxed } from '@cq/billing';
import { createUser, createWorkspace, openPayments, type Tx } from './support';

export const inMaharashtra = { sellerState: '09', country: 'IN', state: '27' };

export interface Paid {
  readonly charge?: Taxed;
  readonly currency?: Currency;
  readonly applied?: boolean;
  /** When, from an hour before noon. */
  readonly minutes?: number;
}

/**
 * Customers and what they paid on a day of a test file's own. In a financial year far ahead, where no other
 * test counts its documents.
 */
export function ledgerOn(day: Day) {
  const noon = new Date(startOfDay(day).getTime() + 12 * 3_600_000);
  const later = (minutes: number) => new Date(noon.getTime() + minutes * 60_000);
  return {
    noon,
    later,

    /** A workspace that has given its billing details: in Pune, or abroad. */
    customer: async (tx: Tx, country = 'IN', name = 'Northlight Digital') => {
      const owner = await createUser(tx, 'owner');
      const { id } = await createWorkspace(tx, owner, 'agency', name, 'trial');
      await tx`update public.workspaces set billing_country = ${country} where id = ${id}`;
      await openPayments(tx, id, noon);
      return { owner, id };
    },

    /** A payment as the worker writes it into the ledger: Agency Starter, for a month from that day. */
    paid: async (tx: Tx, workspaceId: string, over: Paid = {}): Promise<string> => {
      const { charge = taxOn(999_900, inMaharashtra), currency = 'INR', applied = true, minutes = 0 } = over;
      const period = periodFrom(day, 'month');
      const [row] = await tx<{ id: string }[]>`
        insert into public.payments (workspace_id, applied, kind, plan_id, interval, founding, description,
                                     period_start, period_end, currency, tax_treatment, net_minor, cgst_minor,
                                     sgst_minor, igst_minor, total_minor, provider, provider_payment_id,
                                     method_label, paid_at)
        values (${workspaceId}, ${applied}, 'subscribe', 'starter', 'month', false,
                ${`Agency Starter, ${periodWords(period)}`}, ${period.start}, ${period.end}, ${currency},
                ${charge.treatment}, ${charge.net}, ${charge.cgst}, ${charge.sgst}, ${charge.igst},
                ${charge.total}, 'razorpay', ${`pay_${randomUUID()}`}, 'Visa card ending 4366',
                ${later(minutes - 60)})
        returning id`;
      return row!.id;
    },
  };
}
