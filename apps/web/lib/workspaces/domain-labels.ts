import { SOURCE_SUBTYPES, type CitationClass, type ClassifiedBy, type SourceSubtype } from '@cq/core';
import type { BrandRow, CitedDomainRow, DomainLabelRow, ExtractionRecomputeRow } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import { refused, type Done, type Failure } from './flows';
import { isUuid } from './ids';
import { WORKSPACE_MESSAGES } from './messages';

/*
 * Domain labels (step 09 section 4.6; F3-14): the project's own word on how a cited domain counts.
 * A label overrides every rule of step 05's classification for the domain and its subdomains: a
 * rival that is also a partner, a site that is really a marketplace, or an own or rival domain the
 * project did not list. Writing one files a request for step 05's worker to classify the project's
 * past answers again (the label table's trigger), and the answers it changes ask step 06 for their
 * weeks' metrics, so citation rate and source mix stay consistent everywhere. Labels are written
 * with the person's own session: members of the workspace may label (SP-05).
 */

/** The label a person picks: a class, with the rival or the third-party sub-type. */
export interface LabelChoice {
  readonly class: CitationClass;
  readonly brandId: string | null;
  readonly subtype: SourceSubtype | null;
}

export const SUBTYPE_WORDS: Readonly<Record<SourceSubtype, string>> = {
  review_site: 'review site',
  news: 'news',
  directory: 'directory',
  marketplace: 'marketplace',
};

/** Which rule decided a domain's class, in words (the card's "Why"). */
export const CLASSIFIED_BY_WORDS: Readonly<Record<ClassifiedBy, string>> = {
  label: 'Your label',
  own_domain: 'Project domain',
  rival_domain: 'Rival domain',
  community_list: 'Community list',
  source_list: 'Known sites list',
  learned: 'Classified on first sight, kept for every project',
  profile: 'Business profile',
  default: 'On no list: third party',
};

/** `cited_domains` lists at most this many sites, the most cited first. */
export const CITED_DOMAINS_LIMIT = 500;

const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/**
 * A domain as typed or pasted ("https://www.PipeLoop.com/pricing", "blog.corvana.com") as labels
 * store it: the host, in lower case, without "www."; null for anything that is not a domain.
 */
export function parseLabelDomain(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const typed = value.trim().toLowerCase();
  if (typed === '' || typed.length > 300 || /\s/.test(typed)) return null;
  let host: string;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(typed) ? typed : `https://${typed}`).hostname;
  } catch {
    return null;
  }
  const bare = host.replace(/\.$/, '').replace(/^www\./, '');
  return bare.length <= 253 && DOMAIN.test(bare) ? bare : null;
}

/**
 * The value of the label picker: "own", "community", "third_party", "third_party:news" or
 * "rival:{brand id}", the rival one of the project's own.
 */
export function parseLabelChoice(value: unknown, rivalIds: readonly string[]): LabelChoice | null {
  if (typeof value !== 'string') return null;
  const [kind, detail = null] = value.split(/:(.*)/s);
  switch (kind) {
    case 'own':
    case 'community':
      return detail === null ? { class: kind, brandId: null, subtype: null } : null;
    case 'third_party':
      if (detail === null) return { class: 'third_party', brandId: null, subtype: null };
      return (SOURCE_SUBTYPES as readonly string[]).includes(detail)
        ? { class: 'third_party', brandId: null, subtype: detail as SourceSubtype }
        : null;
    case 'rival':
      return detail !== null && isUuid(detail) && rivalIds.includes(detail.toLowerCase())
        ? { class: 'rival', brandId: detail.toLowerCase(), subtype: null }
        : null;
    default:
      return null;
  }
}

/** The picker's value for a label or a classification. */
export function choiceValue(choice: {
  readonly class: CitationClass;
  readonly brandId: string | null;
  readonly subtype: SourceSubtype | null;
}): string {
  if (choice.class === 'rival') return `rival:${choice.brandId ?? ''}`;
  if (choice.class === 'third_party' && choice.subtype) return `third_party:${choice.subtype}`;
  return choice.class;
}

/** A class in words: "Own", "Rival · PipeLoop", "Community", "Third party · review site". */
export function classWords(
  choice: {
    readonly class: CitationClass;
    readonly brandId: string | null;
    readonly subtype: SourceSubtype | null;
  },
  brandName: (id: string) => string | undefined,
): string {
  switch (choice.class) {
    case 'own':
      return 'Own';
    case 'rival': {
      const name = choice.brandId ? brandName(choice.brandId) : undefined;
      return name ? `Rival · ${name}` : 'Rival';
    }
    case 'community':
      return 'Community';
    case 'third_party':
      return choice.subtype ? `Third party · ${SUBTYPE_WORDS[choice.subtype]}` : 'Third party';
  }
}

