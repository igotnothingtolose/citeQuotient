import { contrastOnWhite } from '@cq/audit';
import { describe, expect, it } from 'vitest';
import { clientReportBranding, readClientReport, readReportBranding, type ReportSender } from '../src';
import { SAMPLE_BRANDING, SAMPLE_MONTHLY, SAMPLE_SENDER, SAMPLE_WEEKLY } from '../src/sample';

// F6-01 and F6-15: whose name a report carries, and what stands in for what was never set.

const product = { name: 'CiteQuotient', url: 'https://app.example.com/sign-up' };
const brandingOf = (branding: Partial<ReportSender> | null, whiteLabel = true) =>
  clientReportBranding({
    whiteLabel,
    workspaceName: 'Northlight workspace',
    branding: branding && { ...SAMPLE_SENDER, ...branding },
    ownerEmail: 'owner@northlight.example',
    product,
  });

describe('an agency’s report', () => {
  it('carries what the agency set, and nothing of ours', () => {
    const branding = brandingOf({});
    expect(branding).toEqual({
      owner: 'agency',
      name: 'Northlight Digital',
      accent: '#3a49b8',
      logo: null,
      footer: 'Northlight Digital · Pune · northlight.example',
      cta: {
        title: 'Questions about this report?',
        text: 'Northlight Digital is glad to go through it with you: hello@northlight.example.',
        label: 'Book a call',
        url: 'https://northlight.example/call',
      },
      sender: 'Northlight Digital',
      replyTo: 'hello@northlight.example',
    });
    expect(JSON.stringify(branding)).not.toMatch(/citequotient/i);
  });

  it('falls back to the workspace’s name and its Owner’s address', () => {
    const bare = clientReportBranding({
      whiteLabel: true,
      workspaceName: 'Northlight workspace',
      branding: null,
      ownerEmail: 'owner@northlight.example',
      product,
    });
    expect(bare).toMatchObject({
      name: 'Northlight workspace',
      sender: 'Northlight workspace',
      replyTo: 'owner@northlight.example',
      cta: { label: null, url: null },
    });
    expect(brandingOf({ sender_name: '  ', reply_to: ' ' })).toMatchObject({
      sender: 'Northlight Digital',
      replyTo: 'owner@northlight.example',
    });
  });

  it('darkens a colour too light to read, and takes no link a click could run', () => {
    expect(contrastOnWhite(brandingOf({ accent: '#ffcc00' }).accent)).toBeGreaterThanOrEqual(4.5);
    expect(brandingOf({ cta_url: 'javascript:alert(1)' }).cta.url).toBeNull();
    // A link without words for it is not drawn.
    expect(brandingOf({ cta_label: null }).cta).toMatchObject({ label: null, url: null });
  });
});

describe('a report on a plan with our branding', () => {
  it('is ours, and sells nothing to people who already have the account', () => {
    expect(brandingOf({}, false)).toMatchObject({
      owner: 'ours',
      name: 'CiteQuotient',
      sender: 'CiteQuotient',
      footer: null,
      cta: { title: 'Questions about this report?', label: null, url: null },
      replyTo: 'hello@northlight.example',
    });
  });
});

describe('what is read back from the database', () => {
  it('is drawn only when this version knows it', () => {
    expect(readClientReport(JSON.parse(JSON.stringify(SAMPLE_MONTHLY)))).toEqual(SAMPLE_MONTHLY);
    expect(readClientReport(SAMPLE_WEEKLY)?.kind).toBe('weekly');
    for (const other of [
      null,
      'x',
      3,
      {},
      { ...SAMPLE_MONTHLY, version: 2 },
      { ...SAMPLE_MONTHLY, kind: 'audit' },
    ])
      expect(readClientReport(other)).toBeNull();
    expect(readReportBranding(SAMPLE_BRANDING)).toEqual(SAMPLE_BRANDING);
    for (const other of [
      null,
      7,
      {},
      { ...SAMPLE_BRANDING, owner: 'nobody' },
      { ...SAMPLE_BRANDING, cta: 'x' },
    ])
      expect(readReportBranding(other)).toBeNull();
  });
});
