'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Icon } from './icons';

/**
 * The prototype's drawer on a native <dialog>: one item of a list, over the right of the page. The
 * address says which item is open, so a link opens it and Back closes it; closing it, by its button,
 * Escape or a click beside it, goes to `closeHref`.
 */
export function Drawer({
  eyebrow,
  title,
  sub,
  closeHref,
  children,
}: {
  eyebrow?: ReactNode;
  title: string;
  sub?: ReactNode;
  closeHref: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pressedBeside = useRef(false);
  const titleId = useId();
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog
      ref={dialogRef}
      className="drawer"
      aria-labelledby={titleId}
      // A dialog opened inside the drawer closes here too: React passes its event on.
      onClose={(event) => {
        if (event.target === event.currentTarget) router.replace(closeHref, { scroll: false });
      }}
      // The drawer's content covers it, so a click on the element itself is one beside the drawer. So
      // is text selected inside and let go beside it, which must not close what somebody is copying from.
      onPointerDown={(event) => {
        pressedBeside.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (pressedBeside.current && event.target === event.currentTarget) event.currentTarget.close();
      }}
    >
      <div className="drawer-h">
        <div style={{ flex: 1, minWidth: 0 }}>
          {eyebrow ? <div className="small muted">{eyebrow}</div> : null}
          <h2 id={titleId}>{title}</h2>
          {sub ? <p className="small muted mt8">{sub}</p> : null}
        </div>
        <button
          type="button"
          className="iconbtn"
          aria-label="Close"
          onClick={() => dialogRef.current?.close()}
        >
          <Icon name="x" size={20} />
        </button>
      </div>
      <div className="drawer-b">{children}</div>
    </dialog>
  );
}
