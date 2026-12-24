'use client';

import { startTransition, useActionState, useEffect, useRef, useState, type FormEvent } from 'react';
import type { FormState } from '../../../../../states';

export const NOTHING_YET: FormState = {};

/** Sends a form by hand: React empties one after its action, and a refusal must not lose what was typed. */
export const sendForm =
  (send: (form: FormData) => void) =>
  (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    startTransition(() => send(form));
  };

/** A dialog around one form: it closes when what it sent went through, and says why when it did not. */
export function useFormDialog(action: (previous: FormState, form: FormData) => Promise<FormState>) {
  const [state, send, pending] = useActionState(action, NOTHING_YET);
  // What was said before it was opened: an old refusal is not shown again.
  const [before, setBefore] = useState(state);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (state.notice) dialog.current?.close();
  }, [state]);
  return {
    dialog,
    pending,
    submit: sendForm(send),
    open: () => {
      setBefore(state);
      dialog.current?.showModal();
    },
    close: () => dialog.current?.close(),
    notice: state.notice,
    error: state === before ? undefined : state.error,
  };
}
