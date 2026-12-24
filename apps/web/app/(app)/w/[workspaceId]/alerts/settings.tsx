'use client';

import type { SwitchedRule } from '@cq/core';
import { useRouter } from 'next/navigation';
import {
  startTransition,
  useActionState,
  useMemo,
  useOptimistic,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import type { QuietChoice } from '../../../../../lib/alerts/rules';
import { placeOf, timeZones } from '../../../../../lib/reports/time-zones';
import { alertSettingsAction } from '../../../actions';
import type { FormState } from '../../../states';

/** The project whose settings a control changes. */
export interface Ids {
  readonly workspaceId: string;
  readonly projectId: string;
}

/**
 * A setting that is saved as soon as it is changed: it shows the change at once, and goes back to what it
 * was when that is refused.
 */
export function useSetting<T>(saved: T, fields: (wanted: T) => Readonly<Record<string, string>>) {
  const [state, submit] = useActionState<FormState, FormData>(alertSettingsAction, {});
  const [shown, show] = useOptimistic(saved);
  const change = (wanted: T) => {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields(wanted))) form.set(name, value);
    startTransition(() => {
      show(wanted);
      submit(form);
    });
  };
  return { shown, change, state };
}

/** How the last change went. Always there, so that a screen reader hears it change. */
export const Said = ({ state }: { state: FormState }) => (
  <p className={state.error ? 'err' : 'small muted'} role={state.error ? 'alert' : 'status'}>
    {state.error ?? state.notice ?? ''}
  </p>
);

/** Which project's rules the page shows; the choice is in the address. */
export function ProjectSelect({
  projects,
  current,
}: {
  projects: readonly { readonly name: string; readonly href: string }[];
  /** The address of the one shown. */
  current: string;
}) {
  const router = useRouter();
  return (
    <>
      <label className="lbl" htmlFor="alert-project">
        Project
      </label>
      <select
        id="alert-project"
        value={current}
        onChange={(event) => router.push(event.target.value, { scroll: false })}
      >
        {projects.map((project) => (
          <option key={project.href} value={project.href}>
            {project.name}
          </option>
        ))}
      </select>
    </>
  );
}

export function RuleSwitch({
  ids,
  rule,
  label,
  on,
  canChange,
  children,
}: {
  ids: Ids;
  rule: SwitchedRule;
  label: string;
  on: boolean;
  canChange: boolean;
  /** What stands beside the switch: that the rule is still learning. */
  children?: ReactNode;
}) {
  const { shown, change, state } = useSetting(on, (wanted) => ({
    ...ids,
    intent: 'rule',
    rule,
    on: wanted ? 'on' : '',
  }));
  return (
    <>
      <div className="row">
        <input
          type="checkbox"
          className="toggle"
          aria-label={label}
          checked={shown}
          disabled={!canChange}
          onChange={(event) => change(event.target.checked)}
        />
        {children}
      </div>
      <Said state={state} />
    </>
  );
}

/** A member on or off a project's email list. */
export function EmailSwitch({
  ids,
  person,
  on,
}: {
  ids: Ids;
  person: { readonly id: string; readonly name: string; readonly email: string };
  on: boolean;
}) {
  const { shown, change, state } = useSetting(on, (wanted) => ({
    ...ids,
    intent: 'recipient',
    userId: person.id,
    on: wanted ? 'on' : '',
  }));
  return (
    <>
      <label className="check">
        <input type="checkbox" checked={shown} onChange={(event) => change(event.target.checked)} />
        <span>
          {person.name} <span className="muted small">{person.email}</span>
        </span>
      </label>
      <Said state={state} />
    </>
  );
}

/** When quiet hours start; "Off" for none. */
export function QuietHoursSelect({
  ids,
  choices,
  from,
  canChange,
}: {
  ids: Ids;
  choices: readonly QuietChoice[];
  from: number | null;
  canChange: boolean;
}) {
  const { shown, change, state } = useSetting(from === null ? '' : String(from), (wanted) => ({
    ...ids,
    intent: 'quiet-hours',
    from: wanted,
  }));
  return (
    <>
      <select
        aria-label="Quiet hours"
        style={{ width: 'auto' }}
        value={shown}
        disabled={!canChange}
        onChange={(event) => change(event.target.value)}
      >
        {choices.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </select>
      <Said state={state} />
    </>
  );
}

const never = () => () => undefined;

/** The clock the signed-in member's own quiet hours go by, in every project here. */
export function ClockSelect({ workspaceId, zone }: { workspaceId: string; zone: string }) {
  const { shown, change, state } = useSetting(zone, (timeZone) => ({
    workspaceId,
    intent: 'time-zone',
    timeZone,
  }));
  // The browser knows the zones it can tell the time of; the server's list may be another.
  const inBrowser = useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
  const regions = useMemo(() => (inBrowser ? timeZones() : []), [inBrowser]);
  const listed = regions.some(({ zones }) => zones.some((each) => each.zone === shown));
  return (
    <div className="field mt12">
      <label htmlFor="alert-clock">Your time zone</label>
      <select
        id="alert-clock"
        style={{ width: 'fit-content', maxWidth: '100%' }}
        value={shown}
        onChange={(event) => change(event.target.value)}
      >
        {listed ? null : <option value={shown}>{placeOf(shown)}</option>}
        {regions.map(({ region, zones }) => (
          <optgroup key={region} label={region}>
            {zones.map(({ zone: each, place }) => (
              <option key={each} value={each}>
                {place}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <Said state={state} />
    </div>
  );
}
