import { createHash } from 'node:crypto';
import { metricProject, otherBrandNames, projectForExtraction, type Db } from '@cq/db/pipeline';
import { sentenceName, type SheetFact, type SourceBrands } from '@cq/source-gaps';

/** A project as source gaps read it: whom to look for on a page, and what the client says of itself. */
export interface SourceProject {
  readonly projectId: string;
  readonly client: {
    readonly id: string;
    readonly name: string;
    /** As a sentence uses it: "Corvana" for Corvana CRM. */
    readonly short: string;
  };
  readonly brands: SourceBrands;
  /** The facts a person entered or confirmed. */
  readonly facts: readonly SheetFact[];
  /** Says which names a page was searched for: another rival or alias makes another key. */
  readonly key: string;
}

/** Null when the project has gone or has no client brand. */
export async function sourceProject(db: Db, projectId: string): Promise<SourceProject | null> {
  const [project, metrics] = await Promise.all([
    projectForExtraction(db, projectId),
    metricProject(db, projectId),
  ]);
  const clientId = metrics?.clientBrandId;
  const client = project?.brands.find((brand) => brand.id === clientId);
  if (!project || !client) return null;
  const ignored = new Set(project.ignored.map(({ name }) => name.toLowerCase()));
  const others = await otherBrandNames(db, projectId);
  const brands: SourceBrands = {
    // The client itself, then its sub-brands.
    client: [client, ...project.brands.filter((brand) => brand.role === 'client' && brand !== client)],
    domains: project.ownDomains,
    rivals: project.brands.filter((brand) => brand.role === 'rival'),
    others: others.filter((name) => !ignored.has(name.toLowerCase())),
  };
  return {
    projectId,
    client: {
      id: client.id,
      name: client.name,
      short: sentenceName(
        client.name,
        client.aliases.map(({ alias }) => alias),
      ),
    },
    brands,
    facts: project.facts,
    key: brandsKey(brands),
  };
}

/**
 * The brands a verdict hangs on: the client and its rivals, by every name, with the client's domains.
 * Names nobody tracks are listed beside a rival and decide nothing, so they do not count.
 */
function brandsKey({ client, domains, rivals }: SourceBrands): string {
  const names = (list: SourceBrands['client']) =>
    list.map(({ id, name, aliases }) => [
      id,
      name,
      aliases.map(({ alias, matchCase, contextWords }) => [
        alias,
        matchCase ?? false,
        [...(contextWords ?? [])].sort(),
      ]),
    ]);
  return createHash('sha256')
    .update(JSON.stringify([names(client), [...domains].sort(), names(rivals)]))
    .digest('hex');
}

/** The key of a page a model should have been asked about when there was none to ask. */
export const unasked = (key: string): string => `${key}:unasked`;

/** The keys that count as searched for today's names: without a model, asking again would change nothing. */
export const settledKeys = (key: string, canAsk: boolean): string[] => (canAsk ? [key] : [key, unasked(key)]);
