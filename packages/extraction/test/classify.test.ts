import { describe, expect, it } from 'vitest';
import {
  AliasMatcher,
  ProfileMatcher,
  SourceClassifier,
  tokenSimilarity,
  type CitationInput,
  type ProjectSources,
  type TrackedBrand,
} from '../src';
import { categoryBrands, storedAnswers } from './support';

/** F3's fictional sample card (step 09 section 5): Corvana is the client. */
const BRANDS: TrackedBrand[] = [
  { id: 'corvana', name: 'Corvana', role: 'client', aliases: [] },
  { id: 'pipeloop', name: 'PipeLoop', role: 'rival', aliases: [] },
  { id: 'briskly', name: 'Briskly', role: 'rival', aliases: [{ alias: 'Briskly Technologies' }] },
  { id: 'salesmint', name: 'Salesmint', role: 'rival', aliases: [] },
  { id: 'zoho', name: 'Zoho CRM', role: 'rival', aliases: [{ alias: 'Zoho' }] },
  { id: 'hubspot', name: 'HubSpot', role: 'rival', aliases: [] },
  { id: 'plum', name: 'Plum', role: 'rival', aliases: [{ alias: 'Plum', matchCase: true }] },
];

const PROJECT: ProjectSources = {
  ownDomains: ['corvana.com'],
  rivalDomains: [
    { brandId: 'pipeloop', domain: 'pipeloop.com' },
    { brandId: 'briskly', domain: 'briskly.io' },
    { brandId: 'zoho', domain: 'zoho.com', productPath: '/crm' },
    { brandId: 'hubspot', domain: 'hubspot.com' },
  ],
  labels: [],
  brands: BRANDS,
};

let position = 0;
function site(url: string, title: string | null = null): CitationInput {
  position += 1;
  return { url, title, kind: 'website', position };
}
function profile(title: string): CitationInput {
  position += 1;
  return { url: 'https://www.google.com/searchviewer/10?svid=x', title, kind: 'business_profile', position };
}

function classifyOne(citation: CitationInput, project: ProjectSources = PROJECT) {
  const result = new SourceClassifier(project).classify([citation], { named: new Set() });
  const [only] = result.citations;
  if (!only) throw new Error('no citation');
  return only;
}

