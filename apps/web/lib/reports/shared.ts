import { clientReportPdfObjectKey } from '@cq/adapters/storage';
import { MARKET_TIME_ZONES, reportLinkPath } from '@cq/core';
import {
  clientReportBranding,
  longDay,
  reportFileName,
  type ClientReportBranding,
  type ReportSender,
} from '@cq/reports';
import { PRODUCT } from '@cq/ui/brand';
import { isClientLinkToken } from '../evidence/shared';
import { attachment, storedPdf, toPage } from '../pdf';
import type { ReadableFiles } from '../storage';
import type { AgencyCard, SharedReport } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';

/*
 * What a client reaches without an account (step 13; F6-10, F6-12, F6-14): a report behind its link,
 * its PDF, and the way out of its emails. The database checks every token; nothing here compares one.
 */

/** The agency's own look today, for a page that shows no frozen report: a stopped link, an email's page. */
export function agencyBranding(agency: AgencyCard): ClientReportBranding {
  const branding: ReportSender | null = agency.branding && {
    ...agency.branding,
    sender_name: null,
    reply_to: agency.contact,
  };
  return clientReportBranding({
    whiteLabel: agency.white_label,
    workspaceName: agency.name,
    branding,
    ownerEmail: agency.contact,
    // Named on our own plans alone; a page like this sells nothing, so it needs no address.
    product: { name: PRODUCT.name, url: '' },
  });
}

/** Whom a reader deals with: the agency as it calls itself, or on our own plans the workspace's name. */
export const agencyName = (agency: AgencyCard): string =>
  agency.white_label ? agencyBranding(agency).name : agency.name;

/** Today in a time zone, as `YYYY-MM-DD`. */
const dayIn = (timeZone: string, at: Date): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    at,
  );

/**
 * "1 December 2026", the day a report went out, as its market counts days: its schedule's day, or the day
 * somebody let it out when that came later. Null while it is a draft.
 */
export function sentOn(shared: SharedReport & { state: 'live' }): string | null {
  if (shared.draft || shared.released_at === null) return null;
  const released = dayIn(MARKET_TIME_ZONES[shared.report.market], new Date(shared.released_at));
  return longDay(shared.send_on !== null && shared.send_on > released ? shared.send_on : released);
}

/** The report behind a link; null when there is none to open, without asking about a malformed address. */
export async function readSharedReport(supabase: AppSupabase, token: string): Promise<SharedReport | null> {
  if (!isClientLinkToken(token)) return null;
  const { data, error } = await supabase.rpc('shared_report', { p_token: token });
  if (error) throw new Error(`Could not read the shared report: ${error.message}`);
  return data;
}

/** The PDF of a monthly report, for whoever holds its link (F6-10). No view is counted. */
export async function sharedReportPdf(
  supabase: AppSupabase,
  agency: string,
  token: string,
  store: ReadableFiles | null,
): Promise<Response> {
  const shared = await readSharedReport(supabase, token);
  if (shared?.state !== 'live' || shared.pdf !== 'ready') return toPage(reportLinkPath(agency, token));
  return storedPdf(
    store,
    clientReportPdfObjectKey(token),
    attachment(reportFileName(shared.report), 'AI visibility report.pdf'),
  );
}
