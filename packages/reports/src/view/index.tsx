import type { ReportViewProps } from './parts';
import { MonthlyReportView } from './monthly';
import { WeeklyReportView } from './weekly';

export { MonthlyReportView } from './monthly';
export { WeeklyReportView } from './weekly';
export { TrendView } from './trend';
export { Verdict, type ReportComments, type ReportViewProps } from './parts';

/** Either report, from its frozen document. */
export function ClientReportView({ report, ...rest }: ReportViewProps) {
  return report.kind === 'monthly' ? (
    <MonthlyReportView report={report} {...rest} />
  ) : (
    <WeeklyReportView report={report} {...rest} />
  );
}
