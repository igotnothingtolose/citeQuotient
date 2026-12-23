import type { TrackedBrand } from '@cq/extraction';
import type { SourceBrands, SourcePage } from '../src/page-check';

/** The acceptance fixtures' client and rivals (step 12 section 5). */

export const brand = (
  id: string,
  name: string,
  role: 'client' | 'rival' = 'rival',
  aliases: TrackedBrand['aliases'] = [],
): TrackedBrand => ({ id, name, role, aliases });

export const CORVANA = brand('corvana', 'Corvana CRM', 'client', [{ alias: 'Corvana' }]);

export const BRANDS: SourceBrands = {
  client: [CORVANA],
  domains: ['corvana.com', 'corvana.in'],
  rivals: [brand('pipeloop', 'PipeLoop'), brand('briskly', 'Briskly'), brand('salesmint', 'Salesmint')],
  others: ['Ledgerly'],
};

export const sourcePage = (text: string | null, extra: Partial<SourcePage> = {}): SourcePage => ({
  url: 'https://bestcrmguide.in/top-crm-india',
  finalUrl: null,
  status: 'ok',
  reason: null,
  title: 'Top 10 CRM tools for Indian SMEs',
  text,
  otherText: null,
  jsonLd: [],
  truncated: false,
  community: false,
  ...extra,
});
