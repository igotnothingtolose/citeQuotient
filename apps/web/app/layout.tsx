import { PRODUCT } from '@cq/ui';
import '@cq/ui/tokens.css';
import '@cq/ui/base.css';
import '@cq/ui/controls.css';
import type { Metadata, Viewport } from 'next';
import { Inter, Noto_Sans_Devanagari, Space_Grotesk } from 'next/font/google';
import type { ReactNode } from 'react';
import './globals.css';

// The prototype's three typefaces, self-hosted by next/font. tokens.css reads these variables.
const inter = Inter({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-inter',
  display: 'swap',
});
const spaceGrotesk = Space_Grotesk({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  variable: '--font-space-grotesk',
  display: 'swap',
});
const notoSansDevanagari = Noto_Sans_Devanagari({
  subsets: ['devanagari'],
  weight: ['400', '600'],
  variable: '--font-noto-sans-devanagari',
  display: 'swap',
});

export const metadata: Metadata = {
  title: { default: PRODUCT.name, template: `%s · ${PRODUCT.name}` },
  // Nothing in the app is for search engines; shared reports must never be indexed (F1-13).
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  colorScheme: 'light dark',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  const fonts = [inter.variable, spaceGrotesk.variable, notoSansDevanagari.variable].join(' ');
  return (
    <html lang="en" className={fonts}>
      <body>{children}</body>
    </html>
  );
}
