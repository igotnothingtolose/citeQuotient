import { COST_DAYS, RAZORPAY_PERCENT, RUPEES_PER_DOLLAR, TIGHT_SHARE } from '@cq/billing';
import { formatPercent } from '@cq/core';
import type { AccountCost, FeeLine, StatusCodes, Tile } from '../../lib/admin/figures';
import { FEE_MONTHS } from '../../lib/admin/figures';
import { Empty } from '../(app)/shell/parts';
import { Card, Stat } from './cards';

/** How the business does: the prototype's six figures, and how two of them are counted. */
export function BusinessTiles({ tiles }: { tiles: readonly Tile[] }) {
  return (
    <div>
      <div className="statgrid">
        {tiles.map(({ label, value, detail }) => (
          <Stat key={label} k={label} v={value} d={detail} />
        ))}
      </div>
      <p className="small muted mt8">
        Revenue counts each payment evenly over the days it pays for, before GST and less refunds, with{' '}
        {`₹${RUPEES_PER_DOLLAR}`} to the dollar. Months begin at midnight in India.
      </p>
    </div>
  );
}

/** How DataForSEO answered in the last day (F8-21). */
export function ProviderCodes({ codes }: { codes: StatusCodes }) {
  return (
    <Card
      title="Provider status codes, 24 hours"
      sub={`Each request counts once, under the last code it had. ${codes.rest}`}
    >
      <div className="scroll">
        <table className="tbl">
          <thead>
            <tr>
              <th>Code</th>
              <th>What it means</th>
              <th className="r">Requests</th>
            </tr>
          </thead>
          <tbody>
            {codes.lines.map(({ code, words, requests }) => (
              <tr key={code}>
                <td className="mono">{code}</td>
                <td>{words}</td>
                <td className="r num">
                  <b>{requests}</b>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small muted mt12">
        40102 is stored as “no answer” and never retried. The duplicate-task cap is off by default and kept
        only as a spending guard.
      </p>
    </Card>
  );
}

/** What each account costs us, beside what it pays (section 4.1, F8-07). */
export function AccountCosts({ accounts }: { accounts: readonly AccountCost[] }) {
  return (
    <Card
      id="costs"
      title="Our cost per account"
      sub={`Over the last ${COST_DAYS} days, from the provider’s cost field on every task, plus model tokens. An answer that several accounts asked for is split between them. Founding prices are where margins get tight: a share above ${formatPercent(TIGHT_SHARE, 0)} is marked.`}
    >
      {accounts.length === 0 ? (
        <Empty title="No costs yet">Accounts appear here as they pay for a plan or collect answers.</Empty>
      ) : (
        <div className="scroll">
          <table className="tbl">
            <thead>
              <tr>
                <th>Account</th>
                <th>Plan</th>
                <th>Currency</th>
                <th className="r">Price a month</th>
                <th className="r">Our data cost</th>
                <th className="r">Share of price</th>
                <th className="r">Saved by shared answers</th>
              </tr>
            </thead>
            <tbody>
              {accounts.map((account) => (
                <tr key={account.id}>
                  <td>
                    <b>{account.name}</b>
                  </td>
                  <td className="small">{account.plan}</td>
                  <td>{account.currency ?? <span className="muted">—</span>}</td>
                  <td className="r num">
                    {account.price ?? <span className="small muted">Pays nothing</span>}
                    {account.yearly ? (
                      <>
                        <br />
                        <span className="small muted">{account.yearly}</span>
                      </>
                    ) : null}
                  </td>
                  <td className="r num">
                    {account.cost}
                    {account.days ? (
                      <>
                        <br />
                        <span className="small muted">{account.days}</span>
                      </>
                    ) : null}
                  </td>
                  <td className="r num">
                    {account.tight ? <b className="warnnum">{account.share}</b> : account.share}
                    {account.noShare ? <span className="small muted">{account.noShare}</span> : null}
                    {(account.share ?? account.noShare) ? null : <span className="muted">—</span>}
                  </td>
                  <td className="r num">{account.saved}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

const percent = (international: boolean) =>
  `${(international ? RAZORPAY_PERCENT.international : RAZORPAY_PERCENT.domestic) + RAZORPAY_PERCENT.subscriptions}%`;

/** What Razorpay kept, month by month (section 4.9, F8-16). */
export function PaymentFees({ fees }: { fees: readonly FeeLine[] }) {
  return (
    <Card
      id="fees"
      title="Payment fees"
      sub={`What Razorpay kept in the last ${FEE_MONTHS} months. It charges on everything it collects, GST included: about ${percent(false)} in India and ${percent(true)} on international cards. The GST on its fee can be claimed back. The requirements expect about $101 a month on $3,077 of revenue with 25 founding agencies.`}
    >
      {fees.length === 0 ? (
        <Empty title="No fees yet">Each month with a payment gets a line here.</Empty>
      ) : (
        <div className="scroll">
          <table className="tbl">
            <thead>
              <tr>
                <th>Month</th>
                <th className="r">Payments</th>
                <th className="r">Collected, with GST</th>
                <th className="r">Fee</th>
                <th className="r">GST on the fee</th>
                <th className="r">Fee’s share</th>
              </tr>
            </thead>
            <tbody>
              {fees.map((line) => (
                <tr key={line.key}>
                  <td>{line.month}</td>
                  <td className="r num">{line.payments}</td>
                  <td className="r num">{line.collected}</td>
                  {line.kept ? (
                    <>
                      <td className="r num">{line.kept.fee}</td>
                      <td className="r num">{line.kept.gst}</td>
                      <td className="r num">{line.kept.share ?? <span className="muted">—</span>}</td>
                    </>
                  ) : (
                    <td className="r small muted" colSpan={3}>
                      Not known yet
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
