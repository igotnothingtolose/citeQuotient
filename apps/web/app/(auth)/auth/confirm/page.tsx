import type { Metadata } from 'next';
import { parseLinkType, parseTokenHash } from '../../../../lib/auth/flows';
import { first } from '../../params';
import { ConfirmLink } from './confirm-link';

export const metadata: Metadata = { title: 'Continue' };

/**
 * Where our email links land (decision S03-16). Opening the link changes nothing: mail scanners
 * open links before people do. The person presses Continue, which checks the token and signs them
 * in, so a link still works after a scanner has looked at it.
 */
export default async function ConfirmPage(props: PageProps<'/auth/confirm'>) {
  const params = await props.searchParams;
  const tokenHash = parseTokenHash(first(params.token_hash));
  const type = parseLinkType(first(params.type));
  return <ConfirmLink tokenHash={tokenHash} type={type} />;
}
