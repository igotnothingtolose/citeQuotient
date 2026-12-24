import { ENGINE_NAMES, listWords, plural } from '@cq/audit';
import type { AlertTelling } from '@cq/core';
import { engineOf, type Finding } from './finding';
import { byImportance } from './order';
import { alertWords, capital, type AlertLink } from './words';

/**
 * One message for everything a reader is told at once (F7-05): a project's alerts of a check together,
 * and the projects of an agency together as a digest. The same content becomes an email and a Slack
 * message, so the two never say different things.
 */

export interface AlertToTell {
  /** Null for an engine's note, which is the agency's. */
  readonly project: { readonly id: string; readonly name: string } | null;
  readonly finding: Finding;
  readonly told: AlertTelling;
}

export interface MessageItem {
  /** "Corvana CRM · Google AI Mode". */
  readonly head: string;
  readonly text: string;
  readonly ask: string | null;
  readonly links: readonly AlertLink[];
}

export interface AlertMessage {
  readonly subject: string;
  /** "5 alerts for 2 clients: Brindle Pet Foods and Corvana CRM."; null when it is about one of them. */
  readonly intro: string | null;
  readonly items: readonly MessageItem[];
  /** Alerts beyond the ones listed: they are in the inbox. */
  readonly more: number;
  /** How a share-of-voice drop is judged, when there is one. */
  readonly basis: string | null;
}

/** A message lists this many alerts at most: a storm is read in the inbox (F7-09). */
export const MAX_MESSAGE_ITEMS = 20;
/** A digest's first line names this many clients. */
const NAMED_CLIENTS = 6;

export const SOV_BASIS =
  'A share-of-voice drop is judged against the previous 4 checks, with a clustered test and the normal swing from repeat runs.';

/** The clients with their alerts by name, and the engines' notes after them. */
function inOrder(alerts: readonly AlertToTell[]): AlertToTell[] {
  const nameOf = ({ project }: AlertToTell): string => project?.name ?? '';
  return [...alerts].sort(
    (a, b) =>
      Number(a.project === null) - Number(b.project === null) ||
      nameOf(a).localeCompare(nameOf(b)) ||
      byImportance(a.finding, b.finding),
  );
}

/** Puts alerts into one message. `clients`: an agency calls its projects clients. */
export function composeMessage(input: {
  readonly workspace: string;
  readonly alerts: readonly AlertToTell[];
  readonly clients: boolean;
}): AlertMessage {
  const all = inOrder(input.alerts);
  const listed = all
    .slice(0, MAX_MESSAGE_ITEMS)
    .map(({ project, finding, told }) => alertWords(finding, { workspace: input.workspace, project }, told));
  const [first] = listed;
  if (!first) throw new RangeError('a message needs an alert');

  const ofClients = all.flatMap(({ project }) => (project ? [project] : []));
  const names = [...new Map(ofClients.map((project) => [project.id, project.name])).values()];
  const count = `${plural(ofClients.length, 'alert')} for ${plural(names.length, input.clients ? 'client' : 'project')}`;
  let subject = first.subject;
  if (names.length > 1) subject = count;
  else if (ofClients.length > 1) subject = `${names[0]}: ${plural(ofClients.length, 'alert')}`;
  else if (ofClients.length === 0 && all.length > 1) subject = enginesChanged(all);

  const named =
    names.length > NAMED_CLIENTS
      ? [...names.slice(0, NAMED_CLIENTS - 1), `${names.length - NAMED_CLIENTS + 1} more`]
      : names;
  return {
    subject,
    intro: names.length > 1 ? `${count}: ${listWords(named)}.` : null,
    items: listed.map(({ head, text, ask, links }) => ({ head, text: capital(text), ask, links })),
    more: all.length - listed.length,
    basis: all.some(({ finding }) => finding.rule === 'sov_drop') ? SOV_BASIS : null,
  };
}

const enginesChanged = (notes: readonly AlertToTell[]): string => {
  const engines = new Set(notes.flatMap(({ finding }) => engineOf(finding) ?? []));
  return `${listWords([...engines].map((engine) => ENGINE_NAMES[engine]))} changed: share-of-voice alerts held for this check`;
};
