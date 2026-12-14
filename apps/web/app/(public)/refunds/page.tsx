import type { Metadata } from 'next';
import { POLICY_PAGES } from '../../../lib/legal';
import { Policy } from '../policy';

export const metadata: Metadata = { title: 'Refunds and cancellation' };

export default function RefundsPage() {
  return <Policy page={POLICY_PAGES.refunds} />;
}