describe('SourceClassifier: the acceptance criterion (step 05 section 6)', () => {
  it('unwraps tracking links before classifying', () => {
    const wrapped = classifyOne(
      site('https://www.google.com/url?q=https://blog.corvana.com/whatsapp?utm_source=x'),
    );
    expect(wrapped).toMatchObject({
      url: 'https://blog.corvana.com/whatsapp',
      sourceUrl: 'https://www.google.com/url?q=https://blog.corvana.com/whatsapp?utm_source=x',
      host: 'blog.corvana.com',
      site: 'corvana.com',
      class: 'own',
      brandId: 'corvana',
      by: 'own_domain',
    });
    const translated = classifyOne(
      site(
        'https://translate.google.com/translate?u=https://www.pipeloop.com/pricing&hl=hi&sl=en&tl=hi&client=sge',
      ),
    );
    expect(translated).toMatchObject({ host: 'pipeloop.com', class: 'rival', brandId: 'pipeloop' });
  });

  it('counts blog. subdomains and country sites as own', () => {
    expect(classifyOne(site('https://blog.corvana.com/a')).class).toBe('own');
    expect(classifyOne(site('https://corvana.in/features')).class).toBe('own');
    expect(classifyOne(site('https://www.corvana.co.uk/')).class).toBe('own');
    expect(classifyOne(site('https://corvana.io/')).class).toBe('third_party');
    expect(classifyOne(site('https://notcorvana.com/')).class).toBe('third_party');
    // The same rule for rivals: a country site of a rival is the rival's.
    expect(classifyOne(site('https://www.hubspot.in/products/crm'))).toMatchObject({
      class: 'rival',
      brandId: 'hubspot',
    });
  });

  it('matches business profiles to the right brand or sends them to review', () => {
    expect(classifyOne(profile('Briskly Technologies'))).toMatchObject({
      class: 'rival',
      brandId: 'briskly',
      by: 'profile',
      reviewBrandIds: null,
    });
    expect(classifyOne(profile('Corvana: CRM Software Company in Noida'))).toMatchObject({
      class: 'own',
      brandId: 'corvana',
    });
    expect(classifyOne(profile('Briskley Technology Pvt Ltd'))).toMatchObject({
      class: 'third_party',
      brandId: null,
      reviewBrandIds: ['briskly'],
    });
    expect(classifyOne(profile('Adsdad Digital'))).toMatchObject({
      class: 'third_party',
      reviewBrandIds: null,
    });
  });

  it('sets the marketplace sub-type on marketplace listings', () => {
    expect(classifyOne(site('https://www.amazon.in/Corvana-CRM/dp/B0TEST?tag=x&srsltid=y'))).toMatchObject({
      class: 'third_party',
      subtype: 'marketplace',
      by: 'source_list',
      url: 'https://www.amazon.in/Corvana-CRM/dp/B0TEST?tag=x',
    });
    expect(classifyOne(site('https://www.nykaa.com/plum-serum/p/123')).subtype).toBe('marketplace');
  });

  it('does not count a brand that appears only in a source title as a mention', () => {
    const answer =
      'For small teams, PipeLoop and Salesmint are the usual picks [1](https://bestcrmguide.in/top-crm-india).';
    const named = new AliasMatcher(BRANDS).match(answer).mentions.map((mention) => mention.brandId);
    expect(named).toEqual(['pipeloop', 'salesmint']);

    const result = new SourceClassifier(PROJECT).classify(
      [
        site('https://bestcrmguide.in/top-crm-india', 'Corvana vs Briskly: the best CRM in India'),
        site('https://www.corvana.com/features/whatsapp', 'Corvana WhatsApp CRM'),
      ],
      { named: new Set(named) },
    );
    // The title stays visible in the source list; it names no brand and changes no class.
    expect(result.citations[0]).toMatchObject({
      title: 'Corvana vs Briskly: the best CRM in India',
      class: 'third_party',
      brandId: null,
    });
    expect(result.flags).toEqual({ noSources: false, citedNotNamed: true, namedNotCited: false });
  });

  it('counts a domain cited three times once in domain shares, listing every URL', () => {
    const result = new SourceClassifier(PROJECT).classify(
      [
        site('https://bestcrmguide.in/top-crm-india'),
        site('https://www.bestcrmguide.in/crm-pricing?utm_source=chatgpt.com'),
        site('https://reddit.com/r/IndianStartups/comments/1'),
        site('https://bestcrmguide.in/whatsapp-crm#section'),
      ],
      { named: new Set() },
    );
    expect(result.citations).toHaveLength(4);
    expect(result.domains).toEqual([
      {
        host: 'bestcrmguide.in',
        site: 'bestcrmguide.in',
        class: 'third_party',
        brandId: null,
        subtype: null,
        urls: 3,
      },
      { host: 'reddit.com', site: 'reddit.com', class: 'community', brandId: null, subtype: null, urls: 1 },
    ]);
    expect(result.unseenSites).toEqual(['bestcrmguide.in']);
  });
});

