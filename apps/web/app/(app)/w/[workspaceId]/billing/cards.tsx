import type { TaxPlace } from '@cq/billing';
import type { ReactNode } from 'react';
import type { PlanChoices } from '../../../../../lib/billing/choices';
import type { DataCopy } from '../../../../../lib/billing/export';
import type { Billing } from '../../../../../lib/billing/read';
import { taxWords, type PagePanel, type PlanStanding } from '../../../../../lib/billing/standing';
import type { WorkspaceSummary } from '../../../../../lib/workspaces/access';
import { countryName } from '../../../../../lib/workspaces/countries';
import { changePlanAction, keepPlanAction } from '../../../actions';
import { ActionButton } from '../../../shell/action-button';
import { Icon } from '../../../shell/icons';
import { LocalTime } from '../../../shell/local-time';
import { Notice } from '../../../shell/parts';
import { RefreshEvery } from '../../../shell/refresh-every';
import { ChangePlan } from './change-plan';
import { EditDetails, type DetailsFormProps } from './details-form';
import { CancelPlan, ChangeMethod } from './plan-dialogs';
import type { Picked } from './plan-picker';

/** What a page of Razorpay's is for and the way to it, or how it went (S15-20). */
export function PaymentPanel({ panel }: { panel: PagePanel | null }) {
  if (!panel) return null;
  const { tone, title, text, page, look } = panel;
  return (
    <div role="status">
      <Notice
        tone={tone}
        icon={tone === 'acc' ? 'check' : tone === 'warn' ? 'warn' : page ? 'info' : 'clock'}
      >
        {/* On a phone the button goes below the words. */}
        <div className="row between">
          <div style={{ flex: '1 1 300px' }}>
            <b>{title}</b> {text}
            {page ? (
              <p className="small muted mt8">
                Open until <LocalTime iso={page.until} />. This page notices by itself when you have paid.
              </p>
            ) : null}
          </div>
          {page ? (
            <a className="btn pri" href={page.url} target="_blank" rel="noopener noreferrer">
              {page.button}
              <Icon name="ext" size={16} />
            </a>
          ) : null}
        </div>
      </Notice>
      {look ? <RefreshEvery seconds={look} times={240} /> : null}
    </div>
  );
}

const PILLS = { up: 'p-up', down: 'p-down', bad: 'p-bad' } as const;

