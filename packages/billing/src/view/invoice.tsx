import { longDay } from '../dates';
import { exportNote, placeOfSupply, type InvoiceDocument } from '../invoice';
import { formatMoney } from '../money';
import { taxLines } from '../tax';

/**
 * A tax invoice (F8-15, F8-19), as the prototype draws it: the billing page shows it and the PDF service
 * prints it, both from this one component. What GST wants on every invoice is on it (rule 46 of the CGST
 * Rules); our chartered accountant reviews it before launch.
 */
export function InvoiceView({
  invoice,
  heading: Heading = 'h4',
}: {
  invoice: InvoiceDocument;
  /** `h1` where the invoice is the whole page. */
  heading?: 'h1' | 'h4';
}) {
  const { number, issuedOn, seller, buyer, sac, description, currency, charge, paidOn, method } = invoice;
  const amount = (minor: number) => formatMoney(minor, currency);
  const note = exportNote(invoice);
  const abroad = buyer.state === null && !buyer.address.toLowerCase().includes(buyer.country.toLowerCase());
  return (
    <div className="invoice">
      <div className="ihead">
        <div>
          <Heading>Tax invoice</Heading>
          <p>
            {number} · {longDay(issuedOn)}
          </p>
        </div>
        <div className="iseller">
          <b>{seller.legalName}</b>
          <p className="ilines">{seller.address}</p>
          <p>GSTIN {seller.gstin}</p>
          <p>{seller.email}</p>
        </div>
      </div>
      <div className="iwho">
        <div>
          <span>Billed to</span>
          <b>{buyer.legalName}</b>
          <p className="ilines">{buyer.address}</p>
          {abroad ? <p>{buyer.country}</p> : null}
          {buyer.gstin ? <p>GSTIN {buyer.gstin}</p> : null}
        </div>
        <div>
          <span>Place of supply</span>
          <b>{placeOfSupply(invoice)}</b>
        </div>
      </div>
      <table>
        <thead>
          <tr>
            <th scope="col">Description</th>
            <th scope="col" className="r">
              Amount
            </th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              {description}
              <small>SAC {sac}</small>
            </td>
            <td className="r">{amount(charge.net)}</td>
          </tr>
          {taxLines(charge).map(({ label, minor }) => (
            <tr key={label}>
              <td>{label}</td>
              <td className="r">{amount(minor)}</td>
            </tr>
          ))}
          <tr className="tot">
            <th scope="row">Total</th>
            <td className="r">{amount(charge.total)}</td>
          </tr>
        </tbody>
      </table>
      {note ? <p className="inote">{note}</p> : null}
      <p className="ifoot">
        Paid {longDay(paidOn)} · {method}. Invoices are numbered in sequence per financial year.
      </p>
      <p className="ifoot">
        Tax payable on reverse charge: no. This invoice is made by computer and needs no signature.
      </p>
    </div>
  );
}
