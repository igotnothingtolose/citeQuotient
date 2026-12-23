import { describe, expect, it } from 'vitest';
import { behindPaywall, pageUpdated, schemaTypes } from '../src/markup';

const types = (...blocks: unknown[]) => [...schemaTypes(blocks)].sort();

describe('the JSON-LD reader (F5-07, F5-15)', () => {
  it('finds the types whatever way a publisher wrote them', () => {
    expect(types({ '@context': 'https://schema.org', '@type': 'FAQPage' })).toEqual(['FAQPage']);
    expect(types({ '@type': 'https://schema.org/FAQPage' })).toEqual(['FAQPage']);
    expect(types({ '@type': 'schema:Organization' })).toEqual(['Organization']);
    expect(types({ '@type': ['Product', 'SoftwareApplication'] })).toEqual([
      'Product',
      'SoftwareApplication',
    ]);
    expect(types([{ '@type': 'softwareapplication' }])).toEqual(['SoftwareApplication']);
  });

  it('looks inside a graph and inside other things', () => {
    expect(
      types({
        '@graph': [
          { '@type': 'WebSite', publisher: { '@type': 'Organization', name: 'Corvana' } },
          { '@type': 'WebPage', mainEntity: [{ '@type': 'FAQPage', mainEntity: [] }] },
        ],
      }),
    ).toEqual(['FAQPage', 'Organization']);
  });

  it('counts a narrower type as the one it belongs to', () => {
    expect(types({ '@type': 'Dentist' })).toEqual(['LocalBusiness', 'Organization']);
    expect(types({ '@type': 'WebApplication' })).toEqual(['SoftwareApplication']);
    expect(types({ '@type': 'ProductGroup' })).toEqual(['Product']);
    expect(types({ '@type': 'Article' }, { '@type': 'Question' })).toEqual([]);
  });

  it('survives blocks that are not what they should be', () => {
    expect(
      types(null, 'FAQPage', 7, [], { '@type': 7 }, { '@type': [null, {}] }, { type: 'FAQPage' }),
    ).toEqual([]);
    let deep: unknown = { '@type': 'FAQPage' };
    for (let level = 0; level < 200; level += 1) deep = { inside: deep };
    expect(types(deep)).toEqual([]);
    const wide = Array.from({ length: 20_000 }, () => ({ '@type': 'Thing' }));
    expect(types(...wide, { '@type': 'FAQPage' })).toEqual([]);
  });

  it('knows a page readers pay for', () => {
    expect(behindPaywall([{ '@type': 'NewsArticle', isAccessibleForFree: false }])).toBe(true);
    expect(behindPaywall([{ '@graph': [{ isAccessibleForFree: 'False' }] }])).toBe(true);
    expect(behindPaywall([{ isAccessibleForFree: true }, { isAccessibleForFree: 'true' }, {}])).toBe(false);
  });
});

describe('when a page was last updated (F5-08)', () => {
  const fetchedAt = new Date('2026-12-01T06:00:00Z');
  const updated = (lastModified: string | null, ...jsonLd: unknown[]) => {
    const found = pageUpdated({
      lastModified: lastModified ? new Date(lastModified) : null,
      fetchedAt,
      jsonLd,
    });
    return [found.updated?.toISOString().slice(0, 10) ?? null, found.from];
  };

  it('reads the header or the schema, and trusts the later of the two', () => {
    expect(updated('2025-10-14T09:00:00Z')).toEqual(['2025-10-14', 'header']);
    expect(updated(null, { dateModified: '2026-09-02' })).toEqual(['2026-09-02', 'schema']);
    expect(updated('2025-10-14T09:00:00Z', { dateModified: '2026-09-02T10:00:00+05:30' })).toEqual([
      '2026-09-02',
      'schema',
    ]);
    expect(updated('2026-11-03T09:00:00Z', { dateModified: '2024-01-01' })).toEqual(['2026-11-03', 'header']);
  });

  it('takes the latest date of several, wherever it stands', () => {
    expect(
      updated(null, { '@graph': [{ dateModified: '2025-01-01' }, { page: { dateModified: '2026-02-03' } }] }),
    ).toEqual(['2026-02-03', 'schema']);
  });

  it('has no date for a page that gives none, so it is never called old', () => {
    expect(updated(null)).toEqual([null, null]);
    expect(updated(null, { datePublished: '2019-01-01' })).toEqual([null, null]);
    expect(pageUpdated({ lastModified: null, fetchedAt, jsonLd: null }).updated).toBeNull();
  });

  it('leaves out what is no date of the page: the server’s clock, the future, a date read two ways', () => {
    expect(updated('2026-12-01T05:59:58Z')).toEqual([null, null]);
    expect(updated('2026-12-01T05:59:58Z', { dateModified: '2025-10-14' })).toEqual(['2025-10-14', 'schema']);
    expect(updated('2030-01-01T00:00:00Z', { dateModified: '2031-01-01' })).toEqual([null, null]);
    expect(updated('1970-01-01T00:00:00Z')).toEqual([null, null]);
    expect(updated(null, { dateModified: '03/04/2026' })).toEqual([null, null]);
    expect(updated(null, { dateModified: 'soon' }, { dateModified: 20260101 })).toEqual([null, null]);
  });

  it('reads dates in letters, and those without a time zone as UTC', () => {
    expect(updated(null, { dateModified: '14 October 2025' })).toEqual(['2025-10-14', 'schema']);
    expect(updated(null, { dateModified: 'Oct 14, 2025 23:30 GMT' })).toEqual(['2025-10-14', 'schema']);
    expect(updated(null, { dateModified: '2025-10-14T23:30:00' })).toEqual(['2025-10-14', 'schema']);
    expect(updated(null, { dateModified: '2025-10-14 23:30:00+05:30' })).toEqual(['2025-10-14', 'schema']);
    expect(updated(null, { dateModified: '2025-10' })).toEqual(['2025-10-01', 'schema']);
  });
});
