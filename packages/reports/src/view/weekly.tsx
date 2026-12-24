import { CallToAction } from '@cq/audit/branding';
import type { WeeklyReport } from '../report';
import { Comment, Desk, Events, Opening, Sheet, Verdict, type ReportViewProps } from './parts';
import { TrendView } from './trend';

/*
 * The weekly summary: one screen, sent as a link only (F6-03). The four tiles with their verdicts, the
 * trend, what changed, and the way to the live view.
 */
export function WeeklyReportView(props: ReportViewProps<WeeklyReport>) {
  const { report, branding, comments } = props;
  const { counts, trend, events, liveView } = report;
  return (
    <Desk branding={branding}>
      <Sheet branding={branding} what={`Weekly summary · ${report.client}`} page={1} of={1}>
        <div className="pweekly">
          <Opening {...props} />
          <div className="ptiles">
            {report.metrics.map((line) => (
              <div key={line.metric} className="pt">
                <span>{line.label}</span>
                <b className={line.now.value === null ? 'words' : undefined}>{line.now.text}</b>
                <p>{line.change ?? line.basis}</p>
                {report.baseline && line.now.value !== null ? (
                  <span className="pchip n">Baseline</span>
                ) : (
                  <Verdict pill={line.pill} />
                )}
                {line.now.range ? <small>Runs: {line.now.range}</small> : null}
                <Comment place={line.metric} comments={comments} branding={branding} />
              </div>
            ))}
          </div>
          {!report.baseline && report.metrics.some((line) => line.verdict === 'baseline') ? (
            <p className="pnote">
              “Baseline” means no verdict yet: how much this number swings from week to week is still being
              measured.
            </p>
          ) : null}
          <h2>Share of voice, last {trend.weeks.length > 1 ? `${trend.weeks.length} weeks` : 'week'}</h2>
          <p className="plead">
            {trend.band}
            {events.length > 0 ? ' Letters mark events.' : ''}
          </p>
          <TrendView trend={trend} events={events} />
          <h2>What changed</h2>
          <div className="ptiles three">
            <Count name="Questions won" count={counts.won} none="No comparison" />
            <Count name="Questions lost" count={counts.lost} none="No comparison" />
            <Count name="Actions completed" count={counts.done} />
          </div>
          <p className="pnote">
            Won: from 0 runs last week to at least 2 of 3, counted for each question and engine. Lost: the
            reverse.
          </p>
          {events.length > 0 ? <Events events={events} /> : null}
          {liveView ? (
            <p className="plive">
              <a href={liveView}>See every number in the live view</a>
            </p>
          ) : null}
          <CallToAction branding={branding} />
        </div>
      </Sheet>
    </Desk>
  );
}

const Count = ({ name, count, none }: { name: string; count: number | null; none?: string }) => (
  <div className="pt">
    <span>{name}</span>
    <b className={count === null ? 'words' : undefined}>{count ?? none}</b>
  </div>
);
