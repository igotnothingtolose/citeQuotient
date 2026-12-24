/** What every template returns: a one-line subject, and the same message as HTML and as text. */
export interface EmailContent {
  readonly subject: string;
  readonly html: string;
  readonly text: string;
}

const ENTITIES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Text placed in HTML, attribute values included. Names and workspace names are typed by people. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => ENTITIES[character] ?? character);
}

/** Collapses line breaks, tabs and runs of spaces, for subjects and for names inside a sentence. */
export function oneLine(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

/** "Alder Academy, Brightpath and Corvana CRM". */
export const listWords = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
