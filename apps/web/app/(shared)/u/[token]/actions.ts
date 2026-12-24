'use server';

import { unsubscribePath } from '@cq/core';
import { redirect } from 'next/navigation';
import { setReportEmails } from '../../../../lib/reports/emails';

/** The reader's own say, from the page's button; it works without a script too. */
export async function changeReportEmails(token: string, on: boolean): Promise<void> {
  const problem = await setReportEmails(token, on);
  if (problem) throw new Error(`Could not change a reader’s report emails: ${problem}`);
  redirect(unsubscribePath(token));
}
