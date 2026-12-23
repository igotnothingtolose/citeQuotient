'use client';

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

/*
 * The overview's weekly trend (step 08 section 4.4), drawn as the prototype draws it: one line (the
 * week's value), a shaded band (the lowest to highest run, or the bootstrap interval over 20 or more
 * prompts), and lettered markers for model label changes and re-marked prompts. One series, so no
 * legend: the card's title names it. A crosshair snaps to the nearest week on hover and with the
 * arrow keys, and the same numbers are in the table under the chart.
 */

export interface ChartPoint {
  readonly week: string;
  readonly value: number | null;
  readonly low: number | null;
  readonly high: number | null;
  /** The value in words ("38.1%"), or why there is none. */
  readonly text: string;
  /** "35.7% to 39.8%", or what the value rests on where it has no range: "23 of 100 cells". */
  readonly range: string | null;
}

export interface ChartMarker {
  readonly letter: string;
  readonly week: string;
}

const HEIGHT = 250;
const PAD = { left: 48, right: 20, top: 34, bottom: 30 };
const SHORT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const LONG = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
const day = (week: string) => new Date(`${week}T00:00:00Z`);

function niceTicks(low: number, high: number, count = 4): number[] {
  const span = high - low || 1;
  const rough = span / count;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => s >= rough) ?? rough;
  const ticks: number[] = [];
  for (let tick = Math.floor(low / step) * step; tick <= Math.ceil(high / step) * step + 1e-9; tick += step)
    ticks.push(Number(tick.toFixed(6)));
  return ticks;
}

