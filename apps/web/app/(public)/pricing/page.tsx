import type { Metadata } from 'next';
import { POLICY_PAGES } from '../../../lib/legal';
import { Policy } from '../policy';

export const metadata: Metadata = { title: 'Pricing' };

export default function PricingPage() {
  return <Policy page={POLICY_PAGES.pricing} />;
}
