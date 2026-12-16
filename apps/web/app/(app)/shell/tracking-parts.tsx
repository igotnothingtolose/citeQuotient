import type { VerdictPill } from '@cq/core';
import { Icon } from './icons';

/** A change's verdict as the prototype's pill (F2-11): its tone says which way a real change went. */
export function Pill({ pill, text }: { pill: VerdictPill | null; text?: string }) {
  if (!pill) return null;
  const tone = { better: 'p-up', worse: 'p-down', swing: 'p-flat', none: 'p-dash' }[pill.tone];
  return (
    <span className={`pill ${tone}`}>
      {pill.tone === 'better' ? <Icon name="trendup" size={13} /> : null}
      {pill.tone === 'worse' ? <Icon name="trenddown" size={13} /> : null}
      {text ?? pill.text}
    </span>
  );
}

/** "k of n" runs as dots, then in words: how many runs named the client. */
export function RunDots({ named, of }: { named: number; of: number }) {
  return (
    <span className="runs" aria-hidden="true">
      {Array.from({ length: Math.min(of, 3) }, (_, index) => (
        <i key={index} className={index < named ? 'on' : undefined} />
      ))}
    </span>
  );
}
