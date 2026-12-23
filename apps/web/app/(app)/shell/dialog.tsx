'use client';

import { useActionState, useEffect, useId, useRef, type ReactNode, type RefObject } from 'react';
import type { FormState } from '../states';
import { Icon, type IconName } from './icons';

/** The prototype's modal on a native <dialog>: focus stays inside, Escape closes it. */
export function Modal({
  dialogRef,
  title,
  children,
  footer,
  wide = false,
  onClose,
}: {
  dialogRef: RefObject<HTMLDialogElement | null>;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  /** For a form with more than a few fields. */
  wide?: boolean;
  /** However it closed: its buttons, Escape or the page. */
  onClose?: () => void;
}) {
  const titleId = useId();
  return (
    <dialog
      ref={dialogRef}
      className={wide ? 'modal wide' : 'modal'}
      aria-labelledby={titleId}
      onClose={onClose}
    >
      <div className="modal-h">
        <h3 id={titleId}>{title}</h3>
        <button
          type="button"
          className="iconbtn"
          aria-label="Close"
          onClick={() => dialogRef.current?.close()}
        >
          <Icon name="x" size={20} />
        </button>
      </div>
      <div className="modal-b">{children}</div>
      {footer ? <div className="modal-f">{footer}</div> : null}
    </dialog>
  );
}

const NOTHING_YET: FormState = {};

/**
 * A button that asks before it acts: "Remove Ravi?", "Cancel this invite?". The form posts the
 * given hidden fields to a Server Action; an error shows in the dialog, a notice next to the button.
 */
export function ConfirmButton({
  action,
  fields,
  label,
  className = 'btn sm ghost',
  icon,
  title,
  text,
  confirm,
  danger = false,
}: {
  action: (previous: FormState, formData: FormData) => Promise<FormState>;
  fields: Readonly<Record<string, string>>;
  label: string;
  className?: string;
  icon?: IconName;
  title: string;
  text: ReactNode;
  confirm: string;
  danger?: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, NOTHING_YET);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const formId = useId();
  useEffect(() => {
    if (state.notice) dialogRef.current?.close();
  }, [state]);
  return (
    <>
      <button type="button" className={className} onClick={() => dialogRef.current?.showModal()}>
        {icon ? <Icon name={icon} size={16} /> : null}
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
              Keep it
            </button>
            <button
              type="submit"
              form={formId}
              className={danger ? 'btn danger' : 'btn pri'}
              disabled={pending}
            >
              {confirm}
            </button>
          </>
        }
      >
        <form id={formId} action={formAction}>
          {Object.entries(fields).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <div>{text}</div>
          {state.error ? (
            <div className="banner bad mt12" role="alert">
              <div className="t">{state.error}</div>
            </div>
          ) : null}
        </form>
      </Modal>
    </>
  );
}
