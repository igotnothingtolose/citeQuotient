'use client';

import { useSyncExternalStore } from 'react';
import { formatDate, formatDateTime } from '../../../lib/format';

const LOCAL = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZoneName: 'short',
});

const LOCAL_DAY = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });

const never = () => () => undefined;

/**
 * A moment in the viewer's own time zone (step 08 section 4.8: stored in UTC, shown in the viewer's
 * zone). The server knows no zone, so the page first shows UTC, labelled, and the browser swaps in
 * local time as it hydrates.
 */
export function LocalTime({
  iso,
  day = false,
}: {
  iso: string;
  /** The day alone, as "Tue, 22 Dec". */ day?: boolean;
}) {
  const local = useSyncExternalStore(
    never,
    () => (day ? LOCAL_DAY : LOCAL).format(new Date(iso)),
    () => null,
  );
  return <time dateTime={iso}>{local ?? (day ? formatDate(iso) : formatDateTime(iso))}</time>;
}
