import { Logo, PRODUCT } from '@cq/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';
import './auth.css';

/** The prototype's dark side panel. Its numbers are invented, and it says so. */
function AuthSide() {
  return (
    <div className="r">
      <div className="auth-brand">
        <Logo size={30} />
        <b>{PRODUCT.name}</b>
      </div>
      <h2>See exactly where AI recommends your clients, and where it doesn’t.</h2>
      <p>
        Weekly tracking on ChatGPT, Gemini, AI Overviews and AI Mode, with honest ranges on every number, the
        answers behind them, and white-label reports your clients understand.
      </p>
      <div className="auth-sample">
        <div className="head">
          <span>Corvana CRM · share of voice</span>
          <span>Week of 30 Nov</span>
        </div>
        <div className="value">14.2%</div>
        <div className="change">Citation rate 25.6% · a real change</div>
        <svg viewBox="0 0 300 70" aria-hidden="true">
          <polyline
            points="0,58 27,55 54,50 81,47 108,45 135,41 162,36 189,25 216,15 243,8 270,20 297,13"
            fill="none"
            stroke="#00a862"
            strokeWidth="2.5"
          />
        </svg>
      </div>
      <p className="auth-note">Sample data. Every brand and number here is invented.</p>
    </div>
  );
}

/** Sign-in, sign-up, email links, password reset and consent (step 03 sections 4.1 and 4.6). */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="auth">
      <main className="l">
        <div className="auth-brand">
          <Logo size={26} />
          <b>{PRODUCT.name}</b>
        </div>
        {children}
        <p className="fine">
          <Link href="/terms">Terms</Link> · <Link href="/privacy">Privacy</Link> ·{' '}
          <Link href="/contact">Contact</Link>
        </p>
      </main>
      <AuthSide />
    </div>
  );
}
