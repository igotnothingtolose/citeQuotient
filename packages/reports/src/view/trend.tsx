import { shortDay } from '../words';
import type { ReportEvent, ReportTrend } from '../report';
import { CHART, trendChart, type ChartPoint } from './chart';

const at = (value: number): string => value.toFixed(1);
const path = (points: readonly (readonly [number, number])[]): string =>
  points.map(([x, y]) => `${at(x)},${at(y)}`).join(' ');

/** The weekly share of voice, drawn without a script, so that a mail reader's preview and the PDF have it too. */
export function TrendView({ trend, events }: { trend: ReportTrend; events: readonly ReportEvent[] }) {
  const chart = trendChart(trend, events);
  if (!chart) return <p className="psoft">No week has a share of voice yet.</p>;
  const { width, left, right } = CHART;
  const { top, bottom, shade, latest } = chart;
  const narrow = shade.width < 90;
  return (
    <>
      <div className="pscroll" role="region" aria-label="Weekly share of voice" tabIndex={0}>
        <svg
          className="ptrend"
          viewBox={`0 0 ${width} ${at(chart.height)}`}
          role="img"
          aria-label={trend.label}
        >
          <rect className="shade" x={at(shade.x)} y={top} width={at(shade.width)} height={bottom - top} />
          {chart.grid.map((line) => (
            <g key={line.label}>
              <line className="grid" x1={left} x2={right} y1={at(line.y)} y2={at(line.y)} />
              <text x={left - 8} y={at(line.y + 4)} textAnchor="end">
                {line.label}
              </text>
            </g>
          ))}
          {chart.letters.map(({ event, x, y }) => (
            <line key={event.letter} className="event" x1={at(x)} x2={at(x)} y1={at(y + 9)} y2={bottom} />
          ))}
          <text
            className="period"
            x={at(narrow ? right - 4 : shade.x + 8)}
            y={top + 14}
            textAnchor={narrow ? 'end' : 'start'}
          >
            {trend.period}
          </text>
          {chart.stretches.map((points) => (
            <Stretch key={points[0]?.week.on} points={points} />
          ))}
          {chart.days.map((day) => (
            <text key={day.on} x={at(day.x)} y={bottom + 20} textAnchor="middle">
              {shortDay(day.on)}
            </text>
          ))}
          {latest ? (
            <text className="latest" x={at(latest.x)} y={at(latest.y)} textAnchor="middle">
              {latest.text}
            </text>
          ) : null}
          {chart.letters.map(({ event, x, y }) => (
            <g key={event.letter}>
              <circle className="letter" cx={at(x)} cy={at(y)} r="9" />
              <text className="lettered" x={at(x)} y={at(y + 4)} textAnchor="middle">
                {event.letter}
              </text>
            </g>
          ))}
        </svg>
      </div>
      <details className="pweb pnumbers">
        <summary>The numbers behind the chart</summary>
        <table className="ptbl">
          <thead>
            <tr>
              <th scope="col">Checked on</th>
              <th scope="col" className="r">
                Share of voice
              </th>
              <th scope="col" className="r">
                Range
              </th>
            </tr>
          </thead>
          <tbody>
            {trend.weeks.map((week) => (
              <tr key={week.on}>
                <th scope="row">{shortDay(week.on)}</th>
                <td className="r">{week.text}</td>
                <td className="r">{week.range ?? '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </>
  );
}

/** The band and the line of weeks in a row; a week on its own is a point with its range. */
function Stretch({ points }: { points: readonly ChartPoint[] }) {
  const [first] = points;
  return (
    <g>
      {points.length > 1 ? (
        <>
          <polygon
            className="band"
            points={path([
              ...points.map(({ x, high }): [number, number] => [x, high]),
              ...[...points].reverse().map(({ x, low }): [number, number] => [x, low]),
            ])}
          />
          <polyline className="line" points={path(points.map(({ x, y }): [number, number] => [x, y]))} />
        </>
      ) : first ? (
        <line className="alone" x1={at(first.x)} x2={at(first.x)} y1={at(first.high)} y2={at(first.low)} />
      ) : null}
      {points.map(({ week, x, y }) => (
        <circle key={week.on} className="point" cx={at(x)} cy={at(y)} r="3.5" />
      ))}
    </g>
  );
}
