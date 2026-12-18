import type { Language, Market } from '@cq/core';

/*
 * The seed's fictional data (step 03 section 4.8), taken from the clickable prototype's demo data:
 * Northlight Digital, its team and its four clients with their rivals, and the Brindle Pet Foods
 * brand workspace. Every person, brand, domain and number here is invented; the people's email
 * addresses use the reserved `.example` domain, so nothing can ever be delivered to them.
 */

export type PersonKey = 'priya' | 'arjun' | 'sana' | 'rohan' | 'tom' | 'lucy';

export interface Person {
  readonly name: string;
  readonly email: string;
}

export const PEOPLE: Readonly<Record<PersonKey, Person>> = {
  priya: { name: 'Priya Nair', email: 'priya@northlight.example' },
  arjun: { name: 'Arjun Mehta', email: 'arjun@northlight.example' },
  sana: { name: 'Sana Qureshi', email: 'sana@northlight.example' },
  rohan: { name: 'Rohan Iyer', email: 'rohan@northlight.example' },
  tom: { name: 'Tom Hargreaves', email: 'tom@brindle.example' },
  lucy: { name: 'Lucy Okafor', email: 'lucy@brindle.example' },
};

export type FactField = 'price' | 'plan' | 'location' | 'service' | 'founding_year' | 'other';
export type Intent = 'discovery' | 'comparison' | 'problem' | 'price' | 'brand';

export interface BrandSpec {
  readonly name: string;
  /** Every name the brand goes by, its own name included. */
  readonly aliases: readonly string[];
  readonly matchCase?: boolean;
  readonly domains?: readonly string[];
}

export interface PromptSpec {
  readonly text: string;
  readonly intent: Intent;
  readonly language: Language;
  /** Weekly unless said otherwise; daily needs Agency Growth (step 08, F2-06). */
  readonly schedule?: 'weekly' | 'daily';
}

export interface ProjectSpec {
  readonly brandName: string;
  readonly market: Market;
  readonly language: Language;
  /** The client's own domains; the first is the primary one. */
  readonly domains: readonly string[];
  readonly client: BrandSpec;
  readonly rivals: readonly BrandSpec[];
  readonly facts: readonly { readonly field: FactField; readonly value: string }[];
  readonly prompts: readonly PromptSpec[];
  /** Where the brands came from: typed in by a person, or imported from brands.csv. */
  readonly source: 'user' | 'import';
}

/** An agency's own branding (step 10, F1-13): what its audits carry in place of ours. */
export interface BrandingSpec {
  readonly displayName: string;
  readonly accent: string;
  readonly footer: string;
  readonly ctaLabel: string;
  readonly ctaUrl: string;
}

export interface WorkspaceSpec {
  readonly type: 'agency' | 'brand';
  readonly name: string;
  readonly billingCountry: string;
  /** The plan's id in the plans table (step 07): its limits must leave room for the projects below. */
  readonly plan: string;
  readonly owner: PersonKey;
  readonly members: readonly { readonly person: PersonKey; readonly role: 'admin' | 'member' }[];
  readonly pendingInvites: readonly { readonly email: string; readonly role: 'admin' | 'member' }[];
  readonly projects: readonly ProjectSpec[];
  readonly branding?: BrandingSpec;
  /** The requirements' Corvana audit (step 10 section 5), published in the workspace's name. */
  readonly corvanaAudit?: boolean;
}

/** A prompt in English unless said otherwise. */
const en = (text: string, intent: Intent): PromptSpec => ({ text, intent, language: 'en' });
const hinglish = (text: string, intent: Intent): PromptSpec => ({ text, intent, language: 'hinglish' });

// Each client's brands, domains, facts and tracked questions are the prototype's. The questions
// that name the client come last; the seed marks them branded by matching the client's aliases.

