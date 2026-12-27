import type { MonthBooks } from '../../lib/admin/books';
import { formatDateTime } from '../../lib/format';
import { Icon } from '../(app)/shell/icons';
import { Empty } from '../(app)/shell/parts';
import { Card } from './cards';

/** The books of each month, for our accountant (step 15 section 4.3; F8-15). */
export function Books({ months }: { months: readonly MonthBooks[] }) {
  return (
    <Card
      id="books"
      title="Books for the accountant"
      sub="One ZIP file a month: a register of the invoices and one of the credit notes, their PDFs, and what Razorpay took and gave back with its fees. Months run as they do in India, and amounts stay in the currency they were paid in."
    >
      {months.length === 0 ? (
        <Empty title="Nothing in the books yet">Each month with a payment gets a line here.</Empty>
      ) : (
        <div className="scroll">
          <table className="tbl">
            <thead>
              <tr>
                <th>Month</th>
                <th className="r">Invoices</th>
                <th className="r">Credit notes</th>
                <th>File</th>
              </tr>
            </thead>
            <tbody>
              {months.map(({ key, month, invoices, creditNotes, file, waits }) => (
                <tr key={key}>
                  <td>
                    <b>{month}</b>
                  </td>
                  <td className="r num">{invoices}</td>
                  <td className="r num">{creditNotes}</td>
                  <td style={{ minWidth: 200 }}>
                    {file ? (
                      <div className="row">
                        <a className="btn sm" href={file.href}>
                          <Icon name="download" size={15} /> Download<span className="sr"> {month}</span>
                        </a>
                        <span className="small muted">
                          {file.size}, made {formatDateTime(file.madeAt)}
                        </span>
                      </div>
                    ) : null}
                    {waits ? (
                      <span className={waits.wrong ? 'small warnnum' : 'small muted'}>{waits.words}</span>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