export interface DomainLabels {
  readonly workspaceId: string;
  readonly brands: readonly Pick<BrandRow, 'id' | 'name' | 'role'>[];
  readonly labels: readonly DomainLabelRow[];
  readonly cited: readonly CitedDomainRow[];
  /** The latest request to classify the past answers again, if any. */
  readonly recompute: ExtractionRecomputeRow | null;
}

/** Everything the Domain labels card shows; null when the project is not the caller's. */
export async function fetchDomainLabels(
  supabase: AppSupabase,
  projectId: string,
): Promise<DomainLabels | null> {
  const project = await supabase
    .from('projects')
    .select('id, workspace_id')
    .eq('id', projectId)
    .maybeSingle();
  if (project.error) throw new Error(`Could not read the project: ${project.error.message}`);
  if (!project.data) return null;
  const [brands, labels, cited, recompute] = await Promise.all([
    supabase.from('brands').select('id, name, role').eq('project_id', projectId).order('name'),
    supabase.from('project_domain_labels').select('*').eq('project_id', projectId).order('domain'),
    supabase.rpc('cited_domains', { p_project_id: projectId }),
    supabase
      .from('extraction_recomputes')
      .select('*')
      .eq('project_id', projectId)
      .order('requested_at', { ascending: false })
      .limit(1),
  ]);
  if (brands.error) throw new Error(`Could not read brands: ${brands.error.message}`);
  if (labels.error) throw new Error(`Could not read domain labels: ${labels.error.message}`);
  if (cited.error) throw new Error(`Could not read cited domains: ${cited.error.message}`);
  if (recompute.error) throw new Error(`Could not read recomputes: ${recompute.error.message}`);
  return {
    workspaceId: project.data.workspace_id,
    brands: brands.data,
    labels: labels.data,
    cited: cited.data,
    recompute: recompute.data[0] ?? null,
  };
}

export type LabelOutcome = Done<{
  readonly domain: string;
  readonly words: string;
  readonly removed: boolean;
}>;

/** Labels a domain for one of the workspace's projects, or changes its label. */
export async function setDomainLabel(
  supabase: AppSupabase,
  workspaceId: string,
  input: { projectId: unknown; domain: unknown; choice: unknown },
): Promise<LabelOutcome | Failure> {
  if (!isUuid(input.projectId)) return { ok: false, error: WORKSPACE_MESSAGES.projectNotFound };
  const domain = parseLabelDomain(input.domain);
  if (!domain) return { ok: false, error: WORKSPACE_MESSAGES.labelDomain };
  const known = await fetchDomainLabels(supabase, input.projectId.toLowerCase());
  if (!known || known.workspaceId !== workspaceId)
    return { ok: false, error: WORKSPACE_MESSAGES.projectNotFound };
  const rivals = known.brands.filter((brand) => brand.role === 'rival');
  const choice = parseLabelChoice(
    input.choice,
    rivals.map((brand) => brand.id),
  );
  if (!choice) return { ok: false, error: WORKSPACE_MESSAGES.labelChoice };
  const words = classWords(choice, (id) => rivals.find((brand) => brand.id === id)?.name);
  const values = { class: choice.class, brand_id: choice.brandId, subtype: choice.subtype };
  const existing = known.labels.find((label) => label.domain === domain);
  const write = existing
    ? await supabase.from('project_domain_labels').update(values).eq('id', existing.id).select('id')
    : await supabase
        .from('project_domain_labels')
        .insert({
          workspace_id: known.workspaceId,
          project_id: input.projectId.toLowerCase(),
          domain,
          ...values,
        })
        .select('id');
  if (write.error) {
    if (write.error.code === '23505') return { ok: false, error: WORKSPACE_MESSAGES.labelChanged };
    return refused(write.error, 'Labelling a domain');
  }
  if (write.data.length === 0) return { ok: false, error: WORKSPACE_MESSAGES.labelChanged };
  return { ok: true, domain, words, removed: false };
}