/** The prototype's Plan card: what the plan costs with tax, when it renews, and how it is paid. */
export function PlanCard({
  workspaceId,
  standing,
  plans,
  current,
  rupees,
  copy,
}: {
  workspaceId: string;
  standing: PlanStanding;
  plans: readonly PlanChoices[];
  current: Picked;
  rupees: boolean;
  /** Of its data, for the cancel dialog; null when it cannot be downloaded here. */
  copy: DataCopy | null;
}) {
  const { name, price, founding, pill, facts, method, currency, until, can, approve } = standing;
  return (
    <section className="card">
      <div className="card-h">
        <div className="t">
          <h3>Plan</h3>
        </div>
      </div>
      <div className="row between">
        <div>
          <b style={{ font: '600 22px var(--fd)' }}>{name}</b>
          <p className="small muted">{price}</p>
          {founding ? <span className="tag acc mt8">{founding}</span> : null}
        </div>
        <span className={`pill ${PILLS[pill.tone]}`}>{pill.text}</span>
      </div>
      <div className="mt16">
        <dl className="kv">
          {facts.map(({ term, words }) => (
            <Fact key={term} term={term}>
              {words}
            </Fact>
          ))}
          {method ? (
            <Fact term="Paid with">
              {method}
              {can.method ? (
                <>
                  {' · '}
                  <ChangeMethod workspaceId={workspaceId} rupees={rupees} />
                </>
              ) : null}
            </Fact>
          ) : null}
          <Fact term="Currency">{currency}</Fact>
        </dl>
      </div>
      {approve ? (
        <div className="callout mt12 small">
          {approve}
          <div className="mt8">
            <ChangeMethod
              workspaceId={workspaceId}
              rupees={rupees}
              label="Approve the new amount"
              className="btn sm"
            />
          </div>
        </div>
      ) : null}
      {can.change || can.cancel || can.keep || can.renew ? (
        <div className="row mt16">
          {can.renew ? (
            <ActionButton
              action={changePlanAction}
              fields={{ workspaceId, does: 'pay', kind: 'renewal' }}
              label="Pay the renewal"
              busy="One moment…"
              className="btn pri"
            />
          ) : null}
          {can.keep ? (
            <ActionButton
              action={keepPlanAction}
              fields={{ workspaceId }}
              label="Keep my plan"
              className="btn pri"
            />
          ) : null}
          {can.change ? <ChangePlan workspaceId={workspaceId} plans={plans} current={current} /> : null}
          {can.cancel ? (
            <CancelPlan workspaceId={workspaceId} until={until} ends={can.cancel} copy={copy} />
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

const Fact = ({ term, children }: { term: string; children: ReactNode }) => (
  <>
    <dt>{term}</dt>
    <dd>{children}</dd>
  </>
);

const GSTIN_PILLS = {
  active: <span className="pill p-up">Valid · active</span>,
  unchecked: <span className="pill p-info">Format valid</span>,
  inactive: <span className="pill p-bad">Not active</span>,
} as const;

/** Who the invoices are made out to, and the tax they carry (F8-09, F8-10). */
export function DetailsCard({
  workspace,
  billing,
  place,
}: {
  workspace: WorkspaceSummary;
  billing: Billing;
  place: TaxPlace;
}) {
  const { details, offer } = billing;
  const india = place.country === 'IN';
  return (
    <section className="card">
      <div className="card-h">
        <div className="t">
          <h3>Billing details</h3>
          <p>
            {india
              ? 'Invoices are GST-correct and numbered in sequence per financial year.'
              : 'Invoices carry the export wording under our Letter of Undertaking.'}
          </p>
        </div>
      </div>
      <dl className="kv">
        <Fact term="Legal name">{details?.legal_name ?? <Missing />}</Fact>
        {india ? (
          <Fact term="GSTIN">
            {details?.gstin ? (
              <>
                <span className="mono">{details.gstin}</span>{' '}
                {GSTIN_PILLS[details.gstin_status ?? 'unchecked']}
                {details.gstin_status === 'inactive' ? (
                  <span className="small muted" style={{ display: 'block' }}>
                    The GST portal lists it as inactive, so invoices are issued business-to-consumer.
                  </span>
                ) : null}
              </>
            ) : (
              <span className="muted">None: invoices are issued business-to-consumer</span>
            )}
          </Fact>
        ) : (
          <Fact term="Country">{countryName(place.country)}</Fact>
        )}
        <Fact term="Address">
          {details ? <span style={{ whiteSpace: 'pre-line' }}>{details.address}</span> : <Missing />}
        </Fact>
        <Fact term="Tax">{taxWords(place.country, details?.state ?? null, offer.seller_state)}</Fact>
      </dl>
      <div className="row mt12">
        <EditDetails {...detailsForm(workspace, billing)} label={details ? 'Edit details' : 'Add details'} />
      </div>
    </section>
  );
}

const Missing = () => <span className="muted">Not entered yet</span>;

/** What the details form starts from: what is stored, or the workspace's name. */
export const detailsForm = (workspace: WorkspaceSummary, { details, offer }: Billing): DetailsFormProps => ({
  workspaceId: workspace.id,
  india: workspace.billingCountry === 'IN',
  country: countryName(workspace.billingCountry),
  sellerState: offer.seller_state,
  start: {
    legalName: details?.legal_name ?? workspace.name,
    address: details?.address ?? '',
    state: details?.state ?? '',
    gstin: details?.gstin ?? '',
  },
});