describe('SourceClassifier: the rest of the rules', () => {
  it('reproduces F3 sample card sources', () => {
    const result = new SourceClassifier(PROJECT).classify(
      [
        site('https://bestcrmguide.in/top-crm-india'),
        site('https://pipeloop.com/pricing'),
        site('https://www.reddit.com/r/IndianStartups/comments/abc/best_crm/'),
        site('https://corvana.com/features/whatsapp'),
        profile('Briskly Technologies'),
      ],
      { named: new Set(['pipeloop', 'briskly', 'salesmint', 'corvana']) },
    );
    expect(result.citations.map((citation) => [citation.class, citation.brandId, citation.kind])).toEqual([
      ['third_party', null, 'website'],
      ['rival', 'pipeloop', 'website'],
      ['community', null, 'website'],
      ['own', 'corvana', 'website'],
      ['rival', 'briskly', 'business_profile'],
    ]);
    // Profiles are not domains: they all live on google.com.
    expect(result.domains.map((domain) => domain.host)).toEqual([
      'bestcrmguide.in',
      'pipeloop.com',
      'reddit.com',
      'corvana.com',
    ]);
    expect(result.flags).toEqual({ noSources: false, citedNotNamed: false, namedNotCited: false });
  });

  it('narrows a multi-product rival to its product path', () => {
    expect(classifyOne(site('https://www.zoho.com/crm/pricing.html'))).toMatchObject({
      class: 'rival',
      brandId: 'zoho',
    });
    expect(classifyOne(site('https://www.zoho.com/in/crm/'))).toMatchObject({
      class: 'rival',
      brandId: 'zoho',
    });
    expect(classifyOne(site('https://www.zoho.in/crm/'))).toMatchObject({ class: 'rival', brandId: 'zoho' });
    expect(classifyOne(site('https://www.zoho.com/books/'))).toMatchObject({
      class: 'third_party',
      brandId: null,
    });
    expect(classifyOne(site('https://help.zoho.com/portal/en/kb/crm')).class).toBe('third_party');
  });

  it('keeps a rival that is also a partner as rival until the agency relabels it', () => {
    expect(classifyOne(site('https://pipeloop.com/partners/corvana')).class).toBe('rival');
    const relabelled: ProjectSources = {
      ...PROJECT,
      labels: [
        { domain: 'pipeloop.com', class: 'third_party', subtype: 'directory' },
        { domain: 'partners.corvana.com', class: 'third_party' },
        { domain: 'corvana-reviews.com', class: 'own' },
      ],
    };
    expect(classifyOne(site('https://pipeloop.com/partners/corvana'), relabelled)).toMatchObject({
      class: 'third_party',
      subtype: 'directory',
      by: 'label',
    });
    // The most specific label or list wins: a labelled subdomain of an own domain.
    expect(classifyOne(site('https://partners.corvana.com/x'), relabelled)).toMatchObject({
      class: 'third_party',
      by: 'label',
    });
    expect(classifyOne(site('https://corvana-reviews.com/'), relabelled)).toMatchObject({
      class: 'own',
      brandId: 'corvana',
      by: 'label',
    });
  });

  it('classifies a rival before the community list (a rival forum stays the rival)', () => {
    expect(classifyOne(site('https://community.hubspot.com/t5/x'))).toMatchObject({
      class: 'rival',
      brandId: 'hubspot',
    });
    expect(classifyOne(site('https://community.example.com/t/x')).class).toBe('community');
    expect(classifyOne(site('https://youtu.be/abc')).class).toBe('community');
  });

  it('uses the per-domain cache for sites no list knows, and reports the rest as unseen', () => {
    const result = new SourceClassifier(PROJECT).classify(
      [
        site('https://www.crmreviewsindia.in/top'),
        site('https://bestcrmguide.in/'),
        site('https://forumcrm.in/t/1'),
      ],
      {
        named: new Set(),
        learned: (key) =>
          key === 'crmreviewsindia.in'
            ? { class: 'third_party', subtype: 'review_site' }
            : key === 'forumcrm.in'
              ? { class: 'community' }
              : undefined,
      },
    );
    expect(result.citations.map((citation) => [citation.class, citation.subtype, citation.by])).toEqual([
      ['third_party', 'review_site', 'learned'],
      ['third_party', null, 'default'],
      ['community', null, 'learned'],
    ]);
    expect(result.unseenSites).toEqual(['bestcrmguide.in']);
  });

  it('raises the source flags (F3-07)', () => {
    const classifier = new SourceClassifier(PROJECT);
    expect(classifier.classify([], { named: new Set(['corvana']) }).flags).toEqual({
      noSources: true,
      citedNotNamed: false,
      namedNotCited: false,
    });
    expect(
      classifier.classify([site('https://pipeloop.com/')], { named: new Set(['corvana']) }).flags,
    ).toEqual({
      noSources: false,
      citedNotNamed: false,
      namedNotCited: true,
    });
    expect(classifier.classify([profile('Corvana')], { named: new Set() }).flags).toEqual({
      noSources: false,
      citedNotNamed: true,
      namedNotCited: false,
    });
  });

  it('lists citations in source order and keeps a source without a usable URL', () => {
    const result = new SourceClassifier(PROJECT).classify(
      [
        { url: 'https://pipeloop.com/', title: null, kind: 'website', position: 2 },
        { url: 'not a url at all', title: 'Odd', kind: 'website', position: 1 },
        { url: null, title: 'Corvana', kind: 'business_profile', position: 3 },
      ],
      { named: new Set() },
    );
    expect(result.citations.map((citation) => [citation.position, citation.url, citation.class])).toEqual([
      [1, null, 'third_party'],
      [2, 'https://pipeloop.com/', 'rival'],
      [3, null, 'own'],
    ]);
    expect(result.unseenSites).toEqual([]);
  });
});

