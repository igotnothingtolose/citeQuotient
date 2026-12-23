import { text } from '../auth/input';
import type { BrandRow, RivalDomainRow } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import {
  clientOf,
  fetchTrackedBrands,
  nameItems,
  ownerOf,
  sameName,
  sharedName,
  type NameItem,
  type TrackedBrand,
} from './aliases';
import { refused, type Done, type Failure } from './flows';
import { isUuid } from './ids';
import { WORKSPACE_MESSAGES } from './messages';
import { SINGLE_LINE, readAliases, record, type SetupAliasDraft } from './setup';

/*
 * A project's rivals after setup (step 11; F4-07, F4-09, F4-12): Project setup's Rivals card and the
 * new-brand queue. A rival's website is saved from its accepted check only, and the database holds a
 * project to 5 rivals however one is added (S11-11). Adding or removing one has step 05 read the
 * project's past answers again, step 06 recompute their weeks, and the database date the change.
 */

/** A rival's website, or the page of its product that competes. */
export type RivalSite = Pick<RivalDomainRow, 'id' | 'domain' | 'product_path'>;

/** A brand kept apart from the one it is a product of (section 4.5). */
export interface ProductItem {
  readonly id: string;
  readonly name: string;
  readonly names: readonly NameItem[];
}

/** A rival as the Rivals card lists it. */
export interface RivalItem extends ProductItem {
  readonly sites: readonly RivalSite[];
  readonly products: readonly ProductItem[];
  /** It came with a file, as the demo projects' did, so the limit of 5 leaves it out. */
  readonly imported: boolean;
}

/** The websites of a project's rivals, by brand. */
export async function fetchRivalWebsites(
  supabase: AppSupabase,
  rivals: readonly Pick<BrandRow, 'id'>[],
): Promise<Map<string, RivalSite[]>> {
  const sites = new Map<string, RivalSite[]>();
  if (rivals.length === 0) return sites;
  const { data, error } = await supabase
    .from('rival_domains')
    .select('id, brand_id, domain, product_path')
    .in(
      'brand_id',
      rivals.map((rival) => rival.id),
    )
    .order('domain');
  if (error) throw new Error(`Could not read rival websites: ${error.message}`);
  for (const { brand_id, ...site } of data) sites.set(brand_id, [...(sites.get(brand_id) ?? []), site]);
  return sites;
}

/** The products kept apart from a brand. */
export const productsOf = (brands: readonly TrackedBrand[], brandId: string): ProductItem[] =>
  brands
    .filter((brand) => brand.parent_brand_id === brandId)
    .map((brand) => ({ id: brand.id, name: brand.name, names: nameItems(brand) }));

export const topRivals = (brands: readonly TrackedBrand[]): TrackedBrand[] =>
  brands.filter((brand) => brand.role === 'rival' && brand.parent_brand_id === null);

export function rivalItems(
  brands: readonly TrackedBrand[],
  sites: ReadonlyMap<string, readonly RivalSite[]>,
): RivalItem[] {
  return topRivals(brands).map((rival) => ({
    id: rival.id,
    name: rival.name,
    names: nameItems(rival),
    sites: sites.get(rival.id) ?? [],
    products: productsOf(brands, rival.id),
    imported: rival.source === 'import',
  }));
}

// Changing the list ---------------------------------------------------------------------------------

/** A rival as the card or the queue sends it. */
export interface RivalDraft {
  readonly name: string;
  /** Its website's accepted check; null for a name from the queue, which needs no website. */
  readonly requestId: string | null;
  readonly aliases: readonly SetupAliasDraft[];
}

