'use client';

import { documentTitle } from '@cq/billing';
import '@cq/billing/invoice.css';
import { InvoiceView } from '@cq/billing/view';
import { useRef, useState } from 'react';
import type { InvoiceLine } from '../../../../../lib/billing/invoices';
import { Modal } from '../../../shell/dialog';
import { Icon } from '../../../shell/icons';
import { RefreshEvery } from '../../../shell/refresh-every';

const PILLS = {
  Paid: 'p-up',
  'Partly refunded': 'p-info',
  Refunded: 'p-dash',
  'Credit note': 'p-dash',
} as const;

/**
 * The prototype's Invoices card (F8-15): every invoice of the workspace, newest first, each opening in a
 * dialog with its PDF to download. Beneath an invoice, the credit notes of what went back of it (F8-17).
 */
export function InvoicesCard({
  lines,
  canDownload,
}: {
  lines: readonly InvoiceLine[];
  canDownload: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [shown, setShown] = useState<string | null>(null);
  const line = lines.find(({ id }) => id === shown);
  const open = (id: string) => {
    setShown(id);
    dialog.current?.showModal();
  };
  // A payment that has just arrived: its invoice and then its PDF follow within seconds.
  const [latest] = lines;
  const waiting = latest !== undefined && (!latest.document || !latest.pdf);
  return (
    <section className="card mt16">
      <div className="card-h">
        <div className="t">
          <h3>Invoices</h3>
        </div>
      </div>
      <div className="tblwrap bare">
        <table className="tbl invoices-tbl">
          <thead>
            <tr>
              <th>Invoice</th>
              <th>Date</th>
              <th>Period</th>
              <th className="r">Total</th>
              <th>Status</th>
              <th>
                <span className="sr">Open</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {lines.map(({ id, document, date, period, total, status, method }) => (
              <tr key={id} className={document ? 'click' : undefined}>
                <td>
                  {document ? (
                    <button type="button" className="rowlink mono" onClick={() => open(id)}>
                      {document.number}
                    </button>
                  ) : (
                    <span className="small muted">On its way</span>
                  )}
                </td>
                <td className="small">{date}</td>
                <td className="small">{period}</td>
                <td className="r num">{total}</td>
                <td>
                  <span className={`pill ${PILLS[status]}`}>{status}</span>
                  <br />
                  <span className="small muted">{method}</span>
                </td>
                <td>{document ? <Icon name="right" size={16} /> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {waiting ? <RefreshEvery seconds={5} times={24} /> : null}
      <Modal
        dialogRef={dialog}
        title={line?.document ? documentTitle(line.document.number) : 'Invoice'}
        wide
        footer={
          <>
            {line?.pdf ? null : (
              <span className="small muted" style={{ flex: 1 }}>
                Its PDF is being made.
              </span>
            )}
            <button type="button" className="btn" onClick={() => dialog.current?.close()}>
              Close
            </button>
            {line?.pdf && canDownload ? (
              <a className="btn pri" href={line.pdf}>
                <Icon name="download" size={16} /> Download PDF
              </a>
            ) : null}
          </>
        }
      >
        {line?.document ? <InvoiceView invoice={line.document} /> : null}
      </Modal>
    </section>
  );
}
