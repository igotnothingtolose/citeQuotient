import type { AdminPayment } from '../../lib/admin/payments';
import { formatDate, formatDateTime } from '../../lib/format';
import { Empty } from '../(app)/shell/parts';
import { Card } from './cards';
import { RefundDialog } from './refund-dialog';

/** The payments the card shows before "Older payments" is opened. */
const PAYMENTS_SHOWN = 15;

function PaymentTable({ payments }: { payments: readonly AdminPayment[] }) {
  return (
    <div className="scroll">
      <table className="tbl">
        <thead>
          <tr>
            <th>Payment</th>
            <th className="r">Paid</th>
            <th>Given back</th>
            <th>
              <span className="sr">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {payments.map((payment) => (
            <tr key={payment.id}>
              <td style={{ minWidth: 260 }}>
                <b>{payment.workspace}</b>{' '}
                {payment.stray ? <span className="tag warn">Paid for nothing</span> : null}
                <br />
                <span className="small">{payment.description}</span>
                <br />
                <span className="small muted">
                  {payment.invoice ? <span className="mono">{payment.invoice}</span> : 'No invoice'} ·{' '}
                  {formatDateTime(payment.paidAt)}
                </span>
              </td>
              <td className="r num">
                {payment.total}
                <br />
                <span className="small muted">{payment.method}</span>
              </td>
              <td className="small" style={{ minWidth: 220 }}>
                {payment.refunds.length === 0 ? <span className="muted">Nothing</span> : null}
                {payment.refunds.map((refund, index) => (
                  <p key={refund.id} className={index > 0 ? 'mt8' : undefined}>
                    <b className="num">{refund.amount}</b> · {formatDate(refund.requestedAt)}
                    {refund.creditNote ? (
                      <>
                        {' '}
                        · <span className="mono">{refund.creditNote}</span>
                      </>
                    ) : null}
                    <br />
                    <span className={refund.wrong ? 'warnnum' : undefined}>{refund.standing}</span>
                    <br />
                    <span className="muted">“{refund.reason}”</span>
                  </p>
                ))}
              </td>
              <td>{payment.left ? <RefundDialog payment={payment} left={payment.left} /> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** What was paid, and giving it back (step 15 section 4.10): a person decides that here. */
export function Payments({ payments }: { payments: readonly AdminPayment[] }) {
  const [latest, older] = [payments.slice(0, PAYMENTS_SHOWN), payments.slice(PAYMENTS_SHOWN)];
  return (
    <Card
      id="payments"
      title="Payments"
      sub="Of the last 6 months, newest first: Razorpay gives nothing back of an older one. A refund goes out within seconds and gets a credit note, which the Owner finds under the invoice."
    >
      {latest.length === 0 ? (
        <Empty title="No payments yet">They appear here as workspaces pay for a plan.</Empty>
      ) : (
        <PaymentTable payments={latest} />
      )}
      {older.length > 0 ? (
        <details className="mt12">
          <summary className="small">Older payments ({older.length})</summary>
          <PaymentTable payments={older} />
        </details>
      ) : null}
    </Card>
  );
}