export async function addRival(
  supabase: AppSupabase,
  workspaceId: string,
  projectId: unknown,
  draft: unknown,
): Promise<Done<{ name: string }> | Failure> {
  if (!isUuid(projectId)) return { ok: false, error: WORKSPACE_MESSAGES.projectNotFound };
  const row = record(draft);
  const name = SINGLE_LINE(text(row?.name), 120);
  if (!row || !name) return { ok: false, error: WORKSPACE_MESSAGES.rivalName };
  const aliases = readAliases(row.aliases);
  const requestId = row.requestId ?? null;
  if (!aliases || (requestId !== null && !isUuid(requestId)))
    return { ok: false, error: WORKSPACE_MESSAGES.setupInvalid };

  const brands = await fetchTrackedBrands(supabase, workspaceId, projectId);
  if (!clientOf(brands)) return { ok: false, error: WORKSPACE_MESSAGES.projectNotFound };
  for (const asked of [name, ...aliases.map((alias) => alias.alias)]) {
    const owner = ownerOf(brands, asked);
    if (!owner) continue;
    // A rival from the new-brand queue has no website yet, and this is where people look to add it.
    const website = requestId !== null && owner.role === 'rival' && sameName(asked, owner.name);
    return {
      ok: false,
      error: `${sharedName(asked, owner)}${website ? ' To give it this website, choose Edit beside its name.' : ''}`,
    };
  }

  const { error } = await supabase.rpc('add_rival', {
    p_project_id: projectId,
    p_name: name,
    p_request_id: requestId,
    p_aliases: aliases,
  });
  if (error) return refused(error, 'Adding a rival');
  return { ok: true, name };
}

/** Gives a rival a website, from its accepted check. */
export async function addRivalSite(
  supabase: AppSupabase,
  input: { brandId: unknown; requestId: unknown },
): Promise<Done | Failure> {
  if (!isUuid(input.brandId)) return { ok: false, error: WORKSPACE_MESSAGES.rivalNotFound };
  if (!isUuid(input.requestId)) return { ok: false, error: WORKSPACE_MESSAGES.setupUnchecked };
  const { error } = await supabase.rpc('add_rival_site', {
    p_brand_id: input.brandId,
    p_request_id: input.requestId,
  });
  if (error) return refused(error, 'Adding a rival’s website');
  return { ok: true };
}

export async function removeRivalSite(
  supabase: AppSupabase,
  workspaceId: string,
  input: { siteId: unknown },
): Promise<Done<{ domain: string }> | Failure> {
  if (!isUuid(input.siteId)) return { ok: false, error: WORKSPACE_MESSAGES.rivalNotFound };
  const { data, error } = await supabase
    .from('rival_domains')
    .delete()
    .eq('id', input.siteId)
    .eq('workspace_id', workspaceId)
    .select('domain');
  if (error) return refused(error, 'Removing a rival’s website');
  const removed = data[0];
  if (!removed) return { ok: false, error: WORKSPACE_MESSAGES.rivalNotFound };
  return { ok: true, domain: removed.domain };
}

/**
 * Stops tracking a rival, or a product kept apart from any brand. Its names, websites and stored
 * numbers go with it; the client itself cannot be removed here.
 */
export async function removeBrand(
  supabase: AppSupabase,
  workspaceId: string,
  input: { projectId: unknown; brandId: unknown },
): Promise<Done<{ name: string; product: boolean }> | Failure> {
  if (!isUuid(input.projectId) || !isUuid(input.brandId))
    return { ok: false, error: WORKSPACE_MESSAGES.rivalNotFound };
  const { data, error } = await supabase
    .from('brands')
    .delete()
    .eq('id', input.brandId)
    .eq('project_id', input.projectId)
    .eq('workspace_id', workspaceId)
    .or('role.eq.rival,parent_brand_id.not.is.null')
    .select('name, parent_brand_id');
  if (error) return refused(error, 'Removing a rival');
  const removed = data[0];
  if (!removed) return { ok: false, error: WORKSPACE_MESSAGES.rivalNotFound };
  return { ok: true, name: removed.name, product: removed.parent_brand_id !== null };
}

// What the card says --------------------------------------------------------------------------------

const UPDATING = 'Past answers are being updated; the numbers follow.';

export const rivalAddedNotice = (name: string): string => `${name} is now a rival. ${UPDATING}`;

export const siteAddedNotice = `Website saved. ${UPDATING}`;

export const siteRemovedNotice = (domain: string): string =>
  `${domain} no longer counts as the rival’s own site. ${UPDATING}`;

export const brandRemovedNotice = (removed: { name: string; product: boolean }): string =>
  removed.product
    ? `${removed.name} is no longer kept apart. ${UPDATING}`
    : `${removed.name} is no longer a rival. ${UPDATING}`;