const CORVANA: ProjectSpec = {
  brandName: 'Corvana CRM',
  market: 'IN',
  language: 'en',
  domains: ['corvana.com', 'corvana.in'],
  client: { name: 'Corvana', aliases: ['Corvana', 'Corvana CRM', 'कोर्वाना', 'corvana.com'] },
  rivals: [
    { name: 'PipeLoop', aliases: ['PipeLoop', 'Pipe Loop', 'पाइपलूप'], domains: ['pipeloop.com'] },
    { name: 'Briskly', aliases: ['Briskly', 'Briskly CRM'], domains: ['brisklycrm.com'] },
    { name: 'Salesmint', aliases: ['Salesmint', 'Sales Mint'], domains: ['salesmint.in'] },
  ],
  facts: [
    { field: 'plan', value: 'Starter plan: ₹799 a month' },
    { field: 'plan', value: 'Growth plan: ₹1,499 a month' },
    { field: 'other', value: 'Free trial: 14 days, no card' },
    { field: 'founding_year', value: '2019' },
    { field: 'location', value: 'Offices in Pune and Bengaluru' },
    { field: 'service', value: 'Key features: WhatsApp inbox, lead follow-ups, mobile app' },
  ],
  prompts: [
    en('best CRM for small business in India', 'discovery'),
    en('top CRM tools for sales teams in India', 'discovery'),
    en('best alternative to Salesmint', 'comparison'),
    en('PipeLoop vs Briskly for a small team', 'comparison'),
    en('CRM comparison for small teams in India', 'comparison'),
    en('software to automate lead follow-ups', 'problem'),
    en('best free CRM for small business', 'price'),
    en('best Indian CRM software compared', 'comparison'),
    en('cheapest CRM for small business in India', 'price'),
    en('CRM for real estate agents in India', 'discovery'),
    en('CRM pricing for a 10-person team in India', 'price'),
    en('best CRM software for startups in India', 'discovery'),
    en('CRM under ₹1,000 a month', 'price'),
    en('CRM with WhatsApp integration', 'problem'),
    en('CRM with GST invoicing', 'problem'),
    en('how to manage leads from WhatsApp and Instagram', 'problem'),
    en('best CRM for B2B sales in India', 'discovery'),
    en('easiest CRM to set up for a small team', 'problem'),
    en('CRM with a mobile app for field sales', 'problem'),
    en('affordable CRM with email automation', 'price'),
    en('CRM for a 5-person sales team', 'discovery'),
    en('best CRM for service businesses in India', 'discovery'),
    en('which CRM works with Tally', 'problem'),
    en('sales pipeline software for small business', 'discovery'),
    en('simple CRM with Hindi support', 'problem'),
    en('Corvana vs PipeLoop', 'comparison'),
    en('How much does Corvana CRM cost?', 'price'),
    en('Is Corvana CRM good for small teams?', 'brand'),
  ],
  source: 'user',
};

const HALVORA: ProjectSpec = {
  brandName: 'Halvora Skincare',
  market: 'IN',
  language: 'en',
  domains: ['halvora.in'],
  client: { name: 'Halvora', aliases: ['Halvora', 'Halvora Skincare', 'हालवोरा'] },
  rivals: [
    { name: 'Dewvale', aliases: ['Dewvale'], domains: ['dewvale.in'] },
    { name: 'Saffra Skin', aliases: ['Saffra', 'Saffra Skin'], domains: ['saffraskin.com'] },
    { name: 'Oriel Botanics', aliases: ['Oriel', 'Oriel Botanics'], domains: ['orielbotanics.in'] },
  ],
  facts: [
    { field: 'price', value: 'Sunscreen SPF 50, 50 g: ₹549' },
    { field: 'price', value: 'Vitamin C serum, 30 ml: ₹699' },
    { field: 'founding_year', value: '2021' },
    { field: 'other', value: 'Certifications: cruelty-free, dermatologist-tested' },
  ],
  prompts: [
    en('best sunscreen for oily skin in India', 'discovery'),
    en('vitamin C serum for dull skin', 'problem'),
    en('best niacinamide serum under ₹600', 'price'),
    hinglish('oily skin ke liye best face wash', 'discovery'),
    en('Dewvale vs Saffra Skin', 'comparison'),
    en('fragrance-free moisturiser for sensitive skin', 'problem'),
    en('best skincare brand for acne-prone skin', 'discovery'),
    en('affordable retinol serum India', 'price'),
    en('sunscreen without white cast for brown skin', 'problem'),
    hinglish('dark spots ke liye kaunsa serum', 'problem'),
    en('best Indian skincare brands 2026', 'discovery'),
    en('ceramide moisturiser for dry winter skin', 'problem'),
    en('cruelty-free skincare brands in India', 'discovery'),
    en('best gel moisturiser for summer', 'discovery'),
    en('Saffra Skin alternatives', 'comparison'),
    en('skincare routine for combination skin', 'problem'),
    en('best under-eye cream for dark circles', 'discovery'),
    en('sunscreen for daily use under ₹500', 'price'),
    en('Oriel Botanics vs Dewvale serum', 'comparison'),
    hinglish('pigmentation ke liye best cream', 'problem'),
    en('best face serum for men India', 'discovery'),
    en('non-comedogenic moisturiser India', 'problem'),
    en('best hyaluronic acid serum', 'discovery'),
    en('skincare gift sets under ₹2,000', 'price'),
    en('toner for open pores', 'problem'),
    en('natural skincare brands India', 'discovery'),
    hinglish('sensitive skin ke liye sunscreen', 'problem'),
    en('best lip balm for chapped lips', 'discovery'),
    en('best body lotion for dry skin India', 'discovery'),
    en('clean beauty brands compared', 'comparison'),
    en('Is Halvora sunscreen good for oily skin?', 'brand'),
    en('Halvora vitamin C serum review', 'brand'),
  ],
  source: 'user',
};

