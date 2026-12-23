import type { ReactNode } from 'react';
import type { FormState } from '../states';
import { Icon } from './icons';

/** The prototype's page head: optional eyebrow, title, a line under it, and actions on the right. */
export function PageHead({
  title,
  sub,
  eyebrow,
  actions,
}: {
  title: ReactNode;
  sub?: ReactNode;
  eyebrow?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="ph">
      <div className="t">
        {eyebrow ? <div className="eyebrow">{eyebrow}</div> : null}
        <h1>{title}</h1>
        {sub ? <p className="sub">{sub}</p> : null}
      </div>
      {actions ? <div className="acts">{actions}</div> : null}
    </div>
  );
}

/** An empty section: what will appear here, said plainly rather than shown as zeros (SP-35). */
export function Empty({
  title,
  children,
  actions,
}: {
  title: string;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="empty">
      <h3>{title}</h3>
      <p>{children}</p>
      {actions ? (
        <div className="row mt16" style={{ justifyContent: 'center' }}>
          {actions}
        </div>
      ) : null}
    </div>
  );
}

/** A page this role cannot open. The navigation hides it; the database refuses its data either way. */
export function NoAccess({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="wrap">
      <PageHead title={title} />
      <div className="card">
        <Empty title="You don’t have access to this page">{children}</Empty>
      </div>
    </div>
  );
}

/** A banner with the prototype's icon on the left. */
export function Notice({
  tone,
  icon,
  children,
  action,
}: {
  tone: 'info' | 'warn' | 'bad' | 'acc';
  icon: 'info' | 'warn' | 'clock' | 'check' | 'refresh';
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className={`banner ${tone}`}>
      <Icon name={icon} />
      <div className="t">{children}</div>
      {action}
    </div>
  );
}

/** How a form went: the refusal, or what changed. */
export function Outcome({ state }: { state: FormState }) {
  if (state.error)
    return (
      <div className="banner bad mt12" role="alert">
        <div className="t">{state.error}</div>
      </div>
    );
  if (state.notice)
    return (
      <div className="banner info mt12" role="status">
        <Icon name="info" />
        <div className="t">{state.notice}</div>
      </div>
    );
  return null;
}