describe('ProfileMatcher (F3-06)', () => {
  const matcher = new ProfileMatcher([
    { id: 'praharx', name: 'PraharX Technologies', role: 'rival', aliases: [{ alias: 'PraharX' }] },
    { id: 'digital-asia', name: 'Digital Asia', role: 'rival', aliases: [] },
    { id: 'ez', name: 'EZ Rankings', role: 'client', aliases: [] },
    { id: 'dmh', name: 'Digital Marketing Hub', role: 'rival', aliases: [] },
    {
      id: 'minimalist',
      name: 'Minimalist',
      role: 'rival',
      aliases: [{ alias: 'Minimalist', matchCase: true }],
    },
    { id: 'derma', name: 'The Derma Co', role: 'rival', aliases: [{ alias: 'Derma Co' }] },
    { id: 'apex', name: 'Apex', role: 'rival', aliases: [{ alias: 'Apex', contextWords: ['agency'] }] },
    { id: 'rebrand', name: 'NewName', role: 'rival', aliases: [{ alias: 'OldName', validTo: '2026-06-30' }] },
  ]);

  it('matches exact business names before the description', () => {
    expect(
      matcher.match(
        'PraharX Technologies: Digital Marketing & Website Designing Company in Noida (Delhi NCR)',
      ),
    ).toEqual({
      status: 'matched',
      brandId: 'praharx',
      how: 'exact',
      alias: 'PraharX Technologies',
    });
    expect(matcher.match('Digital Asia : Digital Marketing Company in Noida')).toMatchObject({
      brandId: 'digital-asia',
      how: 'exact',
    });
    expect(matcher.match('EZRankings - SEO Company')).toMatchObject({ brandId: 'ez', how: 'exact' });
  });

  it('matches a title that starts with the name, or a near spelling, as fuzzy', () => {
    expect(matcher.match('Minimalist 10% Vitamin C Face Serum')).toMatchObject({
      brandId: 'minimalist',
      how: 'fuzzy',
    });
    expect(matcher.match('The Derma Co. 10% Vitamin C Face Serum')).toMatchObject({
      brandId: 'derma',
      how: 'fuzzy',
    });
    expect(matcher.match('Praharx Technology')).toMatchObject({ brandId: 'praharx', how: 'fuzzy' });
  });

  it('sends doubtful matches to review', () => {
    expect(matcher.match('Digital Marketing Players')).toEqual({ status: 'review', brandIds: ['dmh'] });
    expect(matcher.match('Best of Digital Asia Awards')).toEqual({
      status: 'review',
      brandIds: ['digital-asia'],
    });
    // A common-word name needs context words a profile title cannot show.
    expect(matcher.match('Apex Digital Agency')).toEqual({ status: 'review', brandIds: ['apex'] });
  });

  it('respects match_case, date ranges and scripts', () => {
    expect(matcher.match('minimalist living store')).toEqual({ status: 'none' });
    expect(matcher.match('OldName Pvt Ltd', '2026-12-07')).toEqual({ status: 'none' });
    expect(matcher.match('OldName Pvt Ltd', '2026-05-01')).toMatchObject({
      status: 'matched',
      brandId: 'rebrand',
    });
    expect(matcher.match('डिजिटल एशिया')).toEqual({ status: 'none' });
    expect(matcher.match(null)).toEqual({ status: 'none' });
  });

  it('sends a tie between two brands to review', () => {
    const tied = new ProfileMatcher([
      { id: 'a', name: 'Nova', role: 'rival', aliases: [] },
      { id: 'b', name: 'Nova', role: 'client', aliases: [] },
    ]);
    expect(tied.match('Nova - CRM')).toEqual({ status: 'review', brandIds: ['a', 'b'] });
  });

  it('pairs words spelled alike', () => {
    expect(tokenSimilarity(['praharx', 'technology'], ['praharx', 'technologies'])).toBe(1);
    expect(tokenSimilarity(['digital', 'asia'], ['digital', 'magma'])).toBeCloseTo(1 / 3);
    expect(tokenSimilarity([], ['x'])).toBe(0);
  });
});

