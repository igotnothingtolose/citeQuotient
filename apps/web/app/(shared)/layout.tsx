import '@cq/evidence/evidence.css';
import type { ReactNode } from 'react';
import './shared.css';

/**
 * Pages a client opens without an account (step 09 section 4.4): no sign-in, no app around them,
 * and only the agency's name, never ours (F6-15).
 */
export default function SharedLayout({ children }: { children: ReactNode }) {
  return <div className="shared">{children}</div>;
}
