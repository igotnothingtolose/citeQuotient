'use client';

import { useActionState, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { AdminFormState } from '../(app)/states';
import { Modal } from '../(app)/shell/dialog';
import { Icon } from '../(app)/shell/icons';
import { createPilotAction, extendPlanAction, setPlanAction } from './actions';

/*
 * The founders' workspace forms on /admin (step 07 section 4.6). React resets a form once its
 * action ends, so a refused form is drawn again from the values that came back with the refusal.
 */

const NOTHING_YET: AdminFormState = {};

function Refusal({ state }: { state: AdminFormState }) {
  return state.error ? (
    <div className="banner bad mt12" role="alert">
      <Icon name="warn" />
      <div className="t">{state.error}</div>
    </div>
  ) : null;
}

export function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {hint ? <span className="hint">{hint}</span> : null}
    </div>
  );
}

/** A pilot workspace for an agency (Gate 2): its Owner's address, its name and billing country. */
export function PilotForm({
  countries,
}: {
  countries: ReadonlyArray<{ readonly code: string; readonly name: string }>;
}) {
  const [state, formAction, pending] = useActionState(createPilotAction, NOTHING_YET);
  const ids = useId();
  const values = state.values ?? {};
  const country = values.country || 'IN';
  const invalid = (field: string) => (state.field === field ? true : undefined);
  return (
    <form action={formAction} noValidate>
      <div className="grid g3">
        <Field id={`${ids}-email`} label="Owner’s email" hint="They sign up and confirm it first.">
          <input
            id={`${ids}-email`}
            type="email"
            name="email"
            required
            autoComplete="off"
            placeholder="owner@agency.com"
            defaultValue={values.email}
            aria-invalid={invalid('email')}
          />
        </Field>
        <Field id={`${ids}-name`} label="Agency name">
          <input
            id={`${ids}-name`}
            type="text"
            name="name"
            required
            maxLength={120}
            autoComplete="off"
            placeholder="Acme Digital"
            defaultValue={values.name}
            aria-invalid={invalid('name')}
          />
        </Field>
        <Field id={`${ids}-country`} label="Billing country">
          <select
            key={country}
            id={`${ids}-country`}
            name="country"
            defaultValue={country}
            aria-invalid={invalid('country')}
          >
            {countries.map((option) => (
              <option key={option.code} value={option.code}>
                {option.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Refusal state={state} />
      <div className="row mt12">
        <button type="submit" className="btn pri" disabled={pending}>
          <Icon name="plus" size={16} />
          Create pilot workspace
        </button>
        {state.notice ? (
          <span className="small muted" role="status">
            {state.notice}
          </span>
        ) : null}
      </div>
    </form>
  );
}

/** A button that opens a form in the prototype's modal; the modal closes once the action succeeds. */
export function FormDialog({
  label,
  title,
  confirm,
  action,
  about,
  className = 'btn sm ghost',
  children,
}: {
  label: string;
  title: string;
  confirm: string;
  action: (previous: AdminFormState, formData: FormData) => Promise<AdminFormState>;
  /** What the form is about, sent along with it: `{ workspace: id }`. */
  about: Readonly<Record<string, string>>;
  /** The button's look: a ghost in a table's row, outlined elsewhere. */
  className?: string;
  children: (state: AdminFormState, ids: string) => ReactNode;
}) {
  const [state, formAction, pending] = useActionState(action, NOTHING_YET);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const ids = useId();
  useEffect(() => {
    if (state.notice) dialogRef.current?.close();
  }, [state]);
  return (
    <>
      <button type="button" className={className} onClick={() => dialogRef.current?.showModal()}>
        {label}
      </button>
      {state.notice ? (
        <span className="small muted" role="status">
          {state.notice}
        </span>
      ) : null}
      <Modal
        dialogRef={dialogRef}
        title={title}
        footer={
          <>
            <button type="button" className="btn" onClick={() => dialogRef.current?.close()}>
              Cancel
            </button>
            <button type="submit" form={`${ids}-form`} className="btn pri" disabled={pending}>
              {confirm}
            </button>
          </>
        }
      >
        <form id={`${ids}-form`} action={formAction} noValidate>
          {Object.entries(about).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          {children(state, ids)}
          <Refusal state={state} />
        </form>
      </Modal>
    </>
  );
}

export interface PlanChoice {
  readonly id: string;
  readonly name: string;
  /** Days a trial or pilot runs; null for plans that run until changed. */
  readonly days: number | null;
}

const LIMIT_FIELDS = [
  ['projects', 'Projects'],
  ['prompts', 'Prompts'],
  ['daily_prompts', 'Daily prompts'],
  ['audits', 'Audits a month'],
] as const;

/** Another plan by hand: a pilot that becomes a customer, an Agency Scale deal, or a correction. */
export function PlanDialog({
  workspaceId,
  workspaceName,
  planId,
  plans,
  customLimits,
}: {
  workspaceId: string;
  workspaceName: string;
  planId: string | null;
  plans: readonly PlanChoice[];
  customLimits: Readonly<Record<string, number | null>> | null;
}) {
  return (
    <FormDialog
      label="Change plan"
      title={`Change ${workspaceName}’s plan`}
      confirm="Change plan"
      action={setPlanAction}
      about={{ workspace: workspaceId }}
    >
      {(state, ids) => (
        <PlanFields state={state} ids={ids} planId={planId} plans={plans} customLimits={customLimits} />
      )}
    </FormDialog>
  );
}

function PlanFields({
  state,
  ids,
  planId,
  plans,
  customLimits,
}: {
  state: AdminFormState;
  ids: string;
  planId: string | null;
  plans: readonly PlanChoice[];
  customLimits: Readonly<Record<string, number | null>> | null;
}) {
  const values = state.values;
  const initial = values?.plan || planId || plans[0]?.id || '';
  const [chosen, setChosen] = useState(initial);
  const plan = plans.find((candidate) => candidate.id === chosen);
  const own = (kind: string): string => {
    if (values) return values[`limit_${kind}`] ?? '';
    const limit = customLimits?.[kind];
    return typeof limit === 'number' ? String(limit) : '';
  };
  return (
    <div className="stack">
      <p className="small muted">
        The plan starts again today. Limits apply only to what is added from now on: nothing that already runs
        stops.
      </p>
      <Field id={`${ids}-plan`} label="Plan">
        <select
          key={initial}
          id={`${ids}-plan`}
          name="plan"
          defaultValue={initial}
          onChange={(event) => setChosen(event.target.value)}
          aria-invalid={state.field === 'plan' ? true : undefined}
        >
          {plans.map((option) => (
            <option key={option.id} value={option.id}>
              {option.name}
            </option>
          ))}
        </select>
      </Field>
      {plan?.days ? (
        <Field id={`${ids}-days`} label="Days" hint={`Empty for the usual ${plan.days} days.`}>
          <input
            id={`${ids}-days`}
            type="text"
            inputMode="numeric"
            name="days"
            autoComplete="off"
            defaultValue={values?.days}
            aria-invalid={state.field === 'days' ? true : undefined}
          />
        </Field>
      ) : null}
      <fieldset className="grid g2" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="small">
          <b>Own limits</b> <span className="muted">for a deal; empty keeps the plan’s</span>
        </legend>
        {LIMIT_FIELDS.map(([kind, label]) => (
          <Field key={kind} id={`${ids}-${kind}`} label={label}>
            <input
              id={`${ids}-${kind}`}
              type="text"
              inputMode="numeric"
              name={`limit_${kind}`}
              autoComplete="off"
              placeholder="Plan’s own"
              defaultValue={own(kind)}
              aria-invalid={state.field === 'limits' ? true : undefined}
            />
          </Field>
        ))}
      </fieldset>
    </div>
  );
}

/** A trial or pilot, some days longer: from its end, or from today once it has ended. */
export function ExtendDialog({
  workspaceId,
  workspaceName,
  ending,
}: {
  workspaceId: string;
  workspaceName: string;
  /** "The 14-day trial ends on 30 Dec 2026", as the page words it. */
  ending: string;
}) {
  return (
    <FormDialog
      label="Extend"
      title={`Extend ${workspaceName}’s plan`}
      confirm="Extend"
      action={extendPlanAction}
      about={{ workspace: workspaceId }}
    >
      {(state, ids) => (
        <div className="stack">
          <p className="small">{ending}</p>
          <Field
            id={`${ids}-days`}
            label="Extend by (days)"
            hint="From the end date, or from today once it has passed."
          >
            <input
              id={`${ids}-days`}
              type="text"
              inputMode="numeric"
              name="days"
              required
              autoComplete="off"
              defaultValue={state.values?.days ?? '14'}
              aria-invalid={state.field === 'days' ? true : undefined}
            />
          </Field>
        </div>
      )}
    </FormDialog>
  );
}