/** Removes a label: the domain is classified by step 05's own rules again. */
export async function removeDomainLabel(
  supabase: AppSupabase,
  workspaceId: string,
  input: { projectId: unknown; labelId: unknown },
): Promise<LabelOutcome | Failure> {
  if (!isUuid(input.projectId)) return { ok: false, error: WORKSPACE_MESSAGES.projectNotFound };
  if (!isUuid(input.labelId)) return { ok: false, error: WORKSPACE_MESSAGES.labelChanged };
  const { data, error } = await supabase
    .from('project_domain_labels')
    .delete()
    .eq('id', input.labelId.toLowerCase())
    .eq('project_id', input.projectId.toLowerCase())
    .eq('workspace_id', workspaceId)
    .select('domain');
  if (error) return refused(error, 'Removing a domain label');
  const removed = data[0];
  if (!removed) return { ok: false, error: WORKSPACE_MESSAGES.labelChanged };
  return { ok: true, domain: removed.domain, words: 'its own rules', removed: true };
}

/** What the card says once a label is saved or removed. */
export function labelNotice(outcome: LabelOutcome): string {
  return outcome.removed
    ? `${outcome.domain} is classified by the usual rules again. Past answers are being updated; the numbers follow.`
    : `${outcome.domain} now counts as ${outcome.words}. Past answers are being updated; the numbers follow.`;
}

// What the Domain labels card shows ------------------------------------------------------------------

/** One cited site as it is classified now. */
export interface CitedDomainItem {
  readonly key: string;
  readonly site: string;
  /** "Rival · PipeLoop", "Third party · review site". */
  readonly words: string;
  readonly own: boolean;
  /** Which rule decided it. */
  readonly why: string;
  readonly answers: number;
  readonly urls: number;
  /** The picker's value for its class, to start a relabel from. */
  readonly choice: string;
}

/** One of the project's labels. */
export interface DomainLabelItem {
  readonly id: string;
  readonly domain: string;
  readonly words: string;
}

export interface LabelOption {
  readonly value: string;
  readonly label: string;
}

/** Step 05's latest re-classification of past answers. */
export interface RecomputeState {
  readonly running: boolean;
  readonly at: string;
  readonly updated: number | null;
}

export interface DomainLabelsView {
  readonly cited: readonly CitedDomainItem[];
  /** More sites are cited than the list shows. */
  readonly capped: boolean;
  readonly labels: readonly DomainLabelItem[];
  readonly options: readonly LabelOption[];
  readonly recompute: RecomputeState | null;
  /** The domain an evidence card's "Relabel" opened the card with. */
  readonly start: { readonly domain: string; readonly choice: string } | null;
}

export function domainLabelsView(known: DomainLabels, relabel: unknown): DomainLabelsView {
  const name = (id: string) => known.brands.find((brand) => brand.id === id)?.name;
  const client = known.brands.find((brand) => brand.role === 'client');
  const rivals = known.brands.filter((brand) => brand.role === 'rival');
  const choiceOf = (row: { class: CitationClass; brand_id: string | null; subtype: SourceSubtype | null }) =>
    ({ class: row.class, brandId: row.brand_id, subtype: row.subtype }) as const;
  const cited = known.cited.map((row) => ({
    key: [row.site, row.class, row.brand_id ?? '', row.subtype ?? '', row.classified_by].join(' '),
    site: row.site,
    words: classWords(choiceOf(row), name),
    own: row.class === 'own',
    why: CLASSIFIED_BY_WORDS[row.classified_by] ?? row.classified_by,
    answers: Number(row.answers),
    urls: Number(row.urls),
    choice: choiceValue(choiceOf(row)),
  }));
  const labels = known.labels.map((label) => ({
    id: label.id,
    domain: label.domain,
    words: classWords(choiceOf(label), name),
  }));
  const options: LabelOption[] = [
    { value: 'own', label: client ? `Own (${client.name})` : 'Own' },
    ...rivals.map((rival) => ({ value: `rival:${rival.id}`, label: `Rival · ${rival.name}` })),
    { value: 'community', label: 'Community' },
    { value: 'third_party', label: 'Third party' },
    ...SOURCE_SUBTYPES.map((subtype) => ({
      value: `third_party:${subtype}`,
      label: `Third party · ${SUBTYPE_WORDS[subtype]}`,
    })),
  ];
  const latest = known.recompute;
  const recompute = latest
    ? {
        running: latest.finished_at === null,
        at: latest.finished_at ?? latest.requested_at,
        updated: latest.extractions_updated,
      }
    : null;
  const domain = parseLabelDomain(relabel);
  const labelled = known.labels.find((label) => label.domain === domain);
  const start = domain
    ? {
        domain,
        choice: labelled
          ? choiceValue(choiceOf(labelled))
          : (cited.find((row) => row.site === domain)?.choice ?? 'third_party'),
      }
    : null;
  return { cited, capped: cited.length >= CITED_DOMAINS_LIMIT, labels, options, recompute, start };
}
