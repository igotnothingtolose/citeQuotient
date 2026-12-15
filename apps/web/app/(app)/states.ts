import type { InviteOutcome, WorkspaceField } from '../../lib/workspaces/flows';

/**
 * What each workspace form shows after its Server Action answers. Every form starts from `{}`.
 * (A 'use server' file may export only async functions, so these live here.)
 */

export interface FormState {
  readonly error?: string;
  /** A confirmation to announce, such as "Invite resent". */
  readonly notice?: string;
}

export interface WorkspaceFormState extends FormState {
  readonly fields?: Partial<Record<WorkspaceField, string>>;
  readonly values?: { readonly type: string; readonly name: string; readonly country: string };
}

export interface InviteFormState extends FormState {
  readonly fields?: { readonly emails?: string; readonly role?: string };
  readonly outcomes?: readonly InviteOutcome[];
  /** What was typed and chosen, shown again after an error. */
  readonly emails?: string;
  readonly role?: 'admin' | 'member';
}
