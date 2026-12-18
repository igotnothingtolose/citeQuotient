'use client';

import { useActionState } from 'react';
import type { FormState } from '../states';
import { Icon, type IconName } from './icons';

const NOTHING_YET: FormState = {};

/** A button that does one thing through a Server Action and says beside it how that went. */
export function ActionButton({
  action,
  fields,
  label,
  busy = label,
  className = 'btn',
  icon,
}: {
  action: (previous: FormState, formData: FormData) => Promise<FormState>;
  fields: Readonly<Record<string, string>>;
  label: string;
  /** What the button says while it waits. */
  busy?: string;
  className?: string;
  icon?: IconName;
}) {
  const [state, formAction, pending] = useActionState(action, NOTHING_YET);
  return (
    <form action={formAction} className="row" style={{ gap: 6 }}>
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <button type="submit" className={className} disabled={pending}>
        {icon ? <Icon name={icon} size={16} /> : null}
        {pending ? busy : label}
      </button>
      {state.error || state.notice ? (
        <span className={state.error ? 'err small' : 'small muted'} role={state.error ? 'alert' : 'status'}>
          {state.error ?? state.notice}
        </span>
      ) : null}
    </form>
  );
}