export function TrendChart({
  points,
  unit,
  name,
  label,
  markers,
  rangeName,
}: {
  points: readonly ChartPoint[];
  unit: 'percent' | 'position';
  name: string;
  label: string;
  markers: readonly ChartMarker[];
  /** What the points' `range` is, when it is not the lowest to highest run. */
  rangeName?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [active, setActive] = useState<number | null>(null);
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.max(280, Math.round(entry.contentRect.width)));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const scale = (value: number) => (unit === 'percent' ? value * 100 : value);
  const values = points
    .flatMap((p) => [p.value, p.low, p.high])
    .filter((v): v is number => v !== null)
    .map(scale);
  if (values.length === 0) return <p className="small muted">No week in this range has a number yet.</p>;

  let low = Math.min(...values);
  let high = Math.max(...values);
  const margin = (high - low) * 0.15 || 1;
  low = unit === 'percent' ? Math.max(0, low - margin) : Math.max(1, low - margin);
  high += margin;
  const ticks = niceTicks(low, high);
  const yMin = ticks[0] ?? low;
  const yMax = ticks.at(-1) ?? high;
  const innerWidth = width - PAD.left - PAD.right;
  const innerHeight = HEIGHT - PAD.top - PAD.bottom;
  const n = points.length;
  const x = (index: number) =>
    n === 1 ? PAD.left + innerWidth / 2 : PAD.left + (index / (n - 1)) * innerWidth;
  // A smaller average position is a higher place, so positions run from the top down.
  const y = (value: number) =>
    unit === 'position'
      ? PAD.top + ((value - yMin) / (yMax - yMin || 1)) * innerHeight
      : PAD.top + ((yMax - value) / (yMax - yMin || 1)) * innerHeight;
  const tickText = (tick: number) => (unit === 'percent' ? `${tick}%` : tick.toFixed(1));

  // The line breaks at a week without a number; the band covers the weeks that have one.
  const segments: { x: number; y: number }[][] = [];
  let current: { x: number; y: number }[] = [];
  points.forEach((point, index) => {
    if (point.value === null) {
      if (current.length > 0) segments.push(current);
      current = [];
      return;
    }
    current.push({ x: x(index), y: y(scale(point.value)) });
  });
  if (current.length > 0) segments.push(current);
  const banded = points
    .map((point, index) => ({ point, index }))
    .filter(({ point }) => point.low !== null && point.high !== null);
  const band =
    banded.length > 1
      ? [
          ...banded.map(({ point, index }) => `${x(index)},${y(scale(point.high ?? 0))}`),
          ...banded
            .slice()
            .reverse()
            .map(({ point, index }) => `${x(index)},${y(scale(point.low ?? 0))}`),
        ].join(' ')
      : null;
  const lastIndex = points.findLastIndex((point) => point.value !== null);
  const last = lastIndex >= 0 ? points[lastIndex] : undefined;
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(innerWidth / 64))));
  const shown = active === null ? undefined : points[active];

  const nearest = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const at = ((event.clientX - rect.left) / rect.width) * width;
    let best = 0;
    for (let index = 1; index < n; index++)
      if (Math.abs(x(index) - at) < Math.abs(x(best) - at)) best = index;
    setActive(best);
  };
  const keys = (event: KeyboardEvent<SVGSVGElement>) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const from = active ?? (event.key === 'ArrowRight' ? -1 : n);
      setActive(Math.min(n - 1, Math.max(0, from + (event.key === 'ArrowRight' ? 1 : -1))));
    }
    if (event.key === 'Escape') setActive(null);
  };

  return (
    <div className="chart" ref={box}>
      <svg
        width={width}
        height={HEIGHT}
        viewBox={`0 0 ${width} ${HEIGHT}`}
        role="img"
        aria-label={label}
        tabIndex={0}
        onPointerMove={nearest}
        onPointerLeave={() => setActive(null)}
        onFocus={() => setActive(lastIndex >= 0 ? lastIndex : 0)}
        onBlur={() => setActive(null)}
        onKeyDown={keys}
      >
        {ticks.map((tick) => (
          <g key={tick}>
            <line x1={PAD.left} x2={width - PAD.right} y1={y(tick)} y2={y(tick)} stroke="var(--line)" />
            <text x={PAD.left - 8} y={y(tick) + 4} textAnchor="end">
              {tickText(tick)}
            </text>
          </g>
        ))}
        {band ? <polygon points={band} fill="var(--acc)" fillOpacity={0.12} /> : null}
        {markers.map((marker) => {
          const index = points.findIndex((point) => point.week === marker.week);
          if (index < 0) return null;
          return (
            <g key={`${marker.letter}${marker.week}`}>
              <line
                x1={x(index)}
                x2={x(index)}
                y1={21}
                y2={PAD.top + innerHeight}
                stroke="var(--mute)"
                strokeWidth={1.5}
                strokeDasharray="6 4"
              />
              <circle cx={x(index)} cy={12} r={9} fill="var(--panel)" stroke="var(--mute)" />
              <text x={x(index)} y={16} textAnchor="middle" className="marker-letter">
                {marker.letter}
              </text>
            </g>
          );
        })}
        {segments.map((segment, index) => (
          <polyline
            key={index}
            points={segment.map((p) => `${p.x},${p.y}`).join(' ')}
            fill="none"
            stroke="var(--acc)"
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ))}
        {points.map((point, index) =>
          point.value === null ? null : (
            <circle
              key={point.week}
              cx={x(index)}
              cy={y(scale(point.value))}
              r={index === lastIndex ? 5 : 4}
              fill="var(--acc)"
              stroke="var(--panel)"
              strokeWidth={2}
            />
          ),
        )}
        {points.map((point, index) =>
          index % every === 0 || index === n - 1 ? (
            <text key={`d${point.week}`} x={x(index)} y={HEIGHT - 8} textAnchor="middle">
              {SHORT.format(day(point.week))}
            </text>
          ) : null,
        )}
        {last && last.value !== null ? (
          <text x={x(lastIndex)} y={y(scale(last.value)) - 12} textAnchor="end" className="end-label">
            {last.text}
          </text>
        ) : null}
        {shown && active !== null ? (
          <line className="crosshair" x1={x(active)} x2={x(active)} y1={PAD.top} y2={PAD.top + innerHeight} />
        ) : null}
      </svg>
      {shown && active !== null ? (
        <div
          className="tip"
          role="status"
          style={{
            left: `${(x(active) / width) * 100}%`,
            top: shown.value === null ? PAD.top : y(scale(shown.value)),
          }}
        >
          <b>{shown.text}</b>
          {shown.range ? ` · ${rangeName ? '' : 'runs '}${shown.range}` : ''}
          <br />
          {name} · week of {LONG.format(day(shown.week))}
        </div>
      ) : null}
      <details className="mt8 small">
        <summary>Show as a table</summary>
        <div className="scroll">
          <table className="tbl mt8">
            <thead>
              <tr>
                <th>Week of</th>
                <th className="r">{name}</th>
                <th>{rangeName ?? 'Lowest to highest run'}</th>
              </tr>
            </thead>
            <tbody>
              {points.map((point) => (
                <tr key={point.week}>
                  <td>{LONG.format(day(point.week))}</td>
                  <td className="r num">{point.text}</td>
                  <td>{point.range ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
