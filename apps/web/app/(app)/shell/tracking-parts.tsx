import type { VerdictPill } from '@cq/core';
import Link from 'next/link';
import type { MatrixCell } from '../../../lib/tracking/competitors';
import type { BrandLine } from '../../../lib/tracking/overview';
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

const SENTIMENT_COLOURS = { positive: 'var(--acc)', neutral: 'var(--r3)', negative: 'var(--warn)' } as const;

/** A brand's positive, neutral and negative mentions as one bar, or why they have no shares (F2-13). */
export function SentimentBar({ line }: { line: BrandLine }) {
  if (!line.sentimentValues) return <span className="small muted">{line.sentimentNote}</span>;
  const values = line.sentimentValues;
  return (
    <div
      className="stackbar"
      style={{ minWidth: 120 }}
      role="img"
      aria-label={`Positive ${line.sentiment?.positive}, neutral ${line.sentiment?.neutral}, negative ${line.sentiment?.negative}`}
    >
      {(['positive', 'neutral', 'negative'] as const).map((kind) =>
        values[kind] > 0 ? (
          <i key={kind} style={{ width: `${values[kind] * 100}%`, background: SENTIMENT_COLOURS[kind] }} />
        ) : null,
      )}
    </div>
  );
}

/** Who wins a question on one engine (F4-06), coloured by the client's label and said in words. */
export function WinnerCell({
  cell,
  branded = false,
  href = null,
}: {
  cell: MatrixCell;
  /** Counted nowhere, so its label is not read out. */
  branded?: boolean;
  /** Its three answers, where there is a page to open them on. */
  href?: string | null;
}) {
  const className = [
    'mxc',
    cell.state ? 'state' : cell.label,
    branded ? 'uncounted' : null,
    cell.dim ? 'dim' : null,
  ]
    .filter(Boolean)
    .join(' ');
  const inner = (
    <>
      {cell.label && !branded ? <span className="sr">{cell.label}: </span> : null}
      {cell.text}
      {cell.detail ? <small>{cell.detail}</small> : null}
    </>
  );
  return href ? (
    <Link href={href} className={className} title={cell.title}>
      {inner}
    </Link>
  ) : (
    <span className={className} title={cell.title}>
      {inner}
    </span>
  );
}
