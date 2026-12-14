import type { Metadata } from 'next';
import { POLICY_PAGES } from '../../../lib/legal';
import { Policy } from '../policy';

export const metadata: Metadata = { title: 'Contact us' };

export default function ContactPage() {
  return <Policy page={POLICY_PAGES.contact} />;
}
