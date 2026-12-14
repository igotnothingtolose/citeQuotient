import type { Metadata } from 'next';
import { POLICY_PAGES } from '../../../lib/legal';
import { Policy } from '../policy';

export const metadata: Metadata = { title: 'Privacy policy' };

export default function PrivacyPage() {
  return <Policy page={POLICY_PAGES.privacy} />;
}
