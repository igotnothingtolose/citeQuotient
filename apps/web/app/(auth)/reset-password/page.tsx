import type { Metadata } from 'next';
import { requireUser } from '../../../lib/auth/session';
import { NewPassword } from './new-password';

export const metadata: Metadata = { title: 'Choose a new password' };

/** Reached through a password-reset link, which signs the person in first. */
export default async function ResetPasswordPage() {
  const user = await requireUser('/reset-password');
  return <NewPassword email={user.email} />;
}
