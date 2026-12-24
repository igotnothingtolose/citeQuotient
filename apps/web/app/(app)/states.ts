import type { LimitKind } from '@cq/core';
import type { InviteOutcome, WorkspaceField } from '../../lib/workspaces/flows';
import type { SetupAnswer } from '../../lib/workspaces/setup';

/**
 * What each workspace form shows after its Server Action answers. Every form starts from `{}`.
 * (A 'use server' file may export only async functions, so these live here.)
 */

export interface FormState {
  readonly error?: string;
  /** A confirmation to announce, such as "Invite resent". */
  readonly notice?: string;
}

/** The founders' workspace forms on /admin (step 07 section 4.6): what was typed comes back with a refusal. */
export interface AdminFormState extends FormState {
  /** The field the refusal is about. */
  readonly field?: string;
  readonly values?: Readonly<Record<string, string>>;
}

/** A live view's passcode, given back once, as it is set: only its hash is kept (step 13; F6-12). */
export interface ViewPasscodeState extends FormState {
  readonly passcode?: string;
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

/** Guided setup's requests to the worker: the new request's id, or why it was not filed. */
export interface SetupFiledState extends FormState {
  readonly id?: string;
}

export interface SetupAnswersState extends FormState {
  readonly answers?: readonly SetupAnswer[];
}

/** "Start tracking": the new project, or why not, with the plan limit it ran into (F8-08). */
export interface SetupSavedState extends FormState {
  readonly projectId?: string;
  readonly limit?: LimitKind;
}

/** A started audit, or today's earlier one that answers it; or why not, with the limit it ran into. */
export interface AuditStartedState extends FormState {
  readonly auditId?: string;
  readonly reused?: boolean;
  readonly limit?: LimitKind | undefined;
}
