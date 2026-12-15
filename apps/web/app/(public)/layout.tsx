import { Logo, PRODUCT } from '@cq/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';
import './public.css';

/**
 * The public pages (step 03 section 4.7): terms, privacy, refunds, contact and pricing, which
 * Google's OAuth consent screen and Razorpay's live-mode activation both look for, and the page
 * fetcher's /bot page (step 04).
 */
export default function PublicLayout({ children }: { children: ReactNode }) {
  return (
    <div className="public">
      <header className="pubbar">
        <Link href="/" className="home">
          <Logo size={24} />
          <span>{PRODUCT.name}</span>
        </Link>
        <span className="grow" />
        <Link href="/pricing" className="btn ghost sm">
          Pricing
        </Link>
        <Link href="/sign-in" className="btn sm">
          Sign in
        </Link>
      </header>
      <main className="wrap">
        {children}
        <footer className="fine">
          <Link href="/terms">Terms</Link> · <Link href="/privacy">Privacy</Link> ·{' '}
          <Link href="/refunds">Refunds</Link> · <Link href="/contact">Contact</Link> ·{' '}
          <Link href="/pricing">Pricing</Link>
        </footer>
      </main>
    </div>
  );
}