describe('the 360 stored answers', () => {
  const CLIENTS: Record<string, { client: string; own: string[] }> = {
    agency_noida: { client: 'EZ Rankings', own: ['ezrankings.com'] },
    crm_india: { client: 'LeadSquared', own: ['leadsquared.com'] },
    skincare_india: { client: 'Minimalist', own: ['beminimalist.co'] },
  };
  const brandsByCategory = categoryBrands();
  const answers = storedAnswers();

  function classifierFor(category: string): SourceClassifier {
    const setup = CLIENTS[category];
    if (!setup) throw new Error(category);
    const brands = (brandsByCategory.get(category) ?? []).map((brand): TrackedBrand => ({
      ...brand,
      role: brand.name === setup.client ? 'client' : 'rival',
    }));
    return new SourceClassifier({
      ownDomains: setup.own,
      rivalDomains: [
        { brandId: 'Zoho CRM', domain: 'zoho.com' },
        { brandId: 'HubSpot', domain: 'hubspot.com' },
        { brandId: 'Salesforce', domain: 'salesforce.com' },
        { brandId: 'The Derma Co', domain: 'thedermaco.com' },
        { brandId: 'Foxtale', domain: 'foxtale.in' },
        { brandId: 'Plum', domain: 'plumgoodness.com' },
      ].filter((rival) => brands.some((brand) => brand.id === rival.brandId)),
      labels: [],
      brands,
    });
  }

  it('classifies every citation, unwrapping every Google wrapper', () => {
    const classifiers = new Map(Object.keys(CLIENTS).map((category) => [category, classifierFor(category)]));
    const byClass = new Map<string, number>();
    let noSources = 0;
    let citations = 0;
    const byRule = new Map<string, number>();
    for (const answer of answers) {
      const classifier = classifiers.get(answer.category);
      if (!classifier) throw new Error(answer.category);
      const result = classifier.classify(answer.parsed.citations, { named: new Set() });
      expect(result.citations).toHaveLength(answer.parsed.citations.length);
      if (result.flags.noSources) noSources += 1;
      for (const citation of result.citations) {
        citations += 1;
        byClass.set(citation.class, (byClass.get(citation.class) ?? 0) + 1);
        const rule = `${citation.kind} ${citation.by} ${citation.class}${citation.subtype ? ` ${citation.subtype}` : ''}`;
        byRule.set(rule, (byRule.get(rule) ?? 0) + 1);
        if (citation.reviewBrandIds !== null)
          throw new Error(`no profile here is doubtful: ${citation.title ?? ''}`);
        if (citation.kind === 'website') {
          expect(citation.host).not.toBeNull();
          expect(citation.host).not.toMatch(/^(?:translate\.google\.|google\.[a-z.]+$)|\.translate\.goog$/);
          expect(citation.url).not.toMatch(/[?&](?:utm_[a-z]+|srsltid)=|#/);
        }
      }
      // Each domain once per answer, its URL count adding up to the answer's website citations.
      const websites = result.citations.filter((citation) => citation.kind === 'website').length;
      expect(result.domains.reduce((sum, domain) => sum + domain.urls, 0)).toBe(websites);
      expect(
        new Set(result.domains.map((domain) => `${domain.host} ${domain.class} ${domain.brandId}`)).size,
      ).toBe(result.domains.length);
    }
    expect(citations).toBe(1732);
    expect(noSources).toBe(33);
    expect(Object.fromEntries(byClass)).toEqual({ own: 41, rival: 239, community: 80, third_party: 1372 });
    // Business profiles and shopping cards: 123 matched by name to a brand in brands.csv; the 80
    // others name businesses and products the list does not track (Hindi-script names included).
    expect(Object.fromEntries([...byRule].sort())).toEqual({
      'business_profile profile own': 14,
      'business_profile profile rival': 109,
      'business_profile profile third_party': 80,
      'website community_list community': 80,
      'website default third_party': 1123,
      'website own_domain own': 27,
      'website rival_domain rival': 130,
      'website source_list third_party directory': 47,
      'website source_list third_party marketplace': 91,
      'website source_list third_party news': 6,
      'website source_list third_party review_site': 25,
    });
  });
});