const BRINDLE: ProjectSpec = {
  brandName: 'Brindle Pet Foods',
  market: 'UK',
  language: 'en',
  domains: ['brindlepetfoods.co.uk'],
  client: { name: 'Brindle', aliases: ['Brindle', 'Brindle Pet Foods'] },
  rivals: [
    { name: 'Tailwell', aliases: ['Tailwell'], domains: ['tailwell.co.uk'] },
    { name: 'Kibblecraft', aliases: ['Kibblecraft'], domains: ['kibblecraft.co.uk'] },
    {
      name: 'Barkley & Bone',
      aliases: ['Barkley & Bone', 'Barkley and Bone'],
      domains: ['barkleyandbone.co.uk'],
    },
  ],
  facts: [
    { field: 'price', value: '12 kg adult dry food: £38.99' },
    { field: 'price', value: 'Subscription discount: 15%' },
    { field: 'location', value: 'Made in Yorkshire, UK' },
  ],
  prompts: [
    en('best dry dog food UK', 'discovery'),
    en('grain-free dog food for sensitive stomachs', 'problem'),
    en('best puppy food for large breeds', 'discovery'),
    en('Tailwell vs Kibblecraft', 'comparison'),
    en('dog food subscription UK', 'discovery'),
    en('hypoallergenic dog food UK', 'problem'),
    en('best senior dog food', 'discovery'),
    en('cheapest healthy dog food UK', 'price'),
    en('cat food for indoor cats UK', 'discovery'),
    en('natural dog treats UK', 'discovery'),
    en('dog food for itchy skin', 'problem'),
    en('Barkley & Bone alternatives', 'comparison'),
    en('raw dog food delivery UK', 'discovery'),
    en('best wet food for fussy dogs', 'problem'),
    en('vet-recommended dog food brands UK', 'discovery'),
    en('dog food price per kg compared', 'price'),
    en('sustainable pet food brands UK', 'discovery'),
    en('best food for French bulldogs', 'problem'),
    en('high-protein dog food UK', 'discovery'),
    en('is grain-free dog food safe', 'problem'),
    en('Brindle dog food reviews', 'brand'),
    en('Brindle vs Tailwell', 'comparison'),
  ],
  source: 'user',
};

