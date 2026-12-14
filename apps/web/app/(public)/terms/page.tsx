import type { Metadata } from 'next';
import { POLICY_PAGES } from '../../../lib/legal';
import { Policy } from '../policy';

export const metadata: Metadata = { title: 'Terms of service' };

export default function TermsPage() {
  return <Policy page={POLICY_PAGES.terms} />;
}
