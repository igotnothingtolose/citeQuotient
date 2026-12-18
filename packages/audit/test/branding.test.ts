import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AGENCY_ACCENT,
  OUR_ACCENT,
  contrastOnWhite,
  readableAccent,
  reportBranding,
  safeLink,
} from '../src';

const product = { name: 'CiteQuotient', url: 'https://app.example.com/pricing' };
const northlight = {
  display_name: 'Northlight Digital',
  accent: '#3a49b8',
  logo: 'data:image/png;base64,iVBORw0KGgo=',
  footer: 'Northlight Digital · Bengaluru',
  cta_label: 'Book a call',
  cta_url: 'https://northlight.example/call',
};

describe('whose report it is (F1-13)', () => {
  it('gives an agency plan the agency’s name, logo, colour and call to action, and nothing of ours', () => {
    const branding = reportBranding({
      whiteLabel: true,
      workspaceName: 'Northlight',
      branding: northlight,
      product,
    });
    expect(branding).toMatchObject({
      owner: 'agency',
      name: 'Northlight Digital',
      accent: '#3a49b8',
      logo: 'data:image/png;base64,iVBORw0KGgo=',
      footer: 'Northlight Digital · Bengaluru',
      cta: { label: 'Book a call', url: 'https://northlight.example/call' },
    });
    expect(JSON.stringify(branding)).not.toContain(product.name);
    expect(JSON.stringify(branding)).not.toContain('app.example.com');
  });

  it('falls back to the workspace’s name and a neutral colour while nothing is set', () => {
    const branding = reportBranding({
      whiteLabel: true,
      workspaceName: 'Northlight',
      branding: null,
      product,
    });
    expect(branding).toMatchObject({
      owner: 'agency',
      name: 'Northlight',
      accent: DEFAULT_AGENCY_ACCENT,
      logo: null,
      cta: { label: null, url: null },
    });
    expect(branding.cta.text).toContain('Northlight tracks your questions every week');
    expect(JSON.stringify(branding)).not.toContain(product.name);
  });

  it('gives the Free plan ours, whatever the workspace has set', () => {
    const branding = reportBranding({
      whiteLabel: false,
      workspaceName: 'Northlight',
      branding: northlight,
      product,
    });
    expect(branding).toMatchObject({
      owner: 'ours',
      name: 'CiteQuotient',
      accent: OUR_ACCENT,
      logo: null,
    });
    expect(branding.cta.url).toBe('https://app.example.com/pricing');
    expect(JSON.stringify(branding)).not.toContain('Northlight');
  });
});

describe('a colour that reads on paper', () => {
  it('keeps a dark colour and darkens a light one until text in it passes 4.5:1', () => {
    expect(readableAccent('#3a49b8')).toBe('#3a49b8');
    const dark = readableAccent('#ffd400');
    expect(dark).not.toBe('#ffd400');
    expect(contrastOnWhite(dark)).toBeGreaterThanOrEqual(4.5);
    expect(contrastOnWhite(OUR_ACCENT)).toBeGreaterThanOrEqual(4.5);
    expect(contrastOnWhite('#ffffff')).toBeCloseTo(1);
  });

  it('never lets anything but a colour into the page’s styles', () => {
    for (const bad of [null, '', 'red', '#fff', 'red;background:url(https://x.example)', '#3a49b8;}'])
      expect(readableAccent(bad)).toBe(DEFAULT_AGENCY_ACCENT);
  });
});

describe('a call to action’s link', () => {
  it('is a web address or nothing', () => {
    expect(safeLink('https://northlight.example/call')).toBe('https://northlight.example/call');
    expect(safeLink('javascript:alert(1)')).toBeNull();
    expect(safeLink('northlight.example')).toBeNull();
    expect(safeLink(null)).toBeNull();
  });
});