const QUILLMARK: ProjectSpec = {
  brandName: 'Quillmark Legal',
  market: 'US',
  language: 'en',
  domains: ['quillmarklegal.com'],
  client: { name: 'Quillmark', aliases: ['Quillmark', 'Quillmark Legal'] },
  rivals: [
    { name: 'Lexora Law', aliases: ['Lexora', 'Lexora Law'], domains: ['lexoralaw.com'] },
    { name: 'Ashgrove Legal', aliases: ['Ashgrove', 'Ashgrove Legal'], domains: ['ashgrovelegal.com'] },
    { name: 'Merriwell Law', aliases: ['Merriwell', 'Merriwell Law'], domains: ['merriwelllaw.com'] },
  ],
  facts: [
    { field: 'price', value: 'Trademark filing: $349 flat fee' },
    { field: 'price', value: 'LLC formation: $199 plus state fees' },
  ],
  prompts: [
    en('best online legal services for small businesses', 'discovery'),
    en('affordable trademark registration service', 'price'),
    en('LLC formation service comparison', 'comparison'),
    en('contract review service for startups', 'problem'),
    en('Lexora Law alternatives', 'comparison'),
    en('flat-fee business lawyer online', 'price'),
    en('how to register a trademark in the US', 'problem'),
    en('best legal plan for freelancers', 'discovery'),
    en('employment contract templates reviewed by lawyers', 'problem'),
    en('online lawyer for NDA review', 'problem'),
    en('Quillmark Legal reviews', 'brand'),
  ],
  source: 'user',
};

/** Northlight Digital: the requirements' fictional agency, for UI work. */
export const NORTHLIGHT: WorkspaceSpec = {
  type: 'agency',
  name: 'Northlight Digital',
  billingCountry: 'IN',
  // The prototype's plan: four of Agency Starter's five client projects, 93 of its 100 prompts.
  plan: 'starter',
  owner: 'priya',
  members: [
    { person: 'arjun', role: 'admin' },
    { person: 'sana', role: 'member' },
    { person: 'rohan', role: 'member' },
  ],
  pendingInvites: [{ email: 'kabir@northlight.example', role: 'member' }],
  projects: [CORVANA, HALVORA, BRINDLE, QUILLMARK],
  branding: {
    displayName: 'Northlight Digital',
    accent: '#3a49b8',
    footer: 'Northlight Digital · Pune · northlight.example',
    ctaLabel: 'Book a walkthrough',
    ctaUrl: 'https://northlight.example/walkthrough',
  },
  corvanaAudit: true,
};

/** A brand workspace with its single project, so screens without a client switcher get used. */
export const BRINDLE_BRAND: WorkspaceSpec = {
  type: 'brand',
  name: 'Brindle Pet Foods',
  billingCountry: 'GB',
  plan: 'brand',
  owner: 'tom',
  members: [{ person: 'lucy', role: 'member' }],
  pendingInvites: [{ email: 'ellie@brindle.example', role: 'member' }],
  projects: [BRINDLE],
};

/**
 * The three real-data demo projects (section 4.8) take their client from the stored test data
 * (decision S03-10): LeadSquared, step 02's audit brand, for CRM; for the other two categories the
 * brand named in the most stored answers. Every other brand of the category is a rival.
 */
export const REAL_DATA_CLIENTS = {
  agency_noida: 'EZ Rankings',
  crm_india: 'LeadSquared',
  skincare_india: 'Minimalist',
} as const;

export type RealDataCategory = keyof typeof REAL_DATA_CLIENTS;

/**
 * Intents for the 30 stored prompts, which prompts.csv does not carry. As step 02's audit
 * questions use them: "best X for Y" is discovery; cheap, affordable, free and price caps are price.
 */
export const REAL_DATA_INTENTS: Readonly<Record<string, Intent>> = {
  A01: 'discovery',
  A02: 'discovery',
  A03: 'discovery',
  A04: 'discovery',
  A05: 'discovery',
  A06: 'price',
  A07: 'discovery',
  A08: 'discovery',
  A09: 'price',
  A10: 'discovery',
  B01: 'discovery',
  B02: 'discovery',
  B03: 'discovery',
  B04: 'price',
  B05: 'discovery',
  B06: 'price',
  B07: 'discovery',
  B08: 'discovery',
  B09: 'discovery',
  B10: 'discovery',
  C01: 'discovery',
  C02: 'discovery',
  C03: 'discovery',
  C04: 'price',
  C05: 'discovery',
  C06: 'discovery',
  C07: 'discovery',
  C08: 'discovery',
  C09: 'discovery',
  C10: 'discovery',
};
