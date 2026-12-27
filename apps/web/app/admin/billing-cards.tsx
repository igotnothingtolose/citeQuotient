import { stateName, type Currency } from '@cq/billing';
import type { BillingAccounts, BillingSettings, CurrencyLine, GstinLine } from '../../lib/admin/billing';
import { formatDateTime } from '../../lib/format';
import { ActionButton } from '../(app)/shell/action-button';
import { ConfirmButton } from '../(app)/shell/dialog';
import { Empty } from '../(app)/shell/parts';
import { currencyAction, gstinStatusAction, paymentsOpenAction } from './actions';
import { CurrencyDialog, LetterDialog, SellerDialog } from './billing-forms';
import { Card } from './cards';

/** What has to be in before anybody can pay, and the switch (step 15 section 4.3; F8-09, F8-10). */
export function TakingPayment({ settings }: { settings: BillingSettings }) {
  const { openSince, seller, letters, letterMissing, nextLetter, compared } = settings;
  const open = openSince !== null;
  return (
    <Card
      id="billing"
      title="Taking payment"
      sub="Plans can be paid for once payment is open. Every invoice names our company, and one to a customer abroad also this financial year’s Letter of Undertaking."
    >
      <div className="row between">
        <p>
          {open ? (
            <>
              <b>Open</b> since {formatDateTime(openSince)}.
            </>
          ) : (
            <>
              <b>Not open.</b> Every plan says so, and nobody can pay.
            </>
          )}
        </p>
        {open || seller ? (
          <ConfirmButton
            action={paymentsOpenAction}
            fields={{ on: open ? '' : 'on' }}
            label={open ? 'Close payment' : 'Open payment'}
            className="btn sm"
            title={open ? 'Close payment?' : 'Open payment?'}
            text={
              open
                ? 'Nobody can pay for a plan, change one or pay a late renewal until it is open again. Mandates that were approved are still charged, and links for renewals still go out.'
                : 'Do this once Razorpay’s keys are on the worker and its webhook is set up, as the deployment runbook says. Every Owner can pay for a plan from then on.'
            }
            confirm={open ? 'Close payment' : 'Open payment'}
            danger={open}
          />
        ) : null}
      </div>
      <div className="mt16">
        <dl className="kv">
          <dt>Our company</dt>
          <dd>
            {seller ? (
              <>
                {seller.legal_name}
                <br />
                <span className="small muted" style={{ whiteSpace: 'pre-line' }}>
                  {seller.address}
                </span>
                <br />
                <span className="small">
                  GSTIN <span className="mono">{seller.gstin}</span> ({stateName(seller.state)}) · SAC{' '}
                  <span className="mono">{seller.sac}</span> · {seller.email}
                </span>
              </>
            ) : (
              <span className="warnnum">Not entered yet. Payment opens once it is.</span>
            )}
            <div className="mt8">
              <SellerDialog seller={seller} />
            </div>
          </dd>
          <dt>Letters of Undertaking</dt>
          <dd>
            {letters.map(({ year, arn }) => (
              <div key={year} className="small">
                {year}: <span className="mono">{arn}</span>
              </div>
            ))}
            {letterMissing ? <div className="small warnnum">{letterMissing}</div> : null}
            <div className="mt8">
              <LetterDialog year={nextLetter} />
            </div>
          </dd>
          <dt>Compared with Razorpay</dt>
          <dd className={compared.wrong ? 'small warnnum' : 'small'}>{compared.words}</dd>
        </dl>
      </div>
    </Card>
  );
}

const PORTAL = 'https://www.gst.gov.in/';

function GstinTable({ lines, caption }: { lines: readonly GstinLine[]; caption: string }) {
  return (
    <div className="scroll">
      <table className="tbl">
        <caption className="sr">{caption}</caption>
        <thead>
          <tr>
            <th>Workspace</th>
            <th>GSTIN</th>
            <th>The portal says</th>
          </tr>
        </thead>
        <tbody>
          {lines.map(({ workspaceId, workspace, legalName, gstin, status }) => (
            <tr key={workspaceId}>
              <td style={{ minWidth: 180 }}>
                <b>{workspace}</b>
                <br />
                <span className="small muted">{legalName}</span>
              </td>
              <td className="mono">{gstin}</td>
              <td>
                <div className="row nowrap">
                  {status === 'unchecked' ? null : (
                    <span className={status === 'active' ? 'tag' : 'tag warn'}>
                      {status === 'active' ? 'Active' : 'Not active'}
                    </span>
                  )}
                  {(['active', 'inactive'] as const)
                    .filter((each) => each !== status)
                    .map((each) => (
                      <ActionButton
                        key={each}
                        action={gstinStatusAction}
                        fields={{ workspace: workspaceId, gstin, status: each }}
                        label={each === 'active' ? 'It is active' : 'It is not active'}
                        className="btn sm"
                      />
                    ))}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** GSTINs that one of us looks up, because no free source says whether one is active (gap G9). */
export function Gstins({ accounts: { toLookUp, lookedUp } }: { accounts: BillingAccounts }) {
  return (
    <Card
      id="gstins"
      title="Customers’ GSTINs"
      sub={
        <>
          Their form is checked as they are typed. Whether one is active only the{' '}
          <a href={PORTAL} target="_blank" rel="noopener noreferrer">
            GST portal
          </a>{' '}
          says, under Search Taxpayer and without a login. One that is not active is left off the next
          invoices, which makes them business-to-consumer.
        </>
      }
    >
      {toLookUp.length === 0 ? (
        <Empty title="None to look up">They appear here as customers in India enter them.</Empty>
      ) : (
        <GstinTable lines={toLookUp} caption="GSTINs to look up" />
      )}
      {lookedUp.length > 0 ? (
        <details className="mt12">
          <summary className="small">Looked up ({lookedUp.length})</summary>
          <GstinTable lines={lookedUp} caption="GSTINs that were looked up" />
        </details>
      ) : null}
    </Card>
  );
}

const Exception = ({ line }: { line: CurrencyLine }) => (
  <div className="row between">
    <p className="small">
      <b>{line.workspace}</b> ({line.country}) pays in <b>{line.currency}</b>
    </p>
    {line.fixed ? (
      <span className="small muted">It has paid in it</span>
    ) : (
      <ActionButton
        action={currencyAction}
        fields={{ workspace: line.workspaceId, currency: line.usual }}
        label={`Back to ${line.usual}`}
        className="btn sm"
      />
    )}
  </div>
);

/** Workspaces that pay in another currency than their country's (section 4.10). */
export function Currencies({
  accounts: { exceptions, choices },
  currencies,
}: {
  accounts: BillingAccounts;
  currencies: readonly Currency[];
}) {
  return (
    <Card
      title="Currency exceptions"
      sub="A workspace pays in the currency of its billing country: rupees in India, pounds in the UK once we have prices in them, dollars elsewhere. We can let one pay in another, before it pays for a plan."
    >
      <div className="stack">
        {exceptions.length === 0 ? <p className="small muted">None.</p> : null}
        {exceptions.map((line) => (
          <Exception key={line.workspaceId} line={line} />
        ))}
        {choices.length > 0 ? (
          <div>
            <CurrencyDialog choices={choices} currencies={currencies} />
          </div>
        ) : null}
      </div>
    </Card>
  );
}
